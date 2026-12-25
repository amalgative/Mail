//! Google Calendar API v3 & Google People API v1 two-way sync for Google OAuth accounts.
//!
//! Uses `lm_policy::HttpClient` allowlisting only `www.googleapis.com` and
//! `people.googleapis.com`. Reuses `crate::auto_reply::load_google_access_token`
//! for token refresh and keyring access.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const GCAL_HOST: &str = "www.googleapis.com";
const PEOPLE_HOST: &str = "people.googleapis.com";
const GTASKS_HOST: &str = "tasks.googleapis.com";
const GCAL_BASE: &str = "https://www.googleapis.com/calendar/v3";
const PEOPLE_BASE: &str = "https://people.googleapis.com/v1";
const GTASKS_BASE: &str = "https://tasks.googleapis.com/tasks/v1";
const MAX_PAGES: usize = 12;

fn fetch_google_contact_groups(http: &HttpClient, auth: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut page_token: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let mut url = format!("{PEOPLE_BASE}/contactGroups?pageSize=200");
        if let Some(ref pt) = page_token {
            url.push_str(&format!("&pageToken={}", percent_encode_path(pt)));
        }
        let Ok(resp) = http.get_json(&url, &[("Authorization", auth)]) else {
            break;
        };
        if resp.status >= 400 {
            break;
        }
        let Ok(val) = serde_json::from_str::<Value>(&resp.body) else {
            break;
        };
        if let Some(groups) = val.get("contactGroups").and_then(Value::as_array) {
            for g in groups {
                let Some(res_name) = g.get("resourceName").and_then(Value::as_str) else {
                    continue;
                };
                let gtype = g.get("groupType").and_then(Value::as_str).unwrap_or("");
                let keep = gtype == "USER_CONTACT_GROUP"
                    || matches!(
                        res_name,
                        "contactGroups/starred"
                            | "contactGroups/family"
                            | "contactGroups/friends"
                            | "contactGroups/coworkers"
                    );
                if !keep {
                    continue;
                }
                let label = g
                    .get("formattedName")
                    .or_else(|| g.get("name"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(name) = label {
                    map.insert(res_name.to_string(), name.to_string());
                }
            }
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
    map
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct GoogleSyncResultDto {
    pub account_id: i64,
    pub calendars_synced: usize,
    pub events_synced: usize,
    pub contacts_synced: usize,
    pub tasks_synced: usize,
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
    pub groups: Vec<String>,
}

fn build_google_http() -> Result<HttpClient, String> {
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(GCAL_HOST, HostKind::Service)
        .and_then(|p| p.with(PEOPLE_HOST, HostKind::Service))
        .and_then(|p| p.with(GTASKS_HOST, HostKind::Service))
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

pub fn parse_google_birthday(person: &Value) -> Option<String> {
    let entry = person
        .get("birthdays")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())?;
    if let Some(d) = entry.get("date") {
        let month = d.get("month").and_then(Value::as_u64);
        let day = d.get("day").and_then(Value::as_u64);
        let year = d.get("year").and_then(Value::as_u64);
        if let (Some(m), Some(dy)) = (month, day) {
            return Some(match year {
                Some(y) if y > 0 => format!("{y:04}-{m:02}-{dy:02}"),
                _ => format!("--{m:02}-{dy:02}"),
            });
        }
    }
    entry
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn upsert_google_contacts(
    conn: &Connection,
    book_id: i64,
    people: &[Value],
    group_names: &HashMap<String, String>,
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
        let phones: Vec<(String, String)> = person
            .get("phoneNumbers")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|p| {
                        let val = p.get("value").and_then(Value::as_str)?.trim();
                        if val.is_empty() {
                            return None;
                        }
                        let lbl = p
                            .get("formattedType")
                            .or_else(|| p.get("type"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("mobile");
                        Some((val.to_string(), lbl.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let birthday = parse_google_birthday(person);
        let addresses: Vec<(String, String)> = person
            .get("addresses")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| {
                        let val = a.get("formattedValue").and_then(Value::as_str)?.trim();
                        if val.is_empty() {
                            return None;
                        }
                        let lbl = a
                            .get("formattedType")
                            .or_else(|| a.get("type"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        Some((val.to_string(), lbl.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let notes: Vec<String> = person
            .get("biographies")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|b| b.get("value").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let urls: Vec<String> = person
            .get("urls")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|u| u.get("value").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let mut seen_groups = HashSet::new();
        let groups: Vec<String> = person
            .get("memberships")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| {
                        let gres = m
                            .get("contactGroupMembership")
                            .and_then(|c| c.get("contactGroupResourceName"))
                            .and_then(Value::as_str)?;
                        let gname = group_names.get(gres)?;
                        if seen_groups.insert(gname.to_lowercase()) {
                            Some(gname.clone())
                        } else {
                            None
                        }
                    })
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
                organization, title, birthday, raw_vcard
             ) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(address_book_id, uid) DO UPDATE SET
                href = excluded.href,
                etag = excluded.etag,
                display_name = excluded.display_name,
                given_name = excluded.given_name,
                family_name = excluded.family_name,
                organization = excluded.organization,
                title = excluded.title,
                birthday = COALESCE(excluded.birthday, contacts.birthday),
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
                birthday,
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
        for (idx, (phone, label)) in phones.iter().enumerate() {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'tel', ?2, ?3, ?4)",
                params![cid, phone, label, i32::from(idx == 0)],
            );
        }
        for (addr, label) in &addresses {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'adr', ?2, ?3, 0)",
                params![cid, addr, label],
            );
        }
        for note in &notes {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'note', ?2, '', 0)",
                params![cid, note],
            );
        }
        for u in &urls {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'url', ?2, '', 0)",
                params![cid, u],
            );
        }
        for g in &groups {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, label, is_preferred)
                 VALUES (?1, 'group', ?2, '', 0)",
                params![cid, g],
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

pub fn extract_google_photo_url(person: &Value) -> Option<String> {
    let photos = person.get("photos")?.as_array()?;
    let mut fallback: Option<String> = None;
    for p in photos {
        if p.get("default").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let Some(url_str) = p
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Ok(parsed) = url::Url::parse(url_str) else {
            continue;
        };
        if parsed.scheme() != "https" {
            continue;
        }
        let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
            continue;
        };
        if !host.ends_with(".googleusercontent.com") {
            continue;
        }
        let is_primary = p
            .get("metadata")
            .and_then(|m| m.get("primary"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if is_primary {
            return Some(url_str.to_string());
        }
        if fallback.is_none() {
            fallback = Some(url_str.to_string());
        }
    }
    fallback
}

fn sync_google_contact_photos(
    conn: &Connection,
    data_dir: &std::path::Path,
    book_id: i64,
    people: &[Value],
) -> usize {
    let mut targets: Vec<(i64, String)> = Vec::new();
    let mut hosts: HashSet<String> = HashSet::new();
    for person in people {
        let Some(res_name) = person
            .get("resourceName")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(photo_url) = extract_google_photo_url(person) else {
            continue;
        };
        let Ok(cid) = conn.query_row(
            "SELECT id FROM contacts WHERE address_book_id = ?1 AND uid = ?2 LIMIT 1",
            params![book_id, res_name],
            |r| r.get::<_, i64>(0),
        ) else {
            continue;
        };
        if crate::contacts::get_contact_photo(data_dir, cid)
            .ok()
            .flatten()
            .is_some()
        {
            continue;
        }
        if let Ok(parsed) = url::Url::parse(&photo_url) {
            if let Some(h) = parsed.host_str() {
                hosts.insert(h.to_ascii_lowercase());
            }
        }
        targets.push((cid, photo_url));
        if targets.len() >= 40 {
            break;
        }
    }
    if targets.is_empty() || hosts.is_empty() {
        return 0;
    }
    let mut policy = EgressPolicy::new(EgressMode::Configured);
    for h in &hosts {
        let Ok(next) = policy.with(h, HostKind::MailOrCalendar) else {
            return 0;
        };
        policy = next;
    }
    let Ok(http) = HttpClient::new(policy, Duration::from_secs(10)) else {
        return 0;
    };
    let mut saved = 0usize;
    for (cid, url) in targets {
        if let Ok((_ct, bytes)) = http.get_bytes(&url, 512 * 1024) {
            if crate::contacts::save_contact_photo(data_dir, cid, &bytes).is_ok() {
                saved += 1;
            }
        }
    }
    saved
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
            "{PEOPLE_BASE}/people/me/connections?personFields=names,emailAddresses,phoneNumbers,organizations,birthdays,addresses,biographies,urls,memberships,photos&pageSize=200&requestSyncToken=true"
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
    let effective_book_tok = book_tok.and_then(|t| t.strip_prefix("v4:").map(ToOwned::to_owned));
    let group_names = fetch_google_contact_groups(&http, &auth);
    let (people, next_book_tok) = fetch_google_people(&http, &auth, effective_book_tok)?;
    let people_for_photos = people.clone();
    let contacts_synced = writer
        .write_blocking(move |conn| {
            let n = match upsert_google_contacts(conn, book_id, &people, &group_names) {
                Ok(n) => n,
                Err(e) => return Ok(Err(e)),
            };
            if let Some(nt) = next_book_tok {
                let versioned = format!("v4:{nt}");
                let _ = conn.execute(
                    "UPDATE address_books SET sync_token = ?2 WHERE id = ?1",
                    params![book_id, versioned],
                );
            }
            if let Some(data_dir) = crate::store_path().parent() {
                let _ = sync_google_contact_photos(conn, data_dir, book_id, &people_for_photos);
            }
            Ok(Ok::<usize, String>(n))
        })
        .map_err(|e| e.to_string())??;

    let tasks_synced = sync_google_tasks_with_http(writer, &http, &auth, account_id, now_utc);
    let flushed = flush_google_write_queue_blocking(writer, account_id, now_utc).unwrap_or(0);
    let mut parts = vec![
        format!("{calendars_synced} Google calendar(s)"),
        format!("{events_synced} event(s)"),
        format!("{contacts_synced} contact(s)"),
    ];
    if tasks_synced > 0 {
        parts.push(format!("{tasks_synced} task(s)"));
    }
    let detail = if flushed > 0 {
        format!(
            "Synced {}, and flushed {flushed} queued edit(s).",
            parts.join(", ")
        )
    } else {
        format!("Synced {}.", parts.join(", "))
    };
    Ok(GoogleSyncResultDto {
        account_id,
        calendars_synced,
        events_synced,
        contacts_synced,
        tasks_synced,
        detail,
    })
}

pub fn parse_google_task_due(raw: Option<&str>) -> Option<i64> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    let date_part = s.get(..10)?;
    let y: i64 = date_part.get(0..4)?.parse().ok()?;
    let m: i64 = date_part.get(5..7)?.parse().ok()?;
    let d: i64 = date_part.get(8..10)?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y_adj = y - if m <= 2 { 1 } else { 0 };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400)
}

fn sync_google_tasks_with_http(
    writer: &lm_store::Writer,
    http: &HttpClient,
    auth: &str,
    account_id: i64,
    now_utc: i64,
) -> usize {
    let Ok(lists_resp) = http.get_json(
        &format!("{GTASKS_BASE}/users/@me/lists?maxResults=100"),
        &[("Authorization", auth)],
    ) else {
        return 0;
    };
    if lists_resp.status == 401 || lists_resp.status == 403 || lists_resp.status >= 400 {
        // Account may not have re-consented for Google Tasks scope yet; keep Cal/Contacts working.
        return 0;
    }
    let Ok(lists_val) = serde_json::from_str::<Value>(&lists_resp.body) else {
        return 0;
    };
    let Some(lists) = lists_val.get("items").and_then(Value::as_array) else {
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
        let list_title = list
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("My Tasks")
            .to_string();
        let list_url = format!("{GTASKS_BASE}/lists/{list_id}");
        let list_uuid = format!("gtasklist:{account_id}:{list_id}");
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
                        params![list_title, list_url, id],
                    );
                    id
                } else {
                    conn.execute(
                        "INSERT INTO calendars (account_id, uuid, name, colour, url, kind, read_only, visible)
                         VALUES (?1, ?2, ?3, '#4285F4', ?4, 'google_tasks', 0, 0)",
                        params![account_id, list_uuid, list_title, list_url],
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
            &format!(
                "{GTASKS_BASE}/lists/{}/tasks?showCompleted=true&showHidden=true&maxResults=100",
                percent_encode_path(list_id)
            ),
            &[("Authorization", auth)],
        ) else {
            continue;
        };
        if tasks_resp.status >= 400 {
            continue;
        }
        let Ok(tasks_val) = serde_json::from_str::<Value>(&tasks_resp.body) else {
            continue;
        };
        let Some(items) = tasks_val.get("items").and_then(Value::as_array).cloned() else {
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
                    if item.get("deleted").and_then(Value::as_bool).unwrap_or(false) {
                        let uid = format!("gtask:{list_id_owned}:{tid}");
                        let _ = conn.execute("DELETE FROM tasks WHERE uid = ?1", [uid]);
                        continue;
                    }
                    let summary = item
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("(Untitled task)");
                    let notes = item.get("notes").and_then(Value::as_str).unwrap_or("");
                    let completed = item
                        .get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.eq_ignore_ascii_case("completed"));
                    let status = if completed { "COMPLETED" } else { "NEEDS-ACTION" };
                    let due_utc = parse_google_task_due(item.get("due").and_then(Value::as_str));
                    let completed_utc = if completed { Some(now_utc) } else { None };
                    let uid = format!("gtask:{list_id_owned}:{tid}");
                    let remote_href = format!("{list_id_owned}/{tid}");
                    let etag = item.get("etag").and_then(Value::as_str).unwrap_or("");
                    let _ = conn.execute(
                        "INSERT INTO tasks
                           (calendar_id, uid, remote_href, etag, summary, description, status,
                            priority, due_utc, completed_utc, is_all_day, rrule, created_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, 1, NULL, ?10, ?10)
                         ON CONFLICT(uid) DO UPDATE SET
                           calendar_id = excluded.calendar_id,
                           remote_href = excluded.remote_href,
                           etag = excluded.etag,
                           summary = excluded.summary,
                           description = excluded.description,
                           status = excluded.status,
                           due_utc = excluded.due_utc,
                           completed_utc = COALESCE(excluded.completed_utc, tasks.completed_utc),
                           updated_at = excluded.updated_at",
                        params![
                            cal_id,
                            uid,
                            remote_href,
                            etag,
                            summary,
                            notes,
                            status,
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

pub fn push_google_task_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    task_id: i64,
    now_utc: i64,
) -> Result<(), String> {
    struct TaskPushMeta {
        cal_url: String,
        remote_href: Option<String>,
        summary: String,
        description: String,
        status: String,
        due_utc: Option<i64>,
    }
    let meta: Option<TaskPushMeta> = writer
        .write_blocking(move |conn| {
            let row = conn
                .query_row(
                    "SELECT COALESCE(c.url, ''), t.remote_href, t.summary, t.description, t.status, t.due_utc
                       FROM tasks t
                       JOIN calendars c ON c.id = t.calendar_id
                      WHERE t.id = ?1 AND c.kind = 'google_tasks'",
                    [task_id],
                    |r| {
                        Ok(TaskPushMeta {
                            cal_url: r.get(0)?,
                            remote_href: r.get(1)?,
                            summary: r.get(2)?,
                            description: r.get(3)?,
                            status: r.get(4)?,
                            due_utc: r.get(5)?,
                        })
                    },
                )
                .optional()
                .ok()
                .flatten();
            Ok(row)
        })
        .map_err(|e| e.to_string())?;
    let Some(TaskPushMeta {
        cal_url,
        remote_href,
        summary,
        description,
        status,
        due_utc,
    }) = meta
    else {
        return Ok(());
    };
    let Some(list_id) = cal_url.rsplit('/').next().filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let mut payload = json!({
        "title": summary,
        "notes": description,
        "status": if status == "COMPLETED" { "completed" } else { "needsAction" },
    });
    if let Some(d) = due_utc {
        if let Ok(ts) = jiff::Timestamp::from_second(d) {
            payload["due"] = json!(ts.strftime("%Y-%m-%dT00:00:00.000Z").to_string());
        }
    }
    let existing_tid = remote_href
        .as_deref()
        .and_then(|h| h.rsplit_once('/').map(|(_, tid)| tid.to_string()));
    let resp = if let Some(tid) = existing_tid {
        let url = format!(
            "{GTASKS_BASE}/lists/{}/tasks/{}",
            percent_encode_path(list_id),
            percent_encode_path(&tid)
        );
        http.patch_json(
            &url,
            &[("Authorization", auth.as_str())],
            &payload.to_string(),
        )
    } else {
        let url = format!("{GTASKS_BASE}/lists/{}/tasks", percent_encode_path(list_id));
        http.post_json(
            &url,
            &[("Authorization", auth.as_str())],
            &payload.to_string(),
        )
    }
    .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)?;
    if let Ok(val) = serde_json::from_str::<Value>(&resp.body) {
        if let Some(new_tid) = val.get("id").and_then(Value::as_str) {
            let new_href = format!("{list_id}/{new_tid}");
            let new_etag = val
                .get("etag")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let _ = writer.write_blocking(move |conn| {
                let _ = conn.execute(
                    "UPDATE tasks SET remote_href = ?1, etag = ?2 WHERE id = ?3",
                    params![new_href, new_etag, task_id],
                );
                Ok(())
            });
        }
    }
    Ok(())
}

pub fn delete_google_task_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    remote_href: &str,
    now_utc: i64,
) -> Result<(), String> {
    let Some((list_id, tid)) = remote_href.rsplit_once('/') else {
        return Ok(());
    };
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let url = format!(
        "{GTASKS_BASE}/lists/{}/tasks/{}",
        percent_encode_path(list_id),
        percent_encode_path(tid)
    );
    let resp = http
        .delete_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)
}

fn check_google_write_status(status: u16, body: &str) -> Result<(), String> {
    if (200..300).contains(&status) || status == 404 || status == 410 {
        return Ok(());
    }
    Err(format!("Google API HTTP {status}: {body}"))
}

pub fn create_google_event_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    calendar_url: &str,
    local_event_id: i64,
    patch: &GoogleEventPatch,
    now_utc: i64,
) -> Result<Option<String>, String> {
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let payload = build_google_event_payload(patch).to_string();
    let resp = http
        .post_json(calendar_url, &[("Authorization", auth.as_str())], &payload)
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)?;
    let created: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let remote_id = created.get("id").and_then(Value::as_str).map(String::from);
    if let Some(ref rid) = remote_id {
        let rid_c = rid.clone();
        let _ = writer.write_blocking(move |conn| {
            let _ = conn.execute(
                "UPDATE events SET uid = ?1, href = ?1, updated_at = ?2 WHERE id = ?3",
                params![rid_c, now_utc, local_event_id],
            );
            Ok(())
        });
    }
    Ok(remote_id)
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
    let resp = http
        .patch_json(&url, &[("Authorization", auth.as_str())], &payload)
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)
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
    let resp = http
        .delete_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)
}

