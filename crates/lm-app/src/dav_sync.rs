//! Automatic two-way CalDAV & CardDAV background sync and write-back.
//! Passwords are stored exclusively in the OS keyring via `lm_secrets` — never in SQLite.

use lm_caldav::{CalDavClient, PutOutcome};
use lm_carddav::CardDavClient;
use lm_secrets::record::SecretRecord;
use lm_secrets::store::BlockingSecretStore;
use lm_secrets::Secret;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct DavSourceDto {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub url: String,
    pub username: String,
    pub has_password: bool,
    pub interval_secs: i64,
    pub enabled: bool,
    pub last_sync_at: Option<i64>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct DavSourceInput {
    pub id: Option<i64>,
    pub kind: String,
    pub name: String,
    pub url: String,
    pub username: String,
    pub password: Option<String>,
    pub interval_secs: i64,
    pub enabled: bool,
}

/// Permit a DAV server host, plus Apple's sharded `*.icloud.com` CalDAV/CardDAV
/// endpoints (`pXX-caldav.icloud.com`, `pXX-contacts.icloud.com`) when the
/// configured host is on `icloud.com`.
pub fn allow_dav_host(policy: &mut lm_policy::EgressPolicy, host: &str) -> Result<(), String> {
    policy
        .allow(host, lm_policy::HostKind::MailOrCalendar)
        .map_err(|e| e.to_string())?;
    let lower = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if lower == "icloud.com" || lower.ends_with(".icloud.com") {
        policy
            .allow_subdomain_suffix("icloud.com", lm_policy::HostKind::MailOrCalendar)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Auto-create CalDAV & CardDAV `dav_sources` rows for enabled iCloud and
/// Fastmail IMAP accounts, reusing the account's existing keyring handle.
/// Safe to call repeatedly — skips any `(kind, url, username)` that already exists.
pub fn ensure_provider_dav_sources_for_existing_accounts(conn: &Connection, now_utc: i64) -> usize {
    let mut stmt = match conn.prepare(
        "SELECT display_name, email, protocol_config, secret_handle
           FROM accounts
          WHERE enabled = 1 AND kind = 'imap'",
    ) {
        Ok(s) => s,
        Err(_) => return 0,
    };
    let rows: Vec<(String, String, String, String)> =
        match stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))) {
            Ok(iter) => iter.filter_map(Result::ok).collect(),
            Err(_) => return 0,
        };
    drop(stmt);

    let mut created = 0usize;
    for (display_name, email, protocol_config, secret_handle) in rows {
        let user = email.trim();
        let handle = secret_handle.trim();
        if user.is_empty() || handle.is_empty() {
            continue;
        }
        let email_lower = user.to_ascii_lowercase();
        let host_lower = serde_json::from_str::<serde_json::Value>(&protocol_config)
            .ok()
            .and_then(|v| {
                v.get("imap_host")
                    .or_else(|| v.get("host"))
                    .and_then(serde_json::Value::as_str)
                    .map(|s| s.trim().trim_end_matches('.').to_ascii_lowercase())
            })
            .unwrap_or_default();

        let is_icloud = host_lower == "imap.mail.me.com"
            || email_lower.ends_with("@icloud.com")
            || email_lower.ends_with("@me.com")
            || email_lower.ends_with("@mac.com");
        let is_fastmail = host_lower == "imap.fastmail.com" || host_lower == "imap.fastmail.fm";

        let specs: Vec<(&str, String, &str, i64)> = if is_icloud {
            vec![
                (
                    "caldav",
                    format!("{display_name} (iCloud Calendar)"),
                    "https://caldav.icloud.com/",
                    900,
                ),
                (
                    "carddav",
                    format!("{display_name} (iCloud Contacts)"),
                    "https://contacts.icloud.com/",
                    1800,
                ),
            ]
        } else if is_fastmail {
            vec![
                (
                    "caldav",
                    format!("{display_name} (Fastmail Calendar)"),
                    "https://caldav.fastmail.com/",
                    900,
                ),
                (
                    "carddav",
                    format!("{display_name} (Fastmail Contacts)"),
                    "https://carddav.fastmail.com/",
                    1800,
                ),
            ]
        } else {
            continue;
        };

        for (kind, name, url, interval_secs) in specs {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM dav_sources
                      WHERE kind = ?1 AND lower(url) = lower(?2) AND lower(username) = lower(?3)",
                    params![kind, url, user],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if exists > 0 {
                continue;
            }
            if conn
                .execute(
                    "INSERT INTO dav_sources
                       (kind, name, url, username, secret_handle, interval_secs, enabled, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)",
                    params![kind, name, url, user, handle, interval_secs, now_utc],
                )
                .is_ok()
            {
                created += 1;
            }
        }
    }
    created
}

