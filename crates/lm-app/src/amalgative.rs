//! Full Amalgative Server (OSS) + Amalgative Cloud (paid tier) integration:
//! - Foundation (F): Server/Cloud URL config, Email OTP sign-in, OS keyring `ams_` session token.
//! - Phase 1 (P1): Trusted server origin list for verified `X-Amalgative-*` banners, chunked large
//!   attachment offload (`/uploads` -> `PATCH` -> `/commit`), and save attachment to Plan Room /
//!   Draft Space / Signing Request.
//! - Phase 2 (P2): One-click CalDAV/CardDAV auto-wiring (`__bearer__` auth) & remote MCP bridge
//!   (`POST /mcp` via `lm_mcp::client::call_http_jsonrpc`) with approval gating + `audit_log`.
//! - Phase 3 (P3): Project Hub `mail_thread` filing (link vs `.eml` snapshot), zero-knowledge E2EE
//!   multi-device config sync (`/cloud/mail-sync`), and live `@mention` SSE feed.

use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::{record::SecretRecord, store::BlockingSecretStore, Secret};
use ring::digest::{Context as Sha256Ctx, SHA256};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

pub const KV_AMALGATIVE_CONFIG: &str = "amalgative.config";
pub const SECRET_SESSION_TOKEN: &str = "amalgative:session";
pub const SECRET_SYNC_PASSPHRASE: &str = "amalgative:sync_passphrase";

