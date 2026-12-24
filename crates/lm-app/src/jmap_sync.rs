//! Native JMAP (RFC 8620 / RFC 8621) session discovery, mailbox listing,
//! mail sync, blob download, mutation write-back, and email submission
//! for Fastmail, Stalwart, Cyrus, and compatible JMAP mail servers.
//!
//! Uses `lm_policy::HttpClient` with strict host allowlisting.

use std::collections::HashMap;
use std::time::Duration;

use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::store::BlockingSecretStore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapMailboxDto {
    pub id: String,
    pub name: String,
    pub role: Option<String>,
    pub total_emails: i64,
    pub unread_emails: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapDiscoveryDto {
    pub account_id: i64,
    pub jmap_account_id: String,
    pub api_url: String,
    pub supports_mail: bool,
    pub mailboxes: Vec<JmapMailboxDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapSyncResultDto {
    pub account_id: i64,
    pub mailboxes_synced: usize,
    pub messages_synced: usize,
    pub detail: String,
}

#[derive(Debug, Clone, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapSendAttachment {
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
    #[serde(default)]
    pub content_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapSendRequest {
    pub account_id: i64,
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    pub subject: String,
    pub text_body: String,
    #[serde(default)]
    pub html_body: Option<String>,
    #[serde(default)]
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub attachments: Vec<JmapSendAttachment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapSendResultDto {
    pub account_id: i64,
    pub email_id: String,
    pub submission_id: String,
    pub detail: String,
}

#[derive(Debug, Deserialize)]
struct JmapSession {
    #[serde(rename = "apiUrl")]
    api_url: String,
    #[serde(rename = "downloadUrl", default)]
    download_url: Option<String>,
    #[serde(rename = "uploadUrl", default)]
    #[allow(dead_code)]
    upload_url: Option<String>,
    #[serde(rename = "primaryAccounts", default)]
    primary_accounts: serde_json::Map<String, Value>,
    #[serde(default)]
    capabilities: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JmapAttachmentItem {
    pub blob_id: String,
    pub name: String,
    pub mime_type: String,
    pub size: i64,
    pub content_id: Option<String>,
    pub disposition: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JmapEmailItem {
    pub id: String,
    pub thread_id: Option<String>,
    pub mailbox_ids: Vec<String>,
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub draft: bool,
    pub size_bytes: i64,
    pub received_at: i64,
    pub message_id_hdr: String,
    pub in_reply_to: Option<String>,
    pub references_hdr: Option<String>,
    pub subject: String,
    pub sender_name: Option<String>,
    pub sender_addr: Option<String>,
    pub to_addrs_json: String,
    pub cc_addrs_json: String,
    pub preview: String,
    pub has_attachment: bool,
    pub text_body: Option<String>,
    pub html_body: Option<String>,
    pub attachments: Vec<JmapAttachmentItem>,
}

const CORE_CAP: &str = "urn:ietf:params:jmap:core";
const MAIL_CAP: &str = "urn:ietf:params:jmap:mail";
const SUBMISSION_CAP: &str = "urn:ietf:params:jmap:submission";
const MAX_JMAP_BLOB_BYTES: usize = 35 * 1024 * 1024;
const MAX_SYNC_MAILBOXES: usize = 12;
const MAX_EMAILS_PER_MAILBOX: usize = 50;

// Flags match lm_store / ms_graph bitfield conventions.
const FLAG_SEEN: i64 = 1;
const FLAG_ANSWERED: i64 = 2;
const FLAG_FLAGGED: i64 = 4;
const FLAG_DRAFT: i64 = 8;

pub fn default_jmap_session_url(imap_host: &str) -> Option<String> {
    let lower = imap_host.trim().trim_end_matches('.').to_ascii_lowercase();
    if lower.contains("fastmail") {
        return Some("https://api.fastmail.com/jmap/session".to_string());
    }
    if lower.is_empty()
        || lower.contains("gmail.com")
        || lower.contains("icloud.com")
        || lower.contains("mail.me.com")
        || lower.contains("outlook.com")
        || lower.contains("office365.com")
    {
        return None;
    }
    Some(format!("https://{lower}/.well-known/jmap"))
}

pub fn is_jmap_account(conn: &Connection, account_id: i64) -> bool {
    let key = format!("jmap.enabled.{account_id}");
    conn.query_row("SELECT value FROM app_kv WHERE key = ?1", [key], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
    .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

pub fn set_jmap_enabled(
    conn: &Connection,
    account_id: i64,
    enabled: bool,
    session_url: Option<&str>,
) -> Result<(), String> {
    let key = format!("jmap.enabled.{account_id}");
    let val = if enabled { "1" } else { "0" };
    conn.execute(
        "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, val],
    )
    .map_err(|e| e.to_string())?;
    if let Some(u) = session_url.map(str::trim).filter(|s| !s.is_empty()) {
        let ukey = format!("jmap.session_url.{account_id}");
        conn.execute(
            "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![ukey, u],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn get_jmap_session_url_override(conn: &Connection, account_id: i64) -> Option<String> {
    let ukey = format!("jmap.session_url.{account_id}");
    conn.query_row("SELECT value FROM app_kv WHERE key = ?1", [ukey], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty())
}

pub fn list_jmap_account_ids(conn: &Connection) -> Vec<i64> {
    let Ok(mut stmt) = conn.prepare(
        "SELECT key FROM app_kv WHERE key LIKE 'jmap.enabled.%' AND (value = '1' OR value = 'true')",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    for k in rows.flatten() {
        if let Some(id_str) = k.strip_prefix("jmap.enabled.") {
            if let Ok(id) = id_str.parse::<i64>() {
                ids.push(id);
            }
        }
    }
    ids.sort_unstable();
    ids
}

pub fn jmap_remote_targets_for_messages(
    conn: &Connection,
    message_ids: &[i64],
) -> Vec<(i64, String)> {
    if message_ids.is_empty() {
        return Vec::new();
    }
    let jmap_ids = list_jmap_account_ids(conn);
    if jmap_ids.is_empty() {
        return Vec::new();
    }
    let id_set: std::collections::HashSet<i64> = jmap_ids.into_iter().collect();
    let placeholders = std::iter::repeat_n("?", message_ids.len())
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT DISTINCT m.account_id, r.remote_id
           FROM messages m
           JOIN message_remote_ids r ON r.message_id = m.id
          WHERE r.remote_id IS NOT NULL
            AND r.remote_id != ''
            AND m.id IN ({placeholders})"
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(message_ids.iter()), |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    }) else {
        return Vec::new();
    };
    rows.flatten()
        .filter(|(aid, _)| id_set.contains(aid))
        .collect()
}

pub fn jmap_dest_mailbox_id(conn: &Connection, mailbox_id: i64) -> Option<String> {
    let key = format!("jmap.mb_remote.{mailbox_id}");
    conn.query_row("SELECT value FROM app_kv WHERE key = ?1", [key], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
    .filter(|s| !s.is_empty())
}

pub fn parse_jmap_mailboxes(response: &Value) -> Vec<JmapMailboxDto> {
    let Some(method_res) = response
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|entry| entry.get(0).and_then(Value::as_str) == Some("Mailbox/get"))
        })
    else {
        return Vec::new();
    };
    let Some(list) = method_res
        .get(1)
        .and_then(|o| o.get("list"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.to_string();
            let name = item.get("name")?.as_str()?.to_string();
            let role = item
                .get("role")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let total_emails = item.get("totalEmails").and_then(Value::as_i64).unwrap_or(0);
            let unread_emails = item
                .get("unreadEmails")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            Some(JmapMailboxDto {
                id,
                name,
                role,
                total_emails,
                unread_emails,
            })
        })
        .collect()
}

fn parse_jmap_addrs(arr: Option<&Value>) -> String {
    let Some(list) = arr.and_then(Value::as_array) else {
        return "[]".to_string();
    };
    let items: Vec<Value> = list
        .iter()
        .filter_map(|v| {
            let email = v.get("email").and_then(Value::as_str)?.trim();
            if email.is_empty() {
                return None;
            }
            let name = v
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            Some(json!({ "name": name, "addr": email }))
        })
        .collect();
    serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
}

fn parse_rfc3339_epoch(raw: Option<&str>) -> Option<i64> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    lm_mime::parse_date(s.as_bytes()).or_else(|| {
        // Basic YYYY-MM-DDTHH:MM:SSZ fallback
        if s.len() < 19 {
            return None;
        }
        let year: i64 = s[0..4].parse().ok()?;
        let month: i64 = s[5..7].parse().ok()?;
        let day: i64 = s[8..10].parse().ok()?;
        let hour: i64 = s[11..13].parse().ok()?;
        let min: i64 = s[14..16].parse().ok()?;
        let sec: i64 = s[17..19].parse().ok()?;
        let days = days_from_civil(year, month, day)?;
        Some(days * 86_400 + hour * 3_600 + min * 60 + sec)
    })
}

fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

pub fn parse_jmap_emails(response: &Value) -> Vec<JmapEmailItem> {
    let Some(method_res) = response
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|entry| entry.get(0).and_then(Value::as_str) == Some("Email/get"))
        })
    else {
        return Vec::new();
    };
    let Some(list) = method_res
        .get(1)
        .and_then(|o| o.get("list"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    list.iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.to_string();
            let thread_id = item
                .get("threadId")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let mailbox_ids = item
                .get("mailboxIds")
                .and_then(Value::as_object)
                .map(|map| {
                    map.iter()
                        .filter_map(|(k, v)| v.as_bool().filter(|b| *b).map(|_| k.clone()))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let kw = item.get("keywords").and_then(Value::as_object);
            let seen = kw
                .and_then(|m| m.get("$seen"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let flagged = kw
                .and_then(|m| m.get("$flagged"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let answered = kw
                .and_then(|m| m.get("$answered"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let draft = kw
                .and_then(|m| m.get("$draft"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let size_bytes = item.get("size").and_then(Value::as_i64).unwrap_or(0);
            let received_at =
                parse_rfc3339_epoch(item.get("receivedAt").and_then(Value::as_str)).unwrap_or(0);
            let message_id_hdr = item
                .get("messageId")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
                .map(|s| format!("<{}>", s.trim().trim_matches(['<', '>'])))
                .unwrap_or_else(|| format!("<jmap-{id}@local>"));
            let in_reply_to = item
                .get("inReplyTo")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
                .map(|s| format!("<{}>", s.trim().trim_matches(['<', '>'])));
            let references_hdr = item
                .get("references")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(|s| format!("<{}>", s.trim().trim_matches(['<', '>'])))
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .filter(|s| !s.is_empty());
            let subject = item
                .get("subject")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let first_from = item
                .get("from")
                .and_then(Value::as_array)
                .and_then(|a| a.first());
            let sender_name = first_from
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let sender_addr = first_from
                .and_then(|f| f.get("email"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let to_addrs_json = parse_jmap_addrs(item.get("to"));
            let cc_addrs_json = parse_jmap_addrs(item.get("cc"));
            let preview = item
                .get("preview")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let has_attachment = item
                .get("hasAttachment")
                .and_then(Value::as_bool)
                .unwrap_or(false);

            let body_values = item.get("bodyValues").and_then(Value::as_object);
            let extract_body = |key: &str| -> Option<String> {
                let parts = item.get(key).and_then(Value::as_array)?;
                let mut chunks = Vec::new();
                for p in parts {
                    let Some(pid) = p.get("partId").and_then(Value::as_str) else {
                        continue;
                    };
                    if let Some(val) = body_values
                        .and_then(|bv| bv.get(pid))
                        .and_then(|v| v.get("value"))
                        .and_then(Value::as_str)
                    {
                        if !val.is_empty() {
                            chunks.push(val.to_string());
                        }
                    }
                }
                if chunks.is_empty() {
                    None
                } else {
                    Some(chunks.join("\n"))
                }
            };
            let text_body = extract_body("textBody");
            let html_body = extract_body("htmlBody");

            let attachments = item
                .get("attachments")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|att| {
                            let blob_id = att.get("blobId")?.as_str()?.trim().to_string();
                            if blob_id.is_empty() {
                                return None;
                            }
                            let name = att
                                .get("name")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or("attachment")
                                .to_string();
                            let mime_type = att
                                .get("type")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or("application/octet-stream")
                                .to_string();
                            let size = att.get("size").and_then(Value::as_i64).unwrap_or(0);
                            let content_id = att
                                .get("cid")
                                .and_then(Value::as_str)
                                .map(|s| s.trim().trim_matches(['<', '>']).to_string())
                                .filter(|s| !s.is_empty());
                            let disposition = att
                                .get("disposition")
                                .and_then(Value::as_str)
                                .map(|s| s.trim().to_ascii_lowercase())
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| "attachment".to_string());
                            Some(JmapAttachmentItem {
                                blob_id,
                                name,
                                mime_type,
                                size,
                                content_id,
                                disposition,
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();

            Some(JmapEmailItem {
                id,
                thread_id,
                mailbox_ids,
                seen,
                flagged,
                answered,
                draft,
                size_bytes,
                received_at,
                message_id_hdr,
                in_reply_to,
                references_hdr,
                subject,
                sender_name,
                sender_addr,
                to_addrs_json,
                cc_addrs_json,
                preview,
                has_attachment: has_attachment || !attachments.is_empty(),
                text_body,
                html_body,
                attachments,
            })
        })
        .collect()
}

pub fn build_jmap_upload_url(template: &str, account_id: &str) -> String {
    let mut enc = String::with_capacity(account_id.len());
    for b in account_id.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                enc.push(b as char);
            }
            _ => enc.push_str(&format!("%{b:02X}")),
        }
    }
    template.replace("{accountId}", &enc)
}

pub fn parse_jmap_email_state(response: &Value) -> Option<String> {
    let arr = response.get("methodResponses")?.as_array()?;
    for entry in arr {
        let name = entry.get(0).and_then(Value::as_str);
        if name == Some("Email/get") || name == Some("Email/changes") {
            if let Some(st) = entry
                .get(1)
                .and_then(|o| o.get("state").or_else(|| o.get("newState")))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                return Some(st.to_string());
            }
        }
    }
    None
}

pub type JmapEmailChanges = (String, Vec<String>, Vec<String>, Vec<String>);

pub fn parse_jmap_email_changes(response: &Value) -> Option<JmapEmailChanges> {
    let arr = response.get("methodResponses")?.as_array()?;
    let entry = arr
        .iter()
        .find(|e| e.get(0).and_then(Value::as_str) == Some("Email/changes"))?;
    let payload = entry.get(1)?;
    let new_state = payload
        .get("newState")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?
        .to_string();
    let collect_strs = |key: &str| -> Vec<String> {
        payload
            .get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    Some((
        new_state,
        collect_strs("created"),
        collect_strs("updated"),
        collect_strs("destroyed"),
    ))
}

pub fn build_jmap_download_url(
    template: &str,
    account_id: &str,
    blob_id: &str,
    name: &str,
    mime_type: &str,
) -> String {
    let enc = |s: &str| {
        let mut out = String::with_capacity(s.len());
        for b in s.bytes() {
            match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    out.push(b as char);
                }
                _ => out.push_str(&format!("%{b:02X}")),
            }
        }
        out
    };
    template
        .replace("{accountId}", &enc(account_id))
        .replace("{blobId}", &enc(blob_id))
        .replace("{name}", &enc(name))
        .replace("{type}", &enc(mime_type))
}

fn jmap_http_for_url(url_str: &str) -> Result<HttpClient, String> {
    let parsed = url::Url::parse(url_str).map_err(|e| e.to_string())?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "JMAP URL missing host".to_string())?;
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(host, HostKind::MailOrCalendar)
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(30)).map_err(|e| e.to_string())
}

fn fetch_jmap_session_and_auth(
    conn: &Connection,
    account_id: i64,
    session_url_override: Option<&str>,
) -> Result<(JmapSession, String, String, String), String> {
    let acct = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
    let stored_override = get_jmap_session_url_override(conn, account_id);
    let session_url = match session_url_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(stored_override.as_deref())
    {
        Some(u) => u.to_string(),
        None => default_jmap_session_url(&acct.host).ok_or_else(|| {
            format!(
                "no default JMAP endpoint for {}; supply a custom session URL",
                acct.host
            )
        })?,
    };
    let secret = BlockingSecretStore::open()
        .and_then(|s| s.get(&acct.secret_handle))
        .map_err(|e| format!("failed to load account credential: {e}"))?;
    let auth_header = match secret {
        Some(lm_secrets::record::SecretRecord::Password { password }) => {
            let token = String::from_utf8(password.expose().to_vec())
                .map_err(|_| "credential is not valid UTF-8".to_string())?;
            if acct.host.to_ascii_lowercase().contains("fastmail") && token.starts_with("fmu1-") {
                format!("Bearer {token}")
            } else {
                use base64::Engine as _;
                let user = if acct.username.trim().is_empty() {
                    acct.email.as_str()
                } else {
                    acct.username.as_str()
                };
                let encoded =
                    base64::engine::general_purpose::STANDARD.encode(format!("{user}:{token}"));
                format!("Basic {encoded}")
            }
        }
        Some(lm_secrets::record::SecretRecord::OAuth { .. }) => {
            return Err("JMAP requires an app password or API token".into());
        }
        None => {
            return Err("account credential not found in keyring".into());
        }
    };

    let http = jmap_http_for_url(&session_url)?;
    let resp = http
        .get_json(&session_url, &[("Authorization", auth_header.as_str())])
        .map_err(|e| format!("JMAP session fetch failed: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Err("JMAP authentication failed (401/403)".into());
    }
    if !(200..300).contains(&resp.status) {
        return Err(format!("JMAP session returned HTTP {}", resp.status));
    }
    let session: JmapSession =
        serde_json::from_str(&resp.body).map_err(|e| format!("invalid JMAP session: {e}"))?;
    let jmap_account_id = session
        .primary_accounts
        .get(MAIL_CAP)
        .and_then(Value::as_str)
        .ok_or_else(|| "JMAP session does not expose a primary mail account".to_string())?
        .to_string();

    Ok((session, jmap_account_id, auth_header, acct.email))
}

fn jmap_call(
    session: &JmapSession,
    auth_header: &str,
    using: &[&str],
    method_calls: Value,
) -> Result<Value, String> {
    let api_http = jmap_http_for_url(&session.api_url)?;
    let body = json!({
        "using": using,
        "methodCalls": method_calls,
    });
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    let api_resp = api_http
        .post_json(
            &session.api_url,
            &[("Authorization", auth_header)],
            &body_str,
        )
        .map_err(|e| format!("JMAP API request failed: {e}"))?;
    if !(200..300).contains(&api_resp.status) {
        return Err(format!("JMAP API returned HTTP {}", api_resp.status));
    }
    serde_json::from_str(&api_resp.body).map_err(|e| format!("invalid JMAP response: {e}"))
}

pub fn discover_jmap_mailboxes_blocking(
    conn: &Connection,
    account_id: i64,
    session_url_override: Option<&str>,
) -> Result<JmapDiscoveryDto, String> {
    let (session, jmap_account_id, auth_header, _email) =
        fetch_jmap_session_and_auth(conn, account_id, session_url_override)?;
    let supports_mail = session.capabilities.contains_key(MAIL_CAP)
        || session.primary_accounts.contains_key(MAIL_CAP);

    let parsed = jmap_call(
        &session,
        &auth_header,
        &[CORE_CAP, MAIL_CAP],
        json!([
            [
                "Mailbox/get",
                {
                    "accountId": jmap_account_id,
                    "properties": ["id", "name", "role", "totalEmails", "unreadEmails"]
                },
                "m0"
            ]
        ]),
    )?;
    let mailboxes = parse_jmap_mailboxes(&parsed);

    Ok(JmapDiscoveryDto {
        account_id,
        jmap_account_id,
        api_url: session.api_url,
        supports_mail,
        mailboxes,
    })
}

fn map_jmap_role(role: Option<&str>) -> Option<&'static str> {
    match role.map(|r| r.to_ascii_lowercase()).as_deref() {
        Some("inbox") => Some("inbox"),
        Some("sent") => Some("sent"),
        Some("drafts") => Some("drafts"),
        Some("trash") => Some("trash"),
        Some("junk") => Some("junk"),
        Some("archive") => Some("archive"),
        Some("all") => Some("all"),
        _ => None,
    }
}

fn mailbox_priority(role: Option<&str>) -> u8 {
    match map_jmap_role(role) {
        Some("inbox") => 0,
        Some("sent") => 1,
        Some("drafts") => 2,
        Some("archive") => 3,
        Some("trash") => 4,
        Some("junk") => 5,
        _ => 10,
    }
}

pub fn sync_jmap_account_blocking(
    writer: &lm_store::Writer,
    blobs: &lm_blob::Blobs,
    account_id: i64,
    session_url_override: Option<&str>,
    now_utc: i64,
) -> Result<JmapSyncResultDto, String> {
    let sess_ov = session_url_override.map(ToOwned::to_owned);
    let (session, jmap_account_id, auth_header, _email) = writer
        .write_blocking(move |conn| {
            Ok(fetch_jmap_session_and_auth(
                conn,
                account_id,
                sess_ov.as_deref(),
            ))
        })
        .map_err(|e| e.to_string())??;

    let mb_resp = jmap_call(
        &session,
        &auth_header,
        &[CORE_CAP, MAIL_CAP],
        json!([
            [
                "Mailbox/get",
                {
                    "accountId": jmap_account_id,
                    "properties": ["id", "name", "role", "totalEmails", "unreadEmails"]
                },
                "m0"
            ]
        ]),
    )?;
    let mut mailboxes = parse_jmap_mailboxes(&mb_resp);
    mailboxes.sort_by_key(|m| (mailbox_priority(m.role.as_deref()), m.name.to_lowercase()));

    let mbs_for_db = mailboxes.clone();
    let mb_id_map: HashMap<String, i64> = writer
        .write_blocking(move |conn| {
            let mut map = HashMap::new();
            for mb in mbs_for_db {
                let role = map_jmap_role(mb.role.as_deref());
                let path = mb.name.clone();
                let local_id: Option<i64> = conn
                    .query_row(
                        "SELECT value FROM app_kv WHERE key = ?1",
                        [format!("jmap.mb_local.{account_id}.{}", mb.id)],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .ok()
                    .flatten()
                    .and_then(|s| s.parse().ok())
                    .or_else(|| {
                        conn.query_row(
                            "SELECT id FROM mailboxes WHERE account_id = ?1 AND path = ?2 LIMIT 1",
                            params![account_id, path],
                            |r| r.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                    });

                let mid = if let Some(id) = local_id {
                    let _ = conn.execute(
                        "UPDATE mailboxes SET name = ?1, role = COALESCE(?2, role), total_count = ?3, unread_count = ?4 WHERE id = ?5",
                        params![mb.name, role, mb.total_emails, mb.unread_emails, id],
                    );
                    id
                } else {
                    conn.execute(
                        "INSERT INTO mailboxes (account_id, name, path, role, role_source, total_count, unread_count)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            account_id,
                            mb.name,
                            path,
                            role,
                            if role.is_some() { Some("special-use") } else { None },
                            mb.total_emails,
                            mb.unread_emails,
                        ],
                    )
                    .map_err(lm_store::StoreError::Sql)?;
                    conn.last_insert_rowid()
                };

                let _ = conn.execute(
                    "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![format!("jmap.mb_remote.{mid}"), mb.id],
                );
                let _ = conn.execute(
                    "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![
                        format!("jmap.mb_local.{account_id}.{}", mb.id),
                        mid.to_string()
                    ],
                );
                map.insert(mb.id, mid);
            }
            Ok(map)
        })
        .map_err(|e| e.to_string())?;

    let state_key = format!("jmap.email_state.{account_id}");
    let prior_email_state: Option<String> = writer
        .write_blocking(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT value FROM app_kv WHERE key = ?1",
                    [state_key],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
                .filter(|s| !s.is_empty()))
        })
        .map_err(|e| e.to_string())?;

    // Attempt incremental delta sync via Email/changes before falling back to full query.
    if let Some(ref since_state) = prior_email_state {
        if !mb_id_map.is_empty() {
            if let Ok(delta_resp) = jmap_call(
                &session,
                &auth_header,
                &[CORE_CAP, MAIL_CAP],
                json!([
                    [
                        "Email/changes",
                        {
                            "accountId": jmap_account_id,
                            "sinceState": since_state,
                            "maxChanges": 100
                        },
                        "c0"
                    ],
                    [
                        "Email/get",
                        {
                            "accountId": jmap_account_id,
                            "#ids": { "resultOf": "c0", "name": "Email/changes", "path": "/created" },
                            "properties": [
                                "id", "threadId", "mailboxIds", "keywords", "size", "receivedAt",
                                "messageId", "inReplyTo", "references", "subject", "from", "to", "cc",
                                "preview", "hasAttachment", "textBody", "htmlBody", "bodyValues", "attachments"
                            ],
                            "fetchTextBodyValues": true,
                            "fetchHTMLBodyValues": true,
                            "maxBodyValueBytes": 512000
                        },
                        "gc"
                    ]
                ]),
            ) {
                if let Some((new_state, _created, _updated, destroyed)) =
                    parse_jmap_email_changes(&delta_resp)
                {
                    let delta_emails = parse_jmap_emails(&delta_resp);
                    let mb_map_c = mb_id_map.clone();
                    let blobs_c = blobs.clone();
                    let new_state_c = new_state.clone();
                    let delta_count = writer
                        .write_blocking(move |conn| {
                            let mut changed = 0usize;
                            for rem_id in destroyed {
                                if let Ok(mut stmt) = conn.prepare(
                                    "SELECT message_id FROM message_remote_ids WHERE remote_id = ?1",
                                ) {
                                    let mids: Vec<i64> = stmt
                                        .query_map([&rem_id], |r| r.get(0))
                                        .ok()
                                        .into_iter()
                                        .flatten()
                                        .flatten()
                                        .collect();
                                    drop(stmt);
                                    let _ = conn.execute(
                                        "DELETE FROM message_remote_ids WHERE remote_id = ?1",
                                        [&rem_id],
                                    );
                                    for mid in mids {
                                        let left: i64 = conn
                                            .query_row(
                                                "SELECT COUNT(*) FROM message_remote_ids WHERE message_id = ?1",
                                                [mid],
                                                |r| r.get(0),
                                            )
                                            .unwrap_or(0);
                                        if left == 0 {
                                            let _ = conn.execute("DELETE FROM messages WHERE id = ?1", [mid]);
                                        }
                                    }
                                    changed += 1;
                                }
                            }
                            for email in delta_emails {
                                let target_mb = email
                                    .mailbox_ids
                                    .iter()
                                    .find_map(|jid| mb_map_c.get(jid).copied());
                                let Some(local_mb_id) = target_mb else {
                                    continue;
                                };
                                changed += upsert_one_jmap_email(
                                    conn,
                                    &blobs_c,
                                    account_id,
                                    local_mb_id,
                                    &email,
                                    now_utc,
                                )?;
                            }
                            let _ = conn.execute(
                                "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
                                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                params![format!("jmap.email_state.{account_id}"), new_state_c],
                            );
                            Ok(changed)
                        })
                        .map_err(|e| e.to_string())?;
                    return Ok(JmapSyncResultDto {
                        account_id,
                        mailboxes_synced: mailboxes.len(),
                        messages_synced: delta_count,
                        detail: format!("Delta-synced {delta_count} change(s) via native JMAP."),
                    });
                }
            }
        }
    }

    let mut messages_synced = 0usize;
    let mut latest_email_state: Option<String> = None;
    let target_mbs: Vec<JmapMailboxDto> =
        mailboxes.iter().take(MAX_SYNC_MAILBOXES).cloned().collect();

    for mb in &target_mbs {
        let Some(&local_mb_id) = mb_id_map.get(&mb.id) else {
            continue;
        };
        let resp = jmap_call(
            &session,
            &auth_header,
            &[CORE_CAP, MAIL_CAP],
            json!([
                [
                    "Email/query",
                    {
                        "accountId": jmap_account_id,
                        "filter": { "inMailbox": mb.id },
                        "sort": [{ "property": "receivedAt", "isAscending": false }],
                        "limit": MAX_EMAILS_PER_MAILBOX
                    },
                    "q0"
                ],
                [
                    "Email/get",
                    {
                        "accountId": jmap_account_id,
                        "#ids": {
                            "resultOf": "q0",
                            "name": "Email/query",
                            "path": "/ids"
                        },
                        "properties": [
                            "id", "threadId", "mailboxIds", "keywords", "size", "receivedAt",
                            "messageId", "inReplyTo", "references", "subject", "from", "to", "cc",
                            "preview", "hasAttachment", "textBody", "htmlBody", "bodyValues", "attachments"
                        ],
                        "fetchTextBodyValues": true,
                        "fetchHTMLBodyValues": true,
                        "maxBodyValueBytes": 512000
                    },
                    "g0"
                ]
            ]),
        )?;
        if latest_email_state.is_none() {
            latest_email_state = parse_jmap_email_state(&resp);
        }
        let emails = parse_jmap_emails(&resp);
        if emails.is_empty() {
            continue;
        }
        let blobs_c = blobs.clone();
        let added = writer
            .write_blocking(move |conn| {
                let mut count = 0usize;
                for email in emails {
                    count += upsert_one_jmap_email(
                        conn,
                        &blobs_c,
                        account_id,
                        local_mb_id,
                        &email,
                        now_utc,
                    )?;
                }
                Ok(count)
            })
            .map_err(|e| e.to_string())?;
        messages_synced += added;
    }

    if let Some(st) = latest_email_state {
        let _ = writer.write_blocking(move |conn| {
            let _ = conn.execute(
                "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![format!("jmap.email_state.{account_id}"), st],
            );
            Ok(())
        });
    }

    Ok(JmapSyncResultDto {
        account_id,
        mailboxes_synced: target_mbs.len(),
        messages_synced,
        detail: format!(
            "Synced {} mailbox(es) and {} message(s) via native JMAP.",
            target_mbs.len(),
            messages_synced
        ),
    })
}

fn upsert_one_jmap_email(
    conn: &Connection,
    blobs_c: &lm_blob::Blobs,
    account_id: i64,
    local_mb_id: i64,
    email: &JmapEmailItem,
    now_utc: i64,
) -> Result<usize, lm_store::StoreError> {
    let flags = (if email.seen { FLAG_SEEN } else { 0 })
        | (if email.answered { FLAG_ANSWERED } else { 0 })
        | (if email.flagged { FLAG_FLAGGED } else { 0 })
        | (if email.draft { FLAG_DRAFT } else { 0 });
    let sender_display = email
        .sender_name
        .clone()
        .or_else(|| email.sender_addr.clone())
        .unwrap_or_default();
    let date_received = if email.received_at > 0 {
        email.received_at
    } else {
        now_utc
    };
    let base_subj = lm_mime::base_subject(&email.subject);
    let body_content = email
        .html_body
        .as_deref()
        .or(email.text_body.as_deref())
        .unwrap_or("");
    let body_mime = if email.html_body.is_some() {
        "text/html"
    } else {
        "text/plain"
    };
    let body_hash = if !body_content.is_empty() {
        blobs_c.put(body_content.as_bytes()).ok()
    } else {
        None
    };
    let body_state = if body_hash.is_some() {
        "full"
    } else {
        "headers"
    };

    let existing_id: Option<i64> = conn
        .query_row(
            "SELECT message_id FROM message_remote_ids WHERE mailbox_id = ?1 AND remote_id = ?2 LIMIT 1",
            params![local_mb_id, email.id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten()
        .or_else(|| {
            conn.query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND message_id_hdr = ?2 LIMIT 1",
                params![account_id, email.message_id_hdr],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
        });

    let msg_id = if let Some(id) = existing_id {
        let _ = conn.execute(
            "UPDATE messages
                SET subject = ?1, base_subject = ?2, sender_name = ?3, sender_addr = ?4,
                    sender_display = ?5, to_addrs = ?6, cc_addrs = ?7, date_sent = ?8,
                    date_received = ?9, size_bytes = ?10, flags = ?11, has_attachments = ?12,
                    preview = ?13, body_state = ?14, updated_at = ?15
              WHERE id = ?16",
            params![
                email.subject,
                base_subj,
                email.sender_name,
                email.sender_addr,
                sender_display,
                email.to_addrs_json,
                email.cc_addrs_json,
                date_received,
                date_received,
                email.size_bytes,
                flags,
                i32::from(email.has_attachment),
                email.preview,
                body_state,
                now_utc,
                id,
            ],
        );
        id
    } else {
        conn.execute(
            "INSERT INTO messages (
                account_id, message_id_hdr, in_reply_to, references_hdr, subject, base_subject,
                sender_name, sender_addr, sender_display, to_addrs, cc_addrs, date_sent,
                date_received, size_bytes, flags, has_attachments, preview, body_state,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19)",
            params![
                account_id,
                email.message_id_hdr,
                email.in_reply_to,
                email.references_hdr,
                email.subject,
                base_subj,
                email.sender_name,
                email.sender_addr,
                sender_display,
                email.to_addrs_json,
                email.cc_addrs_json,
                date_received,
                date_received,
                email.size_bytes,
                flags,
                i32::from(email.has_attachment),
                email.preview,
                body_state,
                now_utc,
            ],
        )
        .map_err(lm_store::StoreError::Sql)?;
        conn.last_insert_rowid()
    };

    let _ = conn.execute(
        "INSERT INTO message_mailboxes (message_id, mailbox_id, sender_display, date_received)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(message_id, mailbox_id) DO UPDATE SET
            sender_display = excluded.sender_display,
            date_received = excluded.date_received",
        params![msg_id, local_mb_id, sender_display, date_received],
    );
    let _ = conn.execute(
        "INSERT INTO message_remote_ids (message_id, mailbox_id, uid, remote_id)
         VALUES (?1, ?2, 0, ?3)
         ON CONFLICT(message_id, mailbox_id) DO UPDATE SET
            remote_id = excluded.remote_id",
        params![msg_id, local_mb_id, email.id],
    );

    if let Some(hash) = body_hash {
        let _ = conn.execute(
            "INSERT INTO message_parts (message_id, part_path, mime_type, disposition, size_bytes, blob_hash)
             VALUES (?1, '1', ?2, 'inline', ?3, ?4)
             ON CONFLICT(message_id, part_path) DO UPDATE SET
                mime_type = excluded.mime_type,
                size_bytes = excluded.size_bytes,
                blob_hash = excluded.blob_hash",
            params![msg_id, body_mime, body_content.len() as i64, hash],
        );
    }

    for att in &email.attachments {
        let ppath = format!("jmap:{}", att.blob_id);
        let _ = conn.execute(
            "INSERT INTO message_parts (message_id, part_path, mime_type, filename, content_id, disposition, size_bytes, blob_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)
             ON CONFLICT(message_id, part_path) DO UPDATE SET
                mime_type = excluded.mime_type,
                filename = excluded.filename,
                content_id = excluded.content_id,
                disposition = excluded.disposition,
                size_bytes = CASE WHEN message_parts.blob_hash IS NULL THEN excluded.size_bytes ELSE message_parts.size_bytes END",
            params![
                msg_id,
                ppath,
                att.mime_type,
                att.name,
                att.content_id,
                att.disposition,
                att.size,
            ],
        );
    }
    Ok(1)
}

pub fn download_jmap_blob_for_part_blocking(
    writer: &lm_store::Writer,
    blobs: &lm_blob::Blobs,
    account_id: i64,
    message_id: i64,
    part_id: i64,
    part_path: &str,
) -> Result<(), String> {
    let blob_id = part_path
        .strip_prefix("jmap:")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "part is not a JMAP blob reference".to_string())?
        .to_string();

    let (session, jmap_account_id, auth_header, filename, mime_type) = writer
        .write_blocking(move |conn| {
            let (s, aid, auth, _em) = match fetch_jmap_session_and_auth(conn, account_id, None) {
                Ok(v) => v,
                Err(e) => return Ok(Err(e)),
            };
            let meta: (String, String) = match conn.query_row(
                "SELECT COALESCE(filename, 'attachment'), COALESCE(mime_type, 'application/octet-stream')
                   FROM message_parts WHERE id = ?1 AND message_id = ?2",
                params![part_id, message_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            ) {
                Ok(m) => m,
                Err(e) => return Ok(Err(e.to_string())),
            };
            Ok(Ok((s, aid, auth, meta.0, meta.1)))
        })
        .map_err(|e| e.to_string())??;

    let template = session
        .download_url
        .as_deref()
        .ok_or_else(|| "JMAP session missing downloadUrl".to_string())?;
    let dl_url =
        build_jmap_download_url(template, &jmap_account_id, &blob_id, &filename, &mime_type);
    let http = jmap_http_for_url(&dl_url)?;
    let (_ct, bytes) = http
        .get_bytes_with_headers(
            &dl_url,
            &[("Authorization", auth_header.as_str())],
            MAX_JMAP_BLOB_BYTES,
        )
        .map_err(|e| format!("JMAP blob download failed: {e}"))?;
    let hash = blobs.put(&bytes).map_err(|e| e.to_string())?;
    let len = bytes.len() as i64;
    writer
        .write_blocking(move |conn| {
            conn.execute(
                "UPDATE message_parts SET blob_hash = ?1, size_bytes = ?2 WHERE id = ?3 AND message_id = ?4",
                params![hash, len, part_id, message_id],
            )
            .map_err(lm_store::StoreError::Sql)?;
            Ok(())
        })
        .map_err(|e| e.to_string())
}

pub fn update_jmap_email_keywords_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    email_id: &str,
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<(), String> {
    let mut patch = serde_json::Map::new();
    if let Some(s) = seen {
        patch.insert(
            "keywords/$seen".to_string(),
            if s { json!(true) } else { Value::Null },
        );
    }
    if let Some(f) = flagged {
        patch.insert(
            "keywords/$flagged".to_string(),
            if f { json!(true) } else { Value::Null },
        );
    }
    if patch.is_empty() {
        return Ok(());
    }
    let (session, jmap_account_id, auth_header, _email) = writer
        .write_blocking(move |conn| Ok(fetch_jmap_session_and_auth(conn, account_id, None)))
        .map_err(|e| e.to_string())??;
    let _ = jmap_call(
        &session,
        &auth_header,
        &[CORE_CAP, MAIL_CAP],
        json!([
            [
                "Email/set",
                {
                    "accountId": jmap_account_id,
                    "update": {
                        email_id: Value::Object(patch)
                    }
                },
                "u0"
            ]
        ]),
    )?;
    Ok(())
}

pub fn move_jmap_email_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    email_id: &str,
    dest_jmap_mailbox_id: Option<&str>,
    destroy: bool,
) -> Result<(), String> {
    let (session, jmap_account_id, auth_header, _email) = writer
        .write_blocking(move |conn| Ok(fetch_jmap_session_and_auth(conn, account_id, None)))
        .map_err(|e| e.to_string())??;
    let args = if destroy {
        json!({
            "accountId": jmap_account_id,
            "destroy": [email_id]
        })
    } else if let Some(dest) = dest_jmap_mailbox_id {
        json!({
            "accountId": jmap_account_id,
            "update": {
                email_id: {
                    "mailboxIds": { dest: true }
                }
            }
        })
    } else {
        return Ok(());
    };
    let _ = jmap_call(
        &session,
        &auth_header,
        &[CORE_CAP, MAIL_CAP],
        json!([["Email/set", args, "mv0"]]),
    )?;
    Ok(())
}

pub fn move_jmap_email_by_role_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    email_id: &str,
    role: &str,
) -> Result<(), String> {
    let role_owned = role.to_string();
    let dest: Option<String> = writer
        .write_blocking(move |conn| {
            let local_mb: Option<i64> = conn
                .query_row(
                    "SELECT id FROM mailboxes WHERE account_id = ?1 AND role = ?2 LIMIT 1",
                    params![account_id, role_owned],
                    |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten();
            Ok(local_mb.and_then(|id| jmap_dest_mailbox_id(conn, id)))
        })
        .map_err(|e| e.to_string())?;
    move_jmap_email_blocking(writer, account_id, email_id, dest.as_deref(), false)
}

pub fn send_jmap_mail_blocking(
    writer: &lm_store::Writer,
    input: &JmapSendRequest,
) -> Result<JmapSendResultDto, String> {
    if input.to.is_empty() {
        return Err("At least one recipient is required.".into());
    }
    let account_id = input.account_id;
    let (session, jmap_account_id, auth_header, sender_email) = writer
        .write_blocking(move |conn| Ok(fetch_jmap_session_and_auth(conn, account_id, None)))
        .map_err(|e| e.to_string())??;

    let meta_resp = jmap_call(
        &session,
        &auth_header,
        &[CORE_CAP, MAIL_CAP, SUBMISSION_CAP],
        json!([
            ["Identity/get", { "accountId": jmap_account_id }, "id0"],
            [
                "Mailbox/get",
                {
                    "accountId": jmap_account_id,
                    "properties": ["id", "name", "role"]
                },
                "mb0"
            ]
        ]),
    )?;
    let identity_id = meta_resp
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|e| e.get(0).and_then(Value::as_str) == Some("Identity/get"))
        })
        .and_then(|e| e.get(1))
        .and_then(|o| o.get("list"))
        .and_then(Value::as_array)
        .and_then(|list| {
            list.iter()
                .find(|i| {
                    i.get("email")
                        .and_then(Value::as_str)
                        .is_some_and(|em| em.eq_ignore_ascii_case(&sender_email))
                })
                .or_else(|| list.first())
        })
        .and_then(|i| i.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "No JMAP sending identity found.".to_string())?
        .to_string();

    let mbs = parse_jmap_mailboxes(&meta_resp);
    let drafts_id = mbs
        .iter()
        .find(|m| m.role.as_deref() == Some("drafts"))
        .map(|m| m.id.clone())
        .ok_or_else(|| "JMAP account has no Drafts mailbox.".to_string())?;
    let sent_id = mbs
        .iter()
        .find(|m| m.role.as_deref() == Some("sent"))
        .map(|m| m.id.clone());

    let to_addr_arr = |addrs: &[String]| -> Vec<Value> {
        addrs
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| json!({ "email": s }))
            .collect()
    };

    let mut email_obj = serde_json::Map::new();
    email_obj.insert("mailboxIds".to_string(), json!({ drafts_id.clone(): true }));
    email_obj.insert("from".to_string(), json!([{ "email": sender_email }]));
    email_obj.insert("to".to_string(), Value::Array(to_addr_arr(&input.to)));
    if !input.cc.is_empty() {
        email_obj.insert("cc".to_string(), Value::Array(to_addr_arr(&input.cc)));
    }
    if !input.bcc.is_empty() {
        email_obj.insert("bcc".to_string(), Value::Array(to_addr_arr(&input.bcc)));
    }
    email_obj.insert("subject".to_string(), json!(input.subject));
    if let Some(ref irt) = input.in_reply_to {
        let clean = irt.trim().trim_matches(['<', '>']);
        if !clean.is_empty() {
            email_obj.insert("inReplyTo".to_string(), json!([clean]));
        }
    }
    email_obj.insert("keywords".to_string(), json!({ "$draft": true }));

    let mut body_values = serde_json::Map::new();
    body_values.insert(
        "t1".to_string(),
        json!({ "value": input.text_body, "charset": "utf-8" }),
    );
    email_obj.insert(
        "textBody".to_string(),
        json!([{ "partId": "t1", "type": "text/plain" }]),
    );
    if let Some(ref html) = input.html_body {
        if !html.trim().is_empty() {
            body_values.insert(
                "h1".to_string(),
                json!({ "value": html, "charset": "utf-8" }),
            );
            email_obj.insert(
                "htmlBody".to_string(),
                json!([{ "partId": "h1", "type": "text/html" }]),
            );
        }
    }
    email_obj.insert("bodyValues".to_string(), Value::Object(body_values));

    if !input.attachments.is_empty() {
        use base64::Engine as _;
        let upload_tmpl = session
            .upload_url
            .as_deref()
            .ok_or_else(|| "JMAP session missing uploadUrl for attachments".to_string())?;
        let upload_url = build_jmap_upload_url(upload_tmpl, &jmap_account_id);
        let up_http = jmap_http_for_url(&upload_url)?;
        let mut uploaded_atts: Vec<Value> = Vec::new();
        for att in &input.attachments {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(att.data_base64.trim())
                .map_err(|e| format!("invalid attachment base64 for {}: {e}", att.filename))?;
            if bytes.len() > MAX_JMAP_BLOB_BYTES {
                return Err(format!(
                    "attachment {} exceeds JMAP size limit",
                    att.filename
                ));
            }
            let up_resp = up_http
                .post_bytes(
                    &upload_url,
                    &[("Authorization", auth_header.as_str())],
                    &att.mime_type,
                    &bytes,
                )
                .map_err(|e| format!("JMAP upload failed for {}: {e}", att.filename))?;
            if !(200..300).contains(&up_resp.status) {
                return Err(format!(
                    "JMAP upload returned HTTP {} for {}",
                    up_resp.status, att.filename
                ));
            }
            let up_json: Value = serde_json::from_str(&up_resp.body)
                .map_err(|e| format!("invalid JMAP upload response: {e}"))?;
            let blob_id = up_json
                .get("blobId")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    format!("JMAP upload response missing blobId for {}", att.filename)
                })?;
            let mut obj = serde_json::Map::new();
            obj.insert("blobId".to_string(), json!(blob_id));
            obj.insert("type".to_string(), json!(att.mime_type));
            obj.insert("name".to_string(), json!(att.filename));
            if let Some(ref cid) = att.content_id {
                obj.insert("disposition".to_string(), json!("inline"));
                obj.insert("cid".to_string(), json!(cid));
            } else {
                obj.insert("disposition".to_string(), json!("attachment"));
            }
            uploaded_atts.push(Value::Object(obj));
        }
        email_obj.insert("attachments".to_string(), Value::Array(uploaded_atts));
    }

    let mut on_success = serde_json::Map::new();
    on_success.insert(format!("mailboxIds/{drafts_id}"), Value::Null);
    if let Some(sid) = sent_id {
        on_success.insert(format!("mailboxIds/{sid}"), json!(true));
    }
    on_success.insert("keywords/$draft".to_string(), Value::Null);
    on_success.insert("keywords/$seen".to_string(), json!(true));

    let send_resp = jmap_call(
        &session,
        &auth_header,
        &[CORE_CAP, MAIL_CAP, SUBMISSION_CAP],
        json!([
            [
                "Email/set",
                {
                    "accountId": jmap_account_id,
                    "create": {
                        "e1": Value::Object(email_obj)
                    }
                },
                "e0"
            ],
            [
                "EmailSubmission/set",
                {
                    "accountId": jmap_account_id,
                    "create": {
                        "s1": {
                            "identityId": identity_id,
                            "emailId": "#e1"
                        }
                    },
                    "onSuccessUpdateEmail": {
                        "#s1": Value::Object(on_success)
                    }
                },
                "s0"
            ]
        ]),
    )?;

    let email_id = send_resp
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|e| e.get(0).and_then(Value::as_str) == Some("Email/set"))
        })
        .and_then(|e| e.get(1))
        .and_then(|o| o.get("created"))
        .and_then(|o| o.get("e1"))
        .and_then(|o| o.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "JMAP Email/set did not create message".to_string())?
        .to_string();

    let submission_id = send_resp
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|e| e.get(0).and_then(Value::as_str) == Some("EmailSubmission/set"))
        })
        .and_then(|e| e.get(1))
        .and_then(|o| o.get("created"))
        .and_then(|o| o.get("s1"))
        .and_then(|o| o.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    Ok(JmapSendResultDto {
        account_id,
        email_id,
        submission_id,
        detail: "Sent via native JMAP.".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_jmap_url_maps_fastmail_and_self_hosted() {
        assert_eq!(
            default_jmap_session_url("imap.fastmail.com").as_deref(),
            Some("https://api.fastmail.com/jmap/session")
        );
        assert_eq!(
            default_jmap_session_url("mail.example.org").as_deref(),
            Some("https://mail.example.org/.well-known/jmap")
        );
        assert_eq!(default_jmap_session_url("imap.gmail.com"), None);
    }

    #[test]
    fn parses_jmap_mailbox_get_response() {
        let sample = json!({
            "methodResponses": [
                [
                    "Mailbox/get",
                    {
                        "list": [
                            { "id": "mb-1", "name": "Inbox", "role": "inbox", "totalEmails": 42, "unreadEmails": 3 },
                            { "id": "mb-2", "name": "Projects", "role": null, "totalEmails": 7, "unreadEmails": 0 }
                        ]
                    },
                    "m0"
                ]
            ]
        });
        let got = parse_jmap_mailboxes(&sample);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].role.as_deref(), Some("inbox"));
        assert_eq!(got[0].unread_emails, 3);
        assert_eq!(got[1].name, "Projects");
        assert_eq!(got[1].role, None);
    }

    #[test]
    fn parses_jmap_email_get_response() {
        let sample = json!({
            "methodResponses": [
                [
                    "Email/get",
                    {
                        "list": [
                            {
                                "id": "em-1",
                                "threadId": "th-1",
                                "mailboxIds": { "mb-inbox": true },
                                "keywords": { "$seen": true, "$flagged": true },
                                "size": 2048,
                                "receivedAt": "2026-12-24T12:00:00Z",
                                "messageId": ["abc@example.org"],
                                "subject": "Plans attached",
                                "from": [{ "name": "Alice", "email": "alice@example.org" }],
                                "to": [{ "name": "Luke", "email": "luke@example.org" }],
                                "preview": "See attached PDF",
                                "hasAttachment": true,
                                "textBody": [{ "partId": "1", "type": "text/plain" }],
                                "bodyValues": { "1": { "value": "See attached PDF" } },
                                "attachments": [
                                    { "blobId": "blob-99", "name": "plan.pdf", "type": "application/pdf", "size": 1024 }
                                ]
                            }
                        ]
                    },
                    "g0"
                ]
            ]
        });
        let got = parse_jmap_emails(&sample);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].id, "em-1");
        assert!(got[0].seen);
        assert!(got[0].flagged);
        assert_eq!(got[0].message_id_hdr, "<abc@example.org>");
        assert_eq!(got[0].sender_name.as_deref(), Some("Alice"));
        assert_eq!(got[0].text_body.as_deref(), Some("See attached PDF"));
        assert_eq!(got[0].attachments.len(), 1);
        assert_eq!(got[0].attachments[0].blob_id, "blob-99");
        assert_eq!(got[0].attachments[0].name, "plan.pdf");
    }

    #[test]
    fn builds_jmap_download_url_from_template() {
        let url = build_jmap_download_url(
            "https://api.fastmail.com/jmap/download/{accountId}/{blobId}/{name}?accept={type}",
            "u123",
            "Gabc/123",
            "my plan.pdf",
            "application/pdf",
        );
        assert_eq!(
            url,
            "https://api.fastmail.com/jmap/download/u123/Gabc%2F123/my%20plan.pdf?accept=application%2Fpdf"
        );
    }

    #[test]
    fn jmap_enabled_kv_round_trip() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        assert!(!is_jmap_account(&conn, 7));
        set_jmap_enabled(
            &conn,
            7,
            true,
            Some("https://mail.example.org/.well-known/jmap"),
        )
        .unwrap();
        assert!(is_jmap_account(&conn, 7));
        assert_eq!(list_jmap_account_ids(&conn), vec![7]);
        assert_eq!(
            get_jmap_session_url_override(&conn, 7).as_deref(),
            Some("https://mail.example.org/.well-known/jmap")
        );
        set_jmap_enabled(&conn, 7, false, None).unwrap();
        assert!(!is_jmap_account(&conn, 7));
        assert!(list_jmap_account_ids(&conn).is_empty());
    }

    #[test]
    fn parses_jmap_email_changes_and_state() {
        let sample = json!({
            "methodResponses": [
                [
                    "Email/changes",
                    {
                        "oldState": "s1",
                        "newState": "s2",
                        "created": ["em-10"],
                        "updated": ["em-2"],
                        "destroyed": ["em-1"]
                    },
                    "c0"
                ]
            ]
        });
        let (st, created, updated, destroyed) = parse_jmap_email_changes(&sample).unwrap();
        assert_eq!(st, "s2");
        assert_eq!(created, vec!["em-10"]);
        assert_eq!(updated, vec!["em-2"]);
        assert_eq!(destroyed, vec!["em-1"]);
        assert_eq!(parse_jmap_email_state(&sample).as_deref(), Some("s2"));

        let err_sample = json!({
            "methodResponses": [
                ["error", { "type": "cannotCalculateChanges" }, "c0"]
            ]
        });
        assert!(parse_jmap_email_changes(&err_sample).is_none());
    }

    #[test]
    fn builds_jmap_upload_url_from_template() {
        assert_eq!(
            build_jmap_upload_url(
                "https://api.fastmail.com/jmap/upload/{accountId}/",
                "u 123/a"
            ),
            "https://api.fastmail.com/jmap/upload/u%20123%2Fa/"
        );
    }
}
