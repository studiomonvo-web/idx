// Resend client for Outlier Insight email marketing. No SDK: the Worker
// calls https://api.resend.com directly so the key stays a Worker secret
// (RESEND_API_KEY) and nothing is bundled into the browser.
//
// Configure (wrangler secret put / .dev.vars):
//   RESEND_API_KEY   re_... key from resend.com/api-keys
//   RESEND_FROM      verified sender, e.g. "Outlier Insight <hello@outlierinsight.id>"
//                    (defaults to onboarding@resend.dev, Resend's sandbox sender)
//   RESEND_AUDIENCE_ID  optional Resend audience id; confirmed subscribers are
//                    also created as contacts there when it is set.
//   RESEND_REPLY_TO  optional reply-to address
//
// Unconfigured is never faked: senders return { ok:false, skipped:true,
// reason:"resend_not_configured" } and callers record that in the send log.

export const RESEND_API_URL = "https://api.resend.com";

export function resendConfigured(env) {
  return Boolean(env?.RESEND_API_KEY);
}

export function fromAddress(env) {
  return env?.RESEND_FROM || "Outlier Insight <onboarding@resend.dev>";
}

export async function resendFetch(env, path, init = {}, fetchImpl = fetch) {
  const res = await fetchImpl(`${RESEND_API_URL}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json", ...(init.headers || {}) },
  });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, ok: res.ok, body };
}

/** Pure payload builder (tested without network). `to` may be one address or a list. */
export function buildEmail({ from, to, subject, html, text, replyTo, tags }) {
  const recipients = (Array.isArray(to) ? to : [to]).map((v) => String(v || "").trim()).filter(Boolean);
  if (!recipients.length) throw new Error("resend: at least one recipient is required");
  if (!subject?.trim()) throw new Error("resend: subject is required");
  if (!html && !text) throw new Error("resend: html or text body is required");
  const payload = { from, to: recipients, subject: String(subject).trim() };
  if (html) payload.html = html;
  if (text) payload.text = text;
  if (replyTo) payload.reply_to = replyTo;
  if (tags?.length) payload.tags = tags.map((name) => ({ name: String(name), value: "outlier-insight" }));
  return payload;
}

export async function sendEmail(env, message, fetchImpl = fetch) {
  if (!resendConfigured(env)) return { ok: false, skipped: true, reason: "resend_not_configured" };
  const payload = buildEmail({ from: fromAddress(env), replyTo: env.RESEND_REPLY_TO || undefined, ...message });
  const r = await resendFetch(env, "/emails", { method: "POST", body: JSON.stringify(payload) }, fetchImpl);
  if (!r.ok) return { ok: false, status: r.status, error: r.body?.message || r.body?.name || `HTTP ${r.status}`, body: r.body };
  return { ok: true, id: r.body?.id || null, status: r.status };
}

/** Send many messages, 10 in flight at a time so one bad address never blocks the rest. */
export async function sendBatch(env, messages, fetchImpl = fetch) {
  const results = [];
  for (let i = 0; i < messages.length; i += 10) {
    const slice = messages.slice(i, i + 10);
    results.push(...(await Promise.all(slice.map((m) => sendEmail(env, m, fetchImpl).catch((e) => ({ ok: false, error: String(e?.message || e) }))))));
  }
  return results;
}

/** Key + sender-domain health check against Resend itself (GET /domains). */
export async function checkResend(env, fetchImpl = fetch) {
  if (!resendConfigured(env)) return { configured: false, ok: false, reason: "resend_not_configured" };
  try {
    const r = await resendFetch(env, "/domains", {}, fetchImpl);
    const domains = Array.isArray(r.body?.data) ? r.body.data.map((d) => ({ name: d.name, status: d.status })) : [];
    return { configured: true, ok: r.ok, status: r.status, domains, ...(r.ok ? {} : { error: r.body?.message || `HTTP ${r.status}` }) };
  } catch (e) {
    return { configured: true, ok: false, error: String(e?.message || e) };
  }
}

/** Best-effort mirror into a Resend Audience. Skipped (not faked) without an audience id. */
export async function createAudienceContact(env, { email, name, unsubscribed = false }, fetchImpl = fetch) {
  if (!resendConfigured(env) || !env.RESEND_AUDIENCE_ID) return { ok: false, skipped: true, reason: env.RESEND_AUDIENCE_ID ? "resend_not_configured" : "resend_audience_not_configured" };
  const r = await resendFetch(env, `/audiences/${encodeURIComponent(env.RESEND_AUDIENCE_ID)}/contacts`, {
    method: "POST",
    body: JSON.stringify({ email, first_name: name || undefined, unsubscribed }),
  }, fetchImpl);
  return r.ok ? { ok: true, id: r.body?.id || null } : { ok: false, status: r.status, error: r.body?.message || `HTTP ${r.status}` };
}
