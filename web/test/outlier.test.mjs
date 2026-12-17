// node --test web/test/*.mjs (no network). Outlier Insight: Resend email
// marketing + Telegram bot against a fake D1 and a stubbed global fetch, and
// the dashboard page's exact menu/card contract from the reference design.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import worker from "../src/worker.js";
import { routeOutlier, validEmail, publicConfig, campaignHtml } from "../src/outlier.js";
import { buildEmail, sendEmail, checkResend } from "../src/resend.js";
import { parseCommand, escapeHtml, sendMessage, webhookSecretOk, botUrl } from "../src/telegram.js";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

// ---- fake D1: pattern-matched execution of the SQL outlier.js issues -------
function fakeDb() {
  const subs = [], campaigns = [], sends = [], webinars = [], chats = [];
  let seq = 1;
  const byId = (arr, id) => arr.find((r) => r.id === Number(id));
  function run(sql, a) {
    if (/INSERT INTO outlier_subscribers/.test(sql)) {
      const row = { id: seq++, email: a[0], name: a[1], source: a[2], status: a[3], confirm_token: a[4], unsub_token: a[5], telegram_chat_id: null, confirmed_at: null, created_at: a[6], updated_at: a[7] };
      subs.push(row); return { meta: { last_row_id: row.id, changes: 1 } };
    }
    if (/UPDATE outlier_subscribers SET status='pending'/.test(sql)) { const r = byId(subs, a[4]); Object.assign(r, { confirm_token: a[0], name: a[1] ?? r.name, source: a[2], status: "pending", updated_at: a[3] }); return { meta: { changes: 1 } }; }
    if (/SET status='confirmed'/.test(sql)) { const r = byId(subs, a[2]); Object.assign(r, { status: "confirmed", confirmed_at: a[0], updated_at: a[1] }); return { meta: { changes: 1 } }; }
    if (/SET status='unsubscribed'.*WHERE telegram_chat_id/.test(sql)) { subs.forEach((r) => { if (r.telegram_chat_id === a[1]) { r.status = "unsubscribed"; r.updated_at = a[0]; } }); return { meta: { changes: 1 } }; }
    if (/SET status='unsubscribed'/.test(sql)) { const r = byId(subs, a[1]); Object.assign(r, { status: "unsubscribed", updated_at: a[0] }); return { meta: { changes: 1 } }; }
    if (/SET telegram_chat_id=\?/.test(sql)) { const r = byId(subs, a[2]); r.telegram_chat_id = a[0]; if (r.status === "unsubscribed") r.status = "pending"; r.updated_at = a[1]; return { meta: { changes: 1 } }; }
    if (/INSERT INTO outlier_webinar_registrations/.test(sql)) { const row = { id: seq++, name: a[0], email: a[1], topic: a[2], source: a[3], created_at: a[4] }; webinars.push(row); return { meta: { last_row_id: row.id, changes: 1 } }; }
    if (/INSERT INTO outlier_telegram_chats/.test(sql)) { chats.push({ chat_id: a[0], user_id: a[1], username: a[2], first_name: a[3], email: a[4], status: a[5], created_at: a[6], updated_at: a[7] }); return { meta: { changes: 1 } }; }
    if (/UPDATE outlier_telegram_chats/.test(sql)) { const r = chats.find((c) => c.chat_id === a[6]); Object.assign(r, { user_id: a[0], username: a[1], first_name: a[2], email: a[3] ?? r.email, status: a[4], updated_at: a[5] }); return { meta: { changes: 1 } }; }
    if (/INSERT INTO outlier_campaigns/.test(sql)) { const row = { id: seq++, subject: a[0], body_html: a[1], body_text: a[2], segment: a[3], status: a[4], total: 0, sent_count: 0, fail_count: 0, created_at: a[5], sent_at: null }; campaigns.push(row); return { meta: { last_row_id: row.id, changes: 1 } }; }
    if (/UPDATE outlier_campaigns SET status='sending'/.test(sql)) { const r = byId(campaigns, a[2]); Object.assign(r, { status: "sending", total: a[0], sent_at: a[1] }); return { meta: { changes: 1 } }; }
    if (/UPDATE outlier_campaigns SET status=\?/.test(sql)) { const r = byId(campaigns, a[4]); Object.assign(r, { status: a[0], sent_count: a[1], fail_count: a[2], sent_at: a[3] }); return { meta: { changes: 1 } }; }
    if (/INSERT INTO outlier_campaign_sends/.test(sql)) { sends.push({ id: seq++, campaign_id: a[0], subscriber_id: a[1], email: a[2], resend_id: a[3], status: a[4], error: a[5], sent_at: a[6] }); return { meta: { changes: 1 } }; }
    throw new Error(`fakeDb: unhandled SQL: ${sql}`);
  }
  function all(sql, a) {
    if (/SELECT status, COUNT\(\*\) AS n FROM outlier_subscribers/.test(sql)) return groupCount(subs, (r) => r.status);
    if (/FROM outlier_campaigns GROUP BY/.test(sql)) return groupCount(campaigns, (r) => r.status).map((r) => ({ ...r, sent: campaigns.filter((c) => c.status === r.status).reduce((s, c) => s + c.sent_count, 0) }));
    if (/SELECT COUNT\(\*\) AS n FROM outlier_webinar_registrations/.test(sql)) return [{ n: webinars.length }];
    if (/WHERE status = 'confirmed' ORDER BY id ASC/.test(sql)) return subs.filter((r) => r.status === "confirmed").sort((x, y) => x.id - y.id);
    if (/WHERE status = \? ORDER BY id DESC/.test(sql)) return subs.filter((r) => r.status === a[0]).slice().sort((x, y) => y.id - x.id).slice(a[2], a[2] + a[1]);
    if (/FROM outlier_subscribers ORDER BY id DESC/.test(sql)) return subs.slice().sort((x, y) => y.id - x.id).slice(a[1], a[1] + a[0]);
    if (/FROM outlier_campaigns ORDER BY id DESC/.test(sql)) return campaigns.slice().sort((x, y) => y.id - x.id).slice(0, 100).map(({ body_html, body_text, ...r }) => r);
    throw new Error(`fakeDb all: ${sql}`);
  }
  function groupCount(rows, key) {
    const m = new Map();
    for (const r of rows) { const k = key(r); m.set(k, (m.get(k) || 0) + 1); }
    return [...m.entries()].map(([k, n]) => ({ status: k, n }));
  }
  function first(sql, a) {
    if (/FROM outlier_subscribers WHERE email = \?/.test(sql)) return subs.find((r) => r.email === a[0]) || null;
    if (/FROM outlier_subscribers WHERE confirm_token = \?/.test(sql)) return subs.find((r) => r.confirm_token === a[0]) || null;
    if (/FROM outlier_subscribers WHERE unsub_token = \?/.test(sql)) return subs.find((r) => r.unsub_token === a[0]) || null;
    if (/SELECT id FROM outlier_subscribers WHERE email/.test(sql)) { const r = subs.find((x) => x.email === a[0]); return r ? { id: r.id } : null; }
    if (/FROM outlier_telegram_chats WHERE chat_id/.test(sql)) return chats.find((c) => c.chat_id === a[0]) || null;
    if (/FROM outlier_campaigns WHERE id/.test(sql)) return byId(campaigns, a[0]) || null;
    throw new Error(`fakeDb first: ${sql}`);
  }
  const stmt = (sql, a = []) => ({
    bind: (...args) => stmt(sql, args),
    run: async () => run(sql, a),
    all: async () => ({ results: all(sql, a) }),
    first: async () => first(sql, a),
    _sql: sql, _args: a,
  });
  return { prepare: (sql) => stmt(sql), batch: async (stmts) => { for (const s of stmts) run(s._sql, s._args); }, _tables: { subs, campaigns, sends, webinars, chats } };
}

