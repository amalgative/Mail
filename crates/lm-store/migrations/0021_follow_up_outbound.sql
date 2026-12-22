CREATE TABLE IF NOT EXISTS pending_outbound_follow_ups (
    message_id_hdr TEXT PRIMARY KEY,
    account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    subject        TEXT NOT NULL,
    recipient      TEXT NOT NULL,
    remind_at      INTEGER NOT NULL,
    note           TEXT,
    created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_follow_ups_at
    ON pending_outbound_follow_ups(remind_at);
