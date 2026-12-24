-- 0022 — Client-side Automatic Replies (Out of Office) config & RFC 3834 deduplication log.
CREATE TABLE IF NOT EXISTS client_auto_replies (
  account_id    INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled       INTEGER NOT NULL DEFAULT 0,
  enabled_at    INTEGER NOT NULL DEFAULT 0,
  start_utc     INTEGER,
  end_utc       INTEGER,
  subject       TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL DEFAULT '',
  cooldown_days INTEGER NOT NULL DEFAULT 7,
  contacts_only INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS client_auto_reply_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id        INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sender_addr       TEXT NOT NULL,
  source_message_id INTEGER,
  replied_at        INTEGER NOT NULL,
  UNIQUE(account_id, sender_addr)
);

CREATE INDEX IF NOT EXISTS idx_client_auto_reply_log_acct
  ON client_auto_reply_log (account_id, replied_at DESC);