pub fn diff_google_group_memberships(
    desired_names: &[String],
    current_group_res: &HashSet<String>,
    group_map: &HashMap<String, String>,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut name_to_res: HashMap<String, String> = HashMap::new();
    for (res, label) in group_map {
        name_to_res.insert(label.trim().to_ascii_lowercase(), res.clone());
    }

    let mut seen_desired: HashSet<String> = HashSet::new();
    let mut desired_res: HashSet<String> = HashSet::new();
    let mut to_add_res: Vec<String> = Vec::new();
    let mut to_create_names: Vec<String> = Vec::new();

    for raw in desired_names {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if !seen_desired.insert(lower.clone()) {
            continue;
        }
        if let Some(res) = name_to_res.get(&lower) {
            desired_res.insert(res.clone());
            if !current_group_res.contains(res) {
                to_add_res.push(res.clone());
            }
        } else {
            to_create_names.push(trimmed.to_string());
        }
    }

    let mut to_remove_res: Vec<String> = current_group_res
        .iter()
        .filter(|res| group_map.contains_key(*res) && !desired_res.contains(*res))
        .cloned()
        .collect();
    to_remove_res.sort();
    to_add_res.sort();
    (to_add_res, to_remove_res, to_create_names)
}

fn sync_google_contact_groups_with_http(
    http: &HttpClient,
    auth: &str,
    person_resource_name: &str,
    desired_groups: &[String],
) -> Result<(), String> {
    let group_map = fetch_google_contact_groups(http, auth);
    let get_url = format!("{PEOPLE_BASE}/{person_resource_name}?personFields=memberships");
    let get_resp = http
        .get_json(&get_url, &[("Authorization", auth)])
        .map_err(|e| e.to_string())?;
    let mut current_res = HashSet::new();
    if get_resp.status < 400 {
        if let Ok(val) = serde_json::from_str::<Value>(&get_resp.body) {
            if let Some(memberships) = val.get("memberships").and_then(Value::as_array) {
                for m in memberships {
                    if let Some(rn) = m
                        .get("contactGroupMembership")
                        .and_then(|c| c.get("contactGroupResourceName"))
                        .and_then(Value::as_str)
                    {
                        current_res.insert(rn.to_string());
                    }
                }
            }
        }
    }

    let (mut to_add, to_remove, to_create) =
        diff_google_group_memberships(desired_groups, &current_res, &group_map);

    for name in to_create {
        let create_body = json!({ "contactGroup": { "name": name } });
        let resp = http
            .post_json(
                &format!("{PEOPLE_BASE}/contactGroups"),
                &[("Authorization", auth)],
                &create_body.to_string(),
            )
            .map_err(|e| e.to_string())?;
        if resp.status < 400 {
            if let Ok(val) = serde_json::from_str::<Value>(&resp.body) {
                if let Some(rn) = val.get("resourceName").and_then(Value::as_str) {
                    to_add.push(rn.to_string());
                }
            }
        }
    }

    for g_res in to_add {
        let body = json!({ "resourceNamesToAdd": [person_resource_name] });
        let url = format!("{PEOPLE_BASE}/{g_res}/members:modify");
        let resp = http
            .post_json(&url, &[("Authorization", auth)], &body.to_string())
            .map_err(|e| e.to_string())?;
        check_google_write_status(resp.status, &resp.body)?;
    }

    for g_res in to_remove {
        let body = json!({ "resourceNamesToRemove": [person_resource_name] });
        let url = format!("{PEOPLE_BASE}/{g_res}/members:modify");
        let resp = http
            .post_json(&url, &[("Authorization", auth)], &body.to_string())
            .map_err(|e| e.to_string())?;
        check_google_write_status(resp.status, &resp.body)?;
    }

    Ok(())
}