fn secret_handle_for(id: i64) -> String {
    format!("dav-source:{id}")
}

fn b64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 63) as usize] as char);
        out.push(TABLE[((triple >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn extract_host(url: &str) -> Option<String> {
    let after = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = after.split('/').next()?;
    let host_port = authority.rsplit('@').next()?;
    if host_port.starts_with('[') {
        let end = host_port.find(']')?;
        Some(host_port[1..end].to_string())
    } else {
        Some(host_port.split(':').next()?.to_string())
    }
}

fn load_password_for_handle(handle: Option<&str>) -> String {
    let Some(h) = handle.filter(|s| !s.trim().is_empty()) else {
        return String::new();
    };
    let Ok(store) = BlockingSecretStore::open() else {
        return String::new();
    };
    match store.get(h) {
        Ok(Some(SecretRecord::Password { password })) => {
            String::from_utf8_lossy(password.expose()).into_owned()
        }
        _ => String::new(),
    }
}

fn build_auth_header(username: &str, password: &str) -> Option<String> {
    let u = username.trim();
    if u.is_empty() {
        None
    } else if u == "__bearer__" {
        let tok = password.trim();
        (!tok.is_empty()).then(|| format!("Bearer {tok}"))
    } else {
        Some(format!(
            "Basic {}",
            b64_encode(format!("{u}:{password}").as_bytes())
        ))
    }
}

fn resolve_resource_url(collection_url: &str, href: Option<&str>, uid: &str, ext: &str) -> String {
    if let Some(h) = href.filter(|s| !s.trim().is_empty()) {
        return lm_caldav::xml::resolve_href(collection_url, h);
    }
    let base = if collection_url.ends_with('/') {
        collection_url.to_string()
    } else {
        format!("{collection_url}/")
    };
    let safe_uid: String = uid
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{base}{safe_uid}.{ext}")
}

pub fn list_dav_sources(conn: &Connection) -> Result<Vec<DavSourceDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, name, url, username, secret_handle, interval_secs, enabled,
                    last_sync_at, last_status, last_error
             FROM dav_sources ORDER BY kind, name, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let handle: Option<String> = r.get(5)?;
            Ok(DavSourceDto {
                id: r.get(0)?,
                kind: r.get(1)?,
                name: r.get(2)?,
                url: r.get(3)?,
                username: r.get(4)?,
                has_password: handle.as_deref().is_some_and(|s| !s.trim().is_empty()),
                interval_secs: r.get(6)?,
                enabled: r.get::<_, i64>(7)? != 0,
                last_sync_at: r.get(8)?,
                last_status: r.get(9)?,
                last_error: r.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn save_dav_source(
    conn: &Connection,
    input: DavSourceInput,
    now_utc: i64,
) -> Result<DavSourceDto, String> {
    let kind = input.kind.trim().to_ascii_lowercase();
    if kind != "caldav" && kind != "carddav" {
        return Err("source kind must be 'caldav' or 'carddav'".into());
    }
    let url = input.url.trim().to_string();
    if url.is_empty()
        || !(url.starts_with("https://")
            || url.starts_with("http://")
            || (kind == "caldav" && url.starts_with("webcal://")))
    {
        return Err("enter a valid https://, http://, or webcal:// URL".into());
    }
    let name = if input.name.trim().is_empty() {
        extract_host(&url.replace("webcal://", "https://")).unwrap_or_else(|| "DAV Source".into())
    } else {
        input.name.trim().to_string()
    };
    let interval = input.interval_secs.clamp(60, 86_400);
    let username = input.username.trim().to_string();

    let id = if let Some(existing_id) = input.id {
        conn.execute(
            "UPDATE dav_sources SET kind=?2, name=?3, url=?4, username=?5, interval_secs=?6, enabled=?7 WHERE id=?1",
            params![
                existing_id,
                kind,
                name,
                url,
                username,
                interval,
                if input.enabled { 1i64 } else { 0i64 }
            ],
        )
        .map_err(|e| e.to_string())?;
        existing_id
    } else {
        conn.execute(
            "INSERT INTO dav_sources (kind, name, url, username, secret_handle, interval_secs, enabled, created_at)
             VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7)",
            params![
                kind,
                name,
                url,
                username,
                interval,
                if input.enabled { 1i64 } else { 0i64 },
                now_utc
            ],
        )
        .map_err(|e| e.to_string())?;
        conn.last_insert_rowid()
    };

    if let Some(pw) = input.password.as_deref().filter(|s| !s.is_empty()) {
        let handle = secret_handle_for(id);
        let store = BlockingSecretStore::open()
            .map_err(|e| format!("OS keyring unavailable to store DAV password: {e}"))?;
        store
            .put(
                &handle,
                &SecretRecord::Password {
                    password: Secret::new(pw.as_bytes().to_vec()),
                },
            )
            .map_err(|e| format!("could not save DAV password in keyring: {e}"))?;
        conn.execute(
            "UPDATE dav_sources SET secret_handle = ?2 WHERE id = ?1",
            params![id, handle],
        )
        .map_err(|e| e.to_string())?;
    }

    list_dav_sources(conn)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "saved DAV source not found".into())
}

pub fn delete_dav_source(conn: &Connection, id: i64) -> Result<(), String> {
    let handle: Option<String> = conn
        .query_row(
            "SELECT secret_handle FROM dav_sources WHERE id = ?1",
            [id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let _ = conn.execute(
        "UPDATE calendars SET source_id = NULL WHERE source_id = ?1",
        [id],
    );
    let _ = conn.execute(
        "UPDATE address_books SET source_id = NULL WHERE source_id = ?1",
        [id],
    );
    conn.execute("DELETE FROM dav_sources WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    if let Some(h) = handle.filter(|s| s.trim().starts_with("dav-source:")) {
        if let Ok(store) = BlockingSecretStore::open() {
            let _ = store.delete(&h);
        }
    }
    Ok(())
}

pub fn due_dav_source_ids(conn: &Connection, now_utc: i64) -> Vec<i64> {
    let mut stmt = match conn.prepare(
        "SELECT id FROM dav_sources
         WHERE enabled = 1 AND (last_sync_at IS NULL OR (?1 - last_sync_at) >= interval_secs)
         ORDER BY COALESCE(last_sync_at, 0), id",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([now_utc], |r| r.get::<_, i64>(0))
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

pub fn sync_dav_source_by_id(
    writer: &lm_store::Writer,
    id: i64,
    now_utc: i64,
) -> Result<String, String> {
    let meta = writer
        .write_blocking(move |conn| {
            let settings = match crate::ai::get_ai_settings(conn) {
                Ok(s) => s,
                Err(e) => return Ok(Err(e.to_string())),
            };
            if settings.egress_mode == "local-only" {
                let msg = "DAV sync is disabled in local-only egress mode.".to_string();
                let _ = conn.execute(
                    "UPDATE dav_sources SET last_error = ?2 WHERE id = ?1",
                    params![id, msg],
                );
                return Ok(Err(msg));
            }
            let row: Option<(String, String, String, Option<String>)> = match conn
                .query_row(
                    "SELECT kind, url, username, secret_handle FROM dav_sources WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
            {
                Ok(r) => r,
                Err(e) => return Ok(Err(e.to_string())),
            };
            match row {
                Some(r) => Ok(Ok(r)),
                None => Ok(Err("DAV source not found".into())),
            }
        })
        .map_err(|e| e.to_string())??;
    let (kind, url, username, handle) = meta;
    let password = load_password_for_handle(handle.as_deref());
    let res = if kind == "caldav" {
        crate::calendar::sync_caldav_or_ics_with_source(
            writer,
            &url,
            &username,
            &password,
            now_utc,
            Some(id),
        )
    } else {
        crate::contacts::sync_carddav_with_source(writer, &url, &username, &password, Some(id))
    };
    let res_for_db = res.clone();
    let _ = writer.write_blocking(move |conn| {
        match res_for_db {
            Ok(msg) => {
                let _ = conn.execute(
                    "UPDATE dav_sources SET last_sync_at=?2, last_status=?3, last_error=NULL WHERE id=?1",
                    params![id, now_utc, msg],
                );
            }
            Err(err) => {
                let _ = conn.execute(
                    "UPDATE dav_sources SET last_sync_at=?2, last_error=?3 WHERE id=?1",
                    params![id, now_utc, err],
                );
            }
        }
        Ok(())
    });
    res
}

pub fn push_event_writeback(writer: &lm_store::Writer, event_id: i64) -> Option<String> {
    struct EventWriteMeta {
        uid: String,
        href: Option<String>,
        etag: Option<String>,
        raw_ical: String,
        cal_url: String,
        username: String,
        handle: Option<String>,
    }
    let meta: EventWriteMeta = writer
        .write_blocking(move |conn| {
            let Some(settings) = crate::ai::get_ai_settings(conn).ok() else {
                return Ok(None);
            };
            if settings.egress_mode == "local-only" {
                return Ok(None);
            }
            struct EventWriteRow {
                uid: String,
                href: Option<String>,
                etag: Option<String>,
                raw_ical: String,
                kind: String,
                cal_url: String,
                source_id: Option<i64>,
                read_only: i64,
            }
            let row: Option<EventWriteRow> = conn
                .query_row(
                    "SELECT e.uid, e.href, e.etag, e.raw_ical,
                            c.kind, COALESCE(c.url, ''), c.source_id, c.read_only
                     FROM events e JOIN calendars c ON c.id = e.calendar_id
                     WHERE e.id = ?1",
                    [event_id],
                    |r| {
                        Ok(EventWriteRow {
                            uid: r.get(0)?,
                            href: r.get(1)?,
                            etag: r.get(2)?,
                            raw_ical: r.get(3)?,
                            kind: r.get(4)?,
                            cal_url: r.get(5)?,
                            source_id: r.get(6)?,
                            read_only: r.get(7)?,
                        })
                    },
                )
                .optional()
                .ok()
                .flatten();
            let Some(EventWriteRow {
                uid,
                href,
                etag,
                raw_ical,
                kind,
                cal_url,
                source_id,
                read_only,
            }) = row
            else {
                return Ok(None);
            };
            if kind != "caldav" || read_only != 0 || cal_url.is_empty() {
                return Ok(None);
            }
            let (username, handle): (String, Option<String>) = source_id
                .and_then(|sid| {
                    conn.query_row(
                        "SELECT username, secret_handle FROM dav_sources WHERE id = ?1",
                        [sid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok()
                })
                .unwrap_or_else(|| (String::new(), None));
            Ok(Some(EventWriteMeta {
                uid,
                href,
                etag,
                raw_ical,
                cal_url,
                username,
                handle,
            }))
        })
        .ok()
        .flatten()?;
    let password = load_password_for_handle(meta.handle.as_deref());
    let host = extract_host(&meta.cal_url)?;
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    allow_dav_host(&mut policy, &host).ok()?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(15)).ok()?;
    let client = CalDavClient::new(&http, build_auth_header(&meta.username, &password));
    let res_url = resolve_resource_url(&meta.cal_url, meta.href.as_deref(), &meta.uid, "ics");
    match client.put_event(&res_url, &meta.raw_ical, meta.etag.as_deref()) {
        Ok(PutOutcome::Created { etag: new_etag }) | Ok(PutOutcome::Updated { etag: new_etag }) => {
            let _ = writer.write_blocking(move |conn| {
                let _ = conn.execute(
                    "UPDATE events SET href = ?2, etag = COALESCE(?3, etag) WHERE id = ?1",
                    params![event_id, res_url, new_etag],
                );
                Ok(())
            });
            None
        }
        Ok(PutOutcome::Conflict { .. }) => {
            Some("CalDAV conflict detected; refresh calendar to reconcile.".into())
        }
        Err(e) => Some(format!("CalDAV write-back failed: {e}")),
    }
}

pub fn delete_event_writeback(
    writer: &lm_store::Writer,
    calendar_id: i64,
    href: Option<String>,
    etag: Option<String>,
) -> Option<String> {
    let href = href.filter(|s| !s.trim().is_empty())?;
    let meta: (String, String, Option<String>) = writer
        .write_blocking(move |conn| {
            let Some(settings) = crate::ai::get_ai_settings(conn).ok() else {
                return Ok(None);
            };
            if settings.egress_mode == "local-only" {
                return Ok(None);
            }
            let row: Option<(String, String, Option<i64>, i64)> = conn
                .query_row(
                    "SELECT kind, COALESCE(url, ''), source_id, read_only FROM calendars WHERE id = ?1",
                    [calendar_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .ok()
                .flatten();
            let Some((kind, cal_url, source_id, read_only)) = row else {
                return Ok(None);
            };
            if kind != "caldav" || read_only != 0 || cal_url.is_empty() {
                return Ok(None);
            }
            let (username, handle): (String, Option<String>) = source_id
                .and_then(|sid| {
                    conn.query_row(
                        "SELECT username, secret_handle FROM dav_sources WHERE id = ?1",
                        [sid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok()
                })
                .unwrap_or_else(|| (String::new(), None));
            Ok(Some((cal_url, username, handle)))
        })
        .ok()
        .flatten()?;
    let (cal_url, username, handle) = meta;
    let password = load_password_for_handle(handle.as_deref());
    let host = extract_host(&cal_url)?;
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    allow_dav_host(&mut policy, &host).ok()?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(15)).ok()?;
    let client = CalDavClient::new(&http, build_auth_header(&username, &password));
    let res_url = lm_caldav::xml::resolve_href(&cal_url, &href);
    client
        .delete_event(&res_url, etag.as_deref())
        .err()
        .map(|e| format!("CalDAV delete write-back failed: {e}"))
}

pub fn push_task_writeback(
    writer: &lm_store::Writer,
    task_id: i64,
    now_utc: i64,
) -> Option<String> {
    struct TaskWriteMeta {
        uid: String,
        remote_href: Option<String>,
        etag: Option<String>,
        ics: String,
        cal_url: String,
        username: String,
        handle: Option<String>,
    }
    let meta: TaskWriteMeta = writer
        .write_blocking(move |conn| {
            let Some(settings) = crate::ai::get_ai_settings(conn).ok() else {
                return Ok(None);
            };
            if settings.egress_mode == "local-only" {
                return Ok(None);
            }
            struct TaskWriteRow {
                uid: String,
                remote_href: Option<String>,
                etag: Option<String>,
                kind: String,
                cal_url: String,
                source_id: Option<i64>,
                read_only: i64,
            }
            let row: Option<TaskWriteRow> = conn
                .query_row(
                    "SELECT t.uid, t.remote_href, t.etag,
                            c.kind, COALESCE(c.url, ''), c.source_id, c.read_only
                     FROM tasks t JOIN calendars c ON c.id = t.calendar_id
                     WHERE t.id = ?1",
                    [task_id],
                    |r| {
                        Ok(TaskWriteRow {
                            uid: r.get(0)?,
                            remote_href: r.get(1)?,
                            etag: r.get(2)?,
                            kind: r.get(3)?,
                            cal_url: r.get(4)?,
                            source_id: r.get(5)?,
                            read_only: r.get(6)?,
                        })
                    },
                )
                .optional()
                .ok()
                .flatten();
            let Some(TaskWriteRow {
                uid,
                remote_href,
                etag,
                kind,
                cal_url,
                source_id,
                read_only,
            }) = row
            else {
                return Ok(None);
            };
            if kind != "caldav" || read_only != 0 || cal_url.is_empty() {
                return Ok(None);
            }
            let Some(task) = crate::tasks::list_tasks(conn, true)
                .ok()
                .and_then(|list| list.into_iter().find(|t| t.id == task_id))
            else {
                return Ok(None);
            };
            let ics = crate::tasks::task_to_ics(&task, now_utc);
            let (username, handle): (String, Option<String>) = source_id
                .and_then(|sid| {
                    conn.query_row(
                        "SELECT username, secret_handle FROM dav_sources WHERE id = ?1",
                        [sid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok()
                })
                .unwrap_or_else(|| (String::new(), None));
            Ok(Some(TaskWriteMeta {
                uid,
                remote_href,
                etag,
                ics,
                cal_url,
                username,
                handle,
            }))
        })
        .ok()
        .flatten()?;
    let password = load_password_for_handle(meta.handle.as_deref());
    let host = extract_host(&meta.cal_url)?;
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    allow_dav_host(&mut policy, &host).ok()?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(15)).ok()?;
    let client = CalDavClient::new(&http, build_auth_header(&meta.username, &password));
    let res_url =
        resolve_resource_url(&meta.cal_url, meta.remote_href.as_deref(), &meta.uid, "ics");
    match client.put_event(&res_url, &meta.ics, meta.etag.as_deref()) {
        Ok(PutOutcome::Created { etag: new_etag }) | Ok(PutOutcome::Updated { etag: new_etag }) => {
            let _ = writer.write_blocking(move |conn| {
                let _ = conn.execute(
                    "UPDATE tasks SET remote_href = ?2, etag = COALESCE(?3, etag) WHERE id = ?1",
                    params![task_id, res_url, new_etag],
                );
                Ok(())
            });
            None
        }
        Ok(PutOutcome::Conflict { .. }) => {
            Some("CalDAV task conflict detected; refresh tasks to reconcile.".into())
        }
        Err(e) => Some(format!("CalDAV task write-back failed: {e}")),
    }
}

pub fn delete_task_writeback(
    writer: &lm_store::Writer,
    calendar_id: i64,
    remote_href: Option<String>,
    etag: Option<String>,
) -> Option<String> {
    delete_event_writeback(writer, calendar_id, remote_href, etag)
}

pub fn push_contact_writeback(writer: &lm_store::Writer, contact_id: i64) -> Option<String> {
    struct ContactWriteMeta {
        uid: String,
        href: Option<String>,
        etag: Option<String>,
        raw_vcard: String,
        ab_url: String,
        username: String,
        handle: Option<String>,
    }
    let meta: ContactWriteMeta = writer
        .write_blocking(move |conn| {
            let Some(settings) = crate::ai::get_ai_settings(conn).ok() else {
                return Ok(None);
            };
            if settings.egress_mode == "local-only" {
                return Ok(None);
            }
            struct ContactWriteRow {
                uid: String,
                href: Option<String>,
                etag: Option<String>,
                raw_vcard: String,
                ab_url: String,
                source_id: Option<i64>,
                read_only: i64,
            }
            let row: Option<ContactWriteRow> = conn
                .query_row(
                    "SELECT c.uid, c.href, c.etag, c.raw_vcard, COALESCE(ab.url, ''), ab.source_id, ab.read_only
                     FROM contacts c JOIN address_books ab ON ab.id = c.address_book_id
                     WHERE c.id = ?1",
                    [contact_id],
                    |r| {
                        Ok(ContactWriteRow {
                            uid: r.get(0)?,
                            href: r.get(1)?,
                            etag: r.get(2)?,
                            raw_vcard: r.get(3)?,
                            ab_url: r.get(4)?,
                            source_id: r.get(5)?,
                            read_only: r.get(6)?,
                        })
                    },
                )
                .optional()
                .ok()
                .flatten();
            let Some(ContactWriteRow {
                uid,
                href,
                etag,
                raw_vcard,
                ab_url,
                source_id,
                read_only,
            }) = row
            else {
                return Ok(None);
            };
            if read_only != 0 || ab_url.is_empty() {
                return Ok(None);
            }
            let (username, handle): (String, Option<String>) = source_id
                .and_then(|sid| {
                    conn.query_row(
                        "SELECT username, secret_handle FROM dav_sources WHERE id = ?1",
                        [sid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok()
                })
                .unwrap_or_else(|| (String::new(), None));
            Ok(Some(ContactWriteMeta {
                uid,
                href,
                etag,
                raw_vcard,
                ab_url,
                username,
                handle,
            }))
        })
        .ok()
        .flatten()?;
    let password = load_password_for_handle(meta.handle.as_deref());
    let host = extract_host(&meta.ab_url)?;
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    allow_dav_host(&mut policy, &host).ok()?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(15)).ok()?;
    let client = CardDavClient::new(&http, build_auth_header(&meta.username, &password));
    let res_url = resolve_resource_url(&meta.ab_url, meta.href.as_deref(), &meta.uid, "vcf");
    match client.put_vcard(&res_url, &meta.raw_vcard, meta.etag.as_deref()) {
        Ok(new_etag) => {
            let _ = writer.write_blocking(move |conn| {
                let _ = conn.execute(
                    "UPDATE contacts SET href = ?2, etag = COALESCE(?3, etag) WHERE id = ?1",
                    params![contact_id, res_url, new_etag],
                );
                Ok(())
            });
            None
        }
        Err(e) => Some(format!("CardDAV write-back failed: {e}")),
    }
}

pub fn delete_contact_writeback(
    writer: &lm_store::Writer,
    address_book_id: i64,
    href: Option<String>,
    etag: Option<String>,
) -> Option<String> {
    let href = href.filter(|s| !s.trim().is_empty())?;
    let meta: (String, String, Option<String>) = writer
        .write_blocking(move |conn| {
            let Some(settings) = crate::ai::get_ai_settings(conn).ok() else {
                return Ok(None);
            };
            if settings.egress_mode == "local-only" {
                return Ok(None);
            }
            let row: Option<(String, Option<i64>, i64)> = conn
                .query_row(
                    "SELECT COALESCE(url, ''), source_id, read_only FROM address_books WHERE id = ?1",
                    [address_book_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .ok()
                .flatten();
            let Some((ab_url, source_id, read_only)) = row else {
                return Ok(None);
            };
            if read_only != 0 || ab_url.is_empty() {
                return Ok(None);
            }
            let (username, handle): (String, Option<String>) = source_id
                .and_then(|sid| {
                    conn.query_row(
                        "SELECT username, secret_handle FROM dav_sources WHERE id = ?1",
                        [sid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok()
                })
                .unwrap_or_else(|| (String::new(), None));
            Ok(Some((ab_url, username, handle)))
        })
        .ok()
        .flatten()?;
    let (ab_url, username, handle) = meta;
    let password = load_password_for_handle(handle.as_deref());
    let host = extract_host(&ab_url)?;
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    allow_dav_host(&mut policy, &host).ok()?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(15)).ok()?;
    let client = CardDavClient::new(&http, build_auth_header(&username, &password));
    let res_url = lm_carddav::xml::resolve_href(&ab_url, &href);
    client
        .delete_vcard(&res_url, etag.as_deref())
        .err()
        .map(|e| format!("CardDAV delete write-back failed: {e}"))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct DavDiscoveredCollectionDto {
    pub kind: String,
    pub name: String,
    pub url: String,
    pub colour: Option<String>,
    pub read_only: bool,
}

/// Discover CalDAV calendars and/or CardDAV address books via RFC 6764
/// `/.well-known/{caldav,carddav}` -> principal -> home-set -> collection listing.
pub fn discover_dav_collections(
    base_url: &str,
    kind: &str,
    username: &str,
    password: &str,
) -> Result<Vec<DavDiscoveredCollectionDto>, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("Invalid server URL: {e}"))?;
    let scheme = parsed.scheme();
    let host = parsed
        .host_str()
        .ok_or_else(|| "Server URL is missing a host.".to_string())?;
    let is_local = host == "localhost" || host == "127.0.0.1" || host == "::1";
    if scheme != "https" && !(scheme == "http" && is_local) {
        return Err("Only https:// (or localhost http://) URLs are allowed.".into());
    }

    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    allow_dav_host(&mut policy, host)?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(20))
        .map_err(|e| e.to_string())?;
    let auth = build_auth_header(username, password);
    let mode = kind.trim().to_ascii_lowercase();
    let mut out = Vec::new();
    let mut errs = Vec::new();

    if mode == "caldav" || mode == "both" {
        let client = CalDavClient::new(&http, auth.clone());
        match client.discover(trimmed) {
            Ok(cols) => {
                for c in cols {
                    out.push(DavDiscoveredCollectionDto {
                        kind: "caldav".into(),
                        name: if c.display_name.trim().is_empty() {
                            "Calendar".into()
                        } else {
                            c.display_name
                        },
                        url: c.url,
                        colour: c.colour,
                        read_only: c.read_only,
                    });
                }
            }
            Err(e) => errs.push(format!("CalDAV: {e}")),
        }
    }

    if mode == "carddav" || mode == "both" {
        let client = CardDavClient::new(&http, auth);
        match client.discover(trimmed) {
            Ok(cols) => {
                for c in cols {
                    out.push(DavDiscoveredCollectionDto {
                        kind: "carddav".into(),
                        name: if c.display_name.trim().is_empty() {
                            "Address Book".into()
                        } else {
                            c.display_name
                        },
                        url: c.url,
                        colour: None,
                        read_only: c.read_only,
                    });
                }
            }
            Err(e) => errs.push(format!("CardDAV: {e}")),
        }
    }

    if out.is_empty() {
        if !errs.is_empty() {
            return Err(errs.join(" · "));
        }
        return Err("No CalDAV/CardDAV collections found at that URL.".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dav_sources_crud_due_check_and_local_only_block() {
        let dir = tempfile::TempDir::new().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();

        let saved = save_dav_source(
            conn,
            DavSourceInput {
                id: None,
                kind: "caldav".into(),
                name: "Nextcloud".into(),
                url: "https://dav.example.org/cal/".into(),
                username: "alice".into(),
                password: None,
                interval_secs: 600,
                enabled: true,
            },
            1000,
        )
        .unwrap();
        assert_eq!(saved.name, "Nextcloud");
        assert_eq!(saved.interval_secs, 600);
        assert!(!saved.has_password);

        // Never synced -> due immediately
        assert_eq!(due_dav_source_ids(conn, 1000), vec![saved.id]);

        // Mark synced at 1000 -> not due at 1200, due at 1700
        conn.execute(
            "UPDATE dav_sources SET last_sync_at = 1000 WHERE id = ?1",
            [saved.id],
        )
        .unwrap();
        assert!(due_dav_source_ids(conn, 1200).is_empty());
        assert_eq!(due_dav_source_ids(conn, 1700), vec![saved.id]);

        // Blocks in local-only mode
        conn.execute(
            "UPDATE ai_settings SET egress_mode = 'local-only' WHERE id = 1",
            [],
        )
        .ok();
        // If ai_settings row isn't present yet, create it
        let mut s = crate::ai::get_ai_settings(conn).unwrap();
        s.egress_mode = "local-only".into();
        let _ = crate::ai::save_ai_settings(conn, s);

        let (writer_task, _reader_pool) = store.split(lm_store::PoolConfig::default()).unwrap();
        let writer = writer_task.handle();
        let err = sync_dav_source_by_id(&writer, saved.id, 1700);
        assert!(err.is_err());

        writer
            .write_blocking(move |conn| {
                delete_dav_source(conn, saved.id).unwrap();
                assert!(list_dav_sources(conn).unwrap().is_empty());
                Ok(())
            })
            .unwrap();
        drop(writer);
        drop(writer_task);
    }

    #[test]
    fn build_auth_header_supports_bearer_and_basic() {
        assert_eq!(build_auth_header("", "secret"), None);
        assert_eq!(
            build_auth_header("__bearer__", "ams_abc123").as_deref(),
            Some("Bearer ams_abc123")
        );
        assert_eq!(build_auth_header("__bearer__", "  "), None);
        assert_eq!(
            build_auth_header("alice", "pw").as_deref(),
            Some("Basic YWxpY2U6cHc=")
        );
    }

    #[test]
    fn ensure_provider_dav_sources_pairs_icloud_and_fastmail_idempotently() {
        let dir = tempfile::tempdir().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();
        conn.execute_batch(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, enabled, created_at, updated_at) VALUES
              ('u-ic', 'iCloud', 'lucas@me.com', 'imap', '{\"imap_host\":\"imap.mail.me.com\"}', 'acct:ic', '{}', '{}', 1, 1, 1),
              ('u-fm', 'Fastmail', 'lucas@fastmail.com', 'imap', '{\"host\":\"imap.fastmail.com\"}', 'acct:fm', '{}', '{}', 1, 1, 1),
              ('u-gm', 'Gmail', 'lucas@gmail.com', 'imap', '{\"host\":\"imap.gmail.com\"}', 'acct:gm', '{}', '{}', 1, 1, 1);",
        )
        .unwrap();

        let added = ensure_provider_dav_sources_for_existing_accounts(conn, 1000);
        assert_eq!(added, 4);
        assert_eq!(
            ensure_provider_dav_sources_for_existing_accounts(conn, 1001),
            0,
            "second call must be idempotent"
        );
        let sources = list_dav_sources(conn).unwrap();
        assert_eq!(sources.len(), 4);
        assert!(sources
            .iter()
            .any(|s| s.kind == "caldav" && s.url == "https://caldav.icloud.com/"));
        assert!(sources
            .iter()
            .any(|s| s.kind == "carddav" && s.url == "https://contacts.icloud.com/"));
        assert!(sources
            .iter()
            .any(|s| s.kind == "caldav" && s.url == "https://caldav.fastmail.com/"));
        assert!(sources
            .iter()
            .any(|s| s.kind == "carddav" && s.url == "https://carddav.fastmail.com/"));
        assert!(sources.iter().all(|s| !s.username.contains("gmail.com")));

        // Deleting an auto-paired source succeeds cleanly without touching non-dav-source handles.
        delete_dav_source(conn, sources[0].id).unwrap();
        assert_eq!(list_dav_sources(conn).unwrap().len(), 3);
    }
}
