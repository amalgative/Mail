//! Local Contacts, CardDAV sync storage, Previous Recipients (FR-6.2), and
//! ranked recipient autocomplete (05 §8.2).

use std::path::{Path, PathBuf};

use lm_carddav::ranking::{rank_recipients, CandidateInput, RecipientSource};
use lm_carddav::vcard::{build_vcard_from_fields, VCardVersion};
use lm_store::StoreError;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct ContactInfo {
    pub id: i64,
    pub address_book_id: i64,
    pub account_label: String,
    pub uid: String,
    pub display_name: String,
    pub given_name: Option<String>,
    pub family_name: Option<String>,
    pub organization: Option<String>,
    pub title: Option<String>,
    pub birthday: Option<String>,
    pub is_vip: bool,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
    pub groups: Vec<String>,
    pub addresses: Vec<String>,
    pub urls: Vec<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct ContactInput {
    pub id: Option<i64>,
    pub display_name: String,
    pub given_name: Option<String>,
    pub family_name: Option<String>,
    pub organization: Option<String>,
    pub title: Option<String>,
    pub birthday: Option<String>,
    pub is_vip: bool,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
    #[serde(default)]
    pub groups: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct RecipientSuggestion {
    pub addr: String,
    pub name: Option<String>,
    pub source: String,
    pub is_vip: bool,
    pub in_thread: bool,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct PreviousRecipient {
    pub addr: String,
    pub name: Option<String>,
    pub send_count: i64,
    pub last_used: i64,
}

pub fn ensure_default_address_book(conn: &Connection) -> Result<i64, StoreError> {
    if let Some(id) = conn
        .query_row(
            "SELECT id FROM address_books WHERE account_id IS NULL AND url IS NULL ORDER BY id LIMIT 1",
            [],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
    {
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO address_books (account_id, name, url, sync_token, read_only)
         VALUES (NULL, 'Local Contacts', NULL, NULL, 0)",
        [],
    )?;
    Ok(conn.last_insert_rowid())
}

fn b64_encode_auth(input: &[u8]) -> String {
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

fn extract_host_only(url: &str) -> Option<String> {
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

/// Sync contacts from a remote CardDAV server into SQLite without holding
/// the single SQLite writer thread during HTTP requests.
/// Respects egress policy (refuses in `local-only` mode).
pub fn sync_carddav(
    writer: &lm_store::Writer,
    raw_url: &str,
    username: &str,
    password: &str,
) -> Result<String, String> {
    sync_carddav_with_source(writer, raw_url, username, password, None)
}

fn resolve_address_book_label(
    acct_email: Option<&str>,
    dav_user: Option<&str>,
    dav_name: Option<&str>,
    ab_url: Option<&str>,
) -> String {
    if let Some(email) = acct_email.map(str::trim).filter(|s| !s.is_empty()) {
        return email.to_string();
    }
    if let Some(user) = dav_user.map(str::trim).filter(|s| !s.is_empty()) {
        return user.to_string();
    }
    if let Some(name) = dav_name.map(str::trim).filter(|s| !s.is_empty()) {
        return name.to_string();
    }
    if let Some(u) = ab_url.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = u.to_ascii_lowercase();
        if lower.contains("icloud.com") {
            return "iCloud".to_string();
        }
        if let Ok(parsed) = url::Url::parse(u) {
            if let Some(host) = parsed.host_str().filter(|h| !h.is_empty()) {
                return host.to_string();
            }
        }
    }
    "On My Computer".to_string()
}

fn upsert_carddav_resources(
    conn: &Connection,
    ab_id: i64,
    resources: &[lm_carddav::xml::RemoteVCardResource],
    data_dir: Option<&Path>,
) -> Result<usize, String> {
    let mut parsed = Vec::with_capacity(resources.len());
    for res in resources {
        if let Ok(card) = lm_carddav::vcard::parse_vcard(&res.vcard_data) {
            parsed.push((res, card));
        }
    }

    // Pass 1: Apple/vCard group vCards map member UIDs -> group names and are
    // not stored as fake contact entries.
    let mut group_map: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    for (res, card) in &parsed {
        if !card.is_group {
            continue;
        }
        let gname = card
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| card.uid.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .unwrap_or("Group")
            .to_string();
        let guid = card.uid.clone().unwrap_or_else(|| res.href.clone());
        let _ = conn.execute(
            "DELETE FROM contacts WHERE address_book_id = ?1 AND uid = ?2",
            params![ab_id, guid],
        );
        for member in &card.group_members {
            let key = member.trim().to_ascii_lowercase();
            if key.is_empty() {
                continue;
            }
            let entry = group_map.entry(key).or_default();
            if !entry.iter().any(|g| g.eq_ignore_ascii_case(&gname)) {
                entry.push(gname.clone());
            }
        }
    }

    // Pass 2: upsert non-group contacts and all extended attributes.
    let mut contact_count = 0usize;
    for (res, card) in parsed {
        if card.is_group {
            continue;
        }
        let uid = card.uid.clone().unwrap_or_else(|| res.href.clone());
        let display = card
            .display_name
            .clone()
            .or_else(|| {
                let full = [
                    card.given_name.as_deref().unwrap_or(""),
                    card.family_name.as_deref().unwrap_or(""),
                ]
                .join(" ")
                .trim()
                .to_string();
                (!full.is_empty()).then_some(full)
            })
            .unwrap_or_else(|| "Contact".to_string());
        let existing_cid: Option<i64> = conn
            .query_row(
                "SELECT id FROM contacts WHERE address_book_id = ?1 AND uid = ?2",
                params![ab_id, uid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let cid = if let Some(id) = existing_cid {
            conn.execute(
                "UPDATE contacts SET display_name=?2, given_name=?3, family_name=?4, organization=?5, title=?6, birthday=?7, raw_vcard=?8, etag=?9, href=?10 WHERE id=?1",
                params![
                    id,
                    display,
                    card.given_name,
                    card.family_name,
                    card.organization,
                    card.title,
                    card.birthday,
                    res.vcard_data,
                    res.etag,
                    res.href
                ],
            )
            .map_err(|e| e.to_string())?;
            let _ = conn.execute("DELETE FROM contact_addresses WHERE contact_id = ?1", [id]);
            id
        } else {
            conn.execute(
                "INSERT INTO contacts (address_book_id, uid, href, etag, display_name, given_name, family_name, organization, title, birthday, is_vip, raw_vcard)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11)",
                params![
                    ab_id,
                    uid,
                    res.href,
                    res.etag,
                    display,
                    card.given_name,
                    card.family_name,
                    card.organization,
                    card.title,
                    card.birthday,
                    res.vcard_data
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };
        for (i, em) in card.emails.iter().enumerate() {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'email', ?2, ?3)",
                params![cid, em.value, if i == 0 { 1i64 } else { 0i64 }],
            );
        }
        for (i, ph) in card.phones.iter().enumerate() {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'tel', ?2, ?3)",
                params![cid, ph.value, if i == 0 { 1i64 } else { 0i64 }],
            );
        }
        for adr in &card.addresses {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'adr', ?2, 0)",
                params![cid, adr],
            );
        }
        for u in &card.urls {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'url', ?2, 0)",
                params![cid, u],
            );
        }
        for note in &card.notes {
            let _ = conn.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'note', ?2, 0)",
                params![cid, note],
            );
        }
        let mut seen_groups = std::collections::HashSet::new();
        for cat in &card.categories {
            let trimmed = cat.trim();
            if !trimmed.is_empty() && seen_groups.insert(trimmed.to_ascii_lowercase()) {
                let _ = conn.execute(
                    "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'group', ?2, 0)",
                    params![cid, trimmed],
                );
            }
        }
        if let Some(member_groups) = group_map.get(&uid.trim().to_ascii_lowercase()) {
            for gname in member_groups {
                if seen_groups.insert(gname.to_ascii_lowercase()) {
                    let _ = conn.execute(
                        "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred) VALUES (?1, 'group', ?2, 0)",
                        params![cid, gname],
                    );
                }
            }
        }
        if let Some(dir) = data_dir {
            if let Some(photo_bytes) = extract_vcard_photo_bytes(&card) {
                let _ = save_contact_photo(dir, cid, &photo_bytes);
            }
        }
        contact_count += 1;
    }
    Ok(contact_count)
}

