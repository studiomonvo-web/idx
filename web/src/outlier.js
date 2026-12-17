// Outlier Insight backend: email marketing via Resend, Telegram bot,
// webinar registrations and the admin campaign API. Served under
// /api/outlier/* (worker.js routes POST there; every other /api path stays
// GET-only). Keys never leave the Worker: the browser only sees
// { configured: true/false } from /api/outlier/config.
//
// Flow (real, no simulated sends):
//   subscribe  -> D1 row (pending) + confirmation email via Resend
//   confirm    -> status=confirmed (link in that email, token in query)
//   unsubscribe-> status=unsubscribed (footer link in every campaign)
//   campaign   -> admin creates a draft, then POST .../campaigns/:id/send
//                 sends one logged Resend email per confirmed subscriber
//   telegram   -> webhook records chats, links emails (/subscribe <email>),
//                 and notifies TELEGRAM_ADMIN_CHAT_ID of every event above.

import { ApiError, envelope } from "./api.js";
import { checkResend, createAudienceContact, resendConfigured, sendBatch, sendEmail } from "./resend.js";
import { botUrl, escapeHtml, getMe, getWebhookInfo, notifyAdmin, parseCommand, sendMessage, setWebhook, telegramConfigured, webhookSecretOk } from "./telegram.js";

const notFound = (m) => new ApiError("not_found", m, 404, 4);
const usage = (m) => new ApiError("usage", m, 400, 2);
const forbidden = (m = "admin token required (header x-admin-token)") => new ApiError("usage", m, 403, 2);
const provider = (m) => new ApiError("provider", m, 502, 3);

const nowSecs = () => Math.floor(Date.now() / 1000);

