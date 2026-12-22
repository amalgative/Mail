CREATE TABLE IF NOT EXISTS message_follow_ups (
    message_id   INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    thread_id    INTEGER,
    remind_at    INTEGER NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending', -- 'pending'|'resolved'|'dismissed'
    note         TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_follow_ups_status_at
    ON message_follow_ups(status, remind_at);
