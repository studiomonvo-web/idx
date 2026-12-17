// Telegram Bot client for Outlier Insight. No SDK: the Worker calls
// https://api.telegram.org/bot<token>/<method> directly.
//
// Configure (wrangler secret put / .dev.vars):
//   TELEGRAM_BOT_TOKEN        token from @BotFather
//   TELEGRAM_BOT_USERNAME     bot username without @ (for https://t.me/<name> links)
//   TELEGRAM_WEBHOOK_SECRET   secret_token Telegram must echo on the webhook
//   TELEGRAM_ADMIN_CHAT_ID    chat id that gets admin notifications
//
// Webhook: POST /api/outlier/telegram/webhook (set it with
// POST /api/outlier/admin/telegram/set-webhook, admin token required).
// Commands: /start, /subscribe <email>, /stop, /id, /help.

export const TELEGRAM_API_URL = "https://api.telegram.org";

export function telegramConfigured(env) {
  return Boolean(env?.TELEGRAM_BOT_TOKEN);
}

export function botUrl(env) {
  const u = String(env?.TELEGRAM_BOT_USERNAME || "").replace(/^@/, "").trim();
  return u ? `https://t.me/${u}` : null;
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function botFetch(env, method, payload = {}, fetchImpl = fetch) {
  if (!telegramConfigured(env)) return { ok: false, skipped: true, reason: "telegram_not_configured" };
  const res = await fetchImpl(`${TELEGRAM_API_URL}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { ok: res.ok && body?.ok !== false, status: res.status, body, result: body?.result ?? null, description: body?.description || null };
}

export async function getMe(env, fetchImpl = fetch) {
  if (!telegramConfigured(env)) return { configured: false, ok: false, reason: "telegram_not_configured" };
  const r = await botFetch(env, "getMe", {}, fetchImpl);
  const b = r.result || {};
  return { configured: true, ok: r.ok, status: r.status, ...(b.id ? { id: b.id, username: b.username || null, first_name: b.first_name || null } : {}), ...(r.ok ? {} : { error: r.description || `HTTP ${r.status}` }) };
}

export async function setWebhook(env, url, fetchImpl = fetch) {
  const payload = { url, allowed_updates: ["message"] };
  if (env?.TELEGRAM_WEBHOOK_SECRET) payload.secret_token = env.TELEGRAM_WEBHOOK_SECRET;
  return botFetch(env, "setWebhook", payload, fetchImpl);
}

export async function getWebhookInfo(env, fetchImpl = fetch) {
  if (!telegramConfigured(env)) return { configured: false, ok: false, reason: "telegram_not_configured" };
  const r = await botFetch(env, "getWebhookInfo", {}, fetchImpl);
  return { configured: true, ok: r.ok, info: r.result };
}

export async function sendMessage(env, chatId, text, { parseMode = null, fetchImpl = fetch } = {}) {
  if (!chatId) return { ok: false, skipped: true, reason: "no_chat_id" };
  const payload = { chat_id: chatId, text: String(text), disable_web_page_preview: true };
  if (parseMode) payload.parse_mode = parseMode;
  const r = await botFetch(env, "sendMessage", payload, fetchImpl);
  return r.skipped ? r : { ok: r.ok, status: r.status, ...(r.ok ? {} : { error: r.description || `HTTP ${r.status}` }) };
}

/** Admin notification (new subscriber, webinar registration, campaign sent). */
export async function notifyAdmin(env, text, fetchImpl = fetch) {
  const chatId = env?.TELEGRAM_ADMIN_CHAT_ID;
  if (!chatId) return { ok: false, skipped: true, reason: "telegram_admin_not_configured" };
  return sendMessage(env, chatId, text, { fetchImpl });
}

/** "/subscribe a@b.co" and "/start@BotName x" both parse; plain text gives command null. */
export function parseCommand(text) {
  const m = String(text || "").trim().match(/^\/([a-zA-Z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (!m) return { command: null, args: "" };
  return { command: m[1].toLowerCase(), args: (m[2] || "").trim() };
}

/** True when the webhook carries the exact secret Telegram was told to echo. */
export function webhookSecretOk(request, env) {
  const want = env?.TELEGRAM_WEBHOOK_SECRET || "";
  if (!want) return false;
  const got = request.headers.get("x-telegram-bot-api-secret-token") || "";
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