pub fn create_google_contact_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    local_contact_id: i64,
    patch: &GoogleContactPatch,
    now_utc: i64,
) -> Result<Option<String>, String> {
    let (_email, token) = crate::auto_reply::load_google_access_token(writer, account_id, now_utc)?;
    let http = build_google_http()?;
    let auth = format!("Bearer {token}");
    let body = build_google_person_payload(patch);
    let url = format!("{PEOPLE_BASE}/people:createContact");
    let resp = http
        .post_json(&url, &[("Authorization", auth.as_str())], &body.to_string())
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)?;
    let created: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let rname = created
        .get("resourceName")
        .and_then(Value::as_str)
        .map(String::from);
    let etag = created
        .get("etag")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if let Some(ref rn) = rname {
        let rn_c = rn.clone();
        let _ = writer.write_blocking(move |conn| {
            let _ = conn.execute(
                "UPDATE contacts SET uid = ?1, href = ?1, etag = ?2 WHERE id = ?3",
                params![rn_c, etag, local_contact_id],
            );
            Ok(())
        });
        if !patch.groups.is_empty() {
            let _ = sync_google_contact_groups_with_http(&http, &auth, rn, &patch.groups);
        }
    }
    Ok(rname)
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
    let resp = http
        .patch_json(&url, &[("Authorization", auth.as_str())], &body.to_string())
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)?;
    if let Ok(updated) = serde_json::from_str::<Value>(&resp.body) {
        if let Some(new_etag) = updated.get("etag").and_then(Value::as_str) {
            let rn_c = resource_name.to_string();
            let et_c = new_etag.to_string();
            let _ = writer.write_blocking(move |conn| {
                let _ = conn.execute(
                    "UPDATE contacts SET etag = ?1 WHERE uid = ?2",
                    params![et_c, rn_c],
                );
                Ok(())
            });
        }
    }
    sync_google_contact_groups_with_http(&http, &auth, resource_name, &patch.groups)?;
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
    let resp = http
        .delete_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| e.to_string())?;
    check_google_write_status(resp.status, &resp.body)
}

