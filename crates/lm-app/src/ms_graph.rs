//! Microsoft Graph API two-way sync for Exchange Online / Microsoft 365 accounts
//! (post-EWS replacement: Microsoft retires EWS in Exchange Online in Oct 2026).
//!
//! All outbound requests go exclusively through `lm_policy::HttpClient` with
//! `graph.microsoft.com` explicitly allowlisted as `HostKind::Service`.

use std::time::Duration;

use lm_blob::Blobs;
use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::SecretRecord;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const GRAPH_HOST: &str = "graph.microsoft.com";
const GRAPH_BASE: &str = "https://graph.microsoft.com/v1.0";

const FLAG_SEEN: i64 = 1 << 0;
const FLAG_FLAGGED: i64 = 1 << 2;
const FLAG_DRAFT: i64 = 1 << 3;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct GraphSyncResultDto {
    pub account_id: i64,
    pub folders_synced: usize,
    pub messages_synced: usize,
    pub events_synced: usize,
    pub contacts_synced: usize,
    pub inbox_checked: bool,
    pub inbox_messages_seen: usize,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct GraphAutoRepliesDto {
    /// `"disabled" | "alwaysEnabled" | "scheduled"`
    pub status: String,
    /// `"none" | "contactsOnly" | "all"`
    pub external_audience: String,
    pub scheduled_start_iso: Option<String>,
    pub scheduled_end_iso: Option<String>,
    pub internal_reply_message: String,
    pub external_reply_message: String,
}

#[derive(Debug, Clone)]
pub struct GraphDraftPayload {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
    pub is_html: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphSendMailRequest {
    pub account_id: i64,
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
    #[serde(default)]
    pub is_html: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphCreateEventRequest {
    pub account_id: i64,
    pub summary: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub location: String,
    pub dtstart_utc: i64,
    pub dtend_utc: i64,
    #[serde(default)]
    pub is_all_day: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphCreateContactRequest {
    pub account_id: i64,
    pub display_name: String,
    #[serde(default)]
    pub given_name: Option<String>,
    #[serde(default)]
    pub family_name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub organization: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GraphUpdateContactRequest {
    pub display_name: String,
    pub given_name: Option<String>,
    pub family_name: Option<String>,
    pub organization: Option<String>,
    pub title: Option<String>,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct GraphFolderDeltaResult {
    pub messages: Vec<Value>,
    pub deleted_ids: Vec<String>,
    pub next_delta_link: Option<String>,
    pub reset_needed: bool,
}

fn build_graph_http() -> Result<HttpClient, String> {
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(GRAPH_HOST, HostKind::Service)
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(30)).map_err(|e| e.to_string())
}

fn ensure_graph_calendar(conn: &Connection, account_id: i64, email: &str) -> Result<i64, String> {
    let uuid = format!("msgraph-cal-{account_id}");
    if let Some(id) = conn
        .query_row("SELECT id FROM calendars WHERE uuid = ?1", [&uuid], |r| {
            r.get::<_, i64>(0)
        })
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO calendars (account_id, uuid, name, colour, url, kind, read_only, visible)
         VALUES (?1, ?2, ?3, '#0078D4', 'https://graph.microsoft.com/v1.0/me/events', 'caldav', 0, 1)",
        params![account_id, uuid, format!("Exchange ({email})")],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

fn ensure_graph_address_book(
    conn: &Connection,
    account_id: i64,
    email: &str,
) -> Result<i64, String> {
    let url = format!("https://graph.microsoft.com/v1.0/me/contacts#acct={account_id}");
    if let Some(id) = conn
        .query_row("SELECT id FROM address_books WHERE url = ?1", [&url], |r| {
            r.get::<_, i64>(0)
        })
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO address_books (account_id, name, url, read_only)
         VALUES (?1, ?2, ?3, 0)",
        params![account_id, format!("Exchange ({email})"), url],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

fn parse_graph_datetime(dt_obj: Option<&Value>, is_all_day: bool) -> Option<i64> {
    let raw = dt_obj?.get("dateTime")?.as_str()?.trim();
    if raw.is_empty() {
        return None;
    }
    let trimmed = raw.split('.').next().unwrap_or(raw).trim_end_matches('Z');
    let candidate = if is_all_day || trimmed.len() == 10 {
        format!("{}T00:00:00Z", &trimmed[..trimmed.len().min(10)])
    } else if trimmed.len() >= 19 {
        format!("{}Z", &trimmed[..19])
    } else {
        format!("{trimmed}Z")
    };
    candidate
        .parse::<jiff::Timestamp>()
        .ok()
        .map(|ts| ts.as_second())
}

fn format_graph_datetime(epoch_secs: i64, is_all_day: bool) -> String {
    let ts = jiff::Timestamp::from_second(epoch_secs).unwrap_or(jiff::Timestamp::UNIX_EPOCH);
    let iso = ts.to_string();
    if is_all_day {
        format!("{}T00:00:00", &iso[..iso.len().min(10)])
    } else {
        let base = iso.split('.').next().unwrap_or(&iso).trim_end_matches('Z');
        base.to_owned()
    }
}

pub fn map_graph_folder_role(display_name: &str) -> Option<&'static str> {
    match display_name.trim().to_ascii_lowercase().as_str() {
        "inbox" => Some("inbox"),
        "sent items" | "sent" => Some("sent"),
        "drafts" => Some("drafts"),
        "archive" => Some("archive"),
        "deleted items" | "trash" => Some("trash"),
        "junk email" | "junk" | "spam" => Some("junk"),
        _ => None,
    }
}

pub fn build_send_mail_payload(req: &GraphSendMailRequest) -> Value {
    let map_addrs = |list: &[String]| -> Vec<Value> {
        list.iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|addr| json!({ "emailAddress": { "address": addr } }))
            .collect()
    };
    json!({
        "message": {
            "subject": req.subject,
            "body": {
                "contentType": if req.is_html { "HTML" } else { "Text" },
                "content": req.body,
            },
            "toRecipients": map_addrs(&req.to),
            "ccRecipients": map_addrs(&req.cc),
            "bccRecipients": map_addrs(&req.bcc),
        },
        "saveToSentItems": true
    })
}

const GRAPH_MAX_FOLDER_PAGES: usize = 5;
const GRAPH_MAX_FOLDER_DEPTH: usize = 6;

fn fetch_graph_folder_page_list(
    http: &HttpClient,
    auth: &str,
    initial_url: &str,
) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    let mut next_url: Option<String> = Some(initial_url.to_string());
    let mut pages = 0usize;
    while let Some(url) = next_url.take() {
        if pages >= GRAPH_MAX_FOLDER_PAGES {
            break;
        }
        pages += 1;
        let resp = http
            .get_json(&url, &[("Authorization", auth)])
            .map_err(|e| format!("Microsoft Graph mailFolders request failed: {e}"))?;
        if resp.status == 401 || resp.status == 403 {
            return Err(format!(
                "Microsoft Graph mail denied (HTTP {}). Ensure Mail.ReadWrite / Mail.Send scopes are enabled in Settings → Accounts → OAuth and re-consent.",
                resp.status
            ));
        }
        if resp.status >= 400 {
            return Err(format!(
                "Microsoft Graph mailFolders error (HTTP {}): {}",
                resp.status,
                resp.body.chars().take(240).collect::<String>()
            ));
        }
        let parsed: Value = serde_json::from_str(&resp.body)
            .map_err(|e| format!("invalid Graph mailFolders JSON: {e}"))?;
        if let Some(items) = parsed.get("value").and_then(Value::as_array) {
            out.extend(items.iter().cloned());
        }
        next_url = parsed
            .get("@odata.nextLink")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    Ok(out)
}

fn fetch_graph_child_folders_recursive(
    http: &HttpClient,
    auth: &str,
    parent_id: &str,
    depth: usize,
    visited: &mut std::collections::HashSet<String>,
    out: &mut Vec<Value>,
) {
    if depth >= GRAPH_MAX_FOLDER_DEPTH {
        return;
    }
    let url = format!(
        "{GRAPH_BASE}/me/mailFolders/{parent_id}/childFolders?$top=50&$select=id,displayName,parentFolderId,childFolderCount,totalItemCount,unreadItemCount"
    );
    let Ok(children) = fetch_graph_folder_page_list(http, auth, &url) else {
        return;
    };
    for child in children {
        let Some(cid) = child
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        else {
            continue;
        };
        if !visited.insert(cid.clone()) {
            continue;
        }
        let child_count = child
            .get("childFolderCount")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        out.push(child);
        if child_count > 0 {
            fetch_graph_child_folders_recursive(http, auth, &cid, depth + 1, visited, out);
        }
    }
}

pub fn fetch_graph_mail_folders(
    http: &HttpClient,
    access_token: &str,
) -> Result<Vec<Value>, String> {
    let auth = format!("Bearer {access_token}");
    let root_url = format!(
        "{GRAPH_BASE}/me/mailFolders?$top=50&$select=id,displayName,parentFolderId,childFolderCount,totalItemCount,unreadItemCount"
    );
    let roots = fetch_graph_folder_page_list(http, &auth, &root_url)?;
    let mut visited = std::collections::HashSet::new();
    let mut all = Vec::with_capacity(roots.len());
    for root in roots {
        let Some(rid) = root
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        else {
            continue;
        };
        if !visited.insert(rid.clone()) {
            continue;
        }
        let child_count = root
            .get("childFolderCount")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        all.push(root);
        if child_count > 0 {
            fetch_graph_child_folders_recursive(http, &auth, &rid, 1, &mut visited, &mut all);
        }
    }
    Ok(all)
}

pub fn fetch_graph_folder_messages(
    http: &HttpClient,
    access_token: &str,
    folder_id: &str,
) -> Result<Vec<Value>, String> {
    let auth = format!("Bearer {access_token}");
    let url = format!(
        "{GRAPH_BASE}/me/mailFolders/{folder_id}/messages?$top=50&$orderby=receivedDateTime desc&$select=id,internetMessageId,subject,bodyPreview,body,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,isDraft,flag,hasAttachments"
    );
    let resp = http
        .get_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| format!("Microsoft Graph messages request failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph messages error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph messages JSON: {e}"))?;
    Ok(parsed
        .get("value")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

const MAX_GRAPH_DELTA_PAGES: usize = 4;

pub fn is_valid_graph_url(url: &str) -> bool {
    url.starts_with("https://graph.microsoft.com/")
}

pub fn graph_delta_kv_key(account_id: i64, folder_id: &str) -> String {
    format!("graph_delta:{account_id}:{folder_id}")
}

pub fn load_graph_delta_links(
    conn: &Connection,
    account_id: i64,
) -> std::collections::HashMap<String, String> {
    let prefix = format!("graph_delta:{account_id}:");
    let like = format!("{prefix}%");
    let mut map = std::collections::HashMap::new();
    let Ok(mut stmt) = conn.prepare("SELECT key, value FROM app_kv WHERE key LIKE ?1") else {
        return map;
    };
    if let Ok(rows) = stmt.query_map([like], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    }) {
        for (k, v) in rows.flatten() {
            if let Some(fid) = k.strip_prefix(&prefix) {
                if !fid.is_empty() && is_valid_graph_url(&v) {
                    map.insert(fid.to_owned(), v);
                }
            }
        }
    }
    map
}

pub fn save_graph_delta_link(
    conn: &Connection,
    account_id: i64,
    folder_id: &str,
    link: &str,
    now_utc: i64,
) -> Result<(), String> {
    if !is_valid_graph_url(link) {
        return Err("invalid Microsoft Graph delta link".into());
    }
    let key = graph_delta_kv_key(account_id, folder_id);
    conn.execute(
        "INSERT INTO app_kv (key, value, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, link, now_utc],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn clear_graph_delta_link(
    conn: &Connection,
    account_id: i64,
    folder_id: &str,
) -> Result<(), String> {
    let key = graph_delta_kv_key(account_id, folder_id);
    conn.execute("DELETE FROM app_kv WHERE key = ?1", [key])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Split a Graph delta response page into `(upserts, removed_ids, next_link, delta_link)`.
pub fn parse_graph_delta_page(
    parsed: &Value,
) -> (Vec<Value>, Vec<String>, Option<String>, Option<String>) {
    let mut upserts = Vec::new();
    let mut removed = Vec::new();
    if let Some(arr) = parsed.get("value").and_then(Value::as_array) {
        for item in arr {
            if item.get("@removed").is_some() {
                if let Some(gid) = item
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    removed.push(gid.to_owned());
                }
            } else {
                upserts.push(item.clone());
            }
        }
    }
    let next_link = parsed
        .get("@odata.nextLink")
        .and_then(Value::as_str)
        .filter(|u| is_valid_graph_url(u))
        .map(ToOwned::to_owned);
    let delta_link = parsed
        .get("@odata.deltaLink")
        .and_then(Value::as_str)
        .filter(|u| is_valid_graph_url(u))
        .map(ToOwned::to_owned);
    (upserts, removed, next_link, delta_link)
}

pub fn fetch_graph_folder_delta(
    http: &HttpClient,
    access_token: &str,
    folder_id: &str,
    saved_delta_link: Option<&str>,
) -> Result<GraphFolderDeltaResult, String> {
    let auth = format!("Bearer {access_token}");
    let base_url = format!(
        "{GRAPH_BASE}/me/mailFolders/{folder_id}/messages/delta?$top=50&$select=id,internetMessageId,subject,bodyPreview,body,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,isDraft,flag,hasAttachments"
    );
    let using_saved = saved_delta_link.is_some_and(is_valid_graph_url);
    let mut current_url = if let Some(saved) = saved_delta_link.filter(|u| is_valid_graph_url(u)) {
        saved.to_owned()
    } else {
        base_url.clone()
    };

    let mut out = GraphFolderDeltaResult::default();
    let mut retried_after_410 = false;

    for _page in 0..MAX_GRAPH_DELTA_PAGES {
        let resp = http
            .get_json(&current_url, &[("Authorization", auth.as_str())])
            .map_err(|e| format!("Microsoft Graph delta request failed: {e}"))?;
        if resp.status == 410 && using_saved && !retried_after_410 {
            out.reset_needed = true;
            retried_after_410 = true;
            current_url = base_url.clone();
            continue;
        }
        if resp.status >= 400 {
            return Err(format!(
                "Microsoft Graph delta error (HTTP {}): {}",
                resp.status,
                resp.body.chars().take(240).collect::<String>()
            ));
        }
        let parsed: Value = serde_json::from_str(&resp.body)
            .map_err(|e| format!("invalid Graph delta JSON: {e}"))?;
        let (upserts, removed, next_link, delta_link) = parse_graph_delta_page(&parsed);
        out.messages.extend(upserts);
        out.deleted_ids.extend(removed);
        if let Some(dl) = delta_link {
            out.next_delta_link = Some(dl);
            break;
        }
        if let Some(nl) = next_link {
            current_url = nl;
        } else {
            break;
        }
    }
    Ok(out)
}

pub fn apply_graph_removed_messages(
    conn: &Connection,
    account_id: i64,
    folder_id: &str,
    removed_ids: &[String],
) -> Result<usize, String> {
    if removed_ids.is_empty() {
        return Ok(0);
    }
    let path = format!("graph:{folder_id}");
    let Some(mailbox_id): Option<i64> = conn
        .query_row(
            "SELECT id FROM mailboxes WHERE account_id = ?1 AND path = ?2",
            params![account_id, path],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    else {
        return Ok(0);
    };
    let mut removed_count = 0usize;
    for gid in removed_ids {
        let mid: Option<i64> = conn
            .query_row(
                "SELECT message_id FROM message_remote_ids WHERE mailbox_id = ?1 AND remote_id = ?2 LIMIT 1",
                params![mailbox_id, gid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(message_id) = mid {
            let _ = conn.execute(
                "DELETE FROM message_remote_ids WHERE mailbox_id = ?1 AND remote_id = ?2",
                params![mailbox_id, gid],
            );
            let remaining: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM message_remote_ids WHERE message_id = ?1",
                    [message_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if remaining == 0 {
                let _ = conn.execute("DELETE FROM messages WHERE id = ?1", [message_id]);
            }
            removed_count += 1;
        }
    }
    Ok(removed_count)
}

fn recipients_to_json(val: Option<&Value>) -> Option<String> {
    let arr = val?.as_array()?;
    let list: Vec<Value> = arr
        .iter()
        .filter_map(|item| {
            let ea = item.get("emailAddress")?;
            let addr = ea.get("address")?.as_str()?.trim();
            if addr.is_empty() {
                return None;
            }
            let name = ea
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            Some(json!({ "name": name, "addr": addr }))
        })
        .collect();
    if list.is_empty() {
        None
    } else {
        serde_json::to_string(&list).ok()
    }
}

#[cfg(test)]
pub fn upsert_graph_mail(
    conn: &Connection,
    blobs: &Blobs,
    account_id: i64,
    folder_id: &str,
    display_name: &str,
    messages: &[Value],
    now_utc: i64,
) -> Result<(i64, usize), String> {
    upsert_graph_mail_with_parent(
        conn,
        blobs,
        account_id,
        folder_id,
        display_name,
        None,
        messages,
        now_utc,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn upsert_graph_mail_with_parent(
    conn: &Connection,
    blobs: &Blobs,
    account_id: i64,
    folder_id: &str,
    display_name: &str,
    parent_folder_id: Option<&str>,
    messages: &[Value],
    now_utc: i64,
) -> Result<(i64, usize), String> {
    let parent_id: Option<i64> = parent_folder_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != folder_id)
        .and_then(|pfid| {
            let parent_path = format!("graph:{pfid}");
            conn.query_row(
                "SELECT id FROM mailboxes WHERE account_id = ?1 AND path = ?2",
                params![account_id, parent_path],
                |r| r.get(0),
            )
            .ok()
        });
    let role = if parent_id.is_none() {
        map_graph_folder_role(display_name)
    } else {
        None
    };
    let path = format!("graph:{folder_id}");
    conn.execute(
        "INSERT INTO mailboxes (account_id, parent_id, name, path, role, role_source, subscribed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)
         ON CONFLICT(account_id, path) DO UPDATE SET
            parent_id = excluded.parent_id,
            name = excluded.name,
            role = CASE WHEN excluded.parent_id IS NULL
                        THEN COALESCE(excluded.role, mailboxes.role)
                        ELSE mailboxes.role END",
        params![
            account_id,
            parent_id,
            display_name,
            path,
            role,
            role.map(|_| "special-use"),
        ],
    )
    .map_err(|e| e.to_string())?;
    let mailbox_id: i64 = conn
        .query_row(
            "SELECT id FROM mailboxes WHERE account_id = ?1 AND path = ?2",
            params![account_id, path],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    let mut synced = 0usize;
    for msg in messages {
        let Some(gid) = msg
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let message_id_hdr = msg
            .get("internetMessageId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.trim_matches(['<', '>']).to_owned())
            .unwrap_or_else(|| format!("graph:{gid}"));
        let subject = msg
            .get("subject")
            .and_then(Value::as_str)
            .unwrap_or("(No subject)");
        let preview = msg.get("bodyPreview").and_then(Value::as_str).unwrap_or("");
        let sender_name = msg
            .get("from")
            .and_then(|f| f.get("emailAddress"))
            .and_then(|e| e.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let sender_addr = msg
            .get("from")
            .and_then(|f| f.get("emailAddress"))
            .and_then(|e| e.get("address"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let sender_display = sender_name
            .or(sender_addr)
            .unwrap_or("Unknown sender")
            .to_owned();
        let to_addrs = recipients_to_json(msg.get("toRecipients"));
        let cc_addrs = recipients_to_json(msg.get("ccRecipients"));
        let date_received = msg
            .get("receivedDateTime")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<jiff::Timestamp>().ok())
            .map(|ts| ts.as_second())
            .unwrap_or(now_utc);
        let date_sent = msg
            .get("sentDateTime")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<jiff::Timestamp>().ok())
            .map(|ts| ts.as_second())
            .unwrap_or(date_received);

        let is_read = msg.get("isRead").and_then(Value::as_bool).unwrap_or(false);
        let is_draft = msg.get("isDraft").and_then(Value::as_bool).unwrap_or(false);
        let is_flagged = msg
            .get("flag")
            .and_then(|f| f.get("flagStatus"))
            .and_then(Value::as_str)
            .map(|s| s.eq_ignore_ascii_case("flagged"))
            .unwrap_or(false);
        let has_attachments = msg
            .get("hasAttachments")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let mut flags = 0i64;
        if is_read {
            flags |= FLAG_SEEN;
        }
        if is_flagged {
            flags |= FLAG_FLAGGED;
        }
        if is_draft {
            flags |= FLAG_DRAFT;
        }

        let body_content = msg
            .get("body")
            .and_then(|b| b.get("content"))
            .and_then(Value::as_str)
            .unwrap_or(preview);
        let body_is_html = msg
            .get("body")
            .and_then(|b| b.get("contentType"))
            .and_then(Value::as_str)
            .map(|s| s.eq_ignore_ascii_case("html"))
            .unwrap_or(false);
        let body_bytes = body_content.as_bytes();
        let body_hash = if !body_bytes.is_empty() {
            Some(blobs.put(body_bytes).map_err(|e| e.to_string())?)
        } else {
            None
        };
        let body_state = if body_hash.is_some() { "full" } else { "none" };
        let size_bytes = body_bytes.len() as i64;

        let existing_id: Option<i64> = conn
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND message_id_hdr = ?2 LIMIT 1",
                params![account_id, message_id_hdr],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let msg_id = if let Some(id) = existing_id {
            conn.execute(
                "UPDATE messages
                 SET subject = ?1, base_subject = ?1, sender_name = ?2, sender_addr = ?3,
                     sender_display = ?4, to_addrs = ?5, cc_addrs = ?6, date_sent = ?7,
                     date_received = ?8, size_bytes = ?9, flags = ?10, has_attachments = ?11,
                     preview = ?12, body_state = ?13, updated_at = ?14
                 WHERE id = ?15",
                params![
                    subject,
                    sender_name,
                    sender_addr,
                    sender_display,
                    to_addrs,
                    cc_addrs,
                    date_sent,
                    date_received,
                    size_bytes,
                    flags,
                    i32::from(has_attachments),
                    preview,
                    body_state,
                    now_utc,
                    id,
                ],
            )
            .map_err(|e| e.to_string())?;
            id
        } else {
            conn.execute(
                "INSERT INTO messages (
                    account_id, message_id_hdr, subject, base_subject, sender_name, sender_addr,
                    sender_display, to_addrs, cc_addrs, date_sent, date_received, size_bytes,
                    flags, has_attachments, preview, body_state, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)",
                params![
                    account_id,
                    message_id_hdr,
                    subject,
                    sender_name,
                    sender_addr,
                    sender_display,
                    to_addrs,
                    cc_addrs,
                    date_sent,
                    date_received,
                    size_bytes,
                    flags,
                    i32::from(has_attachments),
                    preview,
                    body_state,
                    now_utc,
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };

        conn.execute(
            "INSERT INTO message_mailboxes (message_id, mailbox_id, sender_display, date_received)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(message_id, mailbox_id) DO UPDATE SET
                sender_display = excluded.sender_display,
                date_received = excluded.date_received",
            params![msg_id, mailbox_id, sender_display, date_received],
        )
        .map_err(|e| e.to_string())?;

        conn.execute(
            "INSERT INTO message_remote_ids (message_id, mailbox_id, remote_id)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(message_id, mailbox_id) DO UPDATE SET
                remote_id = excluded.remote_id",
            params![msg_id, mailbox_id, gid],
        )
        .map_err(|e| e.to_string())?;

        if let Some(hash) = body_hash {
            let mime_type = if body_is_html {
                "text/html"
            } else {
                "text/plain"
            };
            conn.execute(
                "INSERT INTO message_parts (message_id, part_path, mime_type, disposition, size_bytes, blob_hash)
                 VALUES (?1, '1', ?2, 'inline', ?3, ?4)
                 ON CONFLICT(message_id, part_path) DO UPDATE SET
                    mime_type = excluded.mime_type,
                    size_bytes = excluded.size_bytes,
                    blob_hash = excluded.blob_hash",
                params![msg_id, mime_type, size_bytes, hash],
            )
            .map_err(|e| e.to_string())?;
        }
        synced += 1;
    }

    let (total_count, unread_count): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN (m.flags & 1) = 0 THEN 1 ELSE 0 END), 0)
             FROM message_mailboxes mm
             JOIN messages m ON m.id = mm.message_id
             WHERE mm.mailbox_id = ?1",
            [mailbox_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE mailboxes SET total_count = ?1, unread_count = ?2 WHERE id = ?3",
        params![total_count, unread_count, mailbox_id],
    )
    .map_err(|e| e.to_string())?;

    Ok((mailbox_id, synced))
}

pub fn fetch_graph_calendar(http: &HttpClient, access_token: &str) -> Result<Vec<Value>, String> {
    let auth = format!("Bearer {access_token}");
    let url = format!(
        "{GRAPH_BASE}/me/events?$top=100&$select=id,subject,bodyPreview,start,end,location,isAllDay,onlineMeeting,webLink,organizer"
    );
    let resp = http
        .get_json(
            &url,
            &[
                ("Authorization", auth.as_str()),
                ("Prefer", "outlook.timezone=\"UTC\""),
            ],
        )
        .map_err(|e| format!("Microsoft Graph calendar request failed: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Err(format!(
            "Microsoft Graph calendar denied (HTTP {}). Ensure Graph scopes are enabled in Settings → Accounts → OAuth and re-consent.",
            resp.status
        ));
    }
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph calendar error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph calendar JSON: {e}"))?;
    Ok(parsed
        .get("value")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

pub fn upsert_graph_events(
    conn: &Connection,
    account_id: i64,
    email: &str,
    items: Vec<Value>,
    now_utc: i64,
) -> Result<usize, String> {
    let cal_id = ensure_graph_calendar(conn, account_id, email)?;
    let mut synced = 0usize;
    for ev in items {
        let Some(gid) = ev
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let is_all_day = ev.get("isAllDay").and_then(Value::as_bool).unwrap_or(false);
        let Some(dtstart) = parse_graph_datetime(ev.get("start"), is_all_day) else {
            continue;
        };
        let dtend = parse_graph_datetime(ev.get("end"), is_all_day).unwrap_or(dtstart + 3600);
        let uid = format!("msgraph:{gid}");
        let summary = ev
            .get("subject")
            .and_then(Value::as_str)
            .unwrap_or("(No title)");
        let description = ev.get("bodyPreview").and_then(Value::as_str).unwrap_or("");
        let location = ev
            .get("location")
            .and_then(|l| l.get("displayName"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let meeting_url = ev
            .get("onlineMeeting")
            .and_then(|m| m.get("joinUrl"))
            .and_then(Value::as_str)
            .or_else(|| ev.get("webLink").and_then(Value::as_str))
            .unwrap_or("");
        let organizer = ev
            .get("organizer")
            .and_then(|o| o.get("emailAddress"))
            .and_then(|e| e.get("address"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let raw_ical = format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Amalgative Mail//Graph//EN\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{summary}\r\nDESCRIPTION:{description}\r\nLOCATION:{location}\r\nURL:{meeting_url}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        );
        conn.execute(
            "INSERT INTO events (
                calendar_id, uid, recurrence_id, summary, description, location, url,
                dtstart_utc, dtend_utc, is_all_day, organizer, raw_ical, created_at, updated_at
             ) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
             ON CONFLICT(calendar_id, uid, recurrence_id) DO UPDATE SET
                summary = excluded.summary,
                description = excluded.description,
                location = excluded.location,
                url = excluded.url,
                dtstart_utc = excluded.dtstart_utc,
                dtend_utc = excluded.dtend_utc,
                is_all_day = excluded.is_all_day,
                organizer = excluded.organizer,
                raw_ical = excluded.raw_ical,
                updated_at = excluded.updated_at",
            params![
                cal_id,
                uid,
                summary,
                description,
                location,
                (!meeting_url.is_empty()).then_some(meeting_url),
                dtstart,
                dtend,
                i32::from(is_all_day),
                (!organizer.is_empty()).then_some(organizer),
                raw_ical,
                now_utc
            ],
        )
        .map_err(|e| e.to_string())?;
        let event_id: i64 = conn
            .query_row(
                "SELECT id FROM events WHERE calendar_id = ?1 AND uid = ?2 AND recurrence_id = ''",
                params![cal_id, uid],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM occurrences WHERE event_id = ?1", [event_id])
            .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO occurrences (event_id, start_utc, end_utc, is_override) VALUES (?1, ?2, ?3, 0)",
            params![event_id, dtstart, dtend.max(dtstart)],
        )
        .map_err(|e| e.to_string())?;
        synced += 1;
    }
    Ok(synced)
}

pub fn fetch_graph_contacts(http: &HttpClient, access_token: &str) -> Result<Vec<Value>, String> {
    let auth = format!("Bearer {access_token}");
    let url = format!(
        "{GRAPH_BASE}/me/contacts?$top=200&$select=id,displayName,givenName,surname,emailAddresses,businessPhones,mobilePhone,companyName,jobTitle"
    );
    let resp = http
        .get_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| format!("Microsoft Graph contacts request failed: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Err(format!(
            "Microsoft Graph contacts denied (HTTP {}). Ensure Graph scopes are enabled and re-consent.",
            resp.status
        ));
    }
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph contacts error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph contacts JSON: {e}"))?;
    Ok(parsed
        .get("value")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

pub fn upsert_graph_contacts(
    conn: &Connection,
    account_id: i64,
    email: &str,
    items: Vec<Value>,
) -> Result<usize, String> {
    let ab_id = ensure_graph_address_book(conn, account_id, email)?;
    let mut synced = 0usize;
    for ct in items {
        let Some(gid) = ct
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let uid = format!("msgraph:{gid}");
        let display = ct
            .get("displayName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let given = ct
            .get("givenName")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let family = ct
            .get("surname")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let org = ct
            .get("companyName")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let title = ct
            .get("jobTitle")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let raw_vcard =
            format!("BEGIN:VCARD\r\nVERSION:4.0\r\nUID:{uid}\r\nFN:{display}\r\nEND:VCARD\r\n");
        conn.execute(
            "INSERT INTO contacts (address_book_id, uid, display_name, given_name, family_name, organization, title, raw_vcard)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(address_book_id, uid) DO UPDATE SET
                display_name = excluded.display_name,
                given_name = excluded.given_name,
                family_name = excluded.family_name,
                organization = excluded.organization,
                title = excluded.title,
                raw_vcard = excluded.raw_vcard",
            params![ab_id, uid, display, given, family, org, title, raw_vcard],
        )
        .map_err(|e| e.to_string())?;
        let cid: i64 = conn
            .query_row(
                "SELECT id FROM contacts WHERE address_book_id = ?1 AND uid = ?2",
                params![ab_id, uid],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM contact_addresses WHERE contact_id = ?1", [cid])
            .map_err(|e| e.to_string())?;
        if let Some(emails) = ct.get("emailAddresses").and_then(Value::as_array) {
            for (idx, em) in emails.iter().enumerate() {
                if let Some(addr) = em
                    .get("address")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let _ = conn.execute(
                        "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                         VALUES (?1, 'email', ?2, ?3, ?4)",
                        params![
                            cid,
                            addr,
                            em.get("name").and_then(Value::as_str),
                            i32::from(idx == 0)
                        ],
                    );
                }
            }
        }
        if let Some(phones) = ct.get("businessPhones").and_then(Value::as_array) {
            for ph in phones.iter().filter_map(Value::as_str) {
                let p = ph.trim();
                if !p.is_empty() {
                    let _ = conn.execute(
                        "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                         VALUES (?1, 'tel', ?2, 'work', 0)",
                        params![cid, p],
                    );
                }
            }
        }
        if let Some(mob) = ct
            .get("mobilePhone")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'tel', ?2, 'mobile', 0)",
                params![cid, mob],
            );
        }
        synced += 1;
    }
    Ok(synced)
}

pub(crate) fn load_graph_access_token(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<(String, String), String> {
    let account = writer
        .write_blocking(move |conn| Ok(lm_sync::setup::load_one(conn, account_id)))
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

    if lm_oauth::providers::for_imap_host(&account.host)
        != Some(lm_oauth::providers::Kind::Microsoft)
    {
        return Err("Account is not configured as an Exchange / Microsoft 365 account.".into());
    }

    let provider = writer
        .write_blocking(|conn| {
            Ok(crate::oauth_ipc::resolve_provider(
                Some(conn),
                lm_oauth::providers::Kind::Microsoft,
            ))
        })
        .map_err(|e| e.to_string())?
        .ok_or_else(|| {
            "No Microsoft OAuth client id is configured. Add it in Settings → Accounts → OAuth."
                .to_string()
        })?;

    let keyring = lm_sync::driver::KeyringCredentials::open()
        .map_err(|e| format!("could not open keyring: {e}"))?;
    let record = keyring
        .0
        .get(&account.secret_handle)
        .map_err(|e| format!("could not read OAuth token from keyring: {e}"))?
        .ok_or_else(|| "No OAuth token stored for this account; sign in again.".to_string())?;

    let access_token = match record {
        SecretRecord::OAuth {
            access,
            refresh,
            expires_at,
            ..
        } => {
            if lm_oauth::refresh_due(expires_at, now_utc) {
                let auth_host = provider
                    .token_url
                    .split("://")
                    .nth(1)
                    .and_then(|r| r.split('/').next())
                    .unwrap_or("login.microsoftonline.com");
                let auth_policy = EgressPolicy::new(EgressMode::Configured)
                    .with(auth_host, HostKind::Service)
                    .map_err(|e| e.to_string())?;
                let auth_http = HttpClient::new(auth_policy, Duration::from_secs(30))
                    .map_err(|e| e.to_string())?;
                let refreshed = lm_oauth::refresh(&auth_http, &provider, &refresh, now_utc)
                    .map_err(|e| format!("OAuth refresh failed: {e}"))?;
                let new_access = match &refreshed {
                    SecretRecord::OAuth { access, .. } => {
                        String::from_utf8_lossy(access.expose()).into_owned()
                    }
                    _ => return Err("unexpected credential record".into()),
                };
                keyring
                    .0
                    .put(&account.secret_handle, &refreshed)
                    .map_err(|e| format!("could not persist refreshed token: {e}"))?;
                new_access
            } else {
                String::from_utf8_lossy(access.expose()).into_owned()
            }
        }
        _ => {
            return Err(
                "Account does not use OAuth. Sign in with Microsoft Modern Auth first.".into(),
            )
        }
    };
    Ok((account.email, access_token))
}

/// Send an email directly via Microsoft Graph (`POST /v1.0/me/sendMail`).
pub fn send_graph_mail_blocking(
    writer: &lm_store::Writer,
    req: &GraphSendMailRequest,
    now_utc: i64,
) -> Result<(), String> {
    if req.to.iter().all(|s| s.trim().is_empty()) {
        return Err("At least one recipient is required.".into());
    }
    let (_email, access_token) = load_graph_access_token(writer, req.account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let body = serde_json::to_string(&build_send_mail_payload(req)).map_err(|e| e.to_string())?;
    let resp = http
        .post_json(
            &format!("{GRAPH_BASE}/me/sendMail"),
            &[("Authorization", auth.as_str())],
            &body,
        )
        .map_err(|e| format!("Microsoft Graph sendMail failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph sendMail error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Write back read/flag state to Microsoft Graph (`PATCH /v1.0/me/messages/{id}`).
pub fn update_graph_message_flags_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_message_id: &str,
    is_read: Option<bool>,
    is_flagged: Option<bool>,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let mut patch = serde_json::Map::new();
    if let Some(read) = is_read {
        patch.insert("isRead".into(), json!(read));
    }
    if let Some(flagged) = is_flagged {
        patch.insert(
            "flag".into(),
            json!({ "flagStatus": if flagged { "flagged" } else { "notFlagged" } }),
        );
    }
    let payload = Value::Object(patch).to_string();
    let resp = http
        .patch_json(
            &format!("{GRAPH_BASE}/me/messages/{graph_message_id}"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph flag update failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph flag update error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Create an event in Exchange Online via Microsoft Graph (`POST /v1.0/me/events`)
/// and store it locally immediately.
pub fn create_graph_event_blocking(
    writer: &lm_store::Writer,
    req: &GraphCreateEventRequest,
    now_utc: i64,
) -> Result<String, String> {
    let (email, access_token) = load_graph_access_token(writer, req.account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = json!({
        "subject": req.summary,
        "body": { "contentType": "Text", "content": req.description },
        "location": { "displayName": req.location },
        "isAllDay": req.is_all_day,
        "start": { "dateTime": format_graph_datetime(req.dtstart_utc, req.is_all_day), "timeZone": "UTC" },
        "end": { "dateTime": format_graph_datetime(req.dtend_utc.max(req.dtstart_utc), req.is_all_day), "timeZone": "UTC" },
    })
    .to_string();
    let resp = http
        .post_json(
            &format!("{GRAPH_BASE}/me/events"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph create event failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph create event error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let created: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph create event JSON: {e}"))?;
    let gid = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let account_id = req.account_id;
    let _ = writer.write_blocking(move |conn| {
        Ok(upsert_graph_events(
            conn,
            account_id,
            &email,
            vec![created],
            now_utc,
        ))
    });
    Ok(gid)
}

/// Move a message in Exchange Online via Microsoft Graph (`POST /v1.0/me/messages/{id}/move`).
pub fn move_graph_message_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_message_id: &str,
    destination_id: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let body = json!({ "destinationId": destination_id }).to_string();
    let resp = http
        .post_json(
            &format!("{GRAPH_BASE}/me/messages/{graph_message_id}/move"),
            &[("Authorization", auth.as_str())],
            &body,
        )
        .map_err(|e| format!("Microsoft Graph move message failed: {e}"))?;
    if resp.status >= 400 && resp.status != 404 {
        return Err(format!(
            "Microsoft Graph move message error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Permanently delete a message in Exchange Online via Microsoft Graph (`DELETE /v1.0/me/messages/{id}`).
pub fn delete_graph_message_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_message_id: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let resp = http
        .delete_json(
            &format!("{GRAPH_BASE}/me/messages/{graph_message_id}"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Microsoft Graph delete message failed: {e}"))?;
    if resp.status >= 400 && resp.status != 404 {
        return Err(format!(
            "Microsoft Graph delete message error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Update an existing event in Exchange Online via Microsoft Graph (`PATCH /v1.0/me/events/{id}`).
pub fn update_graph_event_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_event_id: &str,
    req: &GraphCreateEventRequest,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = json!({
        "subject": req.summary,
        "body": { "contentType": "Text", "content": req.description },
        "location": { "displayName": req.location },
        "isAllDay": req.is_all_day,
        "start": { "dateTime": format_graph_datetime(req.dtstart_utc, req.is_all_day), "timeZone": "UTC" },
        "end": { "dateTime": format_graph_datetime(req.dtend_utc.max(req.dtstart_utc), req.is_all_day), "timeZone": "UTC" },
    })
    .to_string();
    let resp = http
        .patch_json(
            &format!("{GRAPH_BASE}/me/events/{graph_event_id}"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph update event failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph update event error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Resolve `(account_id, graph_folder_id)` for a local mailbox synced via Microsoft Graph.
pub fn graph_mailbox_meta(conn: &Connection, mailbox_id: i64) -> Option<(i64, String)> {
    let (account_id, path): (i64, String) = conn
        .query_row(
            "SELECT account_id, path FROM mailboxes WHERE id = ?1",
            [mailbox_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    let fid = path.strip_prefix("graph:")?.trim();
    if fid.is_empty() {
        return None;
    }
    Some((account_id, fid.to_owned()))
}

/// True when `account_id` is an Exchange/Microsoft 365 account using Microsoft Graph.
pub fn is_graph_account(conn: &Connection, account_id: i64) -> bool {
    list_graph_account_ids(conn).contains(&account_id)
}

/// Create a mail folder in Exchange Online (`POST /v1.0/me/mailFolders` or
/// `/v1.0/me/mailFolders/{parent_id}/childFolders`) and update the local
/// mailbox's `path` to `graph:<remote_id>` so subsequent moves/renames sync.
pub fn create_graph_mail_folder_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    local_mailbox_id: i64,
    display_name: &str,
    parent_graph_folder_id: Option<&str>,
    now_utc: i64,
) -> Result<String, String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = json!({ "displayName": display_name }).to_string();
    let url = match parent_graph_folder_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(pid) => format!("{GRAPH_BASE}/me/mailFolders/{pid}/childFolders"),
        None => format!("{GRAPH_BASE}/me/mailFolders"),
    };
    let resp = http
        .post_json(&url, &[("Authorization", auth.as_str())], &payload)
        .map_err(|e| format!("Microsoft Graph create mailFolder failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph create mailFolder error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph create mailFolder JSON: {e}"))?;
    let fid = parsed
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Graph create mailFolder response missing id".to_string())?
        .to_owned();
    let remote_path = format!("graph:{fid}");
    let _ = writer.write_blocking(move |conn| {
        let _ = conn.execute(
            "UPDATE mailboxes SET path = ?2 WHERE id = ?1",
            params![local_mailbox_id, remote_path],
        );
        Ok(())
    });
    Ok(fid)
}

/// Rename a mail folder in Exchange Online (`PATCH /v1.0/me/mailFolders/{id}`).
pub fn rename_graph_mail_folder_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_folder_id: &str,
    new_display_name: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = json!({ "displayName": new_display_name }).to_string();
    let resp = http
        .patch_json(
            &format!("{GRAPH_BASE}/me/mailFolders/{graph_folder_id}"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph rename mailFolder failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph rename mailFolder error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Delete a mail folder in Exchange Online (`DELETE /v1.0/me/mailFolders/{id}`).
pub fn delete_graph_mail_folder_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_folder_id: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let resp = http
        .delete_json(
            &format!("{GRAPH_BASE}/me/mailFolders/{graph_folder_id}"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Microsoft Graph delete mailFolder failed: {e}"))?;
    if resp.status >= 400 && resp.status != 404 {
        return Err(format!(
            "Microsoft Graph delete mailFolder error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Parse Microsoft Graph `automaticRepliesSetting` JSON into our IPC DTO.
pub fn parse_graph_auto_replies(val: &Value) -> GraphAutoRepliesDto {
    let root = val.get("automaticRepliesSetting").unwrap_or(val);
    let status = root
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("disabled")
        .to_owned();
    let external_audience = root
        .get("externalAudience")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .to_owned();
    let scheduled_start_iso = root
        .get("scheduledStartDateTime")
        .and_then(|d| d.get("dateTime"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let scheduled_end_iso = root
        .get("scheduledEndDateTime")
        .and_then(|d| d.get("dateTime"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let internal_reply_message = root
        .get("internalReplyMessage")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let external_reply_message = root
        .get("externalReplyMessage")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    GraphAutoRepliesDto {
        status,
        external_audience,
        scheduled_start_iso,
        scheduled_end_iso,
        internal_reply_message,
        external_reply_message,
    }
}

/// Build the `PATCH /v1.0/me/mailboxSettings` JSON body for Automatic Replies.
pub fn build_graph_auto_replies_payload(cfg: &GraphAutoRepliesDto) -> Value {
    let status = match cfg.status.as_str() {
        "alwaysEnabled" | "scheduled" => cfg.status.as_str(),
        _ => "disabled",
    };
    let audience = match cfg.external_audience.as_str() {
        "none" | "contactsOnly" | "all" => cfg.external_audience.as_str(),
        _ => "all",
    };
    let mut setting = serde_json::Map::new();
    setting.insert("status".into(), json!(status));
    setting.insert("externalAudience".into(), json!(audience));
    setting.insert(
        "internalReplyMessage".into(),
        json!(cfg.internal_reply_message),
    );
    setting.insert(
        "externalReplyMessage".into(),
        json!(cfg.external_reply_message),
    );
    if status == "scheduled" {
        if let Some(s) = cfg
            .scheduled_start_iso
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            setting.insert(
                "scheduledStartDateTime".into(),
                json!({ "dateTime": s, "timeZone": "UTC" }),
            );
        }
        if let Some(e) = cfg
            .scheduled_end_iso
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            setting.insert(
                "scheduledEndDateTime".into(),
                json!({ "dateTime": e, "timeZone": "UTC" }),
            );
        }
    }
    json!({ "automaticRepliesSetting": Value::Object(setting) })
}

pub fn get_graph_auto_replies_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<GraphAutoRepliesDto, String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let resp = http
        .get_json(
            &format!("{GRAPH_BASE}/me/mailboxSettings/automaticRepliesSetting"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Microsoft Graph automatic replies fetch failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph automatic replies error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph automaticRepliesSetting JSON: {e}"))?;
    Ok(parse_graph_auto_replies(&parsed))
}

pub fn set_graph_auto_replies_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    cfg: &GraphAutoRepliesDto,
    now_utc: i64,
) -> Result<GraphAutoRepliesDto, String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = build_graph_auto_replies_payload(cfg).to_string();
    let resp = http
        .patch_json(
            &format!("{GRAPH_BASE}/me/mailboxSettings"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph automatic replies update failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph automatic replies update error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body).unwrap_or_else(|_| json!({}));
    if parsed.get("automaticRepliesSetting").is_some() {
        Ok(parse_graph_auto_replies(&parsed))
    } else {
        Ok(cfg.clone())
    }
}

/// Build the JSON payload for `POST/PATCH /v1.0/me/messages` (Exchange Online Drafts).
pub fn build_graph_draft_payload(draft: &GraphDraftPayload) -> Value {
    let map_recips = |list: &[String]| -> Vec<Value> {
        list.iter()
            .map(|s| crate::compose::extract_bare_email(s))
            .filter(|s| s.contains('@'))
            .map(|addr| json!({ "emailAddress": { "address": addr } }))
            .collect()
    };
    json!({
        "subject": draft.subject,
        "body": {
            "contentType": if draft.is_html { "HTML" } else { "Text" },
            "content": draft.body,
        },
        "toRecipients": map_recips(&draft.to),
        "ccRecipients": map_recips(&draft.cc),
        "bccRecipients": map_recips(&draft.bcc),
    })
}

fn graph_draft_kv_key(local_draft_id: i64) -> String {
    format!("graph_draft:{local_draft_id}")
}

/// Sync a local Compose draft to Exchange Online `Drafts` (`POST` on first save, `PATCH` on updates).
pub fn sync_graph_draft_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    local_draft_id: i64,
    draft: &GraphDraftPayload,
    now_utc: i64,
) -> Result<String, String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let key = graph_draft_kv_key(local_draft_id);
    let key_read = key.clone();
    let existing: Option<String> = writer
        .write_blocking(move |conn| {
            Ok(conn
                .query_row("SELECT value FROM app_kv WHERE key = ?1", [key_read], |r| {
                    r.get::<_, String>(0)
                })
                .optional()
                .ok()
                .flatten())
        })
        .map_err(|e| e.to_string())?;
    let existing_gid = existing.as_deref().and_then(|v| {
        let (acct_s, gid) = v.split_once(':')?;
        if acct_s.parse::<i64>().ok() == Some(account_id) && !gid.is_empty() {
            Some(gid.to_owned())
        } else {
            None
        }
    });
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = build_graph_draft_payload(draft).to_string();

    if let Some(gid) = existing_gid {
        let resp = http
            .patch_json(
                &format!("{GRAPH_BASE}/me/messages/{gid}"),
                &[("Authorization", auth.as_str())],
                &payload,
            )
            .map_err(|e| format!("Microsoft Graph update draft failed: {e}"))?;
        if resp.status < 400 {
            return Ok(gid);
        }
        if resp.status != 404 {
            return Err(format!(
                "Microsoft Graph update draft error (HTTP {}): {}",
                resp.status,
                resp.body.chars().take(240).collect::<String>()
            ));
        }
    }

    let resp = http
        .post_json(
            &format!("{GRAPH_BASE}/me/messages"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph create draft failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph create draft error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph create draft JSON: {e}"))?;
    let gid = parsed
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Graph create draft response missing id".to_string())?
        .to_owned();
    let val = format!("{account_id}:{gid}");
    let _ = writer.write_blocking(move |conn| {
        let _ = conn.execute(
            "INSERT INTO app_kv (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, val, now_utc],
        );
        Ok(())
    });
    Ok(gid)
}

/// Delete a remote Exchange Online draft linked to `local_draft_id`, if any.
pub fn delete_graph_draft_blocking(
    writer: &lm_store::Writer,
    local_draft_id: i64,
    now_utc: i64,
) -> Result<(), String> {
    let key = graph_draft_kv_key(local_draft_id);
    let existing: Option<String> = writer
        .write_blocking(move |conn| {
            let val: Option<String> = conn
                .query_row("SELECT value FROM app_kv WHERE key = ?1", [&key], |r| {
                    r.get(0)
                })
                .optional()
                .ok()
                .flatten();
            let _ = conn.execute("DELETE FROM app_kv WHERE key = ?1", [&key]);
            Ok(val)
        })
        .map_err(|e| e.to_string())?;
    let Some(val) = existing else {
        return Ok(());
    };
    let Some((acct_s, gid)) = val.split_once(':') else {
        return Ok(());
    };
    let Ok(account_id) = acct_s.parse::<i64>() else {
        return Ok(());
    };
    if gid.is_empty() {
        return Ok(());
    }
    delete_graph_message_blocking(writer, account_id, gid, now_utc)
}

/// Map an iCalendar PARTSTAT (`ACCEPTED` | `TENTATIVE` | `DECLINED`) to the Graph RSVP action path.
pub fn graph_rsvp_endpoint(partstat: &str) -> Option<&'static str> {
    match partstat.trim().to_ascii_uppercase().as_str() {
        "ACCEPTED" | "ACCEPT" => Some("accept"),
        "TENTATIVE" | "TENTATIVELYACCEPT" => Some("tentativelyAccept"),
        "DECLINED" | "DECLINE" => Some("decline"),
        _ => None,
    }
}

/// Find `(account_id, graph_event_id)` for a synced Microsoft Graph calendar event matching
/// an event saved or referenced by an iMIP email invite.
pub fn graph_event_meta_for_message(conn: &Connection, message_id: i64) -> Option<(i64, String)> {
    let (account_id, subject): (i64, String) = conn
        .query_row(
            "SELECT m.account_id, COALESCE(m.subject, '')
             FROM messages m
             WHERE m.id = ?1",
            [message_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    if !is_graph_account(conn, account_id) {
        return None;
    }
    let clean_subj = subject
        .trim()
        .trim_start_matches("Invitation:")
        .trim_start_matches("Updated invitation:")
        .trim();
    if clean_subj.is_empty() {
        return None;
    }
    let uid: String = conn
        .query_row(
            "SELECT e.uid
             FROM events e
             JOIN calendars c ON c.id = e.calendar_id
             WHERE c.account_id = ?1
               AND e.uid LIKE 'msgraph:%'
               AND lower(COALESCE(e.summary, '')) = lower(?2)
             ORDER BY e.dtstart_utc DESC
             LIMIT 1",
            params![account_id, clean_subj],
            |r| r.get(0),
        )
        .ok()?;
    let gid = uid.strip_prefix("msgraph:")?.trim();
    if gid.is_empty() {
        None
    } else {
        Some((account_id, gid.to_owned()))
    }
}

/// Send a native Microsoft Graph calendar RSVP (`POST /v1.0/me/events/{id}/{accept|tentativelyAccept|decline}`).
pub fn respond_graph_event_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_event_id: &str,
    partstat: &str,
    now_utc: i64,
) -> Result<(), String> {
    let Some(action) = graph_rsvp_endpoint(partstat) else {
        return Err(format!("unsupported RSVP status: {partstat}"));
    };
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = json!({ "sendResponse": true }).to_string();
    let resp = http
        .post_json(
            &format!("{GRAPH_BASE}/me/events/{graph_event_id}/{action}"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph calendar RSVP failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph calendar RSVP error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Resolve a local destination mailbox ID to a Graph folder ID or well-known folder name.
pub fn graph_dest_folder_id(conn: &Connection, dest_mailbox_id: i64) -> Option<String> {
    let (path, role): (String, Option<String>) = conn
        .query_row(
            "SELECT path, role FROM mailboxes WHERE id = ?1",
            [dest_mailbox_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    if let Some(fid) = path.strip_prefix("graph:") {
        if !fid.is_empty() {
            return Some(fid.to_owned());
        }
    }
    let well_known = match role.as_deref()? {
        "inbox" => "inbox",
        "archive" => "archive",
        "trash" => "deleteditems",
        "junk" => "junkemail",
        "drafts" => "drafts",
        "sent" => "sentitems",
        _ => return None,
    };
    Some(well_known.to_owned())
}

/// Delete an event in Exchange Online via Microsoft Graph (`DELETE /v1.0/me/events/{id}`).
pub fn delete_graph_event_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_event_id: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let resp = http
        .delete_json(
            &format!("{GRAPH_BASE}/me/events/{graph_event_id}"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Microsoft Graph delete event failed: {e}"))?;
    if resp.status >= 400 && resp.status != 404 {
        return Err(format!(
            "Microsoft Graph delete event error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Create a contact in Exchange Online via Microsoft Graph (`POST /v1.0/me/contacts`)
/// and store it locally immediately.
pub fn create_graph_contact_blocking(
    writer: &lm_store::Writer,
    req: &GraphCreateContactRequest,
    now_utc: i64,
) -> Result<String, String> {
    let (email, access_token) = load_graph_access_token(writer, req.account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let mut obj = serde_json::Map::new();
    obj.insert("displayName".into(), json!(req.display_name));
    if let Some(g) = req.given_name.as_deref().filter(|s| !s.trim().is_empty()) {
        obj.insert("givenName".into(), json!(g));
    }
    if let Some(f) = req.family_name.as_deref().filter(|s| !s.trim().is_empty()) {
        obj.insert("surname".into(), json!(f));
    }
    if let Some(em) = req.email.as_deref().filter(|s| !s.trim().is_empty()) {
        obj.insert(
            "emailAddresses".into(),
            json!([{ "address": em, "name": req.display_name }]),
        );
    }
    if let Some(ph) = req.phone.as_deref().filter(|s| !s.trim().is_empty()) {
        obj.insert("mobilePhone".into(), json!(ph));
    }
    if let Some(org) = req.organization.as_deref().filter(|s| !s.trim().is_empty()) {
        obj.insert("companyName".into(), json!(org));
    }
    let payload = Value::Object(obj).to_string();
    let resp = http
        .post_json(
            &format!("{GRAPH_BASE}/me/contacts"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph create contact failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph create contact error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let created: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph create contact JSON: {e}"))?;
    let gid = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let account_id = req.account_id;
    let _ = writer.write_blocking(move |conn| {
        Ok(upsert_graph_contacts(
            conn,
            account_id,
            &email,
            vec![created],
        ))
    });
    Ok(gid)
}

/// Build the JSON payload for `PATCH /v1.0/me/contacts/{id}` from local contact fields.
pub fn build_graph_contact_payload(req: &GraphUpdateContactRequest) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("displayName".into(), json!(req.display_name));
    obj.insert(
        "givenName".into(),
        req.given_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "surname".into(),
        req.family_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "companyName".into(),
        req.organization
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "jobTitle".into(),
        req.title
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    let email_arr: Vec<Value> = req
        .emails
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|addr| json!({ "address": addr, "name": req.display_name }))
        .collect();
    obj.insert("emailAddresses".into(), Value::Array(email_arr));
    let clean_phones: Vec<&str> = req
        .phones
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if let Some((first, rest)) = clean_phones.split_first() {
        obj.insert("mobilePhone".into(), json!(*first));
        obj.insert(
            "businessPhones".into(),
            Value::Array(rest.iter().map(|p| json!(*p)).collect()),
        );
    } else {
        obj.insert("mobilePhone".into(), Value::Null);
        obj.insert("businessPhones".into(), Value::Array(Vec::new()));
    }
    Value::Object(obj)
}

/// Resolve `(account_id, graph_contact_id)` for a contact stored in a Microsoft Graph address book.
pub fn graph_contact_meta(conn: &Connection, contact_id: i64) -> Option<(i64, String)> {
    let (uid, ab_url): (String, Option<String>) = conn
        .query_row(
            "SELECT c.uid, ab.url
             FROM contacts c
             JOIN address_books ab ON ab.id = c.address_book_id
             WHERE c.id = ?1",
            [contact_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    let gid = uid.strip_prefix("msgraph:")?.trim();
    if gid.is_empty() {
        return None;
    }
    let url = ab_url?;
    let acct_str = url.strip_prefix("https://graph.microsoft.com/v1.0/me/contacts#acct=")?;
    let account_id: i64 = acct_str.trim().parse().ok()?;
    Some((account_id, gid.to_owned()))
}

/// Update an existing contact in Exchange Online via Microsoft Graph (`PATCH /v1.0/me/contacts/{id}`).
pub fn update_graph_contact_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_contact_id: &str,
    req: &GraphUpdateContactRequest,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let payload = build_graph_contact_payload(req).to_string();
    let resp = http
        .patch_json(
            &format!("{GRAPH_BASE}/me/contacts/{graph_contact_id}"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Microsoft Graph update contact failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph update contact error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

/// Delete a contact in Exchange Online via Microsoft Graph (`DELETE /v1.0/me/contacts/{id}`).
pub fn delete_graph_contact_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    graph_contact_id: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {access_token}");
    let resp = http
        .delete_json(
            &format!("{GRAPH_BASE}/me/contacts/{graph_contact_id}"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Microsoft Graph delete contact failed: {e}"))?;
    if resp.status >= 400 && resp.status != 404 {
        return Err(format!(
            "Microsoft Graph delete contact error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

const MAX_GRAPH_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
const MAX_GRAPH_ATTACH_FETCH_PER_FOLDER: usize = 15;

pub fn fetch_graph_message_attachments(
    http: &HttpClient,
    access_token: &str,
    graph_message_id: &str,
) -> Result<Vec<Value>, String> {
    let auth = format!("Bearer {access_token}");
    let url = format!(
        "{GRAPH_BASE}/me/messages/{graph_message_id}/attachments?$select=id,name,contentType,size,isInline,contentId,contentBytes"
    );
    let resp = http
        .get_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| format!("Microsoft Graph attachments request failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Microsoft Graph attachments error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Graph attachments JSON: {e}"))?;
    Ok(parsed
        .get("value")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

pub fn download_graph_message_attachments_blocking(
    writer: &lm_store::Writer,
    blobs: &Blobs,
    account_id: i64,
    message_id: i64,
    now_utc: i64,
) -> Result<usize, String> {
    let graph_msg_id: Option<String> = writer
        .write_blocking(move |conn| {
            let rid: Option<String> = conn
                .query_row(
                    "SELECT remote_id FROM message_remote_ids
                      WHERE message_id = ?1 AND remote_id IS NOT NULL AND remote_id != ''
                      LIMIT 1",
                    params![message_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(lm_store::StoreError::Sql)?;
            Ok(rid)
        })
        .map_err(|e| e.to_string())?;
    let Some(gid) = graph_msg_id else {
        return Err("Message has no Microsoft Graph remote ID.".into());
    };
    let (_email, token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let items = fetch_graph_message_attachments(&http, &token, &gid)?;
    let blobs_c = blobs.clone();
    writer
        .write_blocking(move |conn| {
            Ok(upsert_graph_attachments(conn, &blobs_c, message_id, &items))
        })
        .map_err(|e| e.to_string())?
}

pub fn upsert_graph_attachments(
    conn: &Connection,
    blobs: &Blobs,
    message_id: i64,
    items: &[Value],
) -> Result<usize, String> {
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine as _;

    let mut stored = 0usize;
    for (idx, att) in items.iter().enumerate() {
        let Some(content_b64) = att
            .get("contentBytes")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        if let Some(declared) = att.get("size").and_then(Value::as_u64) {
            if declared as usize > MAX_GRAPH_ATTACHMENT_BYTES {
                continue;
            }
        }
        let Ok(bytes) = B64.decode(content_b64.as_bytes()) else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_GRAPH_ATTACHMENT_BYTES {
            continue;
        }
        let blob_hash = blobs.put(&bytes).map_err(|e| e.to_string())?;
        let part_path = format!("att:{idx}");
        let mime_type = att
            .get("contentType")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream");
        let filename = att
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let content_id = att
            .get("contentId")
            .and_then(Value::as_str)
            .map(|s| s.trim().trim_matches(['<', '>']))
            .filter(|s| !s.is_empty());
        let is_inline = att
            .get("isInline")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let disposition = if is_inline { "inline" } else { "attachment" };
        let size_bytes = bytes.len() as i64;
        conn.execute(
            "INSERT INTO message_parts (message_id, part_path, mime_type, filename, content_id, disposition, size_bytes, blob_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(message_id, part_path) DO UPDATE SET
                mime_type = excluded.mime_type,
                filename = excluded.filename,
                content_id = excluded.content_id,
                disposition = excluded.disposition,
                size_bytes = excluded.size_bytes,
                blob_hash = excluded.blob_hash",
            params![
                message_id,
                part_path,
                mime_type,
                filename,
                content_id,
                disposition,
                size_bytes,
                blob_hash,
            ],
        )
        .map_err(|e| e.to_string())?;
        stored += 1;
    }
    Ok(stored)
}

/// Returns enabled Exchange / Microsoft 365 account IDs when Microsoft Graph is enabled.
pub fn list_graph_account_ids(conn: &Connection) -> Vec<i64> {
    if !crate::oauth_ipc::microsoft_graph_enabled(conn) {
        return Vec::new();
    }
    let Ok(mut stmt) = conn.prepare("SELECT id FROM accounts WHERE enabled = 1 ORDER BY id") else {
        return Vec::new();
    };
    let ids: Vec<i64> = stmt
        .query_map([], |r| r.get(0))
        .ok()
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default();
    ids.into_iter()
        .filter(|&id| {
            lm_sync::setup::load_one(conn, id).ok().is_some_and(|a| {
                lm_oauth::providers::for_imap_host(&a.host)
                    == Some(lm_oauth::providers::Kind::Microsoft)
            })
        })
        .collect()
}

/// Finds `(account_id, remote_id)` Graph targets for messages synced from `graph:*` mailboxes.
pub fn graph_remote_targets_for_messages(
    conn: &Connection,
    message_ids: &[i64],
) -> Vec<(i64, String)> {
    if message_ids.is_empty() {
        return Vec::new();
    }
    let placeholders = std::iter::repeat_n("?", message_ids.len())
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT DISTINCT m.account_id, r.remote_id
         FROM messages m
         JOIN message_remote_ids r ON r.message_id = m.id
         JOIN mailboxes mb ON mb.id = r.mailbox_id
         WHERE mb.path LIKE 'graph:%'
           AND r.remote_id IS NOT NULL
           AND r.remote_id != ''
           AND m.id IN ({placeholders})"
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let params = rusqlite::params_from_iter(message_ids.iter().copied());
    stmt.query_map(params, |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })
    .ok()
    .map(|rows| rows.filter_map(Result::ok).collect())
    .unwrap_or_default()
}

/// Blocking entry point run inside `spawn_blocking` to sync Microsoft Graph
/// Mail folders/messages (plus attachments), Calendar, and Contacts for one account.
pub fn sync_account_blocking(
    writer: &lm_store::Writer,
    blobs: &Blobs,
    account_id: i64,
    now_utc: i64,
) -> Result<GraphSyncResultDto, String> {
    let (email, access_token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;

    let saved_delta_links = writer
        .write_blocking(move |conn| Ok(load_graph_delta_links(conn, account_id)))
        .map_err(|e| e.to_string())?;

    struct GraphFolderBatch {
        fid: String,
        parent_fid: Option<String>,
        name: String,
        messages: Vec<Value>,
        deleted_ids: Vec<String>,
        next_delta_link: Option<String>,
        reset_needed: bool,
    }

    let mut folder_batches: Vec<GraphFolderBatch> = Vec::new();
    let mut inbox_checked = false;
    let mut inbox_messages_seen = 0usize;
    if let Ok(folders) = fetch_graph_mail_folders(&http, &access_token) {
        inbox_checked = true;
        for f in folders {
            let Some(fid) = f
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let name = f
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or("Folder")
                .to_owned();
            let saved_link = saved_delta_links.get(fid).map(String::as_str);
            let delta = match fetch_graph_folder_delta(&http, &access_token, fid, saved_link) {
                Ok(d) => d,
                Err(_) => GraphFolderDeltaResult {
                    messages: fetch_graph_folder_messages(&http, &access_token, fid)
                        .unwrap_or_default(),
                    deleted_ids: Vec::new(),
                    next_delta_link: None,
                    reset_needed: false,
                },
            };
            if map_graph_folder_role(&name) == Some("inbox") {
                inbox_messages_seen = delta.messages.len();
            }
            let parent_fid = f
                .get("parentFolderId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            folder_batches.push(GraphFolderBatch {
                fid: fid.to_owned(),
                parent_fid,
                name,
                messages: delta.messages,
                deleted_ids: delta.deleted_ids,
                next_delta_link: delta.next_delta_link,
                reset_needed: delta.reset_needed,
            });
        }
    }

    let raw_events = fetch_graph_calendar(&http, &access_token)?;
    let raw_contacts = fetch_graph_contacts(&http, &access_token)?;

    // Collect candidate messages needing attachment download (no `att:%` rows yet).
    let mut attach_candidates: Vec<(String, String)> = Vec::new();
    for fb in &folder_batches {
        let mut count = 0usize;
        for msg in &fb.messages {
            if count >= MAX_GRAPH_ATTACH_FETCH_PER_FOLDER {
                break;
            }
            let has_att = msg
                .get("hasAttachments")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !has_att {
                continue;
            }
            let Some(gid) = msg
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            attach_candidates.push((fb.fid.clone(), gid.to_owned()));
            count += 1;
        }
    }

    struct GraphSyncBatch {
        folders_synced: usize,
        messages_synced: usize,
        events_synced: usize,
        contacts_synced: usize,
        need_attach: Vec<(i64, String)>,
    }

    let blobs_clone = blobs.clone();
    let synced: Result<GraphSyncBatch, String> = writer
        .write_blocking(move |conn| {
            let res = (|| -> Result<GraphSyncBatch, String> {
                let folders_synced = folder_batches.len();
                let mut messages_synced = 0usize;
                for fb in folder_batches {
                    let (_mb_id, n) = upsert_graph_mail_with_parent(
                        conn,
                        &blobs_clone,
                        account_id,
                        &fb.fid,
                        &fb.name,
                        fb.parent_fid.as_deref(),
                        &fb.messages,
                        now_utc,
                    )?;
                    messages_synced += n;
                    let _ =
                        apply_graph_removed_messages(conn, account_id, &fb.fid, &fb.deleted_ids);
                    if let Some(dl) = fb.next_delta_link.as_deref() {
                        let _ = save_graph_delta_link(conn, account_id, &fb.fid, dl, now_utc);
                    } else if fb.reset_needed {
                        let _ = clear_graph_delta_link(conn, account_id, &fb.fid);
                    }
                }
                let mut need_attach: Vec<(i64, String)> = Vec::new();
                for (_fid, gid) in attach_candidates {
                    let row: Option<i64> = conn
                        .query_row(
                            "SELECT r.message_id
                             FROM message_remote_ids r
                             JOIN mailboxes mb ON mb.id = r.mailbox_id
                             WHERE mb.path LIKE 'graph:%' AND r.remote_id = ?1
                               AND NOT EXISTS (
                                   SELECT 1 FROM message_parts mp
                                   WHERE mp.message_id = r.message_id AND mp.part_path LIKE 'att:%'
                               )
                             LIMIT 1",
                            [&gid],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some(mid) = row {
                        need_attach.push((mid, gid));
                    }
                }
                let e = upsert_graph_events(conn, account_id, &email, raw_events, now_utc)?;
                let c = upsert_graph_contacts(conn, account_id, &email, raw_contacts)?;
                Ok(GraphSyncBatch {
                    folders_synced,
                    messages_synced,
                    events_synced: e,
                    contacts_synced: c,
                    need_attach,
                })
            })();
            Ok(res)
        })
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string());
    let batch = synced?;
    let GraphSyncBatch {
        folders_synced,
        messages_synced,
        events_synced,
        contacts_synced,
        need_attach,
    } = batch;

    // Download attachments over HTTP outside write_blocking.
    let mut fetched_attachments: Vec<(i64, Vec<Value>)> = Vec::new();
    for (mid, gid) in need_attach {
        if let Ok(items) = fetch_graph_message_attachments(&http, &access_token, &gid) {
            if !items.is_empty() {
                fetched_attachments.push((mid, items));
            }
        }
    }
    if !fetched_attachments.is_empty() {
        let blobs_att = blobs.clone();
        let _ = writer.write_blocking(move |conn| {
            for (mid, items) in fetched_attachments {
                let _ = upsert_graph_attachments(conn, &blobs_att, mid, &items);
            }
            Ok(())
        });
    }

    let tasks_synced =
        sync_graph_tasks_with_http(writer, &http, &access_token, account_id, now_utc);

    Ok(GraphSyncResultDto {
        account_id,
        folders_synced,
        messages_synced,
        events_synced,
        contacts_synced,
        inbox_checked,
        inbox_messages_seen,
        detail: if tasks_synced > 0 {
            format!(
                "Synced {folders_synced} mail folders ({messages_synced} messages), {events_synced} calendar events, {contacts_synced} contacts, and {tasks_synced} tasks via Microsoft Graph"
            )
        } else {
            format!(
                "Synced {folders_synced} mail folders ({messages_synced} messages), {events_synced} calendar events, and {contacts_synced} contacts via Microsoft Graph"
            )
        },
    })
}

fn sync_graph_tasks_with_http(
    writer: &lm_store::Writer,
    http: &HttpClient,
    access_token: &str,
    account_id: i64,
    now_utc: i64,
) -> usize {
    let auth = format!("Bearer {access_token}");
    let Ok(lists_resp) = http.get_json(
        &format!("{GRAPH_BASE}/me/todo/lists"),
        &[("Authorization", auth.as_str())],
    ) else {
        return 0;
    };
    if lists_resp.status == 401 || lists_resp.status == 403 || lists_resp.status >= 400 {
        return 0;
    }
    let Ok(lists_val) = serde_json::from_str::<Value>(&lists_resp.body) else {
        return 0;
    };
    let Some(lists) = lists_val.get("value").and_then(Value::as_array) else {
        return 0;
    };
    let mut total = 0usize;
    for list in lists {
        let Some(list_id) = list
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let list_name = list
            .get("displayName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("To Do")
            .to_string();
        let list_url = format!("{GRAPH_BASE}/me/todo/lists/{list_id}");
        let list_uuid = format!("mstodo:{account_id}:{list_id}");
        let local_list_id: Option<i64> = writer
            .write_blocking(move |conn| {
                let existing: Option<i64> = conn
                    .query_row(
                        "SELECT id FROM calendars WHERE uuid = ?1 LIMIT 1",
                        [&list_uuid],
                        |r| r.get(0),
                    )
                    .optional()
                    .ok()
                    .flatten();
                let cid = if let Some(id) = existing {
                    let _ = conn.execute(
                        "UPDATE calendars SET name = ?1, url = ?2 WHERE id = ?3",
                        params![list_name, list_url, id],
                    );
                    id
                } else {
                    conn.execute(
                        "INSERT INTO calendars (account_id, uuid, name, colour, url, kind, read_only, visible)
                         VALUES (?1, ?2, ?3, '#0078D4', ?4, 'ms_todo', 0, 0)",
                        params![account_id, list_uuid, list_name, list_url],
                    )
                    .map_err(lm_store::StoreError::Sql)?;
                    conn.last_insert_rowid()
                };
                Ok(Some(cid))
            })
            .ok()
            .flatten();
        let Some(cal_id) = local_list_id else {
            continue;
        };
        let Ok(tasks_resp) = http.get_json(
            &format!("{GRAPH_BASE}/me/todo/lists/{list_id}/tasks?$top=100"),
            &[("Authorization", auth.as_str())],
        ) else {
            continue;
        };
        if tasks_resp.status >= 400 {
            continue;
        }
        let Ok(tasks_val) = serde_json::from_str::<Value>(&tasks_resp.body) else {
            continue;
        };
        let Some(items) = tasks_val.get("value").and_then(Value::as_array).cloned() else {
            continue;
        };
        let list_id_owned = list_id.to_string();
        let synced = writer
            .write_blocking(move |conn| {
                let mut count = 0usize;
                for item in items {
                    let Some(tid) = item.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    let title = item
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("(Untitled task)");
                    let notes = item
                        .get("body")
                        .and_then(|b| b.get("content"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let completed = item
                        .get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.eq_ignore_ascii_case("completed"));
                    let status = if completed { "COMPLETED" } else { "NEEDS-ACTION" };
                    let priority = match item.get("importance").and_then(Value::as_str) {
                        Some("high") => 1,
                        Some("low") => 9,
                        _ => 5,
                    };
                    let due_utc = item
                        .get("dueDateTime")
                        .and_then(|d| d.get("dateTime"))
                        .and_then(Value::as_str)
                        .and_then(|s| crate::google_sync::parse_google_task_due(Some(s)));
                    let completed_utc = if completed { Some(now_utc) } else { None };
                    let uid = format!("mstodo:{list_id_owned}:{tid}");
                    let remote_href = format!("{list_id_owned}/{tid}");
                    let _ = conn.execute(
                        "INSERT INTO tasks
                           (calendar_id, uid, remote_href, etag, summary, description, status,
                            priority, due_utc, completed_utc, is_all_day, rrule, created_at, updated_at)
                         VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, ?7, ?8, ?9, 1, NULL, ?10, ?10)
                         ON CONFLICT(uid) DO UPDATE SET
                           calendar_id = excluded.calendar_id,
                           remote_href = excluded.remote_href,
                           summary = excluded.summary,
                           description = excluded.description,
                           status = excluded.status,
                           priority = excluded.priority,
                           due_utc = excluded.due_utc,
                           completed_utc = COALESCE(excluded.completed_utc, tasks.completed_utc),
                           updated_at = excluded.updated_at",
                        params![
                            cal_id,
                            uid,
                            remote_href,
                            title,
                            notes,
                            status,
                            priority,
                            due_utc,
                            completed_utc,
                            now_utc,
                        ],
                    );
                    count += 1;
                }
                Ok(count)
            })
            .unwrap_or(0);
        total += synced;
    }
    total
}

pub fn push_graph_task_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    task_id: i64,
    now_utc: i64,
) -> Result<(), String> {
    struct GraphTaskPushMeta {
        cal_url: String,
        remote_href: Option<String>,
        summary: String,
        description: String,
        status: String,
        priority: i32,
        due_utc: Option<i64>,
    }
    let meta: Option<GraphTaskPushMeta> = writer
        .write_blocking(move |conn| {
            let row = conn
                .query_row(
                    "SELECT COALESCE(c.url, ''), t.remote_href, t.summary, t.description, t.status, t.priority, t.due_utc
                       FROM tasks t
                       JOIN calendars c ON c.id = t.calendar_id
                      WHERE t.id = ?1 AND c.kind = 'ms_todo'",
                    [task_id],
                    |r| {
                        Ok(GraphTaskPushMeta {
                            cal_url: r.get(0)?,
                            remote_href: r.get(1)?,
                            summary: r.get(2)?,
                            description: r.get(3)?,
                            status: r.get(4)?,
                            priority: r.get(5)?,
                            due_utc: r.get(6)?,
                        })
                    },
                )
                .optional()
                .ok()
                .flatten();
            Ok(row)
        })
        .map_err(|e| e.to_string())?;
    let Some(GraphTaskPushMeta {
        cal_url,
        remote_href,
        summary,
        description,
        status,
        priority,
        due_utc,
    }) = meta
    else {
        return Ok(());
    };
    let Some(list_id) = cal_url.rsplit('/').next().filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let (_email, token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {token}");
    let importance = if (1..=4).contains(&priority) {
        "high"
    } else if priority >= 6 {
        "low"
    } else {
        "normal"
    };
    let mut payload = json!({
        "title": summary,
        "body": { "contentType": "text", "content": description },
        "status": if status == "COMPLETED" { "completed" } else { "notStarted" },
        "importance": importance,
    });
    if let Some(d) = due_utc {
        if let Ok(ts) = jiff::Timestamp::from_second(d) {
            payload["dueDateTime"] = json!({
                "dateTime": ts.strftime("%Y-%m-%dT00:00:00.0000000").to_string(),
                "timeZone": "UTC"
            });
        }
    }
    let existing_tid = remote_href
        .as_deref()
        .and_then(|h| h.rsplit_once('/').map(|(_, tid)| tid.to_string()));
    let resp = if let Some(tid) = existing_tid {
        http.patch_json(
            &format!("{GRAPH_BASE}/me/todo/lists/{list_id}/tasks/{tid}"),
            &[("Authorization", auth.as_str())],
            &payload.to_string(),
        )
    } else {
        http.post_json(
            &format!("{GRAPH_BASE}/me/todo/lists/{list_id}/tasks"),
            &[("Authorization", auth.as_str())],
            &payload.to_string(),
        )
    }
    .map_err(|e| e.to_string())?;
    if resp.status < 300 {
        if let Ok(val) = serde_json::from_str::<Value>(&resp.body) {
            if let Some(new_tid) = val.get("id").and_then(Value::as_str) {
                let new_href = format!("{list_id}/{new_tid}");
                let _ = writer.write_blocking(move |conn| {
                    let _ = conn.execute(
                        "UPDATE tasks SET remote_href = ?1 WHERE id = ?2",
                        params![new_href, task_id],
                    );
                    Ok(())
                });
            }
        }
    }
    Ok(())
}

pub fn delete_graph_task_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    remote_href: &str,
    now_utc: i64,
) -> Result<(), String> {
    let Some((list_id, tid)) = remote_href.rsplit_once('/') else {
        return Ok(());
    };
    let (_email, token) = load_graph_access_token(writer, account_id, now_utc)?;
    let http = build_graph_http()?;
    let auth = format!("Bearer {token}");
    let _ = http.delete_json(
        &format!("{GRAPH_BASE}/me/todo/lists/{list_id}/tasks/{tid}"),
        &[("Authorization", auth.as_str())],
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_graph_utc_and_all_day_datetimes() {
        let dt =
            serde_json::json!({ "dateTime": "2026-12-22T18:30:00.0000000", "timeZone": "UTC" });
        let ts = parse_graph_datetime(Some(&dt), false).expect("timestamp");
        assert!(ts > 1_700_000_000);

        let all_day =
            serde_json::json!({ "dateTime": "2026-12-25T00:00:00.0000000", "timeZone": "UTC" });
        let ts2 = parse_graph_datetime(Some(&all_day), true).expect("all-day timestamp");
        assert!(ts2 > ts);
    }

    #[test]
    fn maps_graph_well_known_folder_roles() {
        assert_eq!(map_graph_folder_role("Inbox"), Some("inbox"));
        assert_eq!(map_graph_folder_role("Sent Items"), Some("sent"));
        assert_eq!(map_graph_folder_role("Drafts"), Some("drafts"));
        assert_eq!(map_graph_folder_role("Archive"), Some("archive"));
        assert_eq!(map_graph_folder_role("Deleted Items"), Some("trash"));
        assert_eq!(map_graph_folder_role("Junk Email"), Some("junk"));
        assert_eq!(map_graph_folder_role("Projects"), None);
    }

    #[test]
    fn builds_graph_sendmail_payload_with_recipients() {
        let req = GraphSendMailRequest {
            account_id: 1,
            to: vec!["alice@example.com".into()],
            cc: vec!["bob@example.com".into()],
            bcc: vec![],
            subject: "Hello".into(),
            body: "<p>Hi</p>".into(),
            is_html: true,
        };
        let payload = build_send_mail_payload(&req);
        assert_eq!(payload["message"]["subject"], "Hello");
        assert_eq!(payload["message"]["body"]["contentType"], "HTML");
        assert_eq!(
            payload["message"]["toRecipients"][0]["emailAddress"]["address"],
            "alice@example.com"
        );
        assert_eq!(
            payload["message"]["ccRecipients"][0]["emailAddress"]["address"],
            "bob@example.com"
        );
        assert_eq!(payload["saveToSentItems"], true);
    }

    #[test]
    fn upserts_graph_mail_idempotently_and_stores_body_blob() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let blobs = Blobs::open(dir.path().join("blobs")).expect("blobs");
        let conn = store.conn();

        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-gr-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("insert account");
        let account_id = conn.last_insert_rowid();

        let msgs = vec![json!({
            "id": "g-msg-1",
            "internetMessageId": "<abc123@corp.test>",
            "subject": "Quarterly Plan",
            "bodyPreview": "See attached plan",
            "body": { "contentType": "html", "content": "<p>See attached plan</p>" },
            "from": { "emailAddress": { "name": "Alice", "address": "alice@corp.test" } },
            "toRecipients": [{ "emailAddress": { "name": "Me", "address": "me@corp.test" } }],
            "receivedDateTime": "2026-12-22T12:00:00Z",
            "isRead": false,
            "isDraft": false,
            "flag": { "flagStatus": "flagged" },
            "hasAttachments": true
        })];

        let (mb1, n1) = upsert_graph_mail(
            conn,
            &blobs,
            account_id,
            "inbox-id",
            "Inbox",
            &msgs,
            1_700_000_000,
        )
        .expect("upsert 1");
        assert_eq!(n1, 1);

        let (mb2, n2) = upsert_graph_mail(
            conn,
            &blobs,
            account_id,
            "inbox-id",
            "Inbox",
            &msgs,
            1_700_000_100,
        )
        .expect("upsert 2");
        assert_eq!(mb1, mb2);
        assert_eq!(n2, 1);

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
            .expect("count");
        let part_hash: String = conn
            .query_row(
                "SELECT blob_hash FROM message_parts WHERE part_path = '1'",
                [],
                |r| r.get(0),
            )
            .expect("hash");
        let role: String = conn
            .query_row("SELECT role FROM mailboxes WHERE id = ?1", [mb1], |r| {
                r.get(0)
            })
            .expect("role");
        assert_eq!(count, 1);
        assert_eq!(role, "inbox");
        assert!(!part_hash.is_empty());
    }

    #[test]
    fn upsert_graph_attachments_stores_blob_and_part_row() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let blobs = Blobs::open(dir.path().join("blobs")).expect("blobs");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-ga-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        let (_mb, _) = upsert_graph_mail(
            conn,
            &blobs,
            acct,
            "inbox-id",
            "Inbox",
            &[json!({
                "id": "g-att-msg",
                "subject": "Drawing",
                "bodyPreview": "Attached",
                "body": { "contentType": "text", "content": "Attached" },
                "from": { "emailAddress": { "address": "a@corp.test" } },
                "hasAttachments": true
            })],
            1000,
        )
        .expect("upsert mail");
        let mid: i64 = conn
            .query_row("SELECT id FROM messages LIMIT 1", [], |r| r.get(0))
            .expect("mid");

        use base64::engine::general_purpose::STANDARD as B64;
        use base64::Engine as _;
        let items = vec![json!({
            "id": "att-1",
            "name": "spec.txt",
            "contentType": "text/plain",
            "size": 11,
            "isInline": false,
            "contentBytes": B64.encode(b"hello world")
        })];
        let n = upsert_graph_attachments(conn, &blobs, mid, &items).expect("upsert att");
        assert_eq!(n, 1);

        let (fname, hash): (String, String) = conn
            .query_row(
                "SELECT filename, blob_hash FROM message_parts WHERE part_path = 'att:0'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("part row");
        assert_eq!(fname, "spec.txt");
        assert!(!hash.is_empty());
    }

    #[test]
    fn finds_graph_remote_targets_for_flag_writeback() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let blobs = Blobs::open(dir.path().join("blobs")).expect("blobs");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-gf-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        upsert_graph_mail(
            conn,
            &blobs,
            acct,
            "inbox-id",
            "Inbox",
            &[json!({
                "id": "graph-remote-42",
                "subject": "Flag me",
                "bodyPreview": "hi",
                "body": { "contentType": "text", "content": "hi" },
                "from": { "emailAddress": { "address": "a@corp.test" } }
            })],
            1000,
        )
        .expect("upsert");
        let mid: i64 = conn
            .query_row("SELECT id FROM messages LIMIT 1", [], |r| r.get(0))
            .expect("mid");

        let targets = graph_remote_targets_for_messages(conn, &[mid]);
        assert_eq!(targets, vec![(acct, "graph-remote-42".to_string())]);
    }

    #[test]
    fn resolves_graph_destination_folder_ids_and_well_known_roles() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-gd-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, role, subscribed) VALUES (?1, 'Projects', 'graph:folder-xyz', NULL, 1)",
            [acct],
        )
        .expect("custom");
        let custom_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, role, subscribed) VALUES (?1, 'Trash', 'Trash', 'trash', 1)",
            [acct],
        )
        .expect("trash");
        let trash_id = conn.last_insert_rowid();
        assert_eq!(
            graph_dest_folder_id(conn, custom_id).as_deref(),
            Some("folder-xyz")
        );
        assert_eq!(
            graph_dest_folder_id(conn, trash_id).as_deref(),
            Some("deleteditems")
        );
    }

    #[test]
    fn builds_graph_contact_update_payload_and_resolves_meta() {
        let payload = build_graph_contact_payload(&GraphUpdateContactRequest {
            display_name: "Ada Lovelace".into(),
            given_name: Some("Ada".into()),
            family_name: Some("Lovelace".into()),
            organization: Some("Analytical Co".into()),
            title: Some("Chief Architect".into()),
            emails: vec!["ada@analytical.test".into()],
            phones: vec!["+1-555-0100".into(), "+1-555-0199".into()],
        });
        assert_eq!(payload["displayName"], "Ada Lovelace");
        assert_eq!(payload["surname"], "Lovelace");
        assert_eq!(payload["companyName"], "Analytical Co");
        assert_eq!(payload["jobTitle"], "Chief Architect");
        assert_eq!(
            payload["emailAddresses"][0]["address"],
            "ada@analytical.test"
        );
        assert_eq!(payload["mobilePhone"], "+1-555-0100");
        assert_eq!(payload["businessPhones"][0], "+1-555-0199");

        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-gc-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        upsert_graph_contacts(
            conn,
            acct,
            "me@corp.test",
            vec![json!({
                "id": "g-contact-99",
                "displayName": "Ada Lovelace",
                "emailAddresses": [{ "address": "ada@analytical.test" }]
            })],
        )
        .expect("upsert contact");
        let cid: i64 = conn
            .query_row("SELECT id FROM contacts LIMIT 1", [], |r| r.get(0))
            .expect("cid");
        assert_eq!(
            graph_contact_meta(conn, cid),
            Some((acct, "g-contact-99".to_string()))
        );
    }

    #[test]
    fn parses_graph_delta_page_and_persists_delta_links_and_removals() {
        let page = json!({
            "value": [
                { "id": "m-1", "subject": "New" },
                { "id": "m-2", "@removed": { "reason": "deleted" } }
            ],
            "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc123"
        });
        let (upserts, removed, next_link, delta_link) = parse_graph_delta_page(&page);
        assert_eq!(upserts.len(), 1);
        assert_eq!(removed, vec!["m-2".to_string()]);
        assert!(next_link.is_none());
        assert_eq!(
            delta_link.as_deref(),
            Some("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc123")
        );

        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let blobs = Blobs::open(dir.path().join("blobs")).expect("blobs");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-dl-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        let dl = delta_link.unwrap();
        save_graph_delta_link(conn, acct, "inbox-id", &dl, 1000).expect("save delta");
        let loaded = load_graph_delta_links(conn, acct);
        assert_eq!(
            loaded.get("inbox-id").map(String::as_str),
            Some(dl.as_str())
        );

        upsert_graph_mail(
            conn,
            &blobs,
            acct,
            "inbox-id",
            "Inbox",
            &[json!({
                "id": "m-2",
                "subject": "To Remove",
                "bodyPreview": "bye",
                "body": { "contentType": "text", "content": "bye" },
                "from": { "emailAddress": { "address": "a@corp.test" } }
            })],
            1000,
        )
        .expect("upsert");
        let removed_n = apply_graph_removed_messages(conn, acct, "inbox-id", &["m-2".to_string()])
            .expect("apply removed");
        assert_eq!(removed_n, 1);
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
            .expect("count");
        assert_eq!(remaining, 0);

        clear_graph_delta_link(conn, acct, "inbox-id").expect("clear delta");
        assert!(load_graph_delta_links(conn, acct).is_empty());
    }

    #[test]
    fn resolves_graph_mailbox_meta_only_for_graph_paths() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-gm-1', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, subscribed) VALUES (?1, 'Clients', 'graph:fld-77', 1)",
            [acct],
        )
        .expect("graph mb");
        let g_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO mailboxes (account_id, name, path, subscribed) VALUES (?1, 'Local', 'Local', 1)",
            [acct],
        )
        .expect("local mb");
        let l_id = conn.last_insert_rowid();
        assert_eq!(
            graph_mailbox_meta(conn, g_id),
            Some((acct, "fld-77".into()))
        );
        assert_eq!(graph_mailbox_meta(conn, l_id), None);
    }

    #[test]
    fn builds_and_parses_graph_auto_replies_draft_and_rsvp() {
        let cfg = GraphAutoRepliesDto {
            status: "scheduled".into(),
            external_audience: "contactsOnly".into(),
            scheduled_start_iso: Some("2026-12-24T00:00:00".into()),
            scheduled_end_iso: Some("2026-12-28T00:00:00".into()),
            internal_reply_message: "Out on holiday".into(),
            external_reply_message: "Away until Dec 28".into(),
        };
        let payload = build_graph_auto_replies_payload(&cfg);
        let parsed = parse_graph_auto_replies(&payload);
        assert_eq!(parsed, cfg);

        let draft = build_graph_draft_payload(&GraphDraftPayload {
            to: vec!["Alice <alice@example.com>".into()],
            cc: vec!["bob@example.com".into()],
            bcc: vec![],
            subject: "Draft plan".into(),
            body: "<p>Hello</p>".into(),
            is_html: true,
        });
        assert_eq!(draft["subject"], "Draft plan");
        assert_eq!(draft["body"]["contentType"], "HTML");
        assert_eq!(
            draft["toRecipients"][0]["emailAddress"]["address"],
            "alice@example.com"
        );
        assert_eq!(
            draft["ccRecipients"][0]["emailAddress"]["address"],
            "bob@example.com"
        );

        assert_eq!(graph_rsvp_endpoint("ACCEPTED"), Some("accept"));
        assert_eq!(graph_rsvp_endpoint("TENTATIVE"), Some("tentativelyAccept"));
        assert_eq!(graph_rsvp_endpoint("DECLINED"), Some("decline"));
        assert_eq!(graph_rsvp_endpoint("UNKNOWN"), None);
    }

    #[test]
    fn upsert_graph_mail_with_parent_links_subfolder_and_omits_system_role() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("store.db")).expect("store");
        let blobs = Blobs::open(dir.path().join("blobs")).expect("blobs");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-gm-sub', 'Work', 'me@corp.test', 'imap', '{}', 'h1', '{}', '{}', 1000, 1000)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();

        let (parent_id, _) = upsert_graph_mail_with_parent(
            conn,
            &blobs,
            acct,
            "fld-parent",
            "Projects",
            None,
            &[],
            1000,
        )
        .expect("parent");
        let (child_id, _) = upsert_graph_mail_with_parent(
            conn,
            &blobs,
            acct,
            "fld-child",
            "Archive",
            Some("fld-parent"),
            &[],
            1000,
        )
        .expect("child");

        let (got_parent, got_role): (Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT parent_id, role FROM mailboxes WHERE id = ?1",
                [child_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("query child");
        assert_eq!(got_parent, Some(parent_id));
        assert_eq!(
            got_role, None,
            "nested subfolder named 'Archive' must not be promoted to system Archive role"
        );
    }
}