pub fn sync_carddav_with_source(
    writer: &lm_store::Writer,
    raw_url: &str,
    username: &str,
    password: &str,
    source_id: Option<i64>,
) -> Result<String, String> {
    let egress_mode = writer
        .write_blocking(|conn| {
            Ok(crate::ai::get_ai_settings(conn)
                .map(|s| s.egress_mode)
                .map_err(|e| e.to_string()))
        })
        .map_err(|e| e.to_string())??;
    if egress_mode == "local-only" {
        return Err("CardDAV sync is disabled in local-only mode.".into());
    }
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("CardDAV URL is required.".into());
    }
    let host = extract_host_only(trimmed).ok_or_else(|| "Invalid CardDAV URL.".to_string())?;
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    crate::dav_sync::allow_dav_host(&mut policy, &host)?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(20))
        .map_err(|e| e.to_string())?;
    let auth = if !username.trim().is_empty() {
        Some(format!(
            "Basic {}",
            b64_encode_auth(format!("{}:{}", username.trim(), password).as_bytes())
        ))
    } else {
        None
    };

    let client = lm_carddav::CardDavClient::new(&http, auth);
    let books = client.discover(trimmed).map_err(|e| e.to_string())?;
    let mut book_count = 0usize;
    let mut contact_count = 0usize;
    for book in books {
        let book_url = book.url.clone();
        let display_name = book.display_name.clone();
        let init_sync_token = book.sync_token.clone();
        let read_only_flag = if book.read_only { 1i64 } else { 0i64 };
        let (ab_id, saved_sync_token, existing_etags): (
            i64,
            Option<String>,
            std::collections::HashMap<String, String>,
        ) = writer
            .write_blocking(move |conn| {
                let existing: Option<(i64, Option<String>)> = conn
                    .query_row(
                        "SELECT id, sync_token FROM address_books WHERE url = ?1 LIMIT 1",
                        [&book_url],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let (ab_id, saved_tok) = match existing {
                    Some((id, tok)) => {
                        if let Some(sid) = source_id {
                            let _ = conn.execute(
                                "UPDATE address_books SET source_id = ?2 WHERE id = ?1",
                                params![id, sid],
                            );
                        }
                        (id, tok.filter(|s| !s.trim().is_empty()))
                    }
                    None => {
                        if let Err(e) = conn.execute(
                            "INSERT INTO address_books (account_id, name, url, sync_token, read_only, source_id)
                             VALUES (NULL, ?1, ?2, ?3, ?4, ?5)",
                            params![
                                display_name,
                                book_url,
                                init_sync_token,
                                read_only_flag,
                                source_id
                            ],
                        ) {
                            return Ok(Err(e.to_string()));
                        }
                        (conn.last_insert_rowid(), None)
                    }
                };
                let mut etags = std::collections::HashMap::new();
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT href, etag FROM contacts
                      WHERE address_book_id = ?1 AND href IS NOT NULL AND etag IS NOT NULL",
                ) {
                    if let Ok(rows) = stmt.query_map([ab_id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    }) {
                        etags.extend(rows.filter_map(Result::ok));
                    }
                }
                Ok(Ok((ab_id, saved_tok, etags)))
            })
            .map_err(|e| e.to_string())??;
        let delta = match client.sync_collection(&book.url, saved_sync_token.as_deref()) {
            Ok(d) => d,
            Err(_) if saved_sync_token.is_some() => client
                .sync_collection(&book.url, None)
                .map_err(|e| e.to_string())?,
            Err(e) => return Err(e.to_string()),
        };
        let hrefs: Vec<String> = delta
            .changed
            .into_iter()
            .filter_map(|(h, etag)| {
                if existing_etags.get(&h).is_some_and(|local| local == &etag) {
                    None
                } else {
                    Some(h)
                }
            })
            .collect();
        let deleted = delta.deleted;
        let next_sync_token = delta.next_sync_token;
        let resources = if hrefs.is_empty() {
            Vec::new()
        } else {
            client
                .fetch_multiget(&book.url, &hrefs)
                .map_err(|e| e.to_string())?
        };
        if !resources.is_empty() || !deleted.is_empty() || next_sync_token.is_some() {
            let store_dir = crate::store_path()
                .parent()
                .map(std::path::Path::to_path_buf);
            let n = writer
                .write_blocking(move |conn| {
                    for href in &deleted {
                        let _ = conn.execute(
                            "DELETE FROM contacts WHERE address_book_id = ?1 AND href = ?2",
                            params![ab_id, href],
                        );
                    }
                    let count = if resources.is_empty() {
                        0usize
                    } else {
                        upsert_carddav_resources(conn, ab_id, &resources, store_dir.as_deref())
                            .unwrap_or(0)
                    };
                    if let Some(tok) = next_sync_token.as_deref() {
                        let _ = conn.execute(
                            "UPDATE address_books SET sync_token = ?2 WHERE id = ?1",
                            params![ab_id, tok],
                        );
                    }
                    Ok(count)
                })
                .map_err(|e| e.to_string())?;
            contact_count += n;
        }
        book_count += 1;
    }
    Ok(format!(
        "Synced {book_count} address book(s), {contact_count} contact(s)."
    ))
}

