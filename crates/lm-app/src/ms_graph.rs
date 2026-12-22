//! Microsoft Graph API sync for Exchange Online / Microsoft 365 accounts
//! (post-EWS replacement: Microsoft retires EWS in Exchange Online in Oct 2026).
//!
//! All outbound requests go exclusively through `lm_policy::HttpClient` with
//! `graph.microsoft.com` explicitly allowlisted as `HostKind::Service`.

use std::time::Duration;

use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::SecretRecord;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

const GRAPH_HOST: &str = "graph.microsoft.com";
const GRAPH_BASE: &str = "https://graph.microsoft.com/v1.0";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct GraphSyncResultDto {
    pub account_id: i64,
    pub events_synced: usize,
    pub contacts_synced: usize,
    pub inbox_checked: bool,
    pub inbox_messages_seen: usize,
    pub detail: String,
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
         VALUES (?1, ?2, ?3, '#0078D4', 'https://graph.microsoft.com/v1.0/me/events', 'caldav', 1, 1)",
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
         VALUES (?1, ?2, ?3, 1)",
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
    // Graph returns ISO 8601 strings like "2026-12-22T18:00:00.0000000" (UTC when requested)
    // or "2026-12-22T00:00:00.0000000" for all-day events.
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

pub fn check_graph_mail_access(http: &HttpClient, access_token: &str) -> Result<usize, String> {
    let auth = format!("Bearer {access_token}");
    let url = format!("{GRAPH_BASE}/me/mailFolders/inbox/messages?$top=50&$select=id,subject");
    let resp = http
        .get_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| e.to_string())?;
    if resp.status >= 400 {
        return Err(format!("HTTP {}", resp.status));
    }
    let parsed: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    Ok(parsed
        .get("value")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0))
}

/// Blocking entry point run inside `spawn_blocking` to sync Microsoft Graph
/// Calendar + Contacts (and check Graph Mail fallback access) for one account.
pub fn sync_account_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<GraphSyncResultDto, String> {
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

    let http = build_graph_http()?;
    let email = account.email.clone();
    let raw_events = fetch_graph_calendar(&http, &access_token)?;
    let raw_contacts = fetch_graph_contacts(&http, &access_token)?;
    let (inbox_checked, inbox_messages_seen) = match check_graph_mail_access(&http, &access_token) {
        Ok(n) => (true, n),
        Err(_) => (false, 0),
    };

    let synced: Result<(usize, usize), String> = writer
        .write_blocking(move |conn| {
            let res = (|| -> Result<(usize, usize), String> {
                let e = upsert_graph_events(conn, account_id, &email, raw_events, now_utc)?;
                let c = upsert_graph_contacts(conn, account_id, &email, raw_contacts)?;
                Ok((e, c))
            })();
            Ok(res)
        })
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string());
    let (events_synced, contacts_synced) = synced?;

    Ok(GraphSyncResultDto {
        account_id,
        events_synced,
        contacts_synced,
        inbox_checked,
        inbox_messages_seen,
        detail: format!(
            "Synced {events_synced} calendar events and {contacts_synced} contacts via Microsoft Graph{}",
            if inbox_checked {
                format!(" (Graph Mail reachable: {inbox_messages_seen} recent inbox items)")
            } else {
                String::new()
            }
        ),
    })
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
}
