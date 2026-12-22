-- 0019 — Generic non-secret app_kv store (OAuth public IDs, Amalgative Server/Cloud config),
-- cached Amalgative @mentions feed, and filed Project Hub thread references.
-- Purely additive: secrets (tokens, client secrets, E2EE passphrases) live ONLY in lm-secrets.

CREATE TABLE IF NOT EXISTS app_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS amalgative_mentions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT,
  resource_kind TEXT,
  resource_id   TEXT,
  actor         TEXT NOT NULL,
  excerpt       TEXT NOT NULL,
  open_uri      TEXT,
  web_open_url  TEXT,
  created_at    INTEGER NOT NULL,
  read_at       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_amalgative_mentions_created
  ON amalgative_mentions (created_at DESC);

CREATE TABLE IF NOT EXISTS amalgative_filed_threads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id   INTEGER,
  thread_id    INTEGER,
  project_id   TEXT NOT NULL,
  project_name TEXT NOT NULL,
  resource_id  TEXT NOT NULL,
  mode         TEXT NOT NULL,
  filed_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_amalgative_filed_msg
  ON amalgative_filed_threads (message_id);

CREATE INDEX IF NOT EXISTS idx_amalgative_filed_thread
  ON amalgative_filed_threads (thread_id);
