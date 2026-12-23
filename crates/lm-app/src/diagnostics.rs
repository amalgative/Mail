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
        } else if pending > 0 {
            ("warn", format!("{email} · {pending} pending operation(s)"))
        } else if is_graph {
            ("ok", format!("{email} · Healthy (Microsoft Graph enabled)"))
        } else {
            ("ok", format!("{email} · Healthy"))
        };

        items.push(ConnectionDoctorItemDto {
            kind: "account".into(),
            label: display_name,
            detail,
            status: status.into(),
            last_sync_at: Some(updated_at),
            pending_ops: pending + failed,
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
}
