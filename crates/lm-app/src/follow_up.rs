//! Follow-up reminders ("Remind me if no reply").
//!
//! Stores per-message reminders in `message_follow_ups` and automatically
//! resolves pending reminders once a newer non-sent/non-draft reply arrives
//! on the same thread.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct FollowUpItemDto {
    pub message_id: i64,
    pub thread_id: Option<i64>,
    pub subject: String,
    pub sender_display: String,
    pub to_addrs: Option<String>,
    pub remind_at: i64,
    pub status: String,
    pub note: Option<String>,
    pub is_due: bool,
    pub created_at: i64,
}

pub fn set_follow_up(
    conn: &Connection,
    message_id: i64,
    remind_at: i64,
    note: Option<&str>,
    now: i64,
) -> Result<(), String> {
    let thread_id: Option<i64> = conn
        .query_row(
            "SELECT thread_id FROM messages WHERE id = ?1",
            [message_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let trimmed_note = note.map(str::trim).filter(|s| !s.is_empty());
    conn.execute(
        "INSERT INTO message_follow_ups (message_id, thread_id, remind_at, status, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?5)
         ON CONFLICT(message_id) DO UPDATE SET
            thread_id = excluded.thread_id,
            remind_at = excluded.remind_at,
            status = 'pending',
            note = excluded.note,
            updated_at = excluded.updated_at",
        params![message_id, thread_id, remind_at, trimmed_note, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Automatically marks pending follow-ups as `resolved` when a newer message
/// arrives in the same `thread_id` that is not in a `sent` or `drafts` mailbox.
pub fn auto_resolve_replied_follow_ups(conn: &Connection, now: i64) -> Result<usize, String> {
    let updated = conn
        .execute(
            "UPDATE message_follow_ups
             SET status = 'resolved', updated_at = ?1
             WHERE status = 'pending'
               AND thread_id IS NOT NULL
               AND EXISTS (
                   SELECT 1 FROM messages m
                   WHERE m.thread_id = message_follow_ups.thread_id
                     AND m.id != message_follow_ups.message_id
                     AND m.date_received > message_follow_ups.created_at
                     AND NOT EXISTS (
                         SELECT 1 FROM message_mailboxes mm
                         JOIN mailboxes mb ON mb.id = mm.mailbox_id
                         WHERE mm.message_id = m.id
                           AND mb.role IN ('sent', 'drafts')
                     )
               )",
            [now],
        )
        .map_err(|e| e.to_string())?;
    Ok(updated)
}

#[allow(clippy::too_many_arguments)]
pub fn schedule_outbound_follow_up(
    conn: &Connection,
    account_id: i64,
    message_id_hdr: &str,
    subject: &str,
    recipient: &str,
    remind_at: i64,
    note: Option<&str>,
    now: i64,
) -> Result<(), String> {
    let clean_hdr = message_id_hdr.trim().trim_matches(['<', '>']);
    if clean_hdr.is_empty() {
        return Err("outbound message has no Message-ID".into());
    }
    let trimmed_note = note.map(str::trim).filter(|s| !s.is_empty());
    conn.execute(
        "INSERT INTO pending_outbound_follow_ups
            (message_id_hdr, account_id, subject, recipient, remind_at, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(message_id_hdr) DO UPDATE SET
            subject = excluded.subject,
            recipient = excluded.recipient,
            remind_at = excluded.remind_at,
            note = excluded.note",
        params![
            clean_hdr,
            account_id,
            subject,
            recipient,
            remind_at,
            trimmed_note,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Promotes `pending_outbound_follow_ups` whose sent copy is now synced into `messages`
/// (and drops any that already received an inbound reply via `In-Reply-To`/`References`).
pub fn promote_outbound_follow_ups(conn: &Connection, now: i64) -> Result<usize, String> {
    // Drop any pending outbound reminders that already have a reply.
    conn.execute(
        "DELETE FROM pending_outbound_follow_ups
         WHERE EXISTS (
             SELECT 1 FROM messages m
             WHERE (m.in_reply_to = pending_outbound_follow_ups.message_id_hdr
                    OR m.in_reply_to = '<' || pending_outbound_follow_ups.message_id_hdr || '>'
                    OR m.references_hdr LIKE '%' || pending_outbound_follow_ups.message_id_hdr || '%')
               AND NOT EXISTS (
                   SELECT 1 FROM message_mailboxes mm
                   JOIN mailboxes mb ON mb.id = mm.mailbox_id
                   WHERE mm.message_id = m.id
                     AND mb.role IN ('sent', 'drafts')
               )
         )",
        [],
    )
    .map_err(|e| e.to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT p.message_id_hdr, m.id, m.thread_id, p.remind_at, p.note, p.created_at
             FROM pending_outbound_follow_ups p
             JOIN messages m ON (m.message_id_hdr = p.message_id_hdr
                                 OR m.message_id_hdr = '<' || p.message_id_hdr || '>')
             ORDER BY p.created_at ASC",
        )
        .map_err(|e| e.to_string())?;
    struct PromotableFollowUp {
        hdr: String,
        mid: i64,
        tid: Option<i64>,
        remind_at: i64,
        note: Option<String>,
        created_at: i64,
    }
    let rows: Vec<PromotableFollowUp> = stmt
        .query_map([], |r| {
            Ok(PromotableFollowUp {
                hdr: r.get(0)?,
                mid: r.get(1)?,
                tid: r.get(2)?,
                remind_at: r.get(3)?,
                note: r.get(4)?,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    let mut promoted = 0usize;
    for row in rows {
        conn.execute(
            "INSERT INTO message_follow_ups (message_id, thread_id, remind_at, status, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6)
             ON CONFLICT(message_id) DO NOTHING",
            params![row.mid, row.tid, row.remind_at, row.note, row.created_at, now],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM pending_outbound_follow_ups WHERE message_id_hdr = ?1",
            [&row.hdr],
        )
        .map_err(|e| e.to_string())?;
        promoted += 1;
    }
    Ok(promoted)
}

pub fn list_follow_ups(conn: &Connection, now: i64) -> Result<Vec<FollowUpItemDto>, String> {
    let _ = promote_outbound_follow_ups(conn, now)?;
    let _ = auto_resolve_replied_follow_ups(conn, now)?;
    let mut stmt = conn
        .prepare(
            "SELECT f.message_id, f.thread_id, COALESCE(m.subject, '(No subject)'),
                    m.sender_display, m.to_addrs, f.remind_at, f.status, f.note, f.created_at
             FROM message_follow_ups f
             JOIN messages m ON m.id = f.message_id
             WHERE f.status = 'pending'
             ORDER BY f.remind_at ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let remind_at: i64 = r.get(5)?;
            Ok(FollowUpItemDto {
                message_id: r.get(0)?,
                thread_id: r.get(1)?,
                subject: r.get(2)?,
                sender_display: r.get(3)?,
                to_addrs: r.get(4)?,
                remind_at,
                status: r.get(6)?,
                note: r.get(7)?,
                is_due: remind_at <= now,
                created_at: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    drop(stmt);

    // Include outbound reminders still waiting for Sent folder sync (negative message_id = -rowid).
    let mut p_stmt = conn
        .prepare(
            "SELECT -rowid, subject, recipient, remind_at, note, created_at
             FROM pending_outbound_follow_ups
             ORDER BY remind_at ASC",
        )
        .map_err(|e| e.to_string())?;
    let p_rows = p_stmt
        .query_map([], |r| {
            let recipient: String = r.get(2)?;
            let remind_at: i64 = r.get(3)?;
            Ok(FollowUpItemDto {
                message_id: r.get(0)?,
                thread_id: None,
                subject: r.get(1)?,
                sender_display: format!("To: {recipient}"),
                to_addrs: Some(recipient),
                remind_at,
                status: "pending".into(),
                note: r.get(4)?,
                is_due: remind_at <= now,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    for item in p_rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    out.sort_by_key(|i| i.remind_at);
    Ok(out)
}

pub fn dismiss_follow_up(conn: &Connection, message_id: i64, now: i64) -> Result<(), String> {
    if message_id < 0 {
        conn.execute(
            "DELETE FROM pending_outbound_follow_ups WHERE rowid = ?1",
            [-message_id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(());
    }
    conn.execute(
        "UPDATE message_follow_ups SET status = 'dismissed', updated_at = ?1 WHERE message_id = ?2",
        params![now, message_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn snooze_follow_up(
    conn: &Connection,
    message_id: i64,
    new_remind_at: i64,
    now: i64,
) -> Result<(), String> {
    if message_id < 0 {
        conn.execute(
            "UPDATE pending_outbound_follow_ups SET remind_at = ?1 WHERE rowid = ?2",
            params![new_remind_at, -message_id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(());
    }
    conn.execute(
        "UPDATE message_follow_ups
         SET remind_at = ?1, status = 'pending', updated_at = ?2
         WHERE message_id = ?3",
        params![new_remind_at, now, message_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_db() -> (tempfile::TempDir, lm_store::Store, i64, i64, i64) {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-fu-1', 'Me', 'me@example.com', 'imap', '{}', 'h1', '{}', '{}', 100, 100)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, role, subscribed)
             VALUES (?1, 'Inbox', 'INBOX', 'inbox', 1)",
            [acct],
        )
        .expect("mb");
        let inbox_mb = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO threads (base_subject, message_count, unread_count, has_flagged, last_date)
             VALUES ('Proposal', 1, 0, 0, 1000)",
            [],
        )
        .expect("thread");
        let thread_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO messages (account_id, thread_id, subject, sender_display, date_received, body_state, created_at, updated_at)
             VALUES (?1, ?2, 'Proposal', 'Me', 1000, 'full', 1000, 1000)",
            params![acct, thread_id],
        )
        .expect("msg");
        (dir, store, acct, inbox_mb, thread_id)
    }

    #[test]
    fn sets_lists_snoozes_and_dismisses_follow_ups() {
        let (_dir, store, _acct, _mb, _tid) = seed_db();
        let conn = store.conn();
        let msg_id: i64 = conn
            .query_row("SELECT id FROM messages LIMIT 1", [], |r| r.get(0))
            .expect("msg id");

        set_follow_up(conn, msg_id, 2000, Some("ping"), 1000).expect("set");

        let upcoming = list_follow_ups(conn, 1500).expect("list");
        assert_eq!(upcoming.len(), 1);
        assert!(!upcoming[0].is_due);
        assert_eq!(upcoming[0].note.as_deref(), Some("ping"));

        let due = list_follow_ups(conn, 2500).expect("list");
        assert_eq!(due.len(), 1);
        assert!(due[0].is_due);

        snooze_follow_up(conn, msg_id, 5000, 2500).expect("snooze");
        let after_snooze = list_follow_ups(conn, 2500).expect("list");
        assert!(!after_snooze[0].is_due);

        dismiss_follow_up(conn, msg_id, 2600).expect("dismiss");
        let after_dismiss = list_follow_ups(conn, 6000).expect("list");
        assert!(after_dismiss.is_empty());
    }

    #[test]
    fn auto_resolves_follow_up_when_thread_reply_arrives() {
        let (_dir, store, acct, inbox_mb, thread_id) = seed_db();
        let conn = store.conn();
        let msg_id: i64 = conn
            .query_row("SELECT id FROM messages LIMIT 1", [], |r| r.get(0))
            .expect("msg id");

        set_follow_up(conn, msg_id, 2000, None, 1000).expect("set");

        // Reply arrives in inbox on same thread after created_at (1000).
        conn.execute(
            "INSERT INTO messages (account_id, thread_id, subject, sender_display, date_received, body_state, created_at, updated_at)
             VALUES (?1, ?2, 'Re: Proposal', 'Alice', 1500, 'full', 1500, 1500)",
            params![acct, thread_id],
        )
        .expect("insert reply");
        let reply_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO message_mailboxes (message_id, mailbox_id, sender_display, date_received)
             VALUES (?1, ?2, 'Alice', 1500)",
            params![reply_id, inbox_mb],
        )
        .expect("link reply");

        let pending = list_follow_ups(conn, 3000).expect("list");
        assert!(pending.is_empty(), "reply should auto-resolve follow-up");
    }

    #[test]
    fn schedules_promotes_and_resolves_outbound_follow_ups() {
        let (_dir, store, acct, inbox_mb, thread_id) = seed_db();
        let conn = store.conn();

        schedule_outbound_follow_up(
            conn,
            acct,
            "<out-42@example.com>",
            "Contract Review",
            "bob@example.com",
            5000,
            Some("check in"),
            1000,
        )
        .expect("schedule");

        let pending = list_follow_ups(conn, 2000).expect("list pending");
        assert_eq!(pending.len(), 1);
        assert!(pending[0].message_id < 0);
        assert_eq!(pending[0].subject, "Contract Review");

        // Snooze pending outbound via negative id.
        let neg_id = pending[0].message_id;
        snooze_follow_up(conn, neg_id, 9000, 2100).expect("snooze neg");
        let after_snooze = list_follow_ups(conn, 6000).expect("list");
        assert!(!after_snooze[0].is_due);

        // Sent copy lands in messages -> promoted to message_follow_ups.
        conn.execute(
            "INSERT INTO messages (account_id, thread_id, message_id_hdr, subject, sender_display, date_received, body_state, created_at, updated_at)
             VALUES (?1, ?2, 'out-42@example.com', 'Contract Review', 'Me', 2200, 'full', 2200, 2200)",
            params![acct, thread_id],
        )
        .expect("insert sent");
        let promoted = list_follow_ups(conn, 9500).expect("list promoted");
        assert_eq!(promoted.len(), 1);
        assert!(promoted[0].message_id > 0);
        assert!(promoted[0].is_due);

        // Reply arrives -> auto-resolves!
        conn.execute(
            "INSERT INTO messages (account_id, thread_id, in_reply_to, subject, sender_display, date_received, body_state, created_at, updated_at)
             VALUES (?1, ?2, '<out-42@example.com>', 'Re: Contract Review', 'Bob', 9600, 'full', 9600, 9600)",
            params![acct, thread_id],
        )
        .expect("insert reply");
        let reply_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO message_mailboxes (message_id, mailbox_id, sender_display, date_received)
             VALUES (?1, ?2, 'Bob', 9600)",
            params![reply_id, inbox_mb],
        )
        .expect("link reply");
        assert!(list_follow_ups(conn, 9700)
            .expect("list after reply")
            .is_empty());
    }
}
