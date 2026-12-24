//! Google Calendar API v3 & Google People API v1 two-way sync for Google OAuth accounts.
//!
//! Uses `lm_policy::HttpClient` allowlisting only `www.googleapis.com` and
//! `people.googleapis.com`. Reuses `crate::auto_reply::load_google_access_token`
//! for token refresh and keyring access.

use std::time::Duration;

use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const GCAL_HOST: &str = "www.googleapis.com";
const PEOPLE_HOST: &str = "people.googleapis.com";
const GCAL_BASE: &str = "https://www.googleapis.com/calendar/v3";
const PEOPLE_BASE: &str = "https://people.googleapis.com/v1";
const MAX_PAGES: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct GoogleSyncResultDto {
    pub account_id: i64,
    pub calendars_synced: usize,
    pub events_synced: usize,
    pub contacts_synced: usize,
    pub detail: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoogleEventPatch {
    pub summary: String,
    pub description: String,
    pub location: String,
    pub dtstart_utc: i64,
    pub dtend_utc: i64,
    pub is_all_day: bool,
}

#[derive(Debug, Clone)]
pub struct GoogleContactPatch {
    pub display_name: String,
    pub given_name: Option<String>,
    pub family_name: Option<String>,
    pub organization: Option<String>,
    pub title: Option<String>,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
}

fn build_google_http() -> Result<HttpClient, String> {
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(GCAL_HOST, HostKind::Service)
        .and_then(|p| p.with(PEOPLE_HOST, HostKind::Service))
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(30)).map_err(|e| e.to_string())
}

fn percent_encode_path(s: &str) -> String {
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
}

fn parse_google_event_time(obj: Option<&Value>) -> Option<(i64, bool)> {
    let o = obj?;
    if let Some(date_time) = o.get("dateTime").and_then(Value::as_str) {
        let trimmed = date_time.trim();
        if let Ok(ts) = trimmed.parse::<jiff::Timestamp>() {
            return Some((ts.as_second(), false));
        }
        let no_frac = trimmed.split('.').next().unwrap_or(trimmed);
        let fallback = if no_frac.ends_with('Z') {
            no_frac.to_string()
        } else {
            format!("{}Z", &no_frac[..no_frac.len().min(19)])
        };
        return fallback
            .parse::<jiff::Timestamp>()
            .ok()
            .map(|ts| (ts.as_second(), false));
    }
    if let Some(date) = o.get("date").and_then(Value::as_str) {
        let d = date.trim();
        if d.len() >= 10 {
            let iso = format!("{}T00:00:00Z", &d[..10]);
            return iso
                .parse::<jiff::Timestamp>()
                .ok()
                .map(|ts| (ts.as_second(), true));
        }
    }
    None
}

fn format_google_event_time(epoch_secs: i64, is_all_day: bool) -> Value {
    let ts = jiff::Timestamp::from_second(epoch_secs).unwrap_or(jiff::Timestamp::UNIX_EPOCH);
    let iso = ts.to_string();
    if is_all_day {
        json!({ "date": &iso[..iso.len().min(10)] })
    } else {
        json!({ "dateTime": iso, "timeZone": "UTC" })
    }
}

pub fn build_google_event_payload(patch: &GoogleEventPatch) -> Value {
    let end = if patch.is_all_day && patch.dtend_utc <= patch.dtstart_utc {
        patch.dtstart_utc + 86_400
    } else {
        patch.dtend_utc.max(patch.dtstart_utc + 60)
    };
    json!({
        "summary": patch.summary,
        "description": patch.description,
        "location": patch.location,
        "start": format_google_event_time(patch.dtstart_utc, patch.is_all_day),
        "end": format_google_event_time(end, patch.is_all_day),
    })
}