let telegramSent = [], resendSent = [];
function stubFetch() {
  let n = 0;
  globalThis.__realFetch = fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : {};
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
    if (u.startsWith("https://api.resend.com/emails")) { resendSent.push(body); return json({ id: `email_${++n}` }); }
    if (u.startsWith("https://api.resend.com/domains")) {
      assert.equal(init.headers.authorization, "Bearer re_test");
      return json({ data: [{ name: "example.id", status: "verified" }] });
    }
    if (u.startsWith("https://api.resend.com/audiences/")) return json({ id: "contact_1" });
    if (u.includes("/sendMessage")) { telegramSent.push(body); return json({ ok: true, result: { message_id: 1 } }); }
    if (u.includes("/getMe")) return json({ ok: true, result: { id: 99, username: "outlier_bot", first_name: "Outlier" } });
    if (u.includes("/setWebhook")) return json({ ok: true, result: true });
    if (u.includes("/getWebhookInfo")) return json({ ok: true, result: { url: "https://x/webhook" } });
    throw new Error(`unexpected fetch ${u}`);
  };
}
function restoreFetch() { globalThis.fetch = globalThis.__realFetch; }

function makeEnv(over = {}) {
  const db = fakeDb();
  return {
    env: {
      DB: db, ADMIN_TOKEN: "admintest", PUBLIC_HOST: "ihsg.midoriresearch.com",
      RESEND_API_KEY: "re_test", RESEND_FROM: "Outlier Insight <hello@example.id>",
      TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_BOT_USERNAME: "outlier_bot",
      TELEGRAM_WEBHOOK_SECRET: "whsec", TELEGRAM_ADMIN_CHAT_ID: "4242", ...over,
    },
    db,
  };
}
const req = (path, { method = "GET", body, token } = {}) => {
  const headers = {};
  if (token) headers["x-admin-token"] = token;
  return new Request(`https://ihsg.midoriresearch.com/api/outlier${path}`, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
};
const call = (env, path, opts) => routeOutlier(env, req(path, opts), new URL(`https://ihsg.midoriresearch.com/api/outlier${path}`));

// ---- pure helpers -------------------------------------------------------------
test("email + telegram + resend payload helpers", () => {
  assert.equal(validEmail("  Ani@Example.COM "), "ani@example.com");
  assert.equal(validEmail("bukan-email"), null);
  assert.equal(validEmail("a@b.c"), null);
  const p = buildEmail({ from: "f", to: "a@b.co", subject: " Halo ", text: "isi", tags: ["x"] });
  assert.deepEqual(p.to, ["a@b.co"]); assert.equal(p.subject, "Halo"); assert.deepEqual(p.tags, [{ name: "x", value: "outlier-insight" }]);
  assert.throws(() => buildEmail({ from: "f", to: "a@b.co", subject: "s" }), /html or text/);
  assert.deepEqual(parseCommand("/subscribe a@b.co"), { command: "subscribe", args: "a@b.co" });
  assert.deepEqual(parseCommand("/start@Outlier_bot halo"), { command: "start", args: "halo" });
  assert.deepEqual(parseCommand("halo biasa"), { command: null, args: "" });
  assert.equal(escapeHtml("<a>&"), "&lt;a&gt;&amp;");
  assert.equal(botUrl({ TELEGRAM_BOT_USERNAME: "@outlier_bot" }), "https://t.me/outlier_bot");
  const r = new Request("https://x/", { headers: { "x-telegram-bot-api-secret-token": "whsec" } });
  assert.equal(webhookSecretOk(r, { TELEGRAM_WEBHOOK_SECRET: "whsec" }), true);
  assert.equal(webhookSecretOk(r, { TELEGRAM_WEBHOOK_SECRET: "lain" }), false);
  const wrapped = campaignHtml("<p>halo</p>", { unsubUrl: "https://x/unsub?token=t1" });
  assert.match(wrapped, />IDX</); assert.match(wrapped, /token=t1/);
});

test("sendEmail: skipped without key (never faked), real payload with key", async () => {
  assert.deepEqual(await sendEmail({}, { to: "a@b.co", subject: "s", text: "t" }), { ok: false, skipped: true, reason: "resend_not_configured" });
  stubFetch(); resendSent = [];
  try {
    const r = await sendEmail({ RESEND_API_KEY: "re_test", RESEND_FROM: "Outlier Insight <hello@example.id>" }, { to: "a@b.co", subject: "s", text: "t" });
    assert.equal(r.ok, true); assert.equal(r.id, "email_1");
    assert.deepEqual(resendSent[0].to, ["a@b.co"]); assert.match(resendSent[0].from, /hello@example\.id/);
    const h = await checkResend({ RESEND_API_KEY: "re_test" });
    assert.equal(h.ok, true); assert.deepEqual(h.domains, [{ name: "example.id", status: "verified" }]);
    const tg = await sendMessage({ TELEGRAM_BOT_TOKEN: "123:test" }, "42", "halo");
    assert.equal(tg.ok, true);
  } finally { restoreFetch(); }
});

test("publicConfig never leaks secrets", () => {
  const { env } = makeEnv();
  const c = publicConfig(env);
  const s = JSON.stringify(c);
  for (const secret of ["re_test", "123:test", "whsec", "admintest"]) assert.ok(!s.includes(secret), secret);
  assert.equal(c.resend.configured, true); assert.equal(c.telegram.configured, true);
  assert.equal(c.telegram.botUrl, "https://t.me/outlier_bot");
});

// ---- subscribe / confirm / campaign / unsubscribe -------------------------------
test("subscribe saves pending, confirmation email goes via Resend, confirm + campaign + unsubscribe", async () => {
  const { env, db } = makeEnv();
  stubFetch(); resendSent = []; telegramSent = [];
  try {
    const s1 = await call(env, "/subscribe", { method: "POST", body: { email: "ani@example.com", name: "Ani", source: "dashboard" } });
    assert.equal(s1.data.email_status, "sent");
    assert.equal(s1.data.subscriber.status, "pending");
    assert.equal(resendSent.length, 1);
    assert.match(resendSent[0].html, /\/api\/outlier\/confirm\?token=/);
    assert.ok(telegramSent.some((m) => /Subscriber baru/.test(m.text)), "admin notified on Telegram");

    // second subscriber stays pending (never confirmed) -> must not receive campaigns
    await call(env, "/subscribe", { method: "POST", body: { email: "budi@example.com" } });
    const ani = db._tables.subs.find((r) => r.email === "ani@example.com");
    const conf = await call(env, `/confirm?token=${ani.confirm_token}`);
    assert.equal(conf.data.subscriber.status, "confirmed");

    const admin = { method: "POST", token: "admintest" };
    await assert.rejects(() => call(env, "/admin/campaigns", { method: "POST", body: { subject: "x", text: "y" } }), /admin token/);
    const camp = await call(env, "/admin/campaigns", { ...admin, body: { subject: "Outlook Mingguan", text: "IHSG minggu ini…" } });
    const before = resendSent.length;
    const sent = await call(env, `/admin/campaigns/${camp.data.id}/send`, admin);
    assert.deepEqual({ total: sent.data.total, sent: sent.data.sent, failed: sent.data.failed }, { total: 1, sent: 1, failed: 0 });
    assert.equal(resendSent.length, before + 1);
    assert.deepEqual(resendSent.at(-1).to, ["ani@example.com"]);
    assert.match(resendSent.at(-1).html, new RegExp(`unsubscribe\\?token=${ani.unsub_token}`));
    assert.equal(db._tables.sends.length, 1);
    assert.equal(db._tables.sends[0].status, "sent");
    assert.ok(db._tables.sends[0].resend_id);

    const unsub = await call(env, `/unsubscribe?token=${ani.unsub_token}`);
    assert.equal(unsub.data.subscriber.status, "unsubscribed");
    const stats = await call(env, "/admin/stats", { token: "admintest" });
    assert.equal(stats.data.subscribers_by_status.unsubscribed, 1);
    assert.equal(stats.data.subscribers_by_status.pending, 1);
  } finally { restoreFetch(); }
});

test("subscribe without RESEND_API_KEY: stored pending, honestly not_configured", async () => {
  const { env, db } = makeEnv({ RESEND_API_KEY: "" });
  const r = await call(env, "/subscribe", { method: "POST", body: { email: "cici@example.com" } });
  assert.equal(r.data.email_status, "not_configured");
  assert.match(r.warnings[0], /RESEND_API_KEY belum diatur/);
  assert.equal(db._tables.subs[0].status, "pending");
  await assert.rejects(() => call(env, "/subscribe", { method: "POST", body: { email: "rusak" } }), /invalid email/);
});

test("webinar registration stores + notifies admin", async () => {
  const { env, db } = makeEnv();
  stubFetch(); telegramSent = [];
  try {
    const r = await call(env, "/webinar/register", { method: "POST", body: { name: "Ani", email: "ani@example.com", topic: "Valuasi Saham" } });
    assert.equal(r.data.email_status, "sent");
    assert.equal(db._tables.webinars.length, 1);
    assert.ok(telegramSent.some((m) => /webinar baru/.test(m.text)));
  } finally { restoreFetch(); }
});

// ---- telegram webhook -------------------------------------------------------------
test("telegram webhook: /start, /subscribe links chat, /stop unsubscribes", async () => {
  const { env, db } = makeEnv();
  stubFetch(); telegramSent = []; resendSent = [];
  try {
    const hook = (text, chat = "777") => ({
      method: "POST",
      // routeOutlier reads the secret from the request; inject via a wrapper below
      body: { message: { chat: { id: Number(chat) }, from: { id: 7, first_name: "Ani" }, text } },
    });
    const send = async (text) => {
      const request = new Request("https://ihsg.midoriresearch.com/api/outlier/telegram/webhook", {
        method: "POST", headers: { "x-telegram-bot-api-secret-token": "whsec", "content-type": "application/json" },
        body: JSON.stringify(hook(text).body),
      });
      return routeOutlier(env, request, new URL(request.url));
    };
    await send("/start");
    assert.match(telegramSent.at(-1).text, /selamat datang/i);
    await send("/subscribe ani@example.com");
    assert.match(telegramSent.at(-1).text, /ani@example\.com/);
    const sub = db._tables.subs.find((r) => r.email === "ani@example.com");
    assert.ok(sub, "subscriber created from telegram");
    assert.equal(sub.telegram_chat_id, "777");
    assert.equal(sub.source, "telegram");
    await send("/stop");
    assert.equal(db._tables.subs.find((r) => r.email === "ani@example.com").status, "unsubscribed");
    // wrong secret refused
    const bad = new Request("https://ihsg.midoriresearch.com/api/outlier/telegram/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": "salah" }, body: JSON.stringify(hook("/start").body),
    });
    await assert.rejects(() => routeOutlier(env, bad, new URL(bad.url)), /secret mismatch/);
  } finally { restoreFetch(); }
});