export function validEmail(v) {
  const s = String(v || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254 ? s : null;
}

export function makeToken() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function tokenOk(env, given) {
  const want = env?.ADMIN_TOKEN || "";
  if (!want || typeof given !== "string" || given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export function isAdmin(request, env, url) {
  return tokenOk(env, request.headers.get("x-admin-token") || "") || tokenOk(env, url.searchParams.get("token") || "");
}

function requireAdmin(request, env, url) {
  if (!isAdmin(request, env, url)) throw forbidden();
}
function requireDb(env) {
  if (!env?.DB) throw provider("D1 binding DB is not configured (apply migrations/0005_outlier_marketing.sql)");
  return env.DB;
}

export function appUrl(env, request) {
  if (env?.OUTLIER_APP_URL) return String(env.OUTLIER_APP_URL).replace(/\/$/, "");
  if (env?.PUBLIC_HOST) return `https://${env.PUBLIC_HOST}`;
  try { return new URL(request.url).origin; } catch { return ""; }
}

export function publicConfig(env) {
  return {
    brand: "Outlier Insight",
    resend: { configured: resendConfigured(env), from: env?.RESEND_FROM || "Outlier Insight <onboarding@resend.dev>" },
    telegram: { configured: telegramConfigured(env), botUrl: botUrl(env), botUsername: env?.TELEGRAM_BOT_USERNAME ? String(env.TELEGRAM_BOT_USERNAME).replace(/^@/, "") : null },
    dashboardPath: "/dashboard",
  };
}

const wrap = (title, inner, unsubUrl) => `<!doctype html><html lang="id"><body style="margin:0;background:#050505;color:#e5e7eb;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:640px;margin:0 auto;padding:32px 24px">
<p style="color:#22d3ee;font-weight:bold;letter-spacing:.08em;margin:0 0 4px">OUTLIER INSIGHT</p>
${title ? `<h1 style="font-size:24px;margin:8px 0 16px;color:#fff">${title}</h1>` : ""}
${inner}
<hr style="border:none;border-top:1px solid #263241;margin:32px 0 16px">
<p style="font-size:12px;color:#8a94a3">Kamu menerima email ini dari Outlier Insight (idx oleh Midori Research).
<a href="${escapeHtml(unsubUrl)}" style="color:#22d3ee">Berhenti berlangganan</a></p>
</div></body></html>`;

export function confirmationHtml({ name, confirmUrl, unsubUrl }) {
  return wrap("Konfirmasi langganan kamu",
    `<p>Halo${name ? ` ${escapeHtml(name)}` : ""},</p>
<p>Satu langkah lagi: konfirmasi alamat email ini untuk menerima Outlook mingguan, rating saham pilihan, dan info webinar dari Outlier Insight.</p>
<p><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background:#0891b2;color:#fff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:bold">Konfirmasi langganan</a></p>
<p style="font-size:13px;color:#8a94a3">Tautan tidak bekerja? Salin alamat ini ke browser:<br>${escapeHtml(confirmUrl)}</p>`, unsubUrl);
}

/** Campaign bodies: a full HTML document is used as-is (unsubscribe injected
 *  before </body>); a fragment is wrapped in the brand template. */
export function campaignHtml(bodyHtml, { unsubUrl }) {
  const s = String(bodyHtml || "").trim();
  if (!s) throw usage("campaign body (html or text) is required");
  if (/<\/body>/i.test(s)) return s.replace(/<\/body>/i, `<p style="font-size:12px;color:#8a94a3"><a href="${escapeHtml(unsubUrl)}">Berhenti berlangganan</a></p></body>`);
  if (/^<(!doctype|html)/i.test(s)) return `${s}<p><a href="${escapeHtml(unsubUrl)}">Berhenti berlangganan</a></p>`;
  return wrap("", s, unsubUrl);
}

const subscriberPublic = (r) => r && ({
  id: r.id, email: r.email, name: r.name || null, source: r.source, status: r.status,
  telegram_chat_id: r.telegram_chat_id || null, confirmed_at: r.confirmed_at || null,
  created_at: r.created_at, updated_at: r.updated_at,
});

// ---- subscribe / confirm / unsubscribe -------------------------------------

async function subscribe(env, request, body) {
  const db = requireDb(env);
  const email = validEmail(body.email);
  if (!email) throw usage(`invalid email "${body.email}"`);
  const name = String(body.name || "").trim().slice(0, 120) || null;
  const source = String(body.source || "dashboard").trim().slice(0, 60) || "dashboard";
  const now = nowSecs();
  const existing = await db.prepare("SELECT * FROM outlier_subscribers WHERE email = ?").bind(email).first();
  let row;
  if (existing) {
    if (existing.status === "confirmed") return envelope("idx.outlier.subscribe.v1", { subscriber: subscriberPublic(existing), email_status: "already_confirmed" }, { provider: "d1+resend", warnings: ["Alamat ini sudah terkonfirmasi."] });
    const token = makeToken();
    await db.prepare("UPDATE outlier_subscribers SET status='pending', confirm_token=?, name=COALESCE(?,name), source=?, updated_at=? WHERE id=?")
      .bind(token, name, source, now, existing.id).run();
    row = { ...existing, confirm_token: token, name: name || existing.name, status: "pending" };
  } else {
    const confirmToken = makeToken(), unsubToken = makeToken();
    const r = await db.prepare("INSERT INTO outlier_subscribers (email,name,source,status,confirm_token,unsub_token,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(email, name, source, "pending", confirmToken, unsubToken, now, now).run();
    row = { id: r.meta?.last_row_id, email, name, source, status: "pending", confirm_token: confirmToken, unsub_token: unsubToken, created_at: now, updated_at: now };
  }
  const base = appUrl(env, request);
  const confirmUrl = `${base}/api/outlier/confirm?token=${row.confirm_token}`;
  const unsubUrl = `${base}/api/outlier/unsubscribe?token=${row.unsub_token}`;
  const sent = await sendEmail(env, {
    to: email,
    subject: "Konfirmasi langganan Outlier Insight",
    html: confirmationHtml({ name, confirmUrl, unsubUrl }),
    text: `Halo${name ? ` ${name}` : ""},\n\nKonfirmasi langganan Outlier Insight: ${confirmUrl}\n\nTidak mau berlangganan? Abaikan email ini, atau berhenti: ${unsubUrl}`,
    tags: ["confirmation"],
  });
  const mirror = existing ? { ok: false, skipped: true, reason: "existing_subscriber" } : await createAudienceContact(env, { email, name }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
  if (!existing) await notifyAdmin(env, `Subscriber baru Outlier Insight: ${email}${name ? ` (${name})` : ""} via ${source}. Email konfirmasi: ${sent.ok ? "terkirim (Resend)" : sent.reason || sent.error || "gagal"}.`).catch(() => {});
  return envelope("idx.outlier.subscribe.v1", {
    subscriber: subscriberPublic(row),
    email_status: sent.ok ? "sent" : sent.skipped ? "not_configured" : "failed",
    ...(sent.ok ? { resend_id: sent.id } : { error: sent.error || sent.reason || null }),
    ...(mirror.ok ? { resend_audience: "created" } : {}),
  }, {
    provider: "d1+resend",
    warnings: sent.ok ? [] : [sent.skipped ? "RESEND_API_KEY belum diatur: subscriber tersimpan sebagai pending, email konfirmasi BELUM terkirim. Atur secret lalu minta subscribe ulang." : `Email konfirmasi gagal: ${sent.error}. Subscriber tersimpan sebagai pending.`],
  });
}

async function confirm(env, url) {
  const db = requireDb(env);
  const token = url.searchParams.get("token") || "";
  if (!token) throw usage("confirm token required (?token=...)");
  const row = await db.prepare("SELECT * FROM outlier_subscribers WHERE confirm_token = ?").bind(token).first();
  if (!row) throw notFound("confirm token not found");
  if (row.status !== "confirmed") {
    await db.prepare("UPDATE outlier_subscribers SET status='confirmed', confirmed_at=?, updated_at=? WHERE id=?").bind(nowSecs(), nowSecs(), row.id).run();
    await createAudienceContact(env, { email: row.email, name: row.name }).catch(() => {});
    await notifyAdmin(env, `Subscriber terkonfirmasi: ${row.email}.`).catch(() => {});
  }
  return envelope("idx.outlier.confirm.v1", { subscriber: subscriberPublic({ ...row, status: "confirmed" }) }, { provider: "d1+resend" });
}

async function unsubscribe(env, url, body) {
  const db = requireDb(env);
  const token = url.searchParams.get("token") || body?.token || "";
  let row = token ? await db.prepare("SELECT * FROM outlier_subscribers WHERE unsub_token = ?").bind(token).first() : null;
  if (!row && body?.email) { const email = validEmail(body.email); if (email) row = await db.prepare("SELECT * FROM outlier_subscribers WHERE email = ?").bind(email).first(); }
  if (!row) throw notFound("unsubscribe token / email not found");
  await db.prepare("UPDATE outlier_subscribers SET status='unsubscribed', updated_at=? WHERE id=?").bind(nowSecs(), row.id).run();
  await createAudienceContact(env, { email: row.email, name: row.name, unsubscribed: true }).catch(() => {});
  return envelope("idx.outlier.unsubscribe.v1", { subscriber: subscriberPublic({ ...row, status: "unsubscribed" }) }, { provider: "d1+resend" });
}

// ---- webinar ----------------------------------------------------------------

async function registerWebinar(env, body) {
  const db = requireDb(env);
  const email = validEmail(body.email);
  if (!email) throw usage(`invalid email "${body.email}"`);
  const name = String(body.name || "").trim().slice(0, 120);
  if (!name) throw usage("name is required");
  const topic = String(body.topic || "").trim().slice(0, 200) || null;
  const now = nowSecs();
  const r = await db.prepare("INSERT INTO outlier_webinar_registrations (name,email,topic,source,created_at) VALUES (?,?,?,?,?)")
    .bind(name, email, topic, String(body.source || "webinars").slice(0, 60), now).run();
  const sent = await sendEmail(env, {
    to: email,
    subject: "Kamu terdaftar di webinar Outlier Insight",
    text: `Halo ${name},\n\nPendaftaran webinar${topic ? ` "${topic}"` : ""} tercatat untuk ${email}. Jadwal final, tautan ruang, dan materi dikirim lewat email ini dan Telegram Outlier Insight sebelum acara.\n\nSampai bertemu,\nOutlier Insight`,
    tags: ["webinar"],
  });
  await notifyAdmin(env, `Pendaftar webinar baru: ${name} <${email}>${topic ? ` — ${topic}` : ""}.`).catch(() => {});
  return envelope("idx.outlier.webinar.v1", { registration: { id: r.meta?.last_row_id, name, email, topic, created_at: now }, email_status: sent.ok ? "sent" : sent.skipped ? "not_configured" : "failed" }, {
    provider: "d1+resend",
    warnings: sent.ok ? [] : ["Pendaftaran tersimpan di D1. Email balasan belum terkirim (RESEND_API_KEY belum diatur / pengiriman gagal)."],
  });
}

// ---- telegram webhook --------------------------------------------------------

async function telegramWebhook(env, request, body) {
  if (env?.TELEGRAM_WEBHOOK_SECRET && !webhookSecretOk(request, env)) throw forbidden("telegram webhook secret mismatch");
  const msg = body?.message || body?.edited_message;
  if (!msg?.chat?.id) return envelope("idx.outlier.telegram.v1", { handled: false, reason: "not_a_message" }, { provider: "telegram" });
  const chatId = String(msg.chat.id);
  const { command, args } = parseCommand(msg.text);
  let reply = null, db = null;
  try { db = requireDb(env); } catch { db = null; }
  const upsertChat = async (patch) => {
    if (!db) return;
    const now = nowSecs();
    const cur = await db.prepare("SELECT * FROM outlier_telegram_chats WHERE chat_id = ?").bind(chatId).first();
    if (cur) await db.prepare("UPDATE outlier_telegram_chats SET user_id=?, username=?, first_name=?, email=COALESCE(?,email), status=?, updated_at=? WHERE chat_id=?")
      .bind(String(msg.from?.id || cur.user_id || ""), msg.from?.username || cur.username, msg.from?.first_name || cur.first_name, patch.email ?? null, patch.status || cur.status, now, chatId).run();
    else await db.prepare("INSERT INTO outlier_telegram_chats (chat_id,user_id,username,first_name,email,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(chatId, String(msg.from?.id || ""), msg.from?.username || null, msg.from?.first_name || null, patch.email ?? null, patch.status || "active", now, now).run();
  };
  const base = appUrl(env, request);
  if (command === "start") {
    await upsertChat({ status: "active" });
    reply = `Halo${msg.from?.first_name ? ` ${msg.from.first_name}` : ""}, selamat datang di Outlier Insight.\n\nDashboard: ${base}/dashboard\nKetik /subscribe <email> untuk ikut Outlook mingguan via email, atau /help untuk semua perintah.`;
  } else if (command === "subscribe") {
    const email = validEmail(args);
    if (!email) reply = "Format: /subscribe namakamu@email.com";
    else {
      await upsertChat({ status: "active", email });
      // Link the chat to the subscriber; create a pending one if new (confirmation email goes out).
      const sub = await subscribe(env, request, { email, name: msg.from?.first_name, source: "telegram", telegram_chat_id: chatId }).catch((e) => ({ error: e }));
      if (db && !sub?.error) {
        const s = await db.prepare("SELECT id FROM outlier_subscribers WHERE email = ?").bind(email).first();
        if (s) await db.prepare("UPDATE outlier_subscribers SET telegram_chat_id=?, status=CASE WHEN status='unsubscribed' THEN 'pending' ELSE status END, updated_at=? WHERE id=?").bind(chatId, nowSecs(), s.id).run();
      }
      reply = sub?.error ? `Gagal subscribe: ${sub.error.message}` : `Email ${email} terhubung ke chat ini. ${sub.data?.email_status === "sent" ? "Cek inbox untuk konfirmasi." : sub.data?.email_status === "already_confirmed" ? "Sudah terkonfirmasi." : "Tersimpan, menunggu konfirmasi email."}`;
    }
  } else if (command === "stop") {
    await upsertChat({ status: "stopped" });
    if (db) await db.prepare("UPDATE outlier_subscribers SET status='unsubscribed', updated_at=? WHERE telegram_chat_id=?").bind(nowSecs(), chatId).run();
    reply = "Langganan dari chat ini dimatikan. Kamu bisa /start lagi kapan saja.";
  } else if (command === "id") {
    await upsertChat({});
    reply = `Chat ID kamu: ${chatId}`;
  } else if (command === "help" || command === "outlook" || command === "ratings") {
    reply = `Outlier Insight — ${base}/dashboard\n\n/start mulai\n/subscribe <email> ikut email mingguan\n/stop berhenti\n/id chat id kamu\n\nMenu: Dashboard, Trade, Academy, Analysis, Outlook, Ratings, Tools, Webinars, Free Education.`;
  } else if (command === null && msg.text) {
    await upsertChat({});
    reply = "Ketik /help untuk perintah yang tersedia.";
  }
  const sent = reply ? await sendMessage(env, chatId, reply) : { ok: false, skipped: true };
  return envelope("idx.outlier.telegram.v1", { handled: Boolean(reply), command, chat_id: chatId, reply_sent: sent.ok === true, ...(sent.ok ? {} : { reply_error: sent.error || sent.reason || null }) }, { provider: "telegram" });
}

// ---- admin: subscribers, campaigns, health ----------------------------------

async function listSubscribers(env, url) {
  const db = requireDb(env);
  const status = url.searchParams.get("status") || "";
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "100", 10) || 100, 1), 1000);
  const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);
  const rows = status
    ? (await db.prepare("SELECT * FROM outlier_subscribers WHERE status = ? ORDER BY id DESC LIMIT ? OFFSET ?").bind(status, limit, offset).all()).results || []
    : (await db.prepare("SELECT * FROM outlier_subscribers ORDER BY id DESC LIMIT ? OFFSET ?").bind(limit, offset).all()).results || [];
  return envelope("idx.outlier.subscribers.v1", rows.map(subscriberPublic), { provider: "d1" });
}

async function adminStats(env) {
  const db = requireDb(env);
  const one = async (sql, ...bind) => (await db.prepare(sql).bind(...bind).all()).results || [];
  const byStatus = await one("SELECT status, COUNT(*) AS n FROM outlier_subscribers GROUP BY status");
  const campaigns = await one("SELECT status, COUNT(*) AS n, COALESCE(SUM(sent_count),0) AS sent FROM outlier_campaigns GROUP BY status");
  const webinars = await one("SELECT COUNT(*) AS n FROM outlier_webinar_registrations");
  return envelope("idx.outlier.admin.stats.v1", {
    subscribers_by_status: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.n)])),
    campaigns_by_status: Object.fromEntries(campaigns.map((r) => [r.status, { count: Number(r.n), sent: Number(r.sent) }])),
    webinar_registrations: Number(webinars[0]?.n || 0),
    resend_configured: resendConfigured(env),
    telegram_configured: telegramConfigured(env),
  }, { provider: "d1+resend+telegram" });
}

