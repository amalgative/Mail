-- 0023 — Tasks (VTODO / Reminders) and persistent Google offline write-back queue.
CREATE TABLE IF NOT EXISTS tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  calendar_id   INTEGER REFERENCES calendars(id) ON DELETE SET NULL,
  uid           TEXT NOT NULL,
  remote_href   TEXT,
  etag          TEXT,
  summary       TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'NEEDS-ACTION',
  priority      INTEGER NOT NULL DEFAULT 0,
  due_utc       INTEGER,
  completed_utc INTEGER,
  is_all_day    INTEGER NOT NULL DEFAULT 0,
  rrule         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(uid)
);

CREATE INDEX IF NOT EXISTS idx_tasks_status_due
  ON tasks (status, due_utc ASC, priority ASC, id DESC);

CREATE TABLE IF NOT EXISTS sync_write_queue (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  provider      TEXT NOT NULL,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  op            TEXT NOT NULL,
  target_id     INTEGER,
  remote_id     TEXT,
  payload_json  TEXT NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  next_retry_at INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_write_queue_due
  ON sync_write_queue (next_retry_at ASC, id ASC);