pub fn list_contacts(conn: &Connection) -> Result<Vec<ContactInfo>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.address_book_id, c.uid, COALESCE(c.display_name, ''), c.given_name, c.family_name,
                c.organization, c.title, c.birthday, c.is_vip,
                a.email, ds.username, ds.name, ab.url
           FROM contacts c
           LEFT JOIN address_books ab ON ab.id = c.address_book_id
           LEFT JOIN accounts a ON a.id = ab.account_id
           LEFT JOIN dav_sources ds ON ds.id = ab.source_id
          ORDER BY LOWER(COALESCE(c.display_name, '')), c.id",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let acct_email: Option<String> = r.get(10)?;
            let dav_user: Option<String> = r.get(11)?;
            let dav_name: Option<String> = r.get(12)?;
            let ab_url: Option<String> = r.get(13)?;
            let account_label = resolve_address_book_label(
                acct_email.as_deref(),
                dav_user.as_deref(),
                dav_name.as_deref(),
                ab_url.as_deref(),
            );
            Ok(ContactInfo {
                id: r.get(0)?,
                address_book_id: r.get(1)?,
                account_label,
                uid: r.get(2)?,
                display_name: r.get(3)?,
                given_name: r.get(4)?,
                family_name: r.get(5)?,
                organization: r.get(6)?,
                title: r.get(7)?,
                birthday: r.get(8)?,
                is_vip: r.get::<_, i64>(9)? != 0,
                emails: Vec::new(),
                phones: Vec::new(),
                groups: Vec::new(),
                addresses: Vec::new(),
                urls: Vec::new(),
                notes: None,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut out = Vec::with_capacity(rows.len());
    let mut addr_stmt = conn.prepare(
        "SELECT kind, value FROM contact_addresses WHERE contact_id = ?1 ORDER BY is_preferred DESC, rowid ASC",
    )?;
    for mut c in rows {
        let pairs = addr_stmt
            .query_map([c.id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (kind, value) in pairs {
            match kind.as_str() {
                "email" => c.emails.push(value),
                "tel" | "phone" => c.phones.push(value),
                "group" => {
                    if !value.trim().is_empty()
                        && !c.groups.iter().any(|g| g.eq_ignore_ascii_case(&value))
                    {
                        c.groups.push(value);
                    }
                }
                "adr" => {
                    if !value.trim().is_empty() {
                        c.addresses.push(value);
                    }
                }
                "url" => {
                    if !value.trim().is_empty() {
                        c.urls.push(value);
                    }
                }
                "note" => {
                    let trimmed = value.trim();
                    if !trimmed.is_empty() {
                        match c.notes {
                            Some(ref mut existing) => {
                                existing.push('\n');
                                existing.push_str(trimmed);
                            }
                            None => c.notes = Some(trimmed.to_string()),
                        }
                    }
                }
                _ => {}
            }
        }
        out.push(c);
    }
    Ok(out)
}

pub fn save_contact(conn: &Connection, input: ContactInput) -> Result<ContactInfo, String> {
    let display = input.display_name.trim().to_string();
    if display.is_empty() {
        return Err("display name is required".into());
    }
    let book_id = ensure_default_address_book(conn).map_err(|e| e.to_string())?;
    let clean_emails: Vec<String> = input
        .emails
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let clean_phones: Vec<String> = input
        .phones
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let clean_groups: Option<Vec<String>> = input.groups.map(|raw_groups| {
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for g in raw_groups {
            let trimmed = g.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_ascii_lowercase()) {
                out.push(trimmed.to_string());
            }
        }
        out
    });

    let norm_bday = match input
        .birthday
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(
            lm_carddav::vcard::normalize_birthday(raw)
                .ok_or_else(|| "birthday must be YYYY-MM-DD or --MM-DD".to_string())?,
        ),
        None => None,
    };

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let contact_id = if let Some(existing_id) = input.id {
        let (uid, existing_raw, read_only): (String, String, i64) = tx
            .query_row(
                "SELECT c.uid, c.raw_vcard, b.read_only
                   FROM contacts c
                   JOIN address_books b ON b.id = c.address_book_id
                  WHERE c.id = ?1",
                [existing_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| "contact not found".to_string())?;
        if read_only != 0 {
            return Err("cannot edit a read-only address book contact".into());
        }
        let mut vcard = build_vcard_from_fields(
            &uid,
            &display,
            input.given_name.as_deref(),
            input.family_name.as_deref(),
            input.organization.as_deref(),
            input.title.as_deref(),
            norm_bday.as_deref(),
            &clean_emails,
            &clean_phones,
            Some(&existing_raw),
            VCardVersion::V3,
        );
        if let Some(ref gs) = clean_groups {
            lm_carddav::vcard::set_vcard_categories(&mut vcard, gs);
        }
        let raw_vcard = vcard.to_vcard_string(VCardVersion::V3);
        tx.execute(
            "UPDATE contacts
                SET display_name = ?2,
                    given_name   = ?3,
                    family_name  = ?4,
                    organization = ?5,
                    title        = ?6,
                    birthday     = ?7,
                    is_vip       = ?8,
                    raw_vcard    = ?9
              WHERE id = ?1",
            params![
                existing_id,
                display,
                input.given_name,
                input.family_name,
                input.organization,
                input.title,
                norm_bday,
                if input.is_vip { 1i64 } else { 0i64 },
                raw_vcard
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM contact_addresses WHERE contact_id = ?1 AND kind IN ('email', 'tel', 'phone')",
            [existing_id],
        )
        .map_err(|e| e.to_string())?;
        existing_id
    } else {
        let uid = format!(
            "lm-{}",
            lm_blob::hash(format!("{display}:{}", clean_emails.join(",")).as_bytes())
                .get(..16)
                .unwrap_or("contact")
        );
        let unique_uid = if tx
            .query_row(
                "SELECT 1 FROM contacts WHERE address_book_id = ?1 AND uid = ?2",
                params![book_id, uid],
                |_| Ok(()),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            let count: i64 = tx
                .query_row("SELECT COALESCE(MAX(id), 0) + 1 FROM contacts", [], |r| {
                    r.get(0)
                })
                .unwrap_or(1);
            format!("{uid}-{count}")
        } else {
            uid
        };
        let mut vcard = build_vcard_from_fields(
            &unique_uid,
            &display,
            input.given_name.as_deref(),
            input.family_name.as_deref(),
            input.organization.as_deref(),
            input.title.as_deref(),
            norm_bday.as_deref(),
            &clean_emails,
            &clean_phones,
            None,
            VCardVersion::V3,
        );
        if let Some(ref gs) = clean_groups {
            lm_carddav::vcard::set_vcard_categories(&mut vcard, gs);
        }
        let raw_vcard = vcard.to_vcard_string(VCardVersion::V3);
        tx.execute(
            "INSERT INTO contacts (address_book_id, uid, display_name, given_name, family_name,
                                   organization, title, birthday, is_vip, raw_vcard)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                book_id,
                unique_uid,
                display,
                input.given_name,
                input.family_name,
                input.organization,
                input.title,
                norm_bday,
                if input.is_vip { 1i64 } else { 0i64 },
                raw_vcard
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.last_insert_rowid()
    };

    for (idx, addr) in clean_emails.iter().enumerate() {
        tx.execute(
            "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred)
             VALUES (?1, 'email', ?2, ?3)",
            params![contact_id, addr, if idx == 0 { 1i64 } else { 0i64 }],
        )
        .map_err(|e| e.to_string())?;
    }
    for (idx, tel) in clean_phones.iter().enumerate() {
        tx.execute(
            "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred)
             VALUES (?1, 'tel', ?2, ?3)",
            params![contact_id, tel, if idx == 0 { 1i64 } else { 0i64 }],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref gs) = clean_groups {
        tx.execute(
            "DELETE FROM contact_addresses WHERE contact_id = ?1 AND kind = 'group'",
            [contact_id],
        )
        .map_err(|e| e.to_string())?;
        for trimmed in gs {
            tx.execute(
                "INSERT INTO contact_addresses (contact_id, kind, value, is_preferred)
                 VALUES (?1, 'group', ?2, 0)",
                params![contact_id, trimmed],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;

    let uid: String = conn
        .query_row(
            "SELECT uid FROM contacts WHERE id = ?1",
            [contact_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    let mut groups = Vec::new();
    let mut addresses = Vec::new();
    let mut urls = Vec::new();
    let mut notes: Option<String> = None;
    if let Ok(mut stmt) = conn.prepare(
        "SELECT kind, value FROM contact_addresses WHERE contact_id = ?1 AND kind IN ('group', 'adr', 'url', 'note') ORDER BY rowid ASC",
    ) {
        if let Ok(iter) = stmt.query_map([contact_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            for (kind, value) in iter.flatten() {
                match kind.as_str() {
                    "group" => {
                        if !value.trim().is_empty()
                            && !groups.iter().any(|g: &String| g.eq_ignore_ascii_case(&value))
                        {
                            groups.push(value);
                        }
                    }
                    "adr" => addresses.push(value),
                    "url" => urls.push(value),
                    "note" => {
                        let t = value.trim();
                        if !t.is_empty() {
                            match notes {
                                Some(ref mut ex) => {
                                    ex.push('\n');
                                    ex.push_str(t);
                                }
                                None => notes = Some(t.to_string()),
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    let account_label = conn
        .query_row(
            "SELECT a.email, ds.username, ds.name, ab.url
               FROM address_books ab
               LEFT JOIN accounts a ON a.id = ab.account_id
               LEFT JOIN dav_sources ds ON ds.id = ab.source_id
              WHERE ab.id = ?1",
            [book_id],
            |r| {
                let ae: Option<String> = r.get(0)?;
                let du: Option<String> = r.get(1)?;
                let dn: Option<String> = r.get(2)?;
                let url: Option<String> = r.get(3)?;
                Ok(resolve_address_book_label(
                    ae.as_deref(),
                    du.as_deref(),
                    dn.as_deref(),
                    url.as_deref(),
                ))
            },
        )
        .unwrap_or_else(|_| "On My Computer".to_string());

    Ok(ContactInfo {
        id: contact_id,
        address_book_id: book_id,
        account_label,
        uid,
        display_name: display,
        given_name: input.given_name,
        family_name: input.family_name,
        organization: input.organization,
        title: input.title,
        birthday: norm_bday,
        is_vip: input.is_vip,
        emails: clean_emails,
        phones: clean_phones,
        groups,
        addresses,
        urls,
        notes,
    })
}

/// Merge one or more duplicate contacts into `primary_id`, unioning emails/phones
/// and preserving non-empty fields, then deleting the duplicate rows.
pub fn merge_contacts(
    conn: &Connection,
    primary_id: i64,
    duplicate_ids: &[i64],
) -> Result<ContactInfo, String> {
    let dup_ids: Vec<i64> = {
        let mut seen = std::collections::HashSet::new();
        seen.insert(primary_id);
        duplicate_ids
            .iter()
            .copied()
            .filter(|id| seen.insert(*id))
            .collect()
    };
    if dup_ids.is_empty() {
        return Err("at least one duplicate contact is required".into());
    }

    let all = list_contacts(conn).map_err(|e| e.to_string())?;
    let primary = all
        .iter()
        .find(|c| c.id == primary_id)
        .cloned()
        .ok_or_else(|| "primary contact not found".to_string())?;
    let dups: Vec<ContactInfo> = dup_ids
        .iter()
        .filter_map(|id| all.iter().find(|c| c.id == *id).cloned())
        .collect();
    if dups.is_empty() {
        return Err("no matching duplicate contacts found".into());
    }

    let mut check_ids = vec![primary_id];
    check_ids.extend(dups.iter().map(|d| d.id));
    for cid in &check_ids {
        let ro: Option<i64> = conn
            .query_row(
                "SELECT b.read_only FROM contacts c JOIN address_books b ON b.id = c.address_book_id WHERE c.id = ?1",
                [cid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if matches!(ro, Some(v) if v != 0) {
            return Err("cannot merge contacts in a read-only address book".into());
        }
    }

    let mut display_name = primary.display_name.clone();
    let mut given_name = primary.given_name.clone().filter(|s| !s.trim().is_empty());
    let mut family_name = primary.family_name.clone().filter(|s| !s.trim().is_empty());
    let mut organization = primary
        .organization
        .clone()
        .filter(|s| !s.trim().is_empty());
    let mut title = primary.title.clone().filter(|s| !s.trim().is_empty());
    let mut birthday = primary.birthday.clone().filter(|s| !s.trim().is_empty());
    let mut is_vip = primary.is_vip;

    let mut seen_emails = std::collections::HashSet::new();
    let mut emails = Vec::new();
    let mut seen_phones = std::collections::HashSet::new();
    let mut phones = Vec::new();

    for c in std::iter::once(&primary).chain(dups.iter()) {
        if display_name.trim().is_empty() && !c.display_name.trim().is_empty() {
            display_name = c.display_name.clone();
        }
        if given_name.is_none() {
            given_name = c.given_name.clone().filter(|s| !s.trim().is_empty());
        }
        if family_name.is_none() {
            family_name = c.family_name.clone().filter(|s| !s.trim().is_empty());
        }
        if organization.is_none() {
            organization = c.organization.clone().filter(|s| !s.trim().is_empty());
        }
        if title.is_none() {
            title = c.title.clone().filter(|s| !s.trim().is_empty());
        }
        if birthday.is_none() {
            birthday = c.birthday.clone().filter(|s| !s.trim().is_empty());
        }
        if c.is_vip {
            is_vip = true;
        }
        for e in &c.emails {
            let trimmed = e.trim();
            if !trimmed.is_empty() && seen_emails.insert(trimmed.to_ascii_lowercase()) {
                emails.push(trimmed.to_string());
            }
        }
        for p in &c.phones {
            let trimmed = p.trim();
            let norm: String = trimmed
                .chars()
                .filter(|ch| ch.is_ascii_digit() || *ch == '+')
                .collect();
            let key = if norm.is_empty() {
                trimmed.to_ascii_lowercase()
            } else {
                norm
            };
            if !trimmed.is_empty() && seen_phones.insert(key) {
                phones.push(trimmed.to_string());
            }
        }
    }

    let merged = save_contact(
        conn,
        ContactInput {
            id: Some(primary_id),
            display_name,
            given_name,
            family_name,
            organization,
            title,
            birthday,
            is_vip,
            emails,
            phones,
            groups: None,
        },
    )?;

    for dup in &dups {
        conn.execute("DELETE FROM contacts WHERE id = ?1", [dup.id])
            .map_err(|e| e.to_string())?;
    }
    Ok(merged)
}

pub fn delete_contact(conn: &Connection, id: i64) -> Result<(), String> {
    let read_only: Option<i64> = conn
        .query_row(
            "SELECT b.read_only FROM contacts c JOIN address_books b ON b.id = c.address_book_id WHERE c.id = ?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match read_only {
        None => return Err("contact not found".into()),
        Some(ro) if ro != 0 => return Err("cannot delete a read-only address book contact".into()),
        Some(_) => {}
    }
    conn.execute("DELETE FROM contacts WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Extract `(optional display name, lowercase email)` from an address string.
pub fn split_name_addr(raw: &str) -> (Option<String>, String) {
    let trimmed = raw.trim();
    if let (Some(l), Some(r)) = (trimmed.rfind('<'), trimmed.rfind('>')) {
        if l < r {
            let name = trimmed[..l].trim().trim_matches('"').trim();
            let addr = trimmed[l + 1..r].trim().to_ascii_lowercase();
            let name_opt = if name.is_empty() {
                None
            } else {
                Some(name.to_string())
            };
            return (name_opt, addr);
        }
    }
    (None, trimmed.to_ascii_lowercase())
}

pub fn record_previous_recipients(
    conn: &Connection,
    raw_recipients: &[String],
    now_utc: i64,
) -> Result<(), StoreError> {
    for raw in raw_recipients {
        let (name, addr) = split_name_addr(raw);
        if addr.is_empty() || !addr.contains('@') {
            continue;
        }
        conn.execute(
            "INSERT INTO previous_recipients (addr, name, send_count, last_used)
             VALUES (?1, ?2, 1, ?3)
             ON CONFLICT(addr) DO UPDATE SET
               send_count = previous_recipients.send_count + 1,
               last_used  = MAX(previous_recipients.last_used, excluded.last_used),
               name       = COALESCE(excluded.name, previous_recipients.name)",
            params![addr, name, now_utc],
        )?;
    }
    Ok(())
}

pub fn list_previous_recipients(conn: &Connection) -> Result<Vec<PreviousRecipient>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT addr, name, send_count, last_used
           FROM previous_recipients
          ORDER BY last_used DESC, send_count DESC, addr ASC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PreviousRecipient {
                addr: r.get(0)?,
                name: r.get(1)?,
                send_count: r.get(2)?,
                last_used: r.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn clear_previous_recipients(
    conn: &Connection,
    addr: Option<&str>,
) -> Result<usize, StoreError> {
    let changed = match addr.map(str::trim).filter(|s| !s.is_empty()) {
        Some(a) => conn.execute(
            "DELETE FROM previous_recipients WHERE LOWER(addr) = LOWER(?1)",
            [a],
        )?,
        None => conn.execute("DELETE FROM previous_recipients", [])?,
    };
    Ok(changed)
}

#[derive(Deserialize)]
struct PartyJson {
    #[serde(default)]
    name: Option<String>,
    addr: String,
}

pub fn suggest_recipients(
    conn: &Connection,
    query: &str,
    thread_id: Option<i64>,
    now_utc: i64,
    limit: usize,
) -> Result<Vec<RecipientSuggestion>, StoreError> {
    let mut candidates = Vec::new();

    // 1. Thread participants (05 §8.2: +1.0 bonus)
    if let Some(tid) = thread_id {
        let mut tstmt = conn.prepare(
            "SELECT sender_addr, sender_name, to_addrs, cc_addrs FROM messages WHERE thread_id = ?1",
        )?;
        let rows = tstmt.query_map([tid], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })?;
        for row in rows {
            let (s_addr, s_name, to_json, cc_json) = row?;
            if let Some(addr) = s_addr.filter(|a| !a.trim().is_empty()) {
                candidates.push(CandidateInput {
                    addr,
                    name: s_name,
                    organization: None,
                    source: RecipientSource::PreviousRecipient,
                    is_vip: false,
                    in_same_thread: true,
                    send_count: 1,
                    last_used_utc: None,
                });
            }
            for raw in [to_json, cc_json].into_iter().flatten() {
                if let Ok(list) = serde_json::from_str::<Vec<PartyJson>>(&raw) {
                    for p in list {
                        if !p.addr.trim().is_empty() {
                            candidates.push(CandidateInput {
                                addr: p.addr,
                                name: p.name,
                                organization: None,
                                source: RecipientSource::PreviousRecipient,
                                is_vip: false,
                                in_same_thread: true,
                                send_count: 1,
                                last_used_utc: None,
                            });
                        }
                    }
                }
            }
        }
    }

    // 2. Contacts (`source_weight = 1.0`, `is_vip` +0.5)
    let mut cstmt = conn.prepare(
        "SELECT ca.value, c.display_name, c.organization, c.is_vip
           FROM contact_addresses ca
           JOIN contacts c ON c.id = ca.contact_id
          WHERE ca.kind = 'email'",
    )?;
    for row in cstmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, i64>(3)? != 0,
        ))
    })? {
        let (addr, name, organization, is_vip) = row?;
        candidates.push(CandidateInput {
            addr,
            name,
            organization,
            source: RecipientSource::Contact,
            is_vip,
            in_same_thread: false,
            send_count: 0,
            last_used_utc: None,
        });
    }

    // 3. Previous recipients (`source_weight = 0.6`, recency + send_count)
    let mut pstmt =
        conn.prepare("SELECT addr, name, send_count, last_used FROM previous_recipients")?;
    for row in pstmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
        ))
    })? {
        let (addr, name, send_count, last_used) = row?;
        candidates.push(CandidateInput {
            addr,
            name,
            organization: None,
            source: RecipientSource::PreviousRecipient,
            is_vip: false,
            in_same_thread: false,
            send_count,
            last_used_utc: Some(last_used),
        });
    }

    Ok(rank_recipients(candidates, query, now_utc, limit.max(1))
        .into_iter()
        .map(|r| RecipientSuggestion {
            addr: r.addr,
            name: r.name,
            source: match r.source {
                RecipientSource::Contact => "contact".to_string(),
                RecipientSource::PreviousRecipient => "previous".to_string(),
            },
            is_vip: r.is_vip,
            in_thread: r.in_same_thread,
            score: r.score,
        })
        .collect())
}

pub fn extract_vcard_photo_bytes(card: &lm_carddav::vcard::VCard) -> Option<Vec<u8>> {
    use base64::Engine as _;
    for prop in &card.props {
        if !prop.name.eq_ignore_ascii_case("PHOTO") {
            continue;
        }
        let raw = prop.value.trim();
        if raw.is_empty() || raw.starts_with("http://") || raw.starts_with("https://") {
            continue;
        }
        let payload = if let Some(idx) = raw.find(";base64,") {
            &raw[idx + 8..]
        } else if let Some(idx) = raw.find(";BASE64,") {
            &raw[idx + 8..]
        } else if raw.starts_with("data:") {
            continue;
        } else {
            raw
        };
        let cleaned: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
        if cleaned.is_empty() {
            continue;
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&cleaned) else {
            continue;
        };
        if !bytes.is_empty()
            && bytes.len() <= MAX_CONTACT_PHOTO_BYTES
            && is_valid_photo_magic(&bytes)
        {
            return Some(bytes);
        }
    }
    None
}

const MAX_CONTACT_PHOTO_BYTES: usize = 512 * 1024;

fn contact_photo_path(data_dir: &Path, contact_id: i64) -> PathBuf {
    data_dir
        .join("contact_photos")
        .join(format!("{contact_id}.img"))
}

fn is_valid_photo_magic(bytes: &[u8]) -> bool {
    let is_png = bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    let is_jpeg = bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff;
    let is_webp = bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
    is_png || is_jpeg || is_webp
}

/// Persist a validated local PNG/JPEG/WebP avatar for `contact_id` under `<data_dir>/contact_photos/`.
pub fn save_contact_photo(data_dir: &Path, contact_id: i64, bytes: &[u8]) -> Result<(), String> {
    if contact_id <= 0 {
        return Err("invalid contact id".into());
    }
    if bytes.is_empty() || bytes.len() > MAX_CONTACT_PHOTO_BYTES {
        return Err("contact photo must be between 1 byte and 512 KB".into());
    }
    if !is_valid_photo_magic(bytes) {
        return Err("contact photo must be a valid PNG, JPEG, or WebP image".into());
    }
    let dir = data_dir.join("contact_photos");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = contact_photo_path(data_dir, contact_id);
    std::fs::write(&dest, bytes).map_err(|e| e.to_string())
}

pub fn get_contact_photo(data_dir: &Path, contact_id: i64) -> Result<Option<Vec<u8>>, String> {
    if contact_id <= 0 {
        return Ok(None);
    }
    let path = contact_photo_path(data_dir, contact_id);
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok((!bytes.is_empty()).then_some(bytes))
}

pub fn delete_contact_photo(data_dir: &Path, contact_id: i64) -> Result<(), String> {
    if contact_id <= 0 {
        return Ok(());
    }
    let path = contact_photo_path(data_dir, contact_id);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use lm_store::Store;

    fn test_store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("store.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn contact_crud_preserves_unknown_vcard_properties_and_normalizes_bday() {
        let (_d, store) = test_store();
        let conn = store.conn();
        let saved = save_contact(
            conn,
            ContactInput {
                id: None,
                display_name: "Alice".into(),
                given_name: Some("Alice".into()),
                family_name: Some("Jones".into()),
                organization: Some("Acme".into()),
                title: None,
                birthday: Some("19900514".into()),
                is_vip: true,
                emails: vec!["alice@example.org".into()],
                phones: vec!["+15550001".into()],
                groups: None,
            },
        )
        .expect("save");
        assert_eq!(saved.birthday.as_deref(), Some("1990-05-14"));

        // Inject X-CUSTOM-CARD property directly into raw_vcard, then update via save_contact.
        let raw: String = conn
            .query_row(
                "SELECT raw_vcard FROM contacts WHERE id = ?1",
                [saved.id],
                |r| r.get(0),
            )
            .unwrap();
        let with_x = raw.replace("END:VCARD", "X-CUSTOM-CARD:keep-me\r\nEND:VCARD");
        conn.execute(
            "UPDATE contacts SET raw_vcard = ?2 WHERE id = ?1",
            params![saved.id, with_x],
        )
        .unwrap();

        let updated = save_contact(
            conn,
            ContactInput {
                id: Some(saved.id),
                display_name: "Alice Updated".into(),
                given_name: Some("Alice".into()),
                family_name: Some("Jones".into()),
                organization: Some("Acme".into()),
                title: Some("Lead".into()),
                birthday: Some("--0514".into()),
                is_vip: false,
                emails: vec!["alice.new@example.org".into()],
                phones: vec![],
                groups: None,
            },
        )
        .expect("update");
        assert_eq!(updated.birthday.as_deref(), Some("--05-14"));

        let raw_after: String = conn
            .query_row(
                "SELECT raw_vcard FROM contacts WHERE id = ?1",
                [saved.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            raw_after.contains("X-CUSTOM-CARD:keep-me"),
            "unknown vCard property must survive edit"
        );
        assert_eq!(list_contacts(conn).unwrap().len(), 1);

        delete_contact(conn, saved.id).unwrap();
        assert!(list_contacts(conn).unwrap().is_empty());
    }

    #[test]
    fn previous_recipients_upsert_and_clear_and_ranked_suggestions_honor_thread_bonus() {
        let (_d, store) = test_store();
        let conn = store.conn();
        let now = 1_750_000_000;

        conn.execute(
            "INSERT INTO accounts (id, uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, enabled, state, created_at, updated_at)
             VALUES (1, 'acc-1', 'Primary', 'me@example.test', 'imap', '{}', 'sec-1', '{}', 1, '{}', ?1, ?1)",
            [now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO threads (id, base_subject, message_count, unread_count, has_flagged, participants, last_date)
             VALUES (77, 'Q4 Plan', 1, 0, 0, '[]', ?1)",
            [now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (account_id, thread_id, subject, base_subject, sender_addr, sender_display, to_addrs, date_received, body_state, created_at, updated_at)
             VALUES (1, 77, 'Q4 Plan', 'Q4 Plan', 'peer@example.test', 'Thread Peer', '[{\"name\":\"Extra\",\"addr\":\"extra@example.test\"}]', ?1, 'none', ?1, ?1)",
            [now],
        )
        .unwrap();

        save_contact(
            conn,
            ContactInput {
                id: None,
                display_name: "VIP Boss".into(),
                given_name: None,
                family_name: None,
                organization: None,
                title: None,
                birthday: None,
                is_vip: true,
                emails: vec!["vip@example.test".into()],
                phones: vec![],
                groups: None,
            },
        )
        .unwrap();

        record_previous_recipients(
            conn,
            &[
                "Stale Typo <typo@example.test>".into(),
                "peer@example.test".into(),
            ],
            now - 10,
        )
        .unwrap();

        let ranked = suggest_recipients(conn, "example.test", Some(77), now, 10).unwrap();
        assert_eq!(
            ranked[0].addr, "peer@example.test",
            "same-thread participant must rank first above VIP"
        );
        assert!(ranked[0].in_thread);
        assert!(ranked
            .iter()
            .any(|r| r.addr == "vip@example.test" && r.is_vip));

        assert_eq!(
            clear_previous_recipients(conn, Some("typo@example.test")).unwrap(),
            1
        );
        assert_eq!(list_previous_recipients(conn).unwrap().len(), 1);
        assert_eq!(clear_previous_recipients(conn, None).unwrap(), 1);
        assert!(list_previous_recipients(conn).unwrap().is_empty());
    }

    #[test]
    fn merge_contacts_unions_fields_and_removes_duplicates() {
        let (_d, store) = test_store();
        let conn = store.conn();
        let c1 = save_contact(
            conn,
            ContactInput {
                id: None,
                display_name: "Alice Smith".into(),
                given_name: Some("Alice".into()),
                family_name: None,
                organization: None,
                title: Some("Engineer".into()),
                birthday: None,
                is_vip: false,
                emails: vec!["alice@work.example".into()],
                phones: vec!["+1 555-0100".into()],
                groups: None,
            },
        )
        .unwrap();
        let c2 = save_contact(
            conn,
            ContactInput {
                id: None,
                display_name: "Alice Smith".into(),
                given_name: None,
                family_name: Some("Smith".into()),
                organization: Some("Acme Corp".into()),
                title: None,
                birthday: Some("1991-03-10".into()),
                is_vip: true,
                emails: vec!["ALICE@work.example".into(), "alice@home.example".into()],
                phones: vec!["+15550100".into(), "+1 555-0199".into()],
                groups: None,
            },
        )
        .unwrap();
        let merged = merge_contacts(conn, c1.id, &[c2.id]).unwrap();
        assert_eq!(merged.id, c1.id);
        assert_eq!(merged.given_name.as_deref(), Some("Alice"));
        assert_eq!(merged.family_name.as_deref(), Some("Smith"));
        assert_eq!(merged.organization.as_deref(), Some("Acme Corp"));
        assert_eq!(merged.title.as_deref(), Some("Engineer"));
        assert_eq!(merged.birthday.as_deref(), Some("1991-03-10"));
        assert!(merged.is_vip);
        assert_eq!(merged.emails.len(), 2);
        assert_eq!(merged.phones.len(), 2);
        assert_eq!(list_contacts(conn).unwrap().len(), 1);
    }

    #[test]
    fn contact_photo_validates_format_saves_loads_and_deletes() {
        let dir = tempfile::TempDir::new().unwrap();
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
        assert!(save_contact_photo(dir.path(), 7, b"not an image").is_err());
        assert!(
            save_contact_photo(dir.path(), 7, &vec![0u8; MAX_CONTACT_PHOTO_BYTES + 1]).is_err()
        );
        save_contact_photo(dir.path(), 7, &png).unwrap();
        assert_eq!(
            get_contact_photo(dir.path(), 7).unwrap().as_deref(),
            Some(&png[..])
        );
        delete_contact_photo(dir.path(), 7).unwrap();
        assert!(get_contact_photo(dir.path(), 7).unwrap().is_none());
    }

    #[test]
    fn carddav_two_pass_extracts_apple_groups_and_resolves_account_labels() {
        let dir = tempfile::TempDir::new().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();
        conn.execute(
            "INSERT INTO address_books (id, account_id, name, url, read_only)
             VALUES (10, NULL, 'iCloud', 'https://p01-contacts.icloud.com/123/carddavhome/card/', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO contacts (address_book_id, uid, display_name, raw_vcard)
             VALUES (10, 'grp-1', 'Old Group Contact', '')",
            [],
        )
        .unwrap();
        let resources = vec![
            lm_carddav::xml::RemoteVCardResource {
                href: "/g1.vcf".into(),
                etag: Some("\"e1\"".into()),
                vcard_data: "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:grp-1\r\nFN:Family\r\nX-ADDRESSBOOKSERVER-KIND:group\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:p-1\r\nEND:VCARD\r\n".into(),
            },
            lm_carddav::xml::RemoteVCardResource {
                href: "/p1.vcf".into(),
                etag: Some("\"e2\"".into()),
                vcard_data: "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:p-1\r\nFN:Jane Doe\r\nEMAIL:jane@icloud.com\r\nTEL:+1 555-0101\r\nCATEGORIES:VIP Friends\r\nADR:;;42 Pine St;Seattle;WA;98101;USA\r\nURL:https://jane.example\r\nNOTE:Sister\r\nEND:VCARD\r\n".into(),
            },
        ];
        assert_eq!(
            upsert_carddav_resources(conn, 10, &resources, None).unwrap(),
            1
        );
        let list = list_contacts(conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].display_name, "Jane Doe");
        assert_eq!(list[0].account_label, "iCloud");
        assert_eq!(list[0].phones, vec!["+1 555-0101"]);
        assert_eq!(list[0].groups, vec!["VIP Friends", "Family"]);
        assert_eq!(
            list[0].addresses,
            vec!["42 Pine St\nSeattle, WA 98101\nUSA"]
        );
        assert_eq!(list[0].urls, vec!["https://jane.example"]);
        assert_eq!(list[0].notes.as_deref(), Some("Sister"));
    }

    #[test]
    fn extract_vcard_photo_bytes_handles_v3_and_v4_data_uri() {
        use base64::Engine as _;
        let png = [0x89u8, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
        let b64 = base64::engine::general_purpose::STANDARD.encode(png);

        let v3 = format!("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:A\r\nPHOTO;ENCODING=b;TYPE=PNG:{b64}\r\nEND:VCARD\r\n");
        let c3 = lm_carddav::vcard::parse_vcard(&v3).unwrap();
        assert_eq!(
            extract_vcard_photo_bytes(&c3).as_deref(),
            Some(png.as_slice())
        );

        let v4 = format!("BEGIN:VCARD\r\nVERSION:4.0\r\nFN:B\r\nPHOTO:data:image/png;base64,{b64}\r\nEND:VCARD\r\n");
        let c4 = lm_carddav::vcard::parse_vcard(&v4).unwrap();
        assert_eq!(
            extract_vcard_photo_bytes(&c4).as_deref(),
            Some(png.as_slice())
        );

        let url_only = "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:C\r\nPHOTO:https://example.com/a.png\r\nEND:VCARD\r\n";
        let cu = lm_carddav::vcard::parse_vcard(url_only).unwrap();
        assert!(extract_vcard_photo_bytes(&cu).is_none());
    }
}