// ---- worker wiring ------------------------------------------------------------------
test("worker: POST /api/outlier/* routes, other POST stays 405, admin health hits both APIs", async () => {
  const { env } = makeEnv({ ASSETS: { fetch: async () => new Response("no", { status: 404 }) } });
  stubFetch(); resendSent = []; telegramSent = [];
  try {
    const post = (path, body, extra = {}) => worker.fetch(new Request(`https://ihsg.midoriresearch.com${path}`, {
      method: "POST", headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(body),
    }), env, {});
    let r = await post("/api/outlier/subscribe", { email: "dodi@example.com", name: "Dodi" });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).data.subscriber.email, "dodi@example.com");
    r = await post("/api/quote", {});
    assert.equal(r.status, 405);
    r = await worker.fetch(new Request("https://ihsg.midoriresearch.com/api/outlier/admin/health", { headers: { "x-admin-token": "admintest" } }), env, {});
    const health = (await r.json()).data;
    assert.equal(health.resend.ok, true);
    assert.equal(health.telegram.ok, true);
    assert.equal(health.telegram.username, "outlier_bot");
    r = await post("/api/outlier/admin/resend/test", { to: "ani@example.com" }, { "x-admin-token": "admintest" });
    assert.equal((await r.json()).data.ok, true);
  } finally { restoreFetch(); }
});