async function createCampaign(env, body) {
  const db = requireDb(env);
  const subject = String(body.subject || "").trim().slice(0, 200);
  if (!subject) throw usage("subject is required");
  const html = String(body.html || "").trim();
  const text = String(body.text || "").trim() || null;
  if (!html && !text) throw usage("campaign body (html or text) is required");
  const now = nowSecs();
  const r = await db.prepare("INSERT INTO outlier_campaigns (subject,body_html,body_text,segment,status,created_at) VALUES (?,?,?,?,?,?)")
    .bind(subject, html || escapeHtml(text).replace(/\n/g, "<br>"), text, String(body.segment || "confirmed").slice(0, 40), "draft", now).run();
  return envelope("idx.outlier.campaign.v1", { id: r.meta?.last_row_id, subject, status: "draft", created_at: now }, { provider: "d1" });
}

async function listCampaigns(env) {
  const db = requireDb(env);
  const rows = (await db.prepare("SELECT id,subject,segment,status,total,sent_count,fail_count,created_at,sent_at FROM outlier_campaigns ORDER BY id DESC LIMIT 100").all()).results || [];
  return envelope("idx.outlier.campaigns.v1", rows, { provider: "d1" });
}

async function sendCampaign(env, request, id) {
  const db = requireDb(env);
  const campaign = await db.prepare("SELECT * FROM outlier_campaigns WHERE id = ?").bind(id).first();
  if (!campaign) throw notFound(`campaign ${id} not found`);
  if (campaign.status === "sent") throw usage(`campaign ${id} already sent`);
  const subs = (await db.prepare("SELECT * FROM outlier_subscribers WHERE status = 'confirmed' ORDER BY id ASC").all()).results || [];
  const base = appUrl(env, request);
  const now = nowSecs();
  await db.prepare("UPDATE outlier_campaigns SET status='sending', total=?, sent_at=? WHERE id=?").bind(subs.length, now, id).run();
  let sent = 0, failed = 0;
  const messages = subs.map((s) => {
    const unsubUrl = `${base}/api/outlier/unsubscribe?token=${s.unsub_token}`;
    return { to: s.email, subject: campaign.subject, html: campaignHtml(campaign.body_html, { unsubUrl }), ...(campaign.body_text ? { text: `${campaign.body_text}\n\nBerhenti berlangganan: ${unsubUrl}` } : {}), tags: [`campaign-${id}`] };
  });
  const results = await sendBatch(env, messages);
  const batch = [];
  subs.forEach((s, i) => {
    const r = results[i] || { ok: false, error: "no_result" };
    if (r.ok) sent++; else failed++;
    batch.push(db.prepare("INSERT INTO outlier_campaign_sends (campaign_id,subscriber_id,email,resend_id,status,error,sent_at) VALUES (?,?,?,?,?,?,?)")
      .bind(id, s.id, s.email, r.id || null, r.ok ? "sent" : r.skipped ? "skipped_not_configured" : "failed", r.ok ? null : String(r.error || r.reason || "send_failed").slice(0, 500), nowSecs()));
  });
  if (batch.length) await db.batch(batch);
  const status = failed === 0 && subs.length ? "sent" : sent === 0 && subs.length ? "failed" : "sent";
  await db.prepare("UPDATE outlier_campaigns SET status=?, sent_count=?, fail_count=?, sent_at=? WHERE id=?").bind(status, sent, failed, nowSecs(), id).run();
  await notifyAdmin(env, `Campaign #${id} "${campaign.subject}" selesai: ${sent} terkirim, ${failed} gagal, dari ${subs.length} subscriber terkonfirmasi${resendConfigured(env) ? "" : " (RESEND_API_KEY belum diatur — semua tercatat skipped_not_configured)"}.`).catch(() => {});
  return envelope("idx.outlier.campaign.send.v1", { id, status, total: subs.length, sent, failed, resend_configured: resendConfigured(env) }, {
    provider: "d1+resend",
    warnings: resendConfigured(env) ? [] : ["RESEND_API_KEY belum diatur: tidak ada email yang benar-benar terkirim; tiap penerima tercatat skipped_not_configured di outlier_campaign_sends."],
  });
}