const MAX_QUEUE_ATTEMPTS: i64 = 8;

pub fn queue_backoff_secs(attempts: i64) -> i64 {
    let exp = attempts.clamp(0, 6) as u32;
    (60i64 * (1i64 << exp)).min(3600)
}

#[allow(clippy::too_many_arguments)]
pub fn enqueue_google_write(
    conn: &Connection,
    provider: &str,
    account_id: i64,
    op: &str,
    target_id: Option<i64>,
    remote_id: Option<&str>,
    payload_json: &str,
    last_error: &str,
    now_utc: i64,
) -> Result<i64, String> {
    conn.execute(
        "INSERT INTO sync_write_queue
           (provider, account_id, op, target_id, remote_id, payload_json, attempts, last_error, next_retry_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9)",
        params![
            provider,
            account_id,
            op,
            target_id,
            remote_id,
            payload_json,
            last_error,
            now_utc + queue_backoff_secs(1),
            now_utc
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

pub fn flush_google_write_queue_blocking(
    writer: &lm_store::Writer,
    account_id_filter: i64,
    now_utc: i64,
) -> Result<usize, String> {
    type QRow = (
        i64,
        String,
        i64,
        String,
        Option<i64>,
        Option<String>,
        String,
        i64,
    );
    let rows: Vec<QRow> = writer
        .write_blocking(move |conn| {
            let mut stmt = match conn.prepare(
                "SELECT id, provider, account_id, op, target_id, remote_id, payload_json, attempts
                   FROM sync_write_queue
                  WHERE (?1 = 0 OR account_id = ?1)
                    AND next_retry_at <= ?2
                  ORDER BY id ASC
                  LIMIT 25",
            ) {
                Ok(s) => s,
                Err(_) => return Ok(Vec::new()),
            };
            let list = stmt
                .query_map(params![account_id_filter, now_utc], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                })
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
                .unwrap_or_default();
            Ok(list)
        })
        .map_err(|e| e.to_string())?;

    let mut flushed = 0usize;
    for (qid, provider, acct_id, op, target_id, remote_id, payload_json, attempts) in rows {
        let v: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
        let res = match (provider.as_str(), op.as_str()) {
            ("google_calendar", "update") => {
                let cal_url = v.get("calendarUrl").and_then(Value::as_str).unwrap_or("");
                let patch = GoogleEventPatch {
                    summary: v
                        .get("summary")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    description: v
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    location: v
                        .get("location")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    dtstart_utc: v
                        .get("dtstartUtc")
                        .and_then(Value::as_i64)
                        .unwrap_or(now_utc),
                    dtend_utc: v
                        .get("dtendUtc")
                        .and_then(Value::as_i64)
                        .unwrap_or(now_utc + 3600),
                    is_all_day: v.get("isAllDay").and_then(Value::as_bool).unwrap_or(false),
                };
                if let Some(rid) = remote_id.as_deref().filter(|s| !s.is_empty()) {
                    update_google_event_blocking(writer, acct_id, cal_url, rid, &patch, now_utc)
                } else {
                    Ok(())
                }
            }
            ("google_calendar", "create") => {
                let cal_url = v.get("calendarUrl").and_then(Value::as_str).unwrap_or("");
                let patch = GoogleEventPatch {
                    summary: v
                        .get("summary")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    description: v
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    location: v
                        .get("location")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    dtstart_utc: v
                        .get("dtstartUtc")
                        .and_then(Value::as_i64)
                        .unwrap_or(now_utc),
                    dtend_utc: v
                        .get("dtendUtc")
                        .and_then(Value::as_i64)
                        .unwrap_or(now_utc + 3600),
                    is_all_day: v.get("isAllDay").and_then(Value::as_bool).unwrap_or(false),
                };
                create_google_event_blocking(
                    writer,
                    acct_id,
                    cal_url,
                    target_id.unwrap_or(0),
                    &patch,
                    now_utc,
                )
                .map(|_| ())
            }
            ("google_calendar", "delete") => {
                let cal_url = v.get("calendarUrl").and_then(Value::as_str).unwrap_or("");
                if let Some(rid) = remote_id.as_deref().filter(|s| !s.is_empty()) {
                    delete_google_event_blocking(writer, acct_id, cal_url, rid, now_utc)
                } else {
                    Ok(())
                }
            }
            ("google_contacts", "delete") => {
                if let Some(rid) = remote_id.as_deref().filter(|s| !s.is_empty()) {
                    delete_google_contact_blocking(writer, acct_id, rid, now_utc)
                } else {
                    Ok(())
                }
            }
            _ => Ok(()),
        };

        match res {
            Ok(()) => {
                let _ = writer.write_blocking(move |conn| {
                    let _ = conn.execute("DELETE FROM sync_write_queue WHERE id = ?1", [qid]);
                    Ok(())
                });
                flushed += 1;
            }
            Err(err) => {
                let next_attempts = attempts + 1;
                if next_attempts >= MAX_QUEUE_ATTEMPTS {
                    let _ = writer.write_blocking(move |conn| {
                        let _ = conn.execute("DELETE FROM sync_write_queue WHERE id = ?1", [qid]);
                        Ok(())
                    });
                } else {
                    let retry_at = now_utc + queue_backoff_secs(next_attempts);
                    let _ = writer.write_blocking(move |conn| {
                        let _ = conn.execute(
                            "UPDATE sync_write_queue SET attempts = ?1, last_error = ?2, next_retry_at = ?3 WHERE id = ?4",
                            params![next_attempts, err, retry_at, qid],
                        );
                        Ok(())
                    });
                }
            }
        }
    }
    Ok(flushed)
}

pub fn list_google_oauth_account_ids(conn: &Connection) -> Vec<i64> {
    let Ok(mut stmt) = conn
        .prepare("SELECT id, protocol_config FROM accounts WHERE enabled = 1 AND kind = 'imap'")
    else {
        return Vec::new();
    };
    let rows: Vec<(i64, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok()
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default();
    rows.into_iter()
        .filter_map(|(id, cfg)| {
            let v: Value = serde_json::from_str(&cfg).ok()?;
            let host = v
                .get("imap")
                .and_then(|i| i.get("host"))
                .or_else(|| v.get("imap_host"))
                .or_else(|| v.get("host"))
                .and_then(Value::as_str)?;
            if lm_oauth::providers::for_imap_host(host) == Some(lm_oauth::providers::Kind::Google) {
                Some(id)
            } else {
                None
            }
        })
        .collect()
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
            groups: Vec::new(),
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
        let mut group_names = HashMap::new();
        group_names.insert("contactGroups/work".to_string(), "Work Team".to_string());
        let people = vec![json!({
            "resourceName": "people/c1",
            "etag": "e1",
            "names": [{ "displayName": "Bob Smith", "givenName": "Bob", "familyName": "Smith" }],
            "emailAddresses": [{ "value": "bob@example.com" }],
            "phoneNumbers": [{ "value": "+1 555-0199", "formattedType": "Mobile" }],
            "birthdays": [{ "date": { "year": 1990, "month": 5, "day": 14 } }],
            "addresses": [{ "formattedValue": "123 Main St\nPortland, OR" }],
            "biographies": [{ "value": "Met at conference" }],
            "urls": [{ "value": "https://example.com" }],
            "memberships": [{ "contactGroupMembership": { "contactGroupResourceName": "contactGroups/work" } }]
        })];
        assert_eq!(
            upsert_google_contacts(conn, book_id, &people, &group_names).unwrap(),
            1
        );
        let loaded = crate::contacts::list_contacts(conn).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].phones, vec!["+1 555-0199"]);
        assert_eq!(loaded[0].birthday.as_deref(), Some("1990-05-14"));
        assert_eq!(loaded[0].addresses, vec!["123 Main St\nPortland, OR"]);
        assert_eq!(loaded[0].notes.as_deref(), Some("Met at conference"));
        assert_eq!(loaded[0].urls, vec!["https://example.com"]);
        assert_eq!(loaded[0].groups, vec!["Work Team"]);

        assert_eq!(list_google_oauth_account_ids(conn), vec![1]);
        assert_eq!(queue_backoff_secs(1), 120);
        assert_eq!(queue_backoff_secs(10), 3600);
        let qid = enqueue_google_write(
            conn,
            "google_calendar",
            1,
            "update",
            Some(42),
            Some("ev1"),
            "{\"summary\":\"Test\"}",
            "offline",
            1000,
        )
        .unwrap();
        assert!(qid > 0);
        let cnt: i64 = conn
            .query_row("SELECT count(*) FROM sync_write_queue", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cnt, 1);
    }

    #[test]
    fn diff_google_group_memberships_adds_removes_creates_and_preserves_system_groups() {
        let mut group_map = HashMap::new();
        group_map.insert("contactGroups/work".to_string(), "Work Team".to_string());
        group_map.insert("contactGroups/family".to_string(), "Family".to_string());
        group_map.insert("contactGroups/friends".to_string(), "Friends".to_string());

        let mut current = HashSet::new();
        current.insert("contactGroups/myContacts".to_string()); // system group not in group_map
        current.insert("contactGroups/work".to_string());

        let desired = vec![
            "family".to_string(),
            "  FAMILY  ".to_string(), // duplicate
            "New Clients".to_string(),
        ];

        let (to_add, to_remove, to_create) =
            diff_google_group_memberships(&desired, &current, &group_map);
        assert_eq!(to_add, vec!["contactGroups/family"]);
        assert_eq!(to_remove, vec!["contactGroups/work"]);
        assert_eq!(to_create, vec!["New Clients"]);
    }

    #[test]
    fn extract_google_photo_url_skips_default_and_non_google_hosts() {
        let p = json!({
            "photos": [
                { "url": "https://lh3.googleusercontent.com/default.png", "default": true, "metadata": { "primary": true } },
                { "url": "https://evil.example/avatar.png", "default": false, "metadata": { "primary": true } },
                { "url": "https://lh3.googleusercontent.com/a/real-avatar=s200", "default": false, "metadata": { "primary": false } }
            ]
        });
        assert_eq!(
            extract_google_photo_url(&p).as_deref(),
            Some("https://lh3.googleusercontent.com/a/real-avatar=s200")
        );
    }

    #[test]
    fn parse_google_task_due_parses_rfc3339() {
        assert_eq!(
            parse_google_task_due(Some("1970-01-02T00:00:00.000Z")),
            Some(86_400)
        );
        assert!(parse_google_task_due(Some("2026-12-25T00:00:00.000Z")).unwrap() > 1_700_000_000);
        assert_eq!(parse_google_task_due(None), None);
    }
}