pub fn build_google_person_payload(patch: &GoogleContactPatch) -> Value {
    let names = json!([{
        "displayName": patch.display_name,
        "givenName": patch.given_name.clone().unwrap_or_default(),
        "familyName": patch.family_name.clone().unwrap_or_default(),
    }]);
    let email_addresses: Vec<Value> = patch
        .emails
        .iter()
        .map(|s| s.trim())
        .filter(|s| s.contains('@'))
        .map(|v| json!({ "value": v }))
        .collect();
    let phone_numbers: Vec<Value> = patch
        .phones
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|v| json!({ "value": v }))
        .collect();
    let mut obj = serde_json::Map::new();
    obj.insert("names".into(), names);
    if !email_addresses.is_empty() {
        obj.insert("emailAddresses".into(), Value::Array(email_addresses));
    }
    if !phone_numbers.is_empty() {
        obj.insert("phoneNumbers".into(), Value::Array(phone_numbers));
    }
    let org = patch.organization.as_deref().unwrap_or("").trim();
    let title = patch.title.as_deref().unwrap_or("").trim();
    if !org.is_empty() || !title.is_empty() {
        obj.insert(
            "organizations".into(),
            json!([{ "name": org, "title": title }]),
        );
    }
    Value::Object(obj)
}

fn ensure_google_address_book(
    conn: &Connection,
    account_id: i64,
    email: &str,
) -> Result<(i64, Option<String>), String> {
    let url = format!("{PEOPLE_BASE}/people/me/connections#acct={account_id}");
    if let Some((id, tok)) = conn
        .query_row(
            "SELECT id, sync_token FROM address_books WHERE url = ?1",
            [&url],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok((id, tok));
    }
    conn.execute(
        "INSERT INTO address_books (account_id, name, url, read_only)
         VALUES (?1, ?2, ?3, 0)",
        params![account_id, format!("Google ({email})"), url],
    )
    .map_err(|e| e.to_string())?;
    Ok((conn.last_insert_rowid(), None))
}

fn ensure_google_calendar(
    conn: &Connection,
    account_id: i64,
    gcal_id: &str,
    summary: &str,
    color: &str,
    read_only: bool,
) -> Result<(i64, Option<String>), String> {
    let uuid = format!("google-cal-{account_id}-{gcal_id}");
    let url = format!(
        "{GCAL_BASE}/calendars/{}/events",
        percent_encode_path(gcal_id)
    );
    if let Some((id, tok)) = conn
        .query_row(
            "SELECT id, sync_token FROM calendars WHERE uuid = ?1",
            [&uuid],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        let _ = conn.execute(
            "UPDATE calendars SET name = ?2, colour = ?3, read_only = ?4 WHERE id = ?1",
            params![id, summary, color, i32::from(read_only)],
        );
        return Ok((id, tok));
    }
    conn.execute(
        "INSERT INTO calendars (account_id, uuid, name, colour, url, kind, read_only, visible)
         VALUES (?1, ?2, ?3, ?4, ?5, 'google', ?6, 1)",
        params![account_id, uuid, summary, color, url, i32::from(read_only)],
    )
    .map_err(|e| e.to_string())?;
    Ok((conn.last_insert_rowid(), None))
}