async function adminHealth(env) {
  const [resend, telegram] = await Promise.all([
    checkResend(env).catch((e) => ({ configured: resendConfigured(env), ok: false, error: String(e?.message || e) })),
    getMe(env).catch((e) => ({ configured: telegramConfigured(env), ok: false, error: String(e?.message || e) })),
  ]);
  return envelope("idx.outlier.health.v1", { resend, telegram, admin_chat_configured: Boolean(env?.TELEGRAM_ADMIN_CHAT_ID), webhook_secret_configured: Boolean(env?.TELEGRAM_WEBHOOK_SECRET) }, { provider: "resend+telegram" });
}

// ---- router ------------------------------------------------------------------

export async function routeOutlier(env, request, url) {
  const p = url.pathname.replace(/^\/api\/outlier/, "");
  const method = request.method;
  const body = method === "POST" ? await request.json().catch(() => ({})) : {};
  switch (`${method} ${p}`) {
    case "GET /config": return envelope("idx.outlier.config.v1", publicConfig(env), { provider: "resend+telegram" });
    case "POST /subscribe": return subscribe(env, request, body);
    case "GET /confirm": return confirm(env, url);
    case "GET /unsubscribe": return unsubscribe(env, url, {});
    case "POST /unsubscribe": return unsubscribe(env, url, body);
    case "POST /webinar/register": return registerWebinar(env, body);
    case "POST /telegram/webhook": return telegramWebhook(env, request, body);
  }
  if (p.startsWith("/admin/")) {
    requireAdmin(request, env, url);
    const campaignSend = p.match(/^\/admin\/campaigns\/(\d+)\/send$/);
    switch (`${method} ${p}`) {
      case "GET /admin/stats": return adminStats(env);
      case "GET /admin/subscribers": return listSubscribers(env, url);
      case "POST /admin/subscribers": return subscribe(env, request, { ...body, source: body.source || "admin" });
      case "GET /admin/campaigns": return listCampaigns(env);
      case "POST /admin/campaigns": return createCampaign(env, body);
      case "GET /admin/health": return adminHealth(env);
      case "POST /admin/resend/test": {
        const to = validEmail(body.to);
        if (!to) throw usage(`invalid email "${body.to}"`);
        const r = await sendEmail(env, { to, subject: "Test Resend — Outlier Insight", text: "Email test dari Outlier Insight. Resend terhubung dan pengiriman berfungsi.", tags: ["test"] });
        return envelope("idx.outlier.resend.test.v1", { to, ...r }, { provider: "resend", warnings: r.ok ? [] : [r.skipped ? "RESEND_API_KEY belum diatur (wrangler secret put RESEND_API_KEY)." : `Resend menolak: ${r.error}`] });
      }
      case "POST /admin/telegram/test": {
        const chatId = String(body.chat_id || env?.TELEGRAM_ADMIN_CHAT_ID || "");
        if (!chatId) throw usage("chat_id required (or set TELEGRAM_ADMIN_CHAT_ID)");
        const r = await sendMessage(env, chatId, "Test Telegram — Outlier Insight terhubung ke bot ini.");
        return envelope("idx.outlier.telegram.test.v1", { chat_id: chatId, ...r }, { provider: "telegram", warnings: r.ok ? [] : [r.skipped ? "TELEGRAM_BOT_TOKEN belum diatur (wrangler secret put TELEGRAM_BOT_TOKEN)." : `Telegram menolak: ${r.error}`] });
      }
      case "POST /admin/telegram/set-webhook": {
        const target = String(body.url || `${appUrl(env, request)}/api/outlier/telegram/webhook`);
        const r = await setWebhook(env, target);
        return envelope("idx.outlier.telegram.webhook.v1", { url: target, ...r }, { provider: "telegram", warnings: r.ok ? [] : [r.skipped ? "TELEGRAM_BOT_TOKEN belum diatur." : `Telegram menolak: ${r.description || r.status}`] });
      }
      case "GET /admin/telegram/webhook-info": {
        const r = await getWebhookInfo(env);
        return envelope("idx.outlier.telegram.webhook.v1", r, { provider: "telegram" });
      }
    }
    if (method === "POST" && campaignSend) return sendCampaign(env, request, Number(campaignSend[1]));
  }
  throw notFound(`no such outlier endpoint ${method} ${p}`);
}

export { escapeHtml };
