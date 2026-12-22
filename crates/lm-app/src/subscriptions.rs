//! Subscriptions / Newsletter manager.
//!
//! Discovers recurring senders that advertise `List-Unsubscribe` or `List-Id`
//! headers, groups them with counts and RFC 8058 one-click status, and offers
//! bulk archiving or auto-archive rule creation.

use std::collections::BTreeMap;

use lm_blob::Blobs;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::body::{extract_list_unsubscribe, extract_raw_header, has_list_unsubscribe_one_click};
use crate::rules::{MatchMode, RuleAction, RuleCondition, RuleInput};

const MAX_SCAN_MESSAGES: usize = 1_500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionSenderDto {
    pub sender_addr: String,
    pub sender_name: String,
    pub list_id: Option<String>,
    pub message_count: usize,
    pub unread_count: usize,
    pub latest_date: i64,
    pub latest_message_id: i64,
    pub unsubscribe_url: Option<String>,
    pub unsubscribe_mailto: Option<String>,
    pub one_click: bool,
}

fn clean_list_id(raw_mime: &[u8]) -> Option<String> {
    let raw = extract_raw_header(raw_mime, "list-id")?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let (Some(lt), Some(gt)) = (trimmed.rfind('<'), trimmed.rfind('>')) {
        if gt > lt + 1 {
            let inner = trimmed[lt + 1..gt].trim();
            if !inner.is_empty() {
                return Some(inner.to_owned());
            }
        }
    }
    Some(trimmed.to_owned())
}

pub fn list_subscriptions(
    conn: &Connection,
    blobs: &Blobs,
) -> Result<Vec<SubscriptionSenderDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, COALESCE(sender_addr, ''), sender_display, flags, date_received, raw_blob
             FROM messages
             WHERE raw_blob IS NOT NULL AND raw_blob != ''
             ORDER BY date_received DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows: Vec<(i64, String, String, i64, i64, String)> = stmt
        .query_map([MAX_SCAN_MESSAGES as i64], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    let mut groups: BTreeMap<String, SubscriptionSenderDto> = BTreeMap::new();
    for (msg_id, sender_addr_raw, sender_display, flags, date_received, raw_blob) in rows {
        let Ok(raw_bytes) = blobs.get(&raw_blob) else {
            continue;
        };
        let (unsub_url, unsub_mailto) = extract_list_unsubscribe(&raw_bytes);
        let list_id = clean_list_id(&raw_bytes);
        if unsub_url.is_none() && unsub_mailto.is_none() && list_id.is_none() {
            continue;
        }
        let one_click = unsub_url.is_some() && has_list_unsubscribe_one_click(&raw_bytes);
        let sender_addr = sender_addr_raw.trim().to_ascii_lowercase();
        let group_key = list_id
            .as_deref()
            .map(|s| format!("list:{}", s.to_ascii_lowercase()))
            .unwrap_or_else(|| format!("addr:{sender_addr}"));
        let is_unread = (flags & 1) == 0;

        let entry = groups
            .entry(group_key)
            .or_insert_with(|| SubscriptionSenderDto {
                sender_addr: sender_addr_raw.trim().to_owned(),
                sender_name: sender_display.clone(),
                list_id: list_id.clone(),
                message_count: 0,
                unread_count: 0,
                latest_date: date_received,
                latest_message_id: msg_id,
                unsubscribe_url: unsub_url.clone(),
                unsubscribe_mailto: unsub_mailto.clone(),
                one_click,
            });
        entry.message_count += 1;
        if is_unread {
            entry.unread_count += 1;
        }
        if date_received > entry.latest_date {
            entry.latest_date = date_received;
            entry.latest_message_id = msg_id;
            if !sender_addr_raw.trim().is_empty() {
                entry.sender_addr = sender_addr_raw.trim().to_owned();
            }
            if !sender_display.trim().is_empty() {
                entry.sender_name = sender_display;
            }
        }
        if entry.unsubscribe_url.is_none() && unsub_url.is_some() {
            entry.unsubscribe_url = unsub_url;
        }
        if entry.unsubscribe_mailto.is_none() && unsub_mailto.is_some() {
            entry.unsubscribe_mailto = unsub_mailto;
        }
        if one_click {
            entry.one_click = true;
        }
    }

    let mut out: Vec<SubscriptionSenderDto> = groups.into_values().collect();
    out.sort_by(|a, b| {
        b.message_count
            .cmp(&a.message_count)
            .then_with(|| b.latest_date.cmp(&a.latest_date))
    });
    Ok(out)
}

