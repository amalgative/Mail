CREATE TABLE IF NOT EXISTS message_snoozes (
    message_id  INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    until_utc   INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_message_snoozes_until
    ON message_snoozes(until_utc);