const CHUNK_BYTES: usize = 4 * 1024 * 1024;
const MAX_SNAPSHOT_EML_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredConfig {
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub cloud_url: String,
    #[serde(default)]
    pub identity: String,
    #[serde(default)]
    pub org_id: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub caldav_enabled: bool,
    #[serde(default)]
    pub carddav_enabled: bool,
    #[serde(default)]
    pub mcp_enabled: bool,
    #[serde(default)]
    pub mentions_sse_enabled: bool,
    #[serde(default)]
    pub e2ee_sync_enabled: bool,
    #[serde(default)]
    pub auto_e2ee_sync: bool,
    #[serde(default)]
    pub last_sync_at: Option<i64>,
    #[serde(default)]
    pub last_sync_rev: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeConfigDto {
    pub server_url: String,
    pub cloud_url: String,
    pub identity: String,
    pub org_id: String,
    pub display_name: String,
    pub has_token: bool,
    pub has_sync_passphrase: bool,
    pub caldav_enabled: bool,
    pub carddav_enabled: bool,
    pub mcp_enabled: bool,
    pub mentions_sse_enabled: bool,
    pub e2ee_sync_enabled: bool,
    pub auto_e2ee_sync: bool,
    pub last_sync_at: Option<i64>,
    pub last_sync_rev: i64,
    pub connected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeConfigInput {
    pub server_url: String,
    pub cloud_url: String,
    /// When `Some(non_empty)`, writes to OS keyring. When `Some("")`, clears. When `None`, keeps.
    pub session_token: Option<String>,
    pub caldav_enabled: bool,
    pub carddav_enabled: bool,
    pub mcp_enabled: bool,
    pub mentions_sse_enabled: bool,
    pub e2ee_sync_enabled: bool,
    #[serde(default)]
    pub auto_e2ee_sync: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeConnectionTestDto {
    pub ok: bool,
    pub server_ok: bool,
    pub cloud_ok: bool,
    pub identity: String,
    pub org_id: String,
    pub plan_tier: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeSpaceDto {
    pub id: String,
    pub name: String,
    pub role: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeDestinationsDto {
    pub identity: String,
    pub planrooms: Vec<AmalgativeSpaceDto>,
    pub draft_spaces: Vec<AmalgativeSpaceDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeOffloadResultDto {
    pub share_id: String,
    pub filename: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub download_url: String,
    pub open_url: String,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeSaveResultDto {
    pub ok: bool,
    pub label: String,
    pub open_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeMcpToolDto {
    pub name: String,
    pub description: String,
    pub requires_approval: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeMcpCallResultDto {
    pub requires_approval: bool,
    pub summary: String,
    pub output_json: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeProjectDto {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeFiledThreadDto {
    pub id: i64,
    pub message_id: Option<i64>,
    pub thread_id: Option<i64>,
    pub project_id: String,
    pub project_name: String,
    pub resource_id: String,
    pub mode: String,
    pub filed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeMentionDto {
    pub id: String,
    pub project_id: Option<String>,
    pub resource_kind: Option<String>,
    pub resource_id: Option<String>,
    pub actor: String,
    pub excerpt: String,
    pub open_uri: Option<String>,
    pub web_open_url: Option<String>,
    pub created_at: i64,
    pub read_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeConfigSyncResultDto {
    pub ok: bool,
    pub conflict: bool,
    pub remote_revision: Option<i64>,
    pub revision: i64,
    pub updated_at: i64,
    pub ui_prefs_json: Option<String>,
    pub rules_merged: usize,
    pub smart_mailboxes_merged: usize,
    pub detail: String,
}

/// Manages the cancellable background `@mention` SSE subscription worker.
#[derive(Default)]
pub struct MentionsStreamHandle(Mutex<Option<CancellationToken>>);

impl MentionsStreamHandle {
    pub fn replace(&self, next: Option<CancellationToken>) {
        if let Ok(mut g) = self.0.lock() {
            if let Some(prev) = g.replace(next.unwrap_or_default()) {
                prev.cancel();
            }
            if g.as_ref().is_some_and(CancellationToken::is_cancelled) {
                *g = None;
            }
        }
    }

    pub fn stop(&self) {
        if let Ok(mut g) = self.0.lock() {
            if let Some(prev) = g.take() {
                prev.cancel();
            }
        }
    }
}

fn load_stored(conn: &Connection) -> StoredConfig {
    conn.query_row(
        "SELECT value FROM app_kv WHERE key = ?1",
        [KV_AMALGATIVE_CONFIG],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .and_then(|s| serde_json::from_str::<StoredConfig>(&s).ok())
    .unwrap_or_default()
}

fn save_stored(conn: &Connection, cfg: &StoredConfig, now: i64) -> Result<(), String> {
    let json = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO app_kv (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![KV_AMALGATIVE_CONFIG, json, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn validate_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("invalid URL: {e}"))?;
    let scheme = parsed.scheme();
    let host = parsed.host_str().unwrap_or("");
    if scheme == "https" {
        return Ok(trimmed.to_string());
    }
    if scheme == "http" && matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]") {
        return Ok(trimmed.to_string());
    }
    Err("Amalgative Server/Cloud URL must use https:// (or http://localhost for local dev).".into())
}

fn read_secret(handle: &str) -> Option<String> {
    let store = BlockingSecretStore::open().ok()?;
    match store.get(handle).ok().flatten()? {
        SecretRecord::Password { password } => {
            let s = String::from_utf8_lossy(password.expose())
                .trim()
                .to_string();
            (!s.is_empty()).then_some(s)
        }
        _ => None,
    }
}

fn write_secret(handle: &str, value: &str) -> Result<(), String> {
    let store =
        BlockingSecretStore::open().map_err(|e| format!("could not open OS keyring: {e}"))?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        let _ = store.delete(handle);
        Ok(())
    } else {
        store
            .put(
                handle,
                &SecretRecord::Password {
                    password: Secret::new(trimmed.as_bytes().to_vec()),
                },
            )
            .map_err(|e| format!("could not store secret in keyring: {e}"))
    }
}

fn host_from_url(raw_url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(raw_url).map_err(|e| format!("invalid URL: {e}"))?;
    parsed
        .host_str()
        .map(str::to_string)
        .ok_or_else(|| "URL has no host".into())
}

fn http_for_url(raw_url: &str, timeout_secs: u64) -> Result<HttpClient, String> {
    let host = host_from_url(raw_url)?;
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(&host, HostKind::Service)
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(timeout_secs)).map_err(|e| e.to_string())
}

pub(crate) fn http_for_server_url(raw_url: &str, timeout_secs: u64) -> Result<HttpClient, String> {
    http_for_url(raw_url, timeout_secs)
}

/// Return `(server_url, session_token)` for the configured **self-hosted**
/// Amalgative Server (never `cloud_url`).
pub(crate) fn server_connection(conn: &Connection) -> Result<(String, String), String> {
    let cfg = load_stored(conn);
    let server_url = cfg.server_url.trim().trim_end_matches('/').to_string();
    if server_url.is_empty() {
        return Err(
            "No self-hosted Amalgative Server URL configured. Connect one in Settings → Amalgative."
                .into(),
        );
    }
    let validated = validate_server_url(&server_url)?;
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or_else(|| {
        "No Amalgative session token saved. Sign in in Settings → Amalgative first.".to_string()
    })?;
    Ok((validated, token))
}

fn base_cloud_url(cfg: &StoredConfig) -> String {
    if !cfg.cloud_url.trim().is_empty() {
        cfg.cloud_url.trim().trim_end_matches('/').to_string()
    } else {
        cfg.server_url.trim().trim_end_matches('/').to_string()
    }
}

/// Trusted origin URLs used by `body.rs` to verify `X-Amalgative-*` headers.
pub fn trusted_server_urls(conn: &Connection) -> Vec<String> {
    let cfg = load_stored(conn);
    let mut out = Vec::new();
    if !cfg.server_url.trim().is_empty() {
        out.push(cfg.server_url.trim().trim_end_matches('/').to_string());
    }
    if !cfg.cloud_url.trim().is_empty() {
        out.push(cfg.cloud_url.trim().trim_end_matches('/').to_string());
    }
    out
}

pub fn get_config(conn: &Connection) -> AmalgativeConfigDto {
    let cfg = load_stored(conn);
    let has_token = read_secret(SECRET_SESSION_TOKEN).is_some();
    let has_sync_passphrase = read_secret(SECRET_SYNC_PASSPHRASE).is_some();
    let connected = (!cfg.server_url.is_empty() || !cfg.cloud_url.is_empty()) && has_token;
    AmalgativeConfigDto {
        server_url: cfg.server_url,
        cloud_url: cfg.cloud_url,
        identity: cfg.identity,
        org_id: cfg.org_id,
        display_name: cfg.display_name,
        has_token,
        has_sync_passphrase,
        caldav_enabled: cfg.caldav_enabled,
        carddav_enabled: cfg.carddav_enabled,
        mcp_enabled: cfg.mcp_enabled,
        mentions_sse_enabled: cfg.mentions_sse_enabled,
        e2ee_sync_enabled: cfg.e2ee_sync_enabled,
        auto_e2ee_sync: cfg.auto_e2ee_sync,
        last_sync_at: cfg.last_sync_at,
        last_sync_rev: cfg.last_sync_rev,
        connected,
    }
}

fn sync_dav_and_mcp_wiring(conn: &Connection, cfg: &StoredConfig, now: i64) {
    let server = cfg.server_url.trim().trim_end_matches('/');
    // CalDAV team calendar
    let cal_url = if server.is_empty() {
        String::new()
    } else {
        format!("{server}/caldav/team/")
    };
    if cfg.caldav_enabled && !cal_url.is_empty() {
        let _ = conn.execute(
            "INSERT INTO dav_sources (kind, name, url, username, secret_handle, interval_secs, enabled, created_at)
             VALUES ('caldav', 'Amalgative Team Calendar', ?1, '__bearer__', ?2, 900, 1, ?3)
             ON CONFLICT(url) DO UPDATE SET enabled = 1, username = '__bearer__', secret_handle = excluded.secret_handle",
            params![cal_url, SECRET_SESSION_TOKEN, now],
        );
    } else {
        let _ = conn.execute(
            "DELETE FROM dav_sources WHERE name = 'Amalgative Team Calendar' AND secret_handle = ?1",
            [SECRET_SESSION_TOKEN],
        );
    }

    // CardDAV firm directory
    let card_url = if server.is_empty() {
        String::new()
    } else {
        format!("{server}/carddav/directory/")
    };
    if cfg.carddav_enabled && !card_url.is_empty() {
        let _ = conn.execute(
            "INSERT INTO dav_sources (kind, name, url, username, secret_handle, interval_secs, enabled, created_at)
             VALUES ('carddav', 'Amalgative Directory', ?1, '__bearer__', ?2, 900, 1, ?3)
             ON CONFLICT(url) DO UPDATE SET enabled = 1, username = '__bearer__', secret_handle = excluded.secret_handle",
            params![card_url, SECRET_SESSION_TOKEN, now],
        );
    } else {
        let _ = conn.execute(
            "DELETE FROM dav_sources WHERE name = 'Amalgative Directory' AND secret_handle = ?1",
            [SECRET_SESSION_TOKEN],
        );
    }

    // Remote MCP bridge
    let mcp_url = if server.is_empty() {
        String::new()
    } else {
        format!("{server}/mcp")
    };
    if cfg.mcp_enabled && !mcp_url.is_empty() {
        let config_json = json!({
            "url": mcp_url,
            "authSecretHandle": SECRET_SESSION_TOKEN,
        })
        .to_string();
        let existing: Option<i64> = conn
            .query_row(
                "SELECT id FROM mcp_servers WHERE name = 'Amalgative Server'",
                [],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if let Some(id) = existing {
            let _ = conn.execute(
                "UPDATE mcp_servers SET transport = 'http', config = ?2, enabled = 1 WHERE id = ?1",
                params![id, config_json],
            );
        } else {
            let _ = conn.execute(
                "INSERT INTO mcp_servers (name, transport, config, enabled, state)
                 VALUES ('Amalgative Server', 'http', ?1, 1, 'connected')",
                [config_json],
            );
        }
    } else {
        let _ = conn.execute(
            "DELETE FROM mcp_servers WHERE name = 'Amalgative Server'",
            [],
        );
    }
}

pub fn save_config(
    conn: &Connection,
    input: &AmalgativeConfigInput,
    now: i64,
) -> Result<AmalgativeConfigDto, String> {
    let mut cfg = load_stored(conn);
    cfg.server_url = validate_server_url(&input.server_url)?;
    cfg.cloud_url = validate_server_url(&input.cloud_url)?;
    cfg.caldav_enabled = input.caldav_enabled;
    cfg.carddav_enabled = input.carddav_enabled;
    cfg.mcp_enabled = input.mcp_enabled;
    cfg.mentions_sse_enabled = input.mentions_sse_enabled;
    cfg.e2ee_sync_enabled = input.e2ee_sync_enabled;
    cfg.auto_e2ee_sync = input.auto_e2ee_sync;
    if let Some(tok) = input.session_token.as_deref() {
        write_secret(SECRET_SESSION_TOKEN, tok)?;
    }
    save_stored(conn, &cfg, now)?;
    sync_dav_and_mcp_wiring(conn, &cfg, now);
    Ok(get_config(conn))
}

pub fn disconnect(conn: &Connection, now: i64) -> Result<AmalgativeConfigDto, String> {
    let _ = write_secret(SECRET_SESSION_TOKEN, "");
    let mut cfg = load_stored(conn);
    cfg.caldav_enabled = false;
    cfg.carddav_enabled = false;
    cfg.mcp_enabled = false;
    cfg.mentions_sse_enabled = false;
    cfg.identity.clear();
    cfg.org_id.clear();
    save_stored(conn, &cfg, now)?;
    sync_dav_and_mcp_wiring(conn, &cfg, now);
    Ok(get_config(conn))
}

pub fn auth_start_email(server_url: &str, email: &str) -> Result<String, String> {
    let base = validate_server_url(server_url)?;
    if base.is_empty() {
        return Err("Enter your Amalgative Server URL first.".into());
    }
    let http = http_for_url(&base, 20)?;
    let body = json!({ "email": email.trim() }).to_string();
    let resp = http
        .post_json(&format!("{base}/auth/email/start"), &[], &body)
        .map_err(|e| format!("sign-in start failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Server returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    Ok("Verification code sent — check your inbox.".into())
}

pub fn auth_verify_email(
    conn: &Connection,
    server_url: &str,
    email: &str,
    code: &str,
    now: i64,
) -> Result<AmalgativeConfigDto, String> {
    let base = validate_server_url(server_url)?;
    if base.is_empty() {
        return Err("Enter your Amalgative Server URL first.".into());
    }
    let http = http_for_url(&base, 20)?;
    let body = json!({ "email": email.trim(), "code": code.trim() }).to_string();
    let resp = http
        .post_json(&format!("{base}/auth/email/verify"), &[], &body)
        .map_err(|e| format!("verification failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Verification rejected (HTTP {}): {}",
            resp.status, resp.body
        ));
    }
    let parsed: Value =
        serde_json::from_str(&resp.body).map_err(|e| format!("invalid auth JSON: {e}"))?;
    let token = parsed
        .get("token")
        .or_else(|| parsed.get("sessionToken"))
        .and_then(Value::as_str)
        .ok_or("Server did not return a session token")?;
    let identity = parsed
        .get("session")
        .and_then(|s| s.get("identity"))
        .or_else(|| parsed.get("identity"))
        .and_then(Value::as_str)
        .unwrap_or(email.trim());

    write_secret(SECRET_SESSION_TOKEN, token)?;
    let mut cfg = load_stored(conn);
    cfg.server_url = base;
    cfg.identity = identity.to_string();
    save_stored(conn, &cfg, now)?;
    sync_dav_and_mcp_wiring(conn, &cfg, now);
    Ok(get_config(conn))
}

pub fn test_connection(conn: &Connection, now: i64) -> Result<AmalgativeConnectionTestDto, String> {
    let mut cfg = load_stored(conn);
    let token = read_secret(SECRET_SESSION_TOKEN)
        .ok_or("No Amalgative session token saved. Sign in or paste an ams_ token first.")?;
    let auth = format!("Bearer {token}");
    let mut server_ok = false;
    let mut cloud_ok = false;
    let mut identity = cfg.identity.clone();
    let mut org_id = cfg.org_id.clone();
    let mut plan_tier = String::new();
    let mut notes = Vec::new();

    if !cfg.server_url.trim().is_empty() {
        let base = cfg.server_url.trim().trim_end_matches('/');
        let http = http_for_url(base, 15)?;
        match http.get_json(&format!("{base}/auth/session"), &[("Authorization", &auth)]) {
            Ok(resp) if resp.status < 300 => {
                server_ok = true;
                if let Ok(v) = serde_json::from_str::<Value>(&resp.body) {
                    if let Some(id) = v
                        .get("session")
                        .and_then(|s| s.get("identity"))
                        .or_else(|| v.get("identity"))
                        .and_then(Value::as_str)
                    {
                        identity = id.to_string();
                    }
                }
                notes.push("Server session valid".into());
            }
            Ok(resp) => notes.push(format!("Server HTTP {}", resp.status)),
            Err(e) => notes.push(format!("Server error: {e}")),
        }
    }

    let cbase = base_cloud_url(&cfg);
    if !cbase.is_empty() {
        let http = http_for_url(&cbase, 15)?;
        if let Ok(resp) = http.get_json(&format!("{cbase}/cloud/me"), &[("Authorization", &auth)]) {
            if resp.status < 300 {
                cloud_ok = true;
                if let Ok(v) = serde_json::from_str::<Value>(&resp.body) {
                    if let Some(id) = v
                        .get("user")
                        .and_then(|u| u.get("identity"))
                        .and_then(Value::as_str)
                    {
                        identity = id.to_string();
                    }
                    if let Some(oid) = v
                        .get("org")
                        .and_then(|o| o.get("orgId"))
                        .and_then(Value::as_str)
                    {
                        org_id = oid.to_string();
                    }
                    if let Some(pt) = v
                        .get("org")
                        .and_then(|o| o.get("planTier"))
                        .and_then(Value::as_str)
                    {
                        plan_tier = pt.to_string();
                    }
                }
                notes.push("Cloud Project Hub reachable".into());
            }
        }
    }

    if server_ok || cloud_ok {
        cfg.identity = identity.clone();
        cfg.org_id = org_id.clone();
        save_stored(conn, &cfg, now)?;
    }

    Ok(AmalgativeConnectionTestDto {
        ok: server_ok || cloud_ok,
        server_ok,
        cloud_ok,
        identity,
        org_id,
        plan_tier,
        detail: if notes.is_empty() {
            "No server or cloud URL configured.".into()
        } else {
            notes.join(" · ")
        },
    })
}

pub fn list_destinations(conn: &Connection) -> Result<AmalgativeDestinationsDto, String> {
    let cfg = load_stored(conn);
    let base = cfg.server_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Connect an Amalgative Server in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let auth = format!("Bearer {token}");
    let http = http_for_url(base, 20)?;
    let resp = http
        .get_json(&format!("{base}/me/spaces"), &[("Authorization", &auth)])
        .map_err(|e| format!("failed to list spaces: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Server returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body).map_err(|e| e.to_string())?;
    let parse_list = |key: &str| -> Vec<AmalgativeSpaceDto> {
        parsed
            .get(key)
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        Some(AmalgativeSpaceDto {
                            id: item.get("id")?.as_str()?.to_string(),
                            name: item.get("name")?.as_str()?.to_string(),
                            role: item
                                .get("role")
                                .and_then(Value::as_str)
                                .unwrap_or("member")
                                .to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    Ok(AmalgativeDestinationsDto {
        identity: parsed
            .get("identity")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        planrooms: parse_list("planrooms"),
        draft_spaces: parse_list("draftSpaces"),
    })
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut ctx = Sha256Ctx::new(&SHA256);
    ctx.update(bytes);
    hex_lower(ctx.finish().as_ref())
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn chunked_upload(
    base: &str,
    token: &str,
    target: &str,
    target_id: &str,
    filename: &str,
    content_type: &str,
    bytes: &[u8],
) -> Result<Value, String> {
    let http = http_for_url(base, 120)?;
    let auth = format!("Bearer {token}");
    let sha = sha256_hex(bytes);
    let init_body = json!({
        "target": target,
        "targetId": target_id,
        "name": filename,
        "contentType": content_type,
        "totalBytes": bytes.len(),
        "sha256": sha,
    })
    .to_string();
    let init = http
        .post_json(
            &format!("{base}/uploads"),
            &[("Authorization", &auth)],
            &init_body,
        )
        .map_err(|e| format!("upload init failed: {e}"))?;
    if init.status >= 400 {
        return Err(format!("upload init HTTP {}: {}", init.status, init.body));
    }
    let init_val: Value = serde_json::from_str(&init.body).map_err(|e| e.to_string())?;
    let upload_id = init_val
        .get("uploadId")
        .and_then(Value::as_str)
        .ok_or("missing uploadId from server")?;

    let mut offset = 0usize;
    while offset < bytes.len() {
        let end = (offset + CHUNK_BYTES).min(bytes.len());
        let off_str = offset.to_string();
        let patch = http
            .patch_bytes(
                &format!("{base}/uploads/{upload_id}"),
                &[("Authorization", &auth), ("X-Upload-Offset", &off_str)],
                "application/octet-stream",
                &bytes[offset..end],
            )
            .map_err(|e| format!("upload chunk failed: {e}"))?;
        if patch.status >= 400 {
            return Err(format!(
                "upload chunk HTTP {}: {}",
                patch.status, patch.body
            ));
        }
        offset = end;
    }

    let commit = http
        .post_json(
            &format!("{base}/uploads/{upload_id}/commit"),
            &[("Authorization", &auth)],
            "{}",
        )
        .map_err(|e| format!("upload commit failed: {e}"))?;
    if commit.status >= 400 {
        return Err(format!(
            "upload commit HTTP {}: {}",
            commit.status, commit.body
        ));
    }
    serde_json::from_str(&commit.body).map_err(|e| e.to_string())
}

pub fn offload_local_file(
    server_url: &str,
    file_path: Option<&str>,
    filename: Option<&str>,
    content_type: Option<&str>,
    content_base64: Option<&str>,
    target_kind: &str,
    target_id: &str,
) -> Result<AmalgativeOffloadResultDto, String> {
    let base = server_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Connect an Amalgative Server in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let (resolved_name, resolved_ct, bytes) =
        if let Some(fp) = file_path.filter(|s| !s.trim().is_empty()) {
            let path = std::path::Path::new(fp);
            let name = filename
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .or_else(|| {
                    path.file_name()
                        .and_then(|n| n.to_str())
                        .map(str::to_string)
                })
                .unwrap_or_else(|| "attachment".into());
            let mut f = std::fs::File::open(path).map_err(|e| format!("cannot read file: {e}"))?;
            let mut buf = Vec::new();
            f.read_to_end(&mut buf)
                .map_err(|e| format!("cannot read file bytes: {e}"))?;
            (
                name,
                content_type
                    .unwrap_or("application/octet-stream")
                    .to_string(),
                buf,
            )
        } else if let Some(b64) = content_base64.filter(|s| !s.is_empty()) {
            let buf = B64
                .decode(b64)
                .map_err(|e| format!("invalid base64 attachment payload: {e}"))?;
            let name = filename
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("attachment")
                .to_string();
            (
                name,
                content_type
                    .unwrap_or("application/octet-stream")
                    .to_string(),
                buf,
            )
        } else {
            return Err("Provide either a local file path or attachment bytes to offload.".into());
        };
    let sha = sha256_hex(&bytes);
    let target = match target_kind {
        "planroom" => "planroom",
        "draft-asset" | "draft_space" => "draft-asset",
        _ => "mail-share",
    };
    let res = chunked_upload(
        base,
        &token,
        target,
        target_id,
        &resolved_name,
        &resolved_ct,
        &bytes,
    )?;
    let share_id = res
        .get("shareId")
        .or_else(|| res.get("fileId"))
        .or_else(|| res.get("assetId"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let download_url = res
        .get("downloadUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let open_url = res
        .get("openUrl")
        .and_then(Value::as_str)
        .unwrap_or(&download_url)
        .to_string();
    Ok(AmalgativeOffloadResultDto {
        share_id,
        filename: resolved_name,
        size_bytes: bytes.len() as i64,
        sha256: sha,
        download_url,
        open_url,
        expires_at: res.get("expiresAt").and_then(Value::as_i64),
    })
}

pub struct SaveAttachmentRequest<'a> {
    pub message_id: i64,
    pub part_id: i64,
    pub target_kind: &'a str,
    pub target_id: &'a str,
    pub signing_title: Option<&'a str>,
    pub signer_emails: &'a [String],
}

pub fn save_attachment_to_server(
    conn: &Connection,
    blobs: &lm_blob::Blobs,
    req: &SaveAttachmentRequest<'_>,
) -> Result<AmalgativeSaveResultDto, String> {
    let message_id = req.message_id;
    let part_id = req.part_id;
    let target_kind = req.target_kind;
    let target_id = req.target_id;
    let signing_title = req.signing_title;
    let signer_emails = req.signer_emails;
    let cfg = load_stored(conn);
    let base = cfg.server_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Connect an Amalgative Server in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let (filename, mime_type, blob_hash): (String, String, String) = conn
        .query_row(
            "SELECT COALESCE(filename, 'attachment'), COALESCE(mime_type, 'application/octet-stream'), blob_hash
             FROM message_parts WHERE id = ?1 AND message_id = ?2",
            params![part_id, message_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| "Attachment not found or not downloaded yet.".to_string())?;
    let bytes = blobs
        .get(&blob_hash)
        .map_err(|e| format!("failed to read attachment blob: {e}"))?;
    let auth = format!("Bearer {token}");
    let http = http_for_url(base, 60)?;

    match target_kind {
        "planroom" => {
            if bytes.len() > 8 * 1024 * 1024 {
                chunked_upload(
                    base, &token, "planroom", target_id, &filename, &mime_type, &bytes,
                )?;
            } else {
                let sha = sha256_hex(&bytes);
                let encoded_name =
                    url::form_urlencoded::byte_serialize(filename.as_bytes()).collect::<String>();
                let url =
                    format!("{base}/planrooms/{target_id}/files?name={encoded_name}&sha256={sha}");
                let resp = http
                    .put_bytes(&url, &[("Authorization", &auth)], &mime_type, &bytes)
                    .map_err(|e| e.to_string())?;
                if resp.status >= 400 {
                    return Err(format!(
                        "Plan Room upload HTTP {}: {}",
                        resp.status, resp.body
                    ));
                }
            }
            let open_url = format!("{base}/open/resource?kind=planroom&id={target_id}");
            Ok(AmalgativeSaveResultDto {
                ok: true,
                label: format!("Saved {filename} to Plan Room"),
                open_url: Some(open_url),
            })
        }
        "draft_space" => {
            if bytes.len() > 8 * 1024 * 1024 {
                chunked_upload(
                    base,
                    &token,
                    "draft-asset",
                    target_id,
                    &filename,
                    &mime_type,
                    &bytes,
                )?;
            } else {
                let sha = sha256_hex(&bytes);
                let encoded_name =
                    url::form_urlencoded::byte_serialize(filename.as_bytes()).collect::<String>();
                let url = format!(
                    "{base}/draft-spaces/{target_id}/assets?name={encoded_name}&sha256={sha}"
                );
                let resp = http
                    .put_bytes(&url, &[("Authorization", &auth)], &mime_type, &bytes)
                    .map_err(|e| e.to_string())?;
                if resp.status >= 400 {
                    return Err(format!(
                        "Draft Space upload HTTP {}: {}",
                        resp.status, resp.body
                    ));
                }
            }
            let open_url = format!("{base}/open/resource?kind=draft_space&id={target_id}");
            Ok(AmalgativeSaveResultDto {
                ok: true,
                label: format!("Saved {filename} to Draft Space"),
                open_url: Some(open_url),
            })
        }
        "sign_request" => {
            let signers: Vec<Value> = signer_emails
                .iter()
                .map(|s| s.trim())
                .filter(|s| s.contains('@'))
                .enumerate()
                .map(|(i, em)| json!({ "email": em, "name": em, "role": "signer", "order": i + 1 }))
                .collect();
            let title = signing_title
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&filename);
            let body = json!({
                "title": title,
                "documentName": filename,
                "createdBy": cfg.identity,
                "signers": signers,
                "sendInvites": !signers.is_empty(),
            })
            .to_string();
            let resp = http
                .post_json(
                    &format!("{base}/sign-requests"),
                    &[("Authorization", &auth)],
                    &body,
                )
                .map_err(|e| e.to_string())?;
            if resp.status >= 400 {
                return Err(format!(
                    "Signing request HTTP {}: {}",
                    resp.status, resp.body
                ));
            }
            let parsed: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
            let id = parsed
                .get("envelope")
                .and_then(|e| e.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            Ok(AmalgativeSaveResultDto {
                ok: true,
                label: format!("Created signing request for {filename}"),
                open_url: (!id.is_empty())
                    .then(|| format!("{base}/open/resource?kind=sign_request&id={id}")),
            })
        }
        _ => Err("Unsupported target kind".into()),
    }
}

fn is_mutating_mcp_tool(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "write", "update", "delete", "create", "send", "put", "set", "remove",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn log_mcp_audit(
    conn: &Connection,
    tool: &str,
    args: &Value,
    approval: &str,
    outcome: &str,
    now: i64,
) {
    let args_str = serde_json::to_string(args).unwrap_or_else(|_| "{}".into());
    let _ = conn.execute(
        "INSERT INTO audit_log (ts, actor, tool, arguments, approval, outcome)
         VALUES (?1, 'amalgative:mcp', ?2, ?3, ?4, ?5)",
        params![now, tool, args_str, approval, outcome],
    );
}

pub fn mcp_list_tools(conn: &Connection) -> Result<Vec<AmalgativeMcpToolDto>, String> {
    let cfg = load_stored(conn);
    let base = cfg.server_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Connect an Amalgative Server in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let auth = format!("Bearer {token}");
    let http = http_for_url(base, 20)?;
    let resp = lm_mcp::client::call_http_jsonrpc(
        &http,
        &format!("{base}/mcp"),
        &[("Authorization", &auth)],
        "tools/list",
        1,
        None,
    )?;
    if let Some(err) = resp.error {
        return Err(format!("MCP error: {}", err.message));
    }
    let tools = resp
        .result
        .as_ref()
        .and_then(|r| r.get("tools"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(tools
        .into_iter()
        .filter_map(|t| {
            let name = t.get("name")?.as_str()?.to_string();
            let description = t
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let requires_approval = is_mutating_mcp_tool(&name);
            Some(AmalgativeMcpToolDto {
                name,
                description,
                requires_approval,
            })
        })
        .collect())
}

pub fn mcp_call_tool(
    conn: &Connection,
    tool_name: &str,
    arguments_json: &str,
    approved: bool,
    now: i64,
) -> Result<AmalgativeMcpCallResultDto, String> {
    let args: Value = serde_json::from_str(arguments_json).unwrap_or_else(|_| json!({}));
    if is_mutating_mcp_tool(tool_name) && !approved {
        return Ok(AmalgativeMcpCallResultDto {
            requires_approval: true,
            summary: format!("Allow Amalgative Server MCP tool `{tool_name}` with args {args}?"),
            output_json: None,
            error: None,
        });
    }
    let cfg = load_stored(conn);
    let base = cfg.server_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Connect an Amalgative Server in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let auth = format!("Bearer {token}");
    let http = http_for_url(base, 30)?;
    let resp = lm_mcp::client::call_http_jsonrpc(
        &http,
        &format!("{base}/mcp"),
        &[("Authorization", &auth)],
        "tools/call",
        2,
        Some(json!({ "name": tool_name, "arguments": args })),
    );
    let approval_label = if is_mutating_mcp_tool(tool_name) {
        "user-approved"
    } else {
        "not-required"
    };
    match resp {
        Ok(r) if r.error.is_none() => {
            log_mcp_audit(conn, tool_name, &args, approval_label, "ok", now);
            let output_json =
                serde_json::to_string_pretty(&r.result.unwrap_or(Value::Null)).unwrap_or_default();
            Ok(AmalgativeMcpCallResultDto {
                requires_approval: false,
                summary: format!("Executed `{tool_name}`"),
                output_json: Some(output_json),
                error: None,
            })
        }
        Ok(r) => {
            let msg = r.error.map(|e| e.message).unwrap_or_default();
            log_mcp_audit(conn, tool_name, &args, approval_label, "error", now);
            Ok(AmalgativeMcpCallResultDto {
                requires_approval: false,
                summary: format!("`{tool_name}` failed"),
                output_json: None,
                error: Some(msg),
            })
        }
        Err(e) => {
            log_mcp_audit(conn, tool_name, &args, approval_label, "error", now);
            Err(e)
        }
    }
}

pub fn list_cloud_projects(conn: &Connection) -> Result<Vec<AmalgativeProjectDto>, String> {
    let cfg = load_stored(conn);
    let base = base_cloud_url(&cfg);
    if base.is_empty() {
        return Err("Configure an Amalgative Cloud URL in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let auth = format!("Bearer {token}");
    let http = http_for_url(&base, 20)?;
    let resp = http
        .get_json(
            &format!("{base}/cloud/projects"),
            &[("Authorization", &auth)],
        )
        .map_err(|e| format!("Cloud projects fetch failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Cloud returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body).map_err(|e| e.to_string())?;
    Ok(parsed
        .get("projects")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|p| {
                    Some(AmalgativeProjectDto {
                        id: p.get("id")?.as_str()?.to_string(),
                        name: p.get("name")?.as_str()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn file_message_to_project(
    conn: &Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    project_id: &str,
    project_name: &str,
    mode: &str,
    now: i64,
) -> Result<AmalgativeFiledThreadDto, String> {
    let cfg = load_stored(conn);
    let base = base_cloud_url(&cfg);
    if base.is_empty() {
        return Err("Configure an Amalgative Cloud URL in Settings first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let (thread_id, subject, sender, date_received, preview, message_id_hdr, raw_blob): (
        Option<i64>,
        String,
        String,
        i64,
        String,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT thread_id, COALESCE(subject, '(No subject)'), COALESCE(sender_display, ''),
                    date_received, COALESCE(preview, ''), message_id_hdr, raw_blob
             FROM messages WHERE id = ?1",
            [message_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .map_err(|_| "Message not found".to_string())?;

    let resource_id = message_id_hdr
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("lm-msg-{message_id}"));
    let clean_mode = if mode == "snapshot" {
        "snapshot"
    } else {
        "link"
    };
    let mut payload = json!({
        "resourceId": resource_id,
        "subject": subject,
        "from": sender,
        "date": date_received,
        "snippet": preview,
        "mode": clean_mode,
    });
    if clean_mode == "snapshot" {
        if let Some(hash) = raw_blob {
            if let Ok(bytes) = blobs.get(&hash) {
                if bytes.len() <= MAX_SNAPSHOT_EML_BYTES {
                    payload["emlBase64"] = Value::String(B64.encode(&bytes));
                }
            }
        }
    }

    let auth = format!("Bearer {token}");
    let http = http_for_url(&base, 30)?;
    let url = format!(
        "{base}/cloud/projects/{}/mail-threads",
        url::form_urlencoded::byte_serialize(project_id.as_bytes()).collect::<String>()
    );
    let resp = http
        .post_json(&url, &[("Authorization", &auth)], &payload.to_string())
        .map_err(|e| format!("failed to file message: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Cloud returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }

    conn.execute(
        "INSERT INTO amalgative_filed_threads (message_id, thread_id, project_id, project_name, resource_id, mode, filed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![message_id, thread_id, project_id, project_name, resource_id, clean_mode, now],
    )
    .map_err(|e| e.to_string())?;
    let id = conn.last_insert_rowid();
    Ok(AmalgativeFiledThreadDto {
        id,
        message_id: Some(message_id),
        thread_id,
        project_id: project_id.into(),
        project_name: project_name.into(),
        resource_id,
        mode: clean_mode.into(),
        filed_at: now,
    })
}

pub fn list_filed_for_message(
    conn: &Connection,
    message_id: i64,
    thread_id: Option<i64>,
) -> Result<Vec<AmalgativeFiledThreadDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, message_id, thread_id, project_id, project_name, resource_id, mode, filed_at
             FROM amalgative_filed_threads
             WHERE message_id = ?1 OR (?2 IS NOT NULL AND thread_id = ?2)
             ORDER BY filed_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![message_id, thread_id], |r| {
            Ok(AmalgativeFiledThreadDto {
                id: r.get(0)?,
                message_id: r.get(1)?,
                thread_id: r.get(2)?,
                project_id: r.get(3)?,
                project_name: r.get(4)?,
                resource_id: r.get(5)?,
                mode: r.get(6)?,
                filed_at: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

pub fn set_sync_passphrase(passphrase: &str) -> Result<(), String> {
    if !passphrase.trim().is_empty() && passphrase.trim().len() < 8 {
        return Err("Sync passphrase must be at least 8 characters.".into());
    }
    write_secret(SECRET_SYNC_PASSPHRASE, passphrase)
}

pub fn config_sync_push(
    conn: &Connection,
    ui_prefs_json: &str,
    force: bool,
    now: i64,
) -> Result<AmalgativeConfigSyncResultDto, String> {
    let mut cfg = load_stored(conn);
    let base = base_cloud_url(&cfg);
    if base.is_empty() {
        return Err("Configure an Amalgative Cloud URL first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let passphrase =
        read_secret(SECRET_SYNC_PASSPHRASE).ok_or("Set an E2EE sync passphrase first.")?;

    let rules = crate::rules::list_rules(conn).unwrap_or_default();
    let smart = crate::smart::list(conn).unwrap_or_default();
    let vips: Vec<String> = conn
        .prepare(
            "SELECT DISTINCT ca.value FROM contact_addresses ca
             JOIN contacts c ON c.id = ca.contact_id
             WHERE c.is_vip = 1 AND ca.kind = 'email'",
        )
        .ok()
        .and_then(|mut s| {
            s.query_map([], |r| r.get::<_, String>(0))
                .ok()
                .map(|rows| rows.filter_map(Result::ok).collect())
        })
        .unwrap_or_default();

    let payload = crate::amalgative_sync::SyncPayload {
        version: 1,
        exported_at: now,
        ui_prefs_json: ui_prefs_json.to_string(),
        rules_json: serde_json::to_string(&rules).unwrap_or_else(|_| "[]".into()),
        smart_mailboxes_json: serde_json::to_string(&smart).unwrap_or_else(|_| "[]".into()),
        vip_emails: vips,
    };
    let plain = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let env = crate::amalgative_sync::encrypt_payload(&passphrase, &plain)?;

    let mut body_obj = serde_json::Map::new();
    body_obj.insert("ciphertextB64".into(), json!(env.ciphertext_b64));
    body_obj.insert("nonceB64".into(), json!(env.nonce_b64));
    body_obj.insert("saltB64".into(), json!(env.salt_b64));
    body_obj.insert("kdfIterations".into(), json!(env.kdf_iterations));
    if !force {
        body_obj.insert("expectedRevision".into(), json!(cfg.last_sync_rev));
    }
    let body = Value::Object(body_obj).to_string();
    let auth = format!("Bearer {token}");
    let http = http_for_url(&base, 30)?;
    let resp = http
        .put_json(
            &format!("{base}/cloud/mail-sync"),
            &[("Authorization", &auth)],
            &body,
        )
        .map_err(|e| format!("Config sync push failed: {e}"))?;
    if resp.status == 409 && !force {
        let parsed_err: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
        let remote_revision = parsed_err
            .get("remoteRevision")
            .or_else(|| parsed_err.get("revision"))
            .or_else(|| parsed_err.get("blob").and_then(|b| b.get("revision")))
            .and_then(Value::as_i64);
        return Ok(AmalgativeConfigSyncResultDto {
            ok: false,
            conflict: true,
            remote_revision,
            revision: cfg.last_sync_rev,
            updated_at: now,
            ui_prefs_json: None,
            rules_merged: 0,
            smart_mailboxes_merged: 0,
            detail: format!(
                "Sync conflict: another device pushed newer settings{}. Choose Keep Cloud or Keep Local.",
                remote_revision
                    .map(|r| format!(" (remote rev {r})"))
                    .unwrap_or_default()
            ),
        });
    }
    if resp.status >= 400 {
        return Err(format!(
            "Cloud returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let rev = parsed
        .get("blob")
        .and_then(|b| b.get("revision"))
        .and_then(Value::as_i64)
        .unwrap_or(cfg.last_sync_rev + 1);
    cfg.last_sync_rev = rev;
    cfg.last_sync_at = Some(now);
    save_stored(conn, &cfg, now)?;
    Ok(AmalgativeConfigSyncResultDto {
        ok: true,
        conflict: false,
        remote_revision: Some(rev),
        revision: rev,
        updated_at: now,
        ui_prefs_json: None,
        rules_merged: 0,
        smart_mailboxes_merged: 0,
        detail: format!("Encrypted config pushed (revision {rev})."),
    })
}

pub fn config_sync_pull(
    conn: &Connection,
    now: i64,
) -> Result<AmalgativeConfigSyncResultDto, String> {
    let mut cfg = load_stored(conn);
    let base = base_cloud_url(&cfg);
    if base.is_empty() {
        return Err("Configure an Amalgative Cloud URL first.".into());
    }
    let token = read_secret(SECRET_SESSION_TOKEN).ok_or("No Amalgative session token saved.")?;
    let passphrase =
        read_secret(SECRET_SYNC_PASSPHRASE).ok_or("Set an E2EE sync passphrase first.")?;

    let auth = format!("Bearer {token}");
    let http = http_for_url(&base, 30)?;
    let resp = http
        .get_json(
            &format!("{base}/cloud/mail-sync"),
            &[("Authorization", &auth)],
        )
        .map_err(|e| format!("Config sync pull failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Cloud returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body).map_err(|e| e.to_string())?;
    let Some(blob) = parsed.get("blob").filter(|b| !b.is_null()) else {
        return Ok(AmalgativeConfigSyncResultDto {
            ok: true,
            conflict: false,
            remote_revision: Some(0),
            revision: 0,
            updated_at: now,
            ui_prefs_json: None,
            rules_merged: 0,
            smart_mailboxes_merged: 0,
            detail: "No encrypted config snapshot exists on Cloud yet.".into(),
        });
    };
    let env = crate::amalgative_sync::EncryptedSyncEnvelope {
        ciphertext_b64: blob
            .get("ciphertextB64")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        nonce_b64: blob
            .get("nonceB64")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        salt_b64: blob
            .get("saltB64")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        kdf_iterations: blob
            .get("kdfIterations")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
    };
    let rev = blob.get("revision").and_then(Value::as_i64).unwrap_or(0);
    let plain = crate::amalgative_sync::decrypt_payload(&passphrase, &env)?;
    let payload: crate::amalgative_sync::SyncPayload =
        serde_json::from_slice(&plain).map_err(|e| format!("invalid decrypted payload: {e}"))?;

    let mut rules_merged = 0usize;
    if let Ok(existing_rules) = crate::rules::list_rules(conn) {
        let names: std::collections::HashSet<String> =
            existing_rules.into_iter().map(|r| r.name).collect();
        if let Ok(remote_rules) =
            serde_json::from_str::<Vec<crate::rules::Rule>>(&payload.rules_json)
        {
            for r in remote_rules {
                if !names.contains(&r.name) {
                    let input = crate::rules::RuleInput {
                        id: None,
                        name: r.name,
                        enabled: r.enabled,
                        sort_order: r.sort_order,
                        match_mode: r.match_mode,
                        conditions: r.conditions,
                        actions: r.actions,
                    };
                    if crate::rules::save_rule(conn, &input).is_ok() {
                        rules_merged += 1;
                    }
                }
            }
        }
    }

    let mut smart_merged = 0usize;
    if let Ok(existing_smart) = crate::smart::list(conn) {
        let names: std::collections::HashSet<String> =
            existing_smart.into_iter().map(|s| s.name).collect();
        if let Ok(remote_smart) =
            serde_json::from_str::<Vec<crate::smart::SmartMailbox>>(&payload.smart_mailboxes_json)
        {
            for sm in remote_smart {
                if !names.contains(&sm.name)
                    && crate::smart::save(conn, &sm.name, &sm.predicate, now).is_ok()
                {
                    smart_merged += 1;
                }
            }
        }
    }

    cfg.last_sync_rev = rev;
    cfg.last_sync_at = Some(now);
    save_stored(conn, &cfg, now)?;
    Ok(AmalgativeConfigSyncResultDto {
        ok: true,
        conflict: false,
        remote_revision: Some(rev),
        revision: rev,
        updated_at: now,
        ui_prefs_json: Some(payload.ui_prefs_json),
        rules_merged,
        smart_mailboxes_merged: smart_merged,
        detail: format!(
            "Pulled revision {rev} ({rules_merged} rules, {smart_merged} smart mailboxes merged)."
        ),
    })
}

pub fn upsert_mention(conn: &Connection, m: &AmalgativeMentionDto) -> Result<(), String> {
    conn.execute(
        "INSERT INTO amalgative_mentions (id, project_id, resource_kind, resource_id, actor, excerpt, open_uri, web_open_url, created_at, read_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
           excerpt = excluded.excerpt,
           open_uri = excluded.open_uri,
           web_open_url = excluded.web_open_url,
           read_at = COALESCE(amalgative_mentions.read_at, excluded.read_at)",
        params![
            m.id,
            m.project_id,
            m.resource_kind,
            m.resource_id,
            m.actor,
            m.excerpt,
            m.open_uri,
            m.web_open_url,
            m.created_at,
            m.read_at
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_mentions(
    conn: &Connection,
    unread_only: bool,
) -> Result<Vec<AmalgativeMentionDto>, String> {
    let sql = if unread_only {
        "SELECT id, project_id, resource_kind, resource_id, actor, excerpt, open_uri, web_open_url, created_at, read_at
         FROM amalgative_mentions WHERE read_at IS NULL ORDER BY created_at DESC LIMIT 200"
    } else {
        "SELECT id, project_id, resource_kind, resource_id, actor, excerpt, open_uri, web_open_url, created_at, read_at
         FROM amalgative_mentions ORDER BY created_at DESC LIMIT 200"
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AmalgativeMentionDto {
                id: r.get(0)?,
                project_id: r.get(1)?,
                resource_kind: r.get(2)?,
                resource_id: r.get(3)?,
                actor: r.get(4)?,
                excerpt: r.get(5)?,
                open_uri: r.get(6)?,
                web_open_url: r.get(7)?,
                created_at: r.get(8)?,
                read_at: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

pub fn mark_mention_read(conn: &Connection, id: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE amalgative_mentions SET read_at = COALESCE(read_at, ?2) WHERE id = ?1",
        params![id, now],
    )
    .map_err(|e| e.to_string())?;
    let cfg = load_stored(conn);
    let base = base_cloud_url(&cfg);
    if !base.is_empty() {
        if let Some(token) = read_secret(SECRET_SESSION_TOKEN) {
            if let Ok(http) = http_for_url(&base, 10) {
                let auth = format!("Bearer {token}");
                let url = format!(
                    "{base}/cloud/notifications/{}/read",
                    url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>()
                );
                let _ = http.post_json(&url, &[("Authorization", &auth)], "{}");
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeChatRoomDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub unread: i64,
    pub huddle_url: Option<String>,
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeChatMessageDto {
    pub id: String,
    pub room_id: String,
    pub sender_name: String,
    pub sender_email: Option<String>,
    pub body: String,
    pub created_at: i64,
    pub thread_email_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeChatPageDto {
    pub messages: Vec<AmalgativeChatMessageDto>,
    pub has_more: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeHuddleDto {
    pub huddle_id: String,
    pub join_url: String,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeHuddleStartedEventDto {
    pub room_id: Option<String>,
    pub huddle_id: String,
    pub title: String,
    pub join_url: String,
}

fn cloud_or_server_connection(conn: &Connection) -> Result<(String, String), String> {
    let cfg = load_stored(conn);
    let base = base_cloud_url(&cfg);
    if base.is_empty() {
        return Err("Configure an Amalgative Server or Cloud URL first.".into());
    }
    let validated = validate_server_url(&base)?;
    let token = read_secret(SECRET_SESSION_TOKEN)
        .ok_or_else(|| "No Amalgative session token saved.".to_string())?;
    Ok((validated, token))
}

fn scrub_chat_text(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect();
    if cleaned.chars().count() <= 8000 {
        cleaned
    } else {
        cleaned.chars().take(8000).collect()
    }
}

fn validate_thread_email_ref(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if !s.starts_with("amalgative-mail://open?")
        || s.len() > 256
        || s.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Invalid threadEmailRef format.".into());
    }
    Ok(Some(s.to_string()))
}

fn parse_chat_room_json(v: &Value) -> Option<AmalgativeChatRoomDto> {
    let id = v.get("id")?.as_str()?.trim();
    let name = v.get("name")?.as_str()?.trim();
    if id.is_empty() || name.is_empty() {
        return None;
    }
    let kind = v
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("channel")
        .to_string();
    let unread = v.get("unread").and_then(Value::as_i64).unwrap_or(0).max(0);
    let huddle_url = v
        .get("huddleUrl")
        .and_then(Value::as_str)
        .and_then(|u| crate::body::validate_external_url(u).ok());
    let project_id = v
        .get("projectId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(AmalgativeChatRoomDto {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        unread,
        huddle_url,
        project_id,
    })
}

fn parse_chat_message_json(v: &Value, fallback_room_id: &str) -> Option<AmalgativeChatMessageDto> {
    let id = v.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let room_id = v
        .get("roomId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_room_id)
        .to_string();
    let sender_name = v
        .get("senderName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Teammate")
        .to_string();
    let sender_email = v
        .get("senderEmail")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let body = v
        .get("body")
        .and_then(Value::as_str)
        .map(scrub_chat_text)
        .unwrap_or_default();
    let created_at = v.get("createdAt").and_then(Value::as_i64).unwrap_or(0);
    let thread_email_ref =
        validate_thread_email_ref(v.get("threadEmailRef").and_then(Value::as_str))
            .ok()
            .flatten();
    Some(AmalgativeChatMessageDto {
        id: id.to_string(),
        room_id,
        sender_name,
        sender_email,
        body,
        created_at,
        thread_email_ref,
    })
}

pub fn list_chat_rooms(conn: &Connection) -> Result<Vec<AmalgativeChatRoomDto>, String> {
    let (base, token) = cloud_or_server_connection(conn)?;
    let http = http_for_url(&base, 15)?;
    let auth = format!("Bearer {token}");
    let resp = http
        .get_json(
            &format!("{base}/cloud/chat/rooms"),
            &[("Authorization", &auth)],
        )
        .map_err(|e| format!("Could not load chat rooms: {e}"))?;
    if resp.status == 404 {
        return Ok(Vec::new());
    }
    if resp.status >= 400 {
        return Err(format!(
            "Server returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let rooms = val
        .get("rooms")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_chat_room_json).collect())
        .unwrap_or_default();
    Ok(rooms)
}

pub fn list_chat_messages(
    conn: &Connection,
    room_id: &str,
    before: Option<&str>,
    limit: usize,
) -> Result<AmalgativeChatPageDto, String> {
    let room = room_id.trim();
    if room.is_empty() {
        return Err("Room ID is required.".into());
    }
    let (base, token) = cloud_or_server_connection(conn)?;
    let http = http_for_url(&base, 15)?;
    let auth = format!("Bearer {token}");
    let enc_room: String = url::form_urlencoded::byte_serialize(room.as_bytes()).collect();
    let clamped = limit.clamp(1, 100);
    let mut qs = url::form_urlencoded::Serializer::new(String::new());
    qs.append_pair("limit", &clamped.to_string());
    if let Some(b) = before.map(str::trim).filter(|s| !s.is_empty()) {
        qs.append_pair("before", b);
    }
    let url = format!(
        "{base}/cloud/chat/rooms/{enc_room}/messages?{}",
        qs.finish()
    );
    let resp = http
        .get_json(&url, &[("Authorization", &auth)])
        .map_err(|e| format!("Could not load chat messages: {e}"))?;
    if resp.status == 404 {
        return Ok(AmalgativeChatPageDto {
            messages: Vec::new(),
            has_more: false,
        });
    }
    if resp.status >= 400 {
        return Err(format!(
            "Server returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let messages = val
        .get("messages")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| parse_chat_message_json(m, room))
                .collect()
        })
        .unwrap_or_default();
    let has_more = val.get("hasMore").and_then(Value::as_bool).unwrap_or(false);
    Ok(AmalgativeChatPageDto { messages, has_more })
}

pub fn post_chat_message(
    conn: &Connection,
    room_id: &str,
    body: &str,
    thread_email_ref: Option<&str>,
) -> Result<AmalgativeChatMessageDto, String> {
    let room = room_id.trim();
    if room.is_empty() {
        return Err("Room ID is required.".into());
    }
    let clean_body = scrub_chat_text(body).trim().to_string();
    if clean_body.is_empty() {
        return Err("Message body cannot be empty.".into());
    }
    let valid_ref = validate_thread_email_ref(thread_email_ref)?;
    let (base, token) = cloud_or_server_connection(conn)?;
    let http = http_for_url(&base, 15)?;
    let auth = format!("Bearer {token}");
    let enc_room: String = url::form_urlencoded::byte_serialize(room.as_bytes()).collect();
    let payload = json!({
        "body": clean_body,
        "threadEmailRef": valid_ref,
    })
    .to_string();
    let resp = http
        .post_json(
            &format!("{base}/cloud/chat/rooms/{enc_room}/messages"),
            &[("Authorization", &auth)],
            &payload,
        )
        .map_err(|e| format!("Could not send chat message: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Server returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let msg_val = val.get("message").unwrap_or(&val);
    parse_chat_message_json(msg_val, room)
        .ok_or_else(|| "Server returned an invalid chat message payload.".into())
}

pub fn start_huddle(
    conn: &Connection,
    title: &str,
    room_id: Option<&str>,
    participants: &[String],
) -> Result<AmalgativeHuddleDto, String> {
    let clean_title = scrub_chat_text(title).trim().to_string();
    let final_title = if clean_title.is_empty() {
        "Workspace Huddle".to_string()
    } else {
        clean_title
    };
    let clean_room = room_id.map(str::trim).filter(|s| !s.is_empty());
    let (base, token) = cloud_or_server_connection(conn)?;
    let http = http_for_url(&base, 15)?;
    let auth = format!("Bearer {token}");
    let payload = json!({
        "title": final_title,
        "roomId": clean_room,
        "participants": participants,
    })
    .to_string();
    let resp = http
        .post_json(
            &format!("{base}/cloud/chat/huddles"),
            &[("Authorization", &auth)],
            &payload,
        )
        .map_err(|e| format!("Could not start Huddle: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Server returned HTTP {}: {}",
            resp.status, resp.body
        ));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let raw_join = val
        .get("joinUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "Server did not return a joinUrl.".to_string())?;
    let join_url = crate::body::validate_external_url(raw_join)?;
    let huddle_id = val
        .get("huddleId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let expires_at = val.get("expiresAt").and_then(Value::as_i64);
    Ok(AmalgativeHuddleDto {
        huddle_id,
        join_url,
        expires_at,
    })
}

fn parse_mention_json(v: &Value, cloud_base: &str) -> Option<AmalgativeMentionDto> {
    let id = v.get("id")?.as_str()?.to_string();
    let actor = v
        .get("actor")
        .and_then(Value::as_str)
        .unwrap_or("teammate")
        .to_string();
    let excerpt = v
        .get("excerpt")
        .or_else(|| v.get("body"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let resource_kind = v
        .get("resourceKind")
        .and_then(Value::as_str)
        .map(str::to_string);
    let resource_id = v
        .get("resourceId")
        .or_else(|| v.get("roomId"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let open_uri = match (resource_kind.as_deref(), resource_id.as_deref()) {
        (Some(k), Some(rid)) if !cloud_base.is_empty() => {
            let mut qs = url::form_urlencoded::Serializer::new(String::new());
            qs.append_pair("server", cloud_base);
            qs.append_pair("kind", k);
            qs.append_pair("id", rid);
            Some(format!("amalgative://open?{}", qs.finish()))
        }
        _ => None,
    };
    let web_open_url = match (resource_kind.as_deref(), resource_id.as_deref()) {
        (Some(k), Some(rid)) if !cloud_base.is_empty() => {
            let mut qs = url::form_urlencoded::Serializer::new(String::new());
            qs.append_pair("kind", k);
            qs.append_pair("id", rid);
            Some(format!("{cloud_base}/open/resource?{}", qs.finish()))
        }
        _ => None,
    };
    Some(AmalgativeMentionDto {
        id,
        project_id: v
            .get("projectId")
            .and_then(Value::as_str)
            .map(str::to_string),
        resource_kind,
        resource_id,
        actor,
        excerpt,
        open_uri,
        web_open_url,
        created_at: v
            .get("at")
            .or_else(|| v.get("createdAt"))
            .and_then(Value::as_i64)
            .unwrap_or(0),
        read_at: v.get("readAt").and_then(Value::as_i64),
    })
}

/// Spawn the background SSE listener thread for Cloud `/cloud/notifications/stream`.
pub fn start_mentions_sse(
    handle: &MentionsStreamHandle,
    writer: lm_store::Writer,
    app: tauri::AppHandle,
) {
    let cancel = CancellationToken::new();
    handle.replace(Some(cancel.clone()));

    std::thread::Builder::new()
        .name("amalgative-mentions-sse".into())
        .spawn(move || {
            let mut backoff = Duration::from_secs(2);
            while !cancel.is_cancelled() {
                let cfg = writer
                    .write_blocking(|c| Ok(load_stored(c)))
                    .ok()
                    .unwrap_or_default();
                let base = base_cloud_url(&cfg);
                if !cfg.mentions_sse_enabled || base.is_empty() {
                    break;
                }
                let Some(token) = read_secret(SECRET_SESSION_TOKEN) else {
                    break;
                };
                let auth = format!("Bearer {token}");
                let Ok(http) = http_for_url(&base, 65) else {
                    break;
                };

                // Initial unread sync
                if let Ok(resp) = http.get_json(
                    &format!("{base}/cloud/notifications?unread=1"),
                    &[("Authorization", &auth)],
                ) {
                    if resp.status < 300 {
                        if let Ok(v) = serde_json::from_str::<Value>(&resp.body) {
                            if let Some(arr) = v.get("notifications").and_then(Value::as_array) {
                                let items: Vec<AmalgativeMentionDto> = arr
                                    .iter()
                                    .filter_map(|it| parse_mention_json(it, &base))
                                    .collect();
                                let _ = writer.write_blocking(move |c| {
                                    for it in &items {
                                        let _ = upsert_mention(c, it);
                                    }
                                    Ok(())
                                });
                            }
                        }
                    }
                }

                let mut cur_event = String::new();
                let mut cur_data = String::new();
                let stream_res = http.get_sse_stream(
                    &format!("{base}/cloud/notifications/stream"),
                    &[("Authorization", &auth)],
                    |line| {
                        if cancel.is_cancelled() {
                            return false;
                        }
                        if line.is_empty() {
                            if cur_event == "mention" && !cur_data.is_empty() {
                                if let Ok(val) = serde_json::from_str::<Value>(&cur_data) {
                                    if let Some(mention) = parse_mention_json(&val, &base) {
                                        let m_db = mention.clone();
                                        let _ = writer.write_blocking(move |c| {
                                            let _ = upsert_mention(c, &m_db);
                                            Ok(())
                                        });
                                        use tauri::Emitter;
                                        let _ = app.emit("amalgative://mention", &mention);
                                        let title = format!("@{} mentioned you", mention.actor);
                                        let body = mention.excerpt.clone();
                                        tauri::async_runtime::spawn(async move {
                                            let _ = crate::notify::send(&title, &body).await;
                                        });
                                    }
                                }
                            } else if cur_event == "chat.message" && !cur_data.is_empty() {
                                if let Ok(val) = serde_json::from_str::<Value>(&cur_data) {
                                    let room =
                                        val.get("roomId").and_then(Value::as_str).unwrap_or("");
                                    let msg_val = val.get("message").unwrap_or(&val);
                                    if let Some(msg) = parse_chat_message_json(msg_val, room) {
                                        use tauri::Emitter;
                                        let _ = app.emit("amalgative://chat-message", &msg);
                                    }
                                }
                            } else if cur_event == "chat.huddle_started" && !cur_data.is_empty() {
                                if let Ok(val) = serde_json::from_str::<Value>(&cur_data) {
                                    let raw_join =
                                        val.get("joinUrl").and_then(Value::as_str).unwrap_or("");
                                    if let Ok(join_url) =
                                        crate::body::validate_external_url(raw_join)
                                    {
                                        let evt = AmalgativeHuddleStartedEventDto {
                                            room_id: val
                                                .get("roomId")
                                                .and_then(Value::as_str)
                                                .map(str::to_string),
                                            huddle_id: val
                                                .get("huddleId")
                                                .and_then(Value::as_str)
                                                .unwrap_or("")
                                                .to_string(),
                                            title: val
                                                .get("title")
                                                .and_then(Value::as_str)
                                                .map(scrub_chat_text)
                                                .unwrap_or_else(|| "Workspace Huddle".into()),
                                            join_url,
                                        };
                                        use tauri::Emitter;
                                        let _ = app.emit("amalgative://huddle-started", &evt);
                                    }
                                }
                            }
                            cur_event.clear();
                            cur_data.clear();
                        } else if let Some(ev) = line.strip_prefix("event:") {
                            cur_event = ev.trim().to_string();
                        } else if let Some(d) = line.strip_prefix("data:") {
                            if !cur_data.is_empty() {
                                cur_data.push('\n');
                            }
                            cur_data.push_str(d.trim());
                        }
                        true
                    },
                );

                match stream_res {
                    Ok(_) => backoff = Duration::from_secs(2),
                    Err(_) => backoff = (backoff * 2).min(Duration::from_secs(60)),
                }

                let slept_until = std::time::Instant::now() + backoff;
                while !cancel.is_cancelled() && std::time::Instant::now() < slept_until {
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_https_and_localhost_only() {
        assert_eq!(
            validate_server_url("https://collab.firm.example/").unwrap(),
            "https://collab.firm.example"
        );
        assert_eq!(
            validate_server_url("http://127.0.0.1:8787").unwrap(),
            "http://127.0.0.1:8787"
        );
        assert!(validate_server_url("http://evil.example.com").is_err());
        assert_eq!(validate_server_url("").unwrap(), "");
    }

    #[test]
    fn detects_mutating_mcp_tools() {
        assert!(!is_mutating_mcp_tool("sheet.permissions"));
        assert!(!is_mutating_mcp_tool("sheet.readSnapshot"));
        assert!(is_mutating_mcp_tool("sheet.writeCell"));
        assert!(is_mutating_mcp_tool("planroom.delete"));
    }

    #[test]
    fn mentions_and_filed_threads_persist_locally() {
        let dir = tempfile::TempDir::new().unwrap();
        let store = lm_store::Store::open(dir.path().join("s.db")).unwrap();
        let conn = store.conn();
        let m = AmalgativeMentionDto {
            id: "ntf-1".into(),
            project_id: Some("prj-1".into()),
            resource_kind: Some("planroom".into()),
            resource_id: Some("pr-123".into()),
            actor: "luke".into(),
            excerpt: "@alice check sheet A1".into(),
            open_uri: Some(
                "amalgative://open?server=https%3A%2F%2Fc.example&kind=planroom&id=pr-123".into(),
            ),
            web_open_url: None,
            created_at: 1000,
            read_at: None,
        };
        upsert_mention(conn, &m).unwrap();
        assert_eq!(list_mentions(conn, true).unwrap().len(), 1);
        mark_mention_read(conn, "ntf-1", 2000).unwrap();
        assert!(list_mentions(conn, true).unwrap().is_empty());
        assert_eq!(list_mentions(conn, false).unwrap().len(), 1);
    }

    #[test]
    fn chat_room_parser_scrubs_unsafe_huddle_urls() {
        let bad = json!({
            "id": "r1",
            "name": "General",
            "kind": "channel",
            "unread": 3,
            "huddleUrl": "javascript:alert(1)"
        });
        let r_bad = parse_chat_room_json(&bad).unwrap();
        assert_eq!(r_bad.huddle_url, None);
        assert_eq!(r_bad.unread, 3);

        let good = json!({
            "id": "r2",
            "name": "Project",
            "huddleUrl": "https://huddle.example.com/r2"
        });
        let r_good = parse_chat_room_json(&good).unwrap();
        assert_eq!(
            r_good.huddle_url.as_deref(),
            Some("https://huddle.example.com/r2")
        );
    }

    #[test]
    fn chat_message_scrubs_control_chars_and_validates_email_ref() {
        let v = json!({
            "id": "m1",
            "senderName": "Maya",
            "body": "hello\x00\x07\nworld",
            "createdAt": 1234,
            "threadEmailRef": "amalgative-mail://open?messageId=42"
        });
        let m = parse_chat_message_json(&v, "room_1").unwrap();
        assert_eq!(m.room_id, "room_1");
        assert_eq!(m.body, "hello\nworld");
        assert_eq!(
            m.thread_email_ref.as_deref(),
            Some("amalgative-mail://open?messageId=42")
        );
        assert!(validate_thread_email_ref(Some("https://evil.com")).is_err());
        assert!(validate_thread_email_ref(Some("amalgative-mail://open?a=1 bad")).is_err());
    }
}
