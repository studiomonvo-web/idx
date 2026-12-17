# Outlier Insight dashboard, Resend & Telegram

The dashboard at `/dashboard` (sidebar: Dashboard, Trade, Academy, Analysis,
Outlook, Ratings, Tools, Webinars, Free Education) sits on this Worker. Market
data comes from the existing `/api/*` envelopes; email marketing runs on
Resend, chat on a Telegram bot, and every subscriber/campaign/send is stored
in D1 (`migrations/0005_outlier_marketing.sql`). The Rust CLI is untouched.

## 1. Database

```sh
cd web
npx wrangler d1 migrations apply idx --remote   # creates outlier_* tables
```

## 2. Resend (email marketing)

1. Create an API key at resend.com → API Keys.
2. Verify your sending domain (resend.com → Domains → add DNS records) — until
   then `RESEND_FROM` can only be `onboarding@resend.dev`, which delivers only
   to the Resend account owner.
3. Set the secret (production) / `.dev.vars` (local, see `.dev.vars.example`):

```sh
npx wrangler secret put RESEND_API_KEY
```

4. Sender identity is a plain var in `wrangler.toml` (`RESEND_FROM`), plus
   optional `RESEND_REPLY_TO`, `RESEND_AUDIENCE_ID` (confirmed subscribers are
   mirrored as audience contacts when set).

Flow: dashboard subscribe → D1 `pending` + confirmation email →
`GET /api/outlier/confirm?token=…` → `confirmed`. Every campaign email carries
a per-subscriber unsubscribe link (`/api/outlier/unsubscribe?token=…`).

## 3. Telegram bot

1. Talk to [@BotFather](https://t.me/BotFather) → `/newbot`, copy the token
   and username.
2. `npx wrangler secret put TELEGRAM_BOT_TOKEN` and
   `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` (any long random string).
3. Set `TELEGRAM_BOT_USERNAME` in `wrangler.toml` so the dashboard links to
   `https://t.me/<username>`; set `TELEGRAM_ADMIN_CHAT_ID` (message the bot
   `/id`, or read `chat.id` from `/api/outlier/admin/...` notifications) to
   receive subscriber/webinar/campaign notifications.
4. Deploy, then register the webhook (admin token required):

```sh
curl -X POST https://ihsg.midoriresearch.com/api/outlier/admin/telegram/set-webhook \
  -H "x-admin-token: $ADMIN_TOKEN" -H 'content-type: application/json' -d '{}'
```

Commands: `/start`, `/subscribe <email>`, `/stop`, `/id`, `/help`.

## 4. Admin: health check + campaigns

All under `/api/outlier/admin/*` with header `x-admin-token: $ADMIN_TOKEN`:

| Endpoint | Fungsi |
|---|---|
| `GET /admin/health` | Cek Resend (`GET /domains`) + Telegram (`getMe`) sungguhan |
| `POST /admin/resend/test` `{to}` | Kirim email test via Resend |
| `POST /admin/telegram/test` `{chat_id?}` | Kirim pesan test via bot |
| `GET /admin/stats` | Jumlah subscriber per status, campaign, webinar |
| `GET /admin/subscribers?status=confirmed&limit=100` | Daftar subscriber |
| `POST /admin/campaigns` `{subject, html\|text}` | Buat campaign draft |
| `POST /admin/campaigns/:id/send` | Kirim ke semua subscriber **confirmed**, tercatat per penerima di `outlier_campaign_sends` |
| `POST /admin/telegram/set-webhook` | Pasang webhook bot di atas |

The dashboard's collapsible **“Email Marketing — Panel Admin”** (bottom of the
Dashboard view) drives the same endpoints from the browser.

Unconfigured behaviour is explicit, never simulated: without
`RESEND_API_KEY`, subscribes still save as `pending` but the API returns
`email_status: "not_configured"` with a warning, and campaign sends are logged
as `skipped_not_configured`.

## 5. Local dev

```sh
cp .dev.vars.example .dev.vars   # fill in keys (or leave blank to test the not-configured path)
npx wrangler d1 migrations apply idx --local
npx wrangler dev                 # builds docs, then open /dashboard
```

Note: `wrangler dev` answers only for `Host: ihsg.midoriresearch.com`
(domain-only worker); `curl -H "Host: ihsg.midoriresearch.com"`.