pub fn upsert_google_events(
    conn: &Connection,
    cal_id: i64,
    items: &[Value],
    now_utc: i64,
) -> Result<usize, String> {
    let mut synced = 0usize;
    for ev in items {
        let Some(gid) = ev
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let uid = format!("gcal:{gid}");
        if ev.get("status").and_then(Value::as_str) == Some("cancelled") {
            let _ = conn.execute(
                "DELETE FROM events WHERE calendar_id = ?1 AND uid = ?2",
                params![cal_id, uid],
            );
            continue;
        }
        let Some((dtstart, is_all_day)) = parse_google_event_time(ev.get("start")) else {
            continue;
        };
        let dtend = parse_google_event_time(ev.get("end"))
            .map(|(t, _)| t)
            .unwrap_or_else(|| {
                if is_all_day {
                    dtstart + 86_400
                } else {
                    dtstart + 3_600
                }
            });
        let summary = ev
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("(No title)");
        let description = ev.get("description").and_then(Value::as_str).unwrap_or("");
        let location = ev.get("location").and_then(Value::as_str).unwrap_or("");
        let meeting_url = ev
            .get("hangoutLink")
            .and_then(Value::as_str)
            .or_else(|| ev.get("htmlLink").and_then(Value::as_str))
            .unwrap_or("");
        let organizer = ev
            .get("organizer")
            .and_then(|o| o.get("email"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let rrule = ev
            .get("recurrence")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .find(|s| s.to_ascii_uppercase().starts_with("RRULE:"))
                    .map(|s| s[6..].to_string())
            });
        let raw_ical = format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Amalgative Mail//Google//EN\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{summary}\r\nDESCRIPTION:{description}\r\nLOCATION:{location}\r\nURL:{meeting_url}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        );
        conn.execute(
            "INSERT INTO events (
                calendar_id, uid, recurrence_id, href, summary, description, location, url,
                dtstart_utc, dtend_utc, is_all_day, rrule, organizer, raw_ical, created_at, updated_at
             ) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)
             ON CONFLICT(calendar_id, uid, recurrence_id) DO UPDATE SET
                href = excluded.href,
                summary = excluded.summary,
                description = excluded.description,
                location = excluded.location,
                url = excluded.url,
                dtstart_utc = excluded.dtstart_utc,
                dtend_utc = excluded.dtend_utc,
                is_all_day = excluded.is_all_day,
                rrule = excluded.rrule,
                organizer = excluded.organizer,
                raw_ical = excluded.raw_ical,
                updated_at = excluded.updated_at",
            params![
                cal_id,
                uid,
                gid,
                summary,
                description,
                location,
                (!meeting_url.is_empty()).then_some(meeting_url),
                dtstart,
                dtend,
                i32::from(is_all_day),
                rrule,
                (!organizer.is_empty()).then_some(organizer),
                raw_ical,
                now_utc
            ],
        )
        .map_err(|e| e.to_string())?;
        let ev_id: i64 = conn
            .query_row(
                "SELECT id FROM events WHERE calendar_id = ?1 AND uid = ?2 AND recurrence_id = ''",
                params![cal_id, uid],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM occurrences WHERE event_id = ?1", [ev_id]);
        let _ = conn.execute(
            "INSERT OR IGNORE INTO occurrences (event_id, start_utc, end_utc, is_override)
             VALUES (?1, ?2, ?3, 0)",
            params![ev_id, dtstart, dtend],
        );
        synced += 1;
    }
    Ok(synced)
}