// ---- dashboard exact contract ---------------------------------------------------------
test("dashboard: sidebar menu and home cards match the reference exactly", () => {
  const html = readFileSync(join(pub, "dashboard.html"), "utf8");
  const menu = [...html.matchAll(/<a href="#\/[a-z-]+" data-route="([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(menu, ["dashboard", "trade", "academy", "analysis", "outlook", "ratings", "tools", "webinars", "free-education"]);
  const labels = [...html.matchAll(/data-route="[a-z-]+"[^>]*>(?:<span class="num">\d+<\/span>)?<svg[\s\S]*?<\/svg>([^<]+)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Dashboard", "Trade", "Academy", "Analysis", "Outlook", "Ratings", "Tools", "Webinars", "Free Education"]);
  const cardTitles = [...html.matchAll(/<article class="card">[\s\S]*?<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(cardTitles, ["Academy", "Analysis", "Outlook", "Ratings", "Trade", "Tools"]);
  for (const btn of ["Jelajahi Academy", "Buka Katalog Analysis", "Lihat Outlook Terbaru", "Lihat Ratings", "Jelajahi Trade", "Buka Tools"]) {
    assert.ok(html.includes(btn), btn);
  }
  for (const desc of ["Pelajari dasar-dasar ekonomi", "Bedah mendalam saham pilihan", "Update makroekonomi mingguan", "Rating saham pilihan", "Akses komunitas", "Indikator dan alat bantu analisis untuk timing pasar"]) {
    assert.ok(html.includes(desc), desc);
  }
  assert.match(html, /NAVIGASI/);
  assert.ok(!html.includes("Outlier"), "rebranded: no Outlier brand left in the dashboard");
  assert.ok(!html.includes('class="card theme-'), "all-black cards: no per-card colour themes");
  for (const view of ["trade", "academy", "analysis", "outlook", "ratings", "tools", "webinars", "free-education"]) {
    assert.ok(html.includes(`data-view="${view}"`), `view ${view}`);
  }
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>\s*\S/.test(html), "no inline script");
  assert.ok(!/\son[a-z]+\s*=/i.test(html), "no inline handlers");
});
