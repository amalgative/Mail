//! Connection Doctor & Sync Activity diagnostics.
//!
//! Aggregates live status across configured mail accounts (IMAP/SMTP/Graph),
//! offline `operations` queue counts, CalDAV/CardDAV sources, Amalgative
//! Server/Cloud integration, and keyring / local encrypted vault capability.

use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct ConnectionDoctorItemDto {
    pub kind: String,
    pub label: String,
    pub detail: String,
    /// `"ok"` | `"warn"` | `"error"` | `"idle"`
    pub status: String,
    pub last_sync_at: Option<i64>,
    pub pending_ops: i64,
    pub account_id: Option<i64>,
    pub needs_reconsent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct ConnectionDoctorReportDto {
    pub checked_at: i64,
    pub total_pending_ops: i64,
    pub total_failed_ops: i64,
    pub items: Vec<ConnectionDoctorItemDto>,
}

pub fn collect_connection_doctor(
    conn: &Connection,
    now: i64,
) -> Result<ConnectionDoctorReportDto, String> {
    let mut items = Vec::new();
    let mut total_pending = 0i64;
    let mut total_failed = 0i64;

    // 1. Mail accounts + offline operations queue counts
    let graph_on = crate::oauth_ipc::microsoft_graph_enabled(conn);
    let acct_rows: Vec<(i64, String, String, i64, String, i64)> = conn
        .prepare(
            "SELECT id, display_name, email, enabled, state, updated_at
             FROM accounts ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?
        .query_map([], |r| {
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

    let sync_errors = crate::sync_engine::last_sync_errors();

    for (aid, display_name, email, enabled, state_json, updated_at) in acct_rows {
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM operations WHERE account_id = ?1 AND state IN ('Pending', 'InFlight')",
                [aid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let failed: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM operations WHERE account_id = ?1 AND state = 'Failed'",
                [aid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        total_pending += pending;
        total_failed += failed;

        let parsed: serde_json::Value = serde_json::from_str(&state_json).unwrap_or_default();
        let last_err = parsed
            .get("last_error")
            .or_else(|| parsed.get("lastError"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty());
        let live_sync_err = sync_errors.get(&aid);

        let is_graph = graph_on
            && lm_sync::setup::load_one(conn, aid).ok().is_some_and(|a| {
                lm_oauth::providers::for_imap_host(&a.host)
                    == Some(lm_oauth::providers::Kind::Microsoft)
            });

        let (status, detail) = if enabled == 0 {
            ("idle", format!("{email} · Paused"))
        } else if failed > 0 {
            (
                "error",
                format!("{email} · {failed} failed operation(s) queued"),
            )
        } else if let Some(err) = last_err {
            ("error", format!("{email} · {err}"))
        } else if let Some((_, err)) = live_sync_err {
            ("warn", format!("{email} · Sync error: {err}"))
        } else if pending > 0 {
            ("warn", format!("{email} · {pending} pending operation(s)"))
        } else if is_graph {
            ("ok", format!("{email} · Healthy (Microsoft Graph enabled)"))
        } else {
            ("ok", format!("{email} · Healthy"))
        };

        let needs_reconsent = parsed
            .get("auth_expired_at")
            .or_else(|| parsed.get("authExpiredAt"))
            .is_some_and(|v| !v.is_null());

        items.push(ConnectionDoctorItemDto {
            kind: "account".into(),
            label: display_name,
            detail,
            status: status.into(),
            last_sync_at: Some(live_sync_err.map(|(ts, _)| *ts).unwrap_or(updated_at)),
            pending_ops: pending + failed,
            account_id: Some(aid),
            needs_reconsent,
        });
    }

    // 2. CalDAV / CardDAV sources
    struct DavDoctorRow {
        kind: String,
        name: String,
        url: String,
        enabled: i64,
        last_sync_at: Option<i64>,
        last_error: Option<String>,
    }
    let dav_rows: Vec<DavDoctorRow> = conn
        .prepare(
            "SELECT kind, name, url, enabled, last_sync_at, last_error
             FROM dav_sources ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?
        .query_map([], |r| {
            Ok(DavDoctorRow {
                kind: r.get(0)?,
                name: r.get(1)?,
                url: r.get(2)?,
                enabled: r.get(3)?,
                last_sync_at: r.get(4)?,
                last_error: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();

    for DavDoctorRow {
        kind,
        name,
        url,
        enabled,
        last_sync_at,
        last_error,
    } in dav_rows
    {
        let (status, detail) = if enabled == 0 {
            ("idle", format!("{url} · Paused"))
        } else if let Some(err) = last_error.filter(|s| !s.trim().is_empty()) {
            ("error", format!("{url} · {err}"))
        } else if last_sync_at.is_some() {
            ("ok", format!("{url} · Synced"))
        } else {
            ("warn", format!("{url} · Not synced yet"))
        };
        items.push(ConnectionDoctorItemDto {
            kind,
            label: name,
            detail,
            status: status.into(),
            last_sync_at,
            pending_ops: 0,
            account_id: None,
            needs_reconsent: false,
        });
    }

    // 3. Amalgative Server / Cloud integration
    let am_cfg = crate::amalgative::get_config(conn);
    if !am_cfg.server_url.is_empty() || !am_cfg.cloud_url.is_empty() {
        let (status, detail) = if am_cfg.connected {
            (
                "ok",
                format!(
                    "Connected as {} ({})",
                    if am_cfg.identity.is_empty() {
                        "session"
                    } else {
                        &am_cfg.identity
                    },
                    if !am_cfg.server_url.is_empty() {
                        &am_cfg.server_url
                    } else {
                        &am_cfg.cloud_url
                    }
                ),
            )
        } else if am_cfg.has_token {
            ("warn", "Token saved — test connection in Settings".into())
        } else {
            ("idle", "Server configured — sign in required".into())
        };
        items.push(ConnectionDoctorItemDto {
            kind: "amalgative".into(),
            label: "Amalgative Workspace".into(),
            detail,
            status: status.into(),
            last_sync_at: am_cfg.last_sync_at,
            pending_ops: 0,
            account_id: None,
            needs_reconsent: false,
        });
    }

    // 4. Keyring / Local encrypted vault
    let vs = lm_secrets::vault::vault_status();
    let (v_status, v_detail) = if vs.native_keyring_available {
        ("ok", "OS Secret Service / Keychain available".into())
    } else if vs.vault_unlocked {
        ("ok", "Local encrypted vault unlocked".into())
    } else if vs.vault_exists {
        ("warn", "Local encrypted vault locked".into())
    } else {
        (
            "warn",
            "No OS keyring — create a local vault in Settings → Accounts".into(),
        )
    };
    items.push(ConnectionDoctorItemDto {
        kind: "secrets".into(),
        label: "Credential Storage".into(),
        detail: v_detail,
        status: v_status.into(),
        last_sync_at: None,
        pending_ops: 0,
        account_id: None,
        needs_reconsent: false,
    });

    Ok(ConnectionDoctorReportDto {
        checked_at: now,
        total_pending_ops: total_pending,
        total_failed_ops: total_failed,
        items,
    })
}

pub fn retry_failed_operations(conn: &Connection, now: i64) -> Result<usize, String> {
    conn.execute(
        "UPDATE operations
         SET state = 'Pending', attempts = 0, not_before = ?1, last_error = NULL
         WHERE state = 'Failed'",
        params![now],
    )
    .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AccountStorageDto {
    pub account_id: i64,
    pub display_name: String,
    pub email: String,
    pub message_count: i64,
    pub attachment_bytes: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct StorageBreakdownDto {
    pub db_bytes: u64,
    pub wal_bytes: u64,
    pub blob_bytes: u64,
    pub blob_files: u64,
    pub total_bytes: u64,
    pub message_count: i64,
    pub attachment_count: i64,
    pub event_count: i64,
    pub contact_count: i64,
    pub accounts: Vec<AccountStorageDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct StorageMaintenanceResultDto {
    pub action: String,
    pub bytes_freed: u64,
    pub blobs_removed: u64,
    pub detail: String,
}

fn dir_usage(root: &std::path::Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                files += 1;
                if let Ok(meta) = entry.metadata() {
                    bytes = bytes.saturating_add(meta.len());
                }
            }
        }
    }
    (bytes, files)
}

fn db_and_wal_bytes(db_path: &std::path::Path) -> (u64, u64) {
    let db = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let mut wal_os = db_path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal = std::fs::metadata(std::path::PathBuf::from(wal_os))
        .map(|m| m.len())
        .unwrap_or(0);
    (db, wal)
}

pub fn collect_storage_breakdown(
    conn: &Connection,
    db_path: &std::path::Path,
    blobs_root: &std::path::Path,
) -> Result<StorageBreakdownDto, String> {
    let (db_bytes, wal_bytes) = db_and_wal_bytes(db_path);
    let (blob_bytes, blob_files) = dir_usage(blobs_root);
    let message_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
        .unwrap_or(0);
    let attachment_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM message_parts WHERE disposition = 'attachment' OR filename IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let event_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))
        .unwrap_or(0);
    let contact_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM contacts", [], |r| r.get(0))
        .unwrap_or(0);

    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.display_name, a.email,
                    (SELECT COUNT(*) FROM messages m WHERE m.account_id = a.id) AS msg_cnt,
                    COALESCE((
                        SELECT SUM(mp.size_bytes)
                        FROM message_parts mp
                        JOIN messages m ON m.id = mp.message_id
                        WHERE m.account_id = a.id AND mp.blob_hash IS NOT NULL
                    ), 0) AS att_bytes
             FROM accounts a
             ORDER BY a.id ASC",
        )
        .map_err(|e| e.to_string())?;
    let accounts: Vec<AccountStorageDto> = stmt
        .query_map([], |r| {
            Ok(AccountStorageDto {
                account_id: r.get(0)?,
                display_name: r.get(1)?,
                email: r.get(2)?,
                message_count: r.get(3)?,
                attachment_bytes: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();

    Ok(StorageBreakdownDto {
        db_bytes,
        wal_bytes,
        blob_bytes,
        blob_files,
        total_bytes: db_bytes
            .saturating_add(wal_bytes)
            .saturating_add(blob_bytes),
        message_count,
        attachment_count,
        event_count,
        contact_count,
        accounts,
    })
}

pub fn compact_storage_db(
    conn: &Connection,
    db_path: &std::path::Path,
) -> Result<StorageMaintenanceResultDto, String> {
    let (db_before, wal_before) = db_and_wal_bytes(db_path);
    let before = db_before.saturating_add(wal_before);
    let _ = conn.execute(
        "INSERT INTO messages_fts(messages_fts) VALUES('optimize')",
        [],
    );
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
    let (db_after, wal_after) = db_and_wal_bytes(db_path);
    let after = db_after.saturating_add(wal_after);
    let freed = before.saturating_sub(after);
    Ok(StorageMaintenanceResultDto {
        action: "compact".into(),
        bytes_freed: freed,
        blobs_removed: 0,
        detail: if freed > 0 {
            format!(
                "Compacted SQLite database & FTS index (reclaimed {} KB).",
                freed / 1024
            )
        } else {
            "Database & FTS5 index optimized (already compact).".into()
        },
    })
}

pub fn sweep_orphan_blobs(
    conn: &Connection,
    blobs: &lm_blob::Blobs,
) -> Result<StorageMaintenanceResultDto, String> {
    let report = blobs
        .sweep(conn, std::time::SystemTime::now())
        .map_err(|e| e.to_string())?;
    let detail = if report.removed > 0 {
        format!(
            "Removed {} orphan blob(s), reclaiming {} KB ({} examined).",
            report.removed,
            report.bytes_freed / 1024,
            report.examined
        )
    } else if report.too_young > 0 {
        format!(
            "Checked {} blob(s): 0 expired orphans ({} recent orphan(s) held in safety window).",
            report.examined, report.too_young
        )
    } else {
        format!(
            "Checked {} blob(s): no orphan blobs found.",
            report.examined
        )
    };
    Ok(StorageMaintenanceResultDto {
        action: "sweep".into(),
        bytes_freed: report.bytes_freed,
        blobs_removed: report.removed as u64,
        detail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_doctor_report_and_retries_failed_ops() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = lm_store::Store::open(dir.path().join("s.db")).expect("store");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, created_at, updated_at)
             VALUES ('u-doc-1', 'Work', 'work@example.com', 'imap', '{}', 'h1', '{}', '{}', 100, 100)",
            [],
        )
        .expect("acct");
        let acct = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO operations (account_id, seq, kind, target, payload, idempotency_key, attempts, state, created_at, last_error)
             VALUES (?1, 1, 'set_flags', '1', X'', 'k1', 3, 'Failed', 100, 'timeout')",
            [acct],
        )
        .expect("op");

        let before = collect_connection_doctor(conn, 200).expect("doctor before");
        assert_eq!(before.total_failed_ops, 1);
        assert!(before
            .items
            .iter()
            .any(|i| i.kind == "account" && i.status == "error"));

        let reset = retry_failed_operations(conn, 250).expect("retry");
        assert_eq!(reset, 1);

        let after = collect_connection_doctor(conn, 260).expect("doctor after");
        assert_eq!(after.total_failed_ops, 0);
        assert_eq!(after.total_pending_ops, 1);
    }

    #[test]
    fn collects_storage_breakdown_compacts_db_and_sweeps_blobs() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("s.db");
        let blobs_dir = dir.path().join("blobs");
        let store = lm_store::Store::open(&db_path).expect("store");
        let blobs = lm_blob::Blobs::open(&blobs_dir).expect("blobs");
        let _ = blobs.put(b"orphan-data-sample").expect("put");
        let conn = store.conn();

        let breakdown = collect_storage_breakdown(conn, &db_path, blobs.root()).expect("breakdown");
        assert!(breakdown.db_bytes > 0);
        assert_eq!(breakdown.blob_files, 1);
        assert!(breakdown.blob_bytes >= 18);

        let compact = compact_storage_db(conn, &db_path).expect("compact");
        assert_eq!(compact.action, "compact");

        let swept = sweep_orphan_blobs(conn, &blobs).expect("sweep");
        assert_eq!(swept.action, "sweep");
        assert!(swept.detail.contains("Checked 1 blob(s)"));
    }
}
