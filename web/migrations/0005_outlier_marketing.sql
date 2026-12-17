-- Outlier Insight: email marketing (Resend) + Telegram bot subscribers.
-- Subscribers are the source of truth; Resend delivery is logged per send in
-- campaign_sends, and confirming/unsubscribing always updates D1 first.

CREATE TABLE IF NOT EXISTS outlier_subscribers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT,
  source        TEXT NOT NULL DEFAULT 'dashboard',
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | confirmed | unsubscribed
  confirm_token TEXT NOT NULL,
  unsub_token   TEXT NOT NULL,
  telegram_chat_id TEXT,
  confirmed_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS outlier_subscribers_status ON outlier_subscribers(status);
CREATE INDEX IF NOT EXISTS outlier_subscribers_confirm ON outlier_subscribers(confirm_token);

CREATE TABLE IF NOT EXISTS outlier_campaigns (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  subject    TEXT NOT NULL,
  body_html  TEXT NOT NULL,
  body_text  TEXT,
  segment    TEXT NOT NULL DEFAULT 'confirmed',
  status     TEXT NOT NULL DEFAULT 'draft',        -- draft | sending | sent | failed
  total      INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at    INTEGER
);

CREATE TABLE IF NOT EXISTS outlier_campaign_sends (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id    INTEGER NOT NULL REFERENCES outlier_campaigns(id),
  subscriber_id  INTEGER NOT NULL REFERENCES outlier_subscribers(id),
  email          TEXT NOT NULL,
  resend_id      TEXT,
  status         TEXT NOT NULL,                    -- sent | failed | skipped_not_configured
  error          TEXT,
  sent_at        INTEGER NOT NULL,
  UNIQUE (campaign_id, subscriber_id)
);
CREATE INDEX IF NOT EXISTS outlier_sends_campaign ON outlier_campaign_sends(campaign_id);

CREATE TABLE IF NOT EXISTS outlier_webinar_registrations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  topic      TEXT,
  source     TEXT NOT NULL DEFAULT 'dashboard',
  created_at INTEGER NOT NULL
);

-- One row per Telegram chat that ever talked to the bot.
CREATE TABLE IF NOT EXISTS outlier_telegram_chats (
  chat_id    TEXT PRIMARY KEY,
  user_id    TEXT,
  username   TEXT,
  first_name TEXT,
  email      TEXT,
  status     TEXT NOT NULL DEFAULT 'active',       -- active | stopped
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