pub fn archive_subscription_sender(
    conn: &Connection,
    sender_addr: &str,
    now: i64,
) -> Result<usize, String> {
    let target = sender_addr.trim().to_ascii_lowercase();
    if target.is_empty() {
        return Err("sender address is empty".into());
    }
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT m.id
             FROM messages m
             JOIN message_mailboxes mm ON mm.message_id = m.id
             JOIN mailboxes mb ON mb.id = mm.mailbox_id
             WHERE mb.role = 'inbox' AND LOWER(COALESCE(m.sender_addr, '')) = ?1",
        )
        .map_err(|e| e.to_string())?;
    let ids: Vec<i64> = stmt
        .query_map([target], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    let mut archived = 0usize;
    for id in ids {
        if crate::imap_ops::archive_message(conn, id, None, now).is_ok() {
            archived += 1;
        }
    }
    Ok(archived)
}

pub fn auto_archive_subscription_sender(
    conn: &Connection,
    sender_addr: &str,
    sender_name: &str,
) -> Result<i64, String> {
    let addr = sender_addr.trim();
    if addr.is_empty() {
        return Err("sender address is empty".into());
    }
    let label = if sender_name.trim().is_empty() {
        addr
    } else {
        sender_name.trim()
    };
    let rule_name = format!("Auto-archive: {label}");
    if let Some(existing_id) = conn
        .query_row(
            "SELECT id FROM rules WHERE name = ?1 LIMIT 1",
            [&rule_name],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(existing_id);
    }

    let archive_mb_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM mailboxes WHERE role = 'archive' ORDER BY id ASC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(mb_id) = archive_mb_id else {
        return Err("No Archive mailbox found — create or sync an Archive folder first.".into());
    };

    let input = RuleInput {
        id: None,
        name: rule_name,
        enabled: true,
        sort_order: 100,
        match_mode: MatchMode::All,
        conditions: vec![RuleCondition::From {
            value: addr.to_owned(),
        }],
        actions: vec![RuleAction::MoveTo { mailbox_id: mb_id }],
    };
    let _ = params![];
    crate::rules::save_rule(conn, &input)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, lm_store::Store, Blobs, i64, i64, i64) {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let blobs = Blobs::open(dir.path().join("blobs")).expect("blobs");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-sub-1', 'Me', 'me@example.com', 'imap', '{}', 'h1', '{}', '{}', 100, 100)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, role, subscribed)
             VALUES (?1, 'Inbox', 'INBOX', 'inbox', 1)",
            [acct],
        )
        .expect("inbox");
        let inbox = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, role, subscribed)
             VALUES (?1, 'Archive', 'Archive', 'archive', 1)",
            [acct],
        )
        .expect("archive");
        let archive = conn.last_insert_rowid();
        (dir, store, blobs, acct, inbox, archive)
    }

    #[test]
    fn groups_subscriptions_and_detects_one_click() {
        let (_dir, store, blobs, acct, inbox, _archive) = setup();
        let conn = store.conn();
        let raw1 = b"From: Daily News <news@digest.test>\r\nList-Id: Daily Digest <daily.digest.test>\r\nList-Unsubscribe: <https://digest.test/unsub?t=1>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\nSubject: Issue 1\r\n\r\nHello";
        let raw2 = b"From: Daily News <news@digest.test>\r\nList-Id: Daily Digest <daily.digest.test>\r\nList-Unsubscribe: <https://digest.test/unsub?t=2>\r\nSubject: Issue 2\r\n\r\nHello";
        let h1 = blobs.put(raw1).expect("put 1");
        let h2 = blobs.put(raw2).expect("put 2");
        for (idx, (hash, ts, flags)) in [(h1, 1000, 0), (h2, 2000, 1)].into_iter().enumerate() {
            conn.execute(
                "INSERT INTO messages (account_id, subject, sender_addr, sender_display, date_received, flags, body_state, raw_blob, created_at, updated_at)
                 VALUES (?1, ?2, 'news@digest.test', 'Daily News', ?3, ?4, 'full', ?5, ?3, ?3)",
                params![acct, format!("Issue {}", idx + 1), ts, flags, hash],
            )
            .expect("msg");
            let mid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO message_mailboxes (message_id, mailbox_id, sender_display, date_received)
                 VALUES (?1, ?2, 'Daily News', ?3)",
                params![mid, inbox, ts],
            )
            .expect("link");
        }

        let subs = list_subscriptions(conn, &blobs).expect("list");
        assert_eq!(subs.len(), 1);
        assert_eq!(subs[0].message_count, 2);
        assert_eq!(subs[0].unread_count, 1);
        assert!(subs[0].one_click);
        assert_eq!(subs[0].list_id.as_deref(), Some("daily.digest.test"));

        let rule_id =
            auto_archive_subscription_sender(conn, "news@digest.test", "Daily News").expect("rule");
        let rule_id2 =
            auto_archive_subscription_sender(conn, "news@digest.test", "Daily News").expect("idem");
        assert_eq!(rule_id, rule_id2);

        let moved = archive_subscription_sender(conn, "news@digest.test", 3000).expect("archive");
        assert_eq!(moved, 2);
    }
}