pub fn upsert_google_contacts(
    conn: &Connection,
    book_id: i64,
    people: &[Value],
) -> Result<usize, String> {
    let mut synced = 0usize;
    for person in people {
        let Some(res_name) = person
            .get("resourceName")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let deleted = person
            .get("metadata")
            .and_then(|m| m.get("deleted"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if deleted {
            let _ = conn.execute(
                "DELETE FROM contacts WHERE address_book_id = ?1 AND uid = ?2",
                params![book_id, res_name],
            );
            continue;
        }
        let etag = person.get("etag").and_then(Value::as_str).unwrap_or("");
        let primary_name = person
            .get("names")
            .and_then(Value::as_array)
            .and_then(|a| a.first());
        let display_name = primary_name
            .and_then(|n| n.get("displayName"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let given_name = primary_name
            .and_then(|n| n.get("givenName"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let family_name = primary_name
            .and_then(|n| n.get("familyName"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let primary_org = person
            .get("organizations")
            .and_then(Value::as_array)
            .and_then(|a| a.first());
        let organization = primary_org
            .and_then(|o| o.get("name"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let title = primary_org
            .and_then(|o| o.get("title"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let emails: Vec<String> = person
            .get("emailAddresses")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|e| e.get("value").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| s.contains('@'))
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let phones: Vec<String> = person
            .get("phoneNumbers")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|p| p.get("value").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();

        let eff_name = if display_name.trim().is_empty() {
            emails
                .first()
                .cloned()
                .unwrap_or_else(|| res_name.to_string())
        } else {
            display_name
        };
        let raw_vcard = format!(
            "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:{res_name}\r\nFN:{eff_name}\r\nEND:VCARD\r\n"
        );
        conn.execute(
            "INSERT INTO contacts (
                address_book_id, uid, href, etag, display_name, given_name, family_name,
                organization, title, raw_vcard
             ) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(address_book_id, uid) DO UPDATE SET
                href = excluded.href,
                etag = excluded.etag,
                display_name = excluded.display_name,
                given_name = excluded.given_name,
                family_name = excluded.family_name,
                organization = excluded.organization,
                title = excluded.title,
                raw_vcard = excluded.raw_vcard",
            params![
                book_id,
                res_name,
                etag,
                eff_name,
                given_name,
                family_name,
                organization,
                title,
                raw_vcard
            ],
        )
        .map_err(|e| e.to_string())?;
        let cid: i64 = conn
            .query_row(
                "SELECT id FROM contacts WHERE address_book_id = ?1 AND uid = ?2",
                params![book_id, res_name],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM contact_addresses WHERE contact_id = ?1", [cid]);
        for (idx, addr) in emails.iter().enumerate() {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'email', ?2, 'work', ?3)",
                params![cid, addr, i32::from(idx == 0)],
            );
        }
        for (idx, phone) in phones.iter().enumerate() {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'phone', ?2, 'mobile', ?3)",
                params![cid, phone, i32::from(idx == 0)],
            );
        }
        synced += 1;
    }
    Ok(synced)
}

fn fetch_google_calendar_events(
    http: &HttpClient,
    auth: &str,
    gcal_id: &str,
    mut sync_token: Option<String>,
) -> Result<(Vec<Value>, Option<String>), String> {
    let base_url = format!(
        "{GCAL_BASE}/calendars/{}/events",
        percent_encode_path(gcal_id)
    );
    let mut all = Vec::new();
    let mut page_token: Option<String> = None;
    let mut next_sync: Option<String> = None;

    for _ in 0..MAX_PAGES {
        let mut url = format!("{base_url}?maxResults=250");
        if let Some(ref st) = sync_token {
            url.push_str(&format!("&syncToken={}", percent_encode_path(st)));
        }
        if let Some(ref pt) = page_token {
            url.push_str(&format!("&pageToken={}", percent_encode_path(pt)));
        }
        let resp = http
            .get_json(&url, &[("Authorization", auth)])
            .map_err(|e| format!("Google Calendar events fetch failed: {e}"))?;
        if resp.status == 410 && sync_token.is_some() {
            // Sync token expired — reset and do a full sync.
            sync_token = None;
            page_token = None;
            all.clear();
            continue;
        }
        if resp.status == 401 || resp.status == 403 {
            return Err(format!(
                "Google Calendar denied (HTTP {}). Click Re-consent on this Google account in Settings → Accounts to grant calendar access.",
                resp.status
            ));
        }
        if resp.status >= 400 {
            return Err(format!(
                "Google Calendar error (HTTP {}): {}",
                resp.status,
                resp.body.chars().take(200).collect::<String>()
            ));
        }
        let val: Value =
            serde_json::from_str(&resp.body).map_err(|e| format!("invalid Calendar JSON: {e}"))?;
        if let Some(items) = val.get("items").and_then(Value::as_array) {
            all.extend(items.iter().cloned());
        }
        if let Some(nst) = val.get("nextSyncToken").and_then(Value::as_str) {
            next_sync = Some(nst.to_string());
        }
        match val
            .get("nextPageToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            Some(pt) => page_token = Some(pt.to_string()),
            None => break,
        }
    }
    Ok((all, next_sync))
}

fn fetch_google_people(
    http: &HttpClient,
    auth: &str,
    mut sync_token: Option<String>,
) -> Result<(Vec<Value>, Option<String>), String> {
    let mut all = Vec::new();
    let mut page_token: Option<String> = None;
    let mut next_sync: Option<String> = None;

    for _ in 0..MAX_PAGES {
        let mut url = format!(
            "{PEOPLE_BASE}/people/me/connections?personFields=names,emailAddresses,phoneNumbers,organizations,birthdays&pageSize=200&requestSyncToken=true"
        );
        if let Some(ref st) = sync_token {
            url.push_str(&format!("&syncToken={}", percent_encode_path(st)));
        }
        if let Some(ref pt) = page_token {
            url.push_str(&format!("&pageToken={}", percent_encode_path(pt)));
        }
        let resp = http
            .get_json(&url, &[("Authorization", auth)])
            .map_err(|e| format!("Google People fetch failed: {e}"))?;
        if resp.status == 410 && sync_token.is_some() {
            sync_token = None;
            page_token = None;
            all.clear();
            continue;
        }
        if resp.status == 401 || resp.status == 403 {
            return Err(format!(
                "Google Contacts denied (HTTP {}). Click Re-consent on this Google account in Settings → Accounts to grant contacts access.",
                resp.status
            ));
        }
        if resp.status >= 400 {
            return Err(format!(
                "Google Contacts error (HTTP {}): {}",
                resp.status,
                resp.body.chars().take(200).collect::<String>()
            ));
        }
        let val: Value =
            serde_json::from_str(&resp.body).map_err(|e| format!("invalid People JSON: {e}"))?;
        if let Some(items) = val.get("connections").and_then(Value::as_array) {
            all.extend(items.iter().cloned());
        }
        if let Some(nst) = val.get("nextSyncToken").and_then(Value::as_str) {
            next_sync = Some(nst.to_string());
        }
        match val
            .get("nextPageToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            Some(pt) => page_token = Some(pt.to_string()),
            None => break,
        }
    }
    Ok((all, next_sync))
}

pub fn sync_google_account_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<GoogleSyncResultDto, String> {
    let (email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");

    let list_resp = http
        .get_json(
            &format!("{GCAL_BASE}/users/me/calendarList?maxResults=100"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Google calendarList failed: {e}"))?;
    if list_resp.status == 401 || list_resp.status == 403 {
        return Err(format!(
            "Google Calendar permission denied (HTTP {}). Click Re-consent on this Google account in Settings → Accounts to grant Calendar & Contacts scopes.",
            list_resp.status
        ));
    }
    let mut calendars_synced = 0usize;
    let mut events_synced = 0usize;
    if list_resp.status < 400 {
        let cal_list: Value = serde_json::from_str(&list_resp.body)
            .map_err(|e| format!("invalid calendarList JSON: {e}"))?;
        let entries = cal_list
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for entry in entries {
            let Some(gcal_id) = entry.get("id").and_then(Value::as_str) else {
                continue;
            };
            let summary = entry
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("Google Calendar")
                .to_string();
            let color = entry
                .get("backgroundColor")
                .and_then(Value::as_str)
                .unwrap_or("#4285F4")
                .to_string();
            let role = entry
                .get("accessRole")
                .and_then(Value::as_str)
                .unwrap_or("owner");
            let read_only = matches!(role, "reader" | "freeBusyReader");
            let gcal_id_owned = gcal_id.to_string();
            let (cal_id, sync_tok) = writer
                .write_blocking(move |conn| {
                    Ok(ensure_google_calendar(
                        conn,
                        account_id,
                        &gcal_id_owned,
                        &summary,
                        &color,
                        read_only,
                    ))
                })
                .map_err(|e| e.to_string())??;
            if let Ok((items, next_tok)) =
                fetch_google_calendar_events(&http, &auth, gcal_id, sync_tok)
            {
                let count = writer
                    .write_blocking(move |conn| {
                        let n = match upsert_google_events(conn, cal_id, &items, now_utc) {
                            Ok(n) => n,
                            Err(e) => return Ok(Err(e)),
                        };
                        if let Some(nt) = next_tok {
                            let _ = conn.execute(
                                "UPDATE calendars SET sync_token = ?2 WHERE id = ?1",
                                params![cal_id, nt],
                            );
                        }
                        Ok(Ok::<usize, String>(n))
                    })
                    .map_err(|e| e.to_string())??;
                events_synced += count;
            }
            calendars_synced += 1;
        }
    }

    let email_clone = email.clone();
    let (book_id, book_tok) = writer
        .write_blocking(move |conn| Ok(ensure_google_address_book(conn, account_id, &email_clone)))
        .map_err(|e| e.to_string())??;
    let (people, next_book_tok) = fetch_google_people(&http, &auth, book_tok)?;
    let contacts_synced = writer
        .write_blocking(move |conn| {
            let n = match upsert_google_contacts(conn, book_id, &people) {
                Ok(n) => n,
                Err(e) => return Ok(Err(e)),
            };
            if let Some(nt) = next_book_tok {
                let _ = conn.execute(
                    "UPDATE address_books SET sync_token = ?2 WHERE id = ?1",
                    params![book_id, nt],
                );
            }
            Ok(Ok::<usize, String>(n))
        })
        .map_err(|e| e.to_string())??;

    Ok(GoogleSyncResultDto {
        account_id,
        calendars_synced,
        events_synced,
        contacts_synced,
        detail: format!(
            "Synced {calendars_synced} Google calendar(s), {events_synced} event(s), and {contacts_synced} contact(s)."
        ),
    })
}

pub fn update_google_event_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    calendar_url: &str,
    google_event_id: &str,
    patch: &GoogleEventPatch,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let url = format!("{calendar_url}/{}", percent_encode_path(google_event_id));
    let payload = build_google_event_payload(patch).to_string();
    let _ = http.patch_json(&url, &[("Authorization", auth.as_str())], &payload);
    Ok(())
}

pub fn delete_google_event_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    calendar_url: &str,
    google_event_id: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let url = format!("{calendar_url}/{}", percent_encode_path(google_event_id));
    let _ = http.delete_json(&url, &[("Authorization", auth.as_str())]);
    Ok(())
}

pub fn update_google_contact_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    resource_name: &str,
    etag: &str,
    patch: &GoogleContactPatch,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let mut body = build_google_person_payload(patch);
    if !etag.is_empty() {
        body["etag"] = json!(etag);
    }
    let url = format!(
        "{PEOPLE_BASE}/{resource_name}:updateContact?updatePersonFields=names,emailAddresses,phoneNumbers,organizations"
    );
    let _ = http.patch_json(&url, &[("Authorization", auth.as_str())], &body.to_string());
    Ok(())
}

pub fn delete_google_contact_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    resource_name: &str,
    now_utc: i64,
) -> Result<(), String> {
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let url = format!("{PEOPLE_BASE}/{resource_name}:deleteContact");
    let _ = http.delete_json(&url, &[("Authorization", auth.as_str())]);
    Ok(())
}

#[cfg(test)]
pub fn is_google_oauth_account(conn: &Connection, account_id: i64) -> bool {
    lm_sync::setup::load_one(conn, account_id)
        .ok()
        .is_some_and(|acc| {
            lm_oauth::providers::for_imap_host(&acc.host) == Some(lm_oauth::providers::Kind::Google)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_event_and_contact_payloads_and_upsert_work() {
        let ev_payload = build_google_event_payload(&GoogleEventPatch {
            summary: "Design Review".into(),
            description: "Deck link".into(),
            location: "Room B".into(),
            dtstart_utc: 1_798_070_400,
            dtend_utc: 1_798_074_000,
            is_all_day: false,
        });
        assert_eq!(ev_payload["summary"], json!("Design Review"));
        assert!(ev_payload["start"]["dateTime"].is_string());

        let all_day = build_google_event_payload(&GoogleEventPatch {
            summary: "Holiday".into(),
            description: String::new(),
            location: String::new(),
            dtstart_utc: 1_798_070_400,
            dtend_utc: 1_798_070_400,
            is_all_day: true,
        });
        assert!(all_day["start"]["date"].is_string());
        assert!(all_day["end"]["date"].is_string());

        let person_payload = build_google_person_payload(&GoogleContactPatch {
            display_name: "Alice Doe".into(),
            given_name: Some("Alice".into()),
            family_name: Some("Doe".into()),
            organization: Some("Acme".into()),
            title: Some("Lead".into()),
            emails: vec!["alice@example.com".into()],
            phones: vec!["555-0100".into()],
        });
        assert_eq!(
            person_payload["emailAddresses"][0]["value"],
            json!("alice@example.com")
        );

        let dir = tempfile::tempdir().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (id, uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, enabled, created_at, updated_at)
             VALUES (1, 'g1', 'Luke', 'luke@gmail.com', 'imap', '{\"imap\":{\"host\":\"imap.gmail.com\",\"port\":993,\"security\":\"implicit_tls\"}}', 'acct:g1', '{}', '{}', 1, 1, 1);",
            [],
        )
        .unwrap();
        assert!(is_google_oauth_account(conn, 1));
        let (cal_id, _) =
            ensure_google_calendar(conn, 1, "primary", "Personal", "#4285F4", false).unwrap();
        let events = vec![
            json!({
                "id": "ev1",
                "summary": "Sync Test",
                "start": { "dateTime": "2026-12-24T10:00:00Z" },
                "end": { "dateTime": "2026-12-24T11:00:00Z" }
            }),
            json!({
                "id": "ev2",
                "status": "cancelled"
            }),
        ];
        assert_eq!(upsert_google_events(conn, cal_id, &events, 100).unwrap(), 1);
        let (book_id, _) = ensure_google_address_book(conn, 1, "luke@gmail.com").unwrap();
        let people = vec![json!({
            "resourceName": "people/c1",
            "etag": "e1",
            "names": [{ "displayName": "Bob Smith", "givenName": "Bob", "familyName": "Smith" }],
            "emailAddresses": [{ "value": "bob@example.com" }]
        })];
        assert_eq!(upsert_google_contacts(conn, book_id, &people).unwrap(), 1);
    }
}
