-- 0018 — Two-way CalDAV/CardDAV background sync sources.
-- Purely additive: never stores plaintext credentials (passwords live in keyring via secret_handle).

CREATE TABLE dav_sources (
  id             INTEGER PRIMARY KEY,
  kind           TEXT NOT NULL,            -- 'caldav' | 'carddav'
  name           TEXT NOT NULL,
  url            TEXT NOT NULL UNIQUE,
  username       TEXT NOT NULL DEFAULT '',
  secret_handle  TEXT,
  interval_secs  INTEGER NOT NULL DEFAULT 900,
  enabled        INTEGER NOT NULL DEFAULT 1,
  last_sync_at   INTEGER,
  last_status    TEXT,
  last_error     TEXT,
  created_at     INTEGER NOT NULL
);

ALTER TABLE calendars ADD COLUMN source_id INTEGER;
ALTER TABLE address_books ADD COLUMN source_id INTEGER;
