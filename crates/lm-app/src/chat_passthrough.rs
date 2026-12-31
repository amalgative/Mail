//! 100% pass-through chat integrations — zero Amalgative-hosted chat or user content.
//!
//! Talks directly from the user's device to user-configured external services:
//! - BYO Matrix homeserver (`/_matrix/client/v3`), access token in OS keyring
//! - Microsoft 365 Teams via Microsoft Graph (`/v1.0/me/chats`), reusing Microsoft OAuth
//! - Outbound Incoming Webhooks (Discord, Slack, Microsoft Teams, Google Chat), secret URLs in OS keyring
//!
//! All HTTP and keyring I/O runs off `lm-store-writer` (inside `spawn_blocking`) and
//! respects `local-only` egress mode and `lm_policy::EgressPolicy`.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::{record::SecretRecord, store::BlockingSecretStore, Secret};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const KV_PASSTHROUGH_CONFIG: &str = "chat.passthrough.config";
const SECRET_MATRIX_TOKEN: &str = "chat:matrix:token";
const SECRET_WEBHOOK_PREFIX: &str = "chat:webhook:";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredConfig {
    #[serde(default)]
    matrix_homeserver: String,
    #[serde(default)]
    matrix_user_id: String,
    #[serde(default)]
    webhooks: Vec<WebhookChannelMeta>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebhookChannelMeta {
    id: String,
    name: String,
    kind: String,
    open_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixConfigDto {
    pub homeserver_url: String,
    pub user_id: String,
    pub connected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassthroughRoomDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub web_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassthroughMessageDto {
    pub id: String,
    pub room_id: String,
    pub sender_id: String,
    pub sender_name: String,
    pub body: String,
    pub created_at: i64,
    pub thread_email_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassthroughMemberDto {
    pub id: String,
    pub display_name: String,
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassthroughRoomFeedDto {
    pub messages: Vec<PassthroughMessageDto>,
    pub members: Vec<PassthroughMemberDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamsChatListDto {
    pub scope_missing: bool,
    pub detail: Option<String>,
    pub chats: Vec<PassthroughRoomDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookChannelDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub open_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatShareTargetDto {
    pub target_id: String,
    pub label: String,
    pub kind: String,
}

fn load_stored(conn: &Connection) -> StoredConfig {
    conn.query_row(
        "SELECT value FROM app_kv WHERE key = ?1",
        [KV_PASSTHROUGH_CONFIG],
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
        params![KV_PASSTHROUGH_CONFIG, json, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_egress_allowed(writer: &lm_store::Writer) -> Result<(), String> {
    let mode = writer
        .write_blocking(|conn| {
            Ok(crate::ai::get_ai_settings(conn)
                .map(|s| s.egress_mode)
                .map_err(|e| e.to_string()))
        })
        .map_err(|e| e.to_string())??;
    if mode == "local-only" {
        return Err("External chat pass-through is disabled in local-only egress mode.".into());
    }
    Ok(())
}

pub fn validate_https_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("URL is required.".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("Invalid URL: {e}"))?;
    let scheme = parsed.scheme();
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL is missing a host.".to_string())?;
    if scheme == "https" {
        return Ok(trimmed.to_string());
    }
    if scheme == "http" && matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]") {
        return Ok(trimmed.to_string());
    }
    Err("URL must use https:// (or http://localhost for local testing).".into())
}

fn http_for_url(raw_url: &str, timeout_secs: u64) -> Result<HttpClient, String> {
    let parsed = url::Url::parse(raw_url).map_err(|e| format!("Invalid URL: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL has no host.".to_string())?;
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(host, HostKind::Service)
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(timeout_secs)).map_err(|e| e.to_string())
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
        BlockingSecretStore::open().map_err(|e| format!("Could not open OS keyring: {e}"))?;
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
            .map_err(|e| format!("Could not save secret in OS keyring: {e}"))
    }
}

fn delete_secret(handle: &str) {
    if let Ok(store) = BlockingSecretStore::open() {
        let _ = store.delete(handle);
    }
}

pub fn scrub_text(raw: &str) -> String {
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

pub fn validate_thread_email_ref(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if !s.starts_with("amalgative-mail://open?")
        || s.len() > 256
        || s.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Invalid email reference URI.".into());
    }
    Ok(Some(s.to_string()))
}

pub fn extract_email_ref(text: &str) -> Option<String> {
    let idx = text.find("amalgative-mail://open?")?;
    let rest = &text[idx..];
    let end = rest
        .find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | ')'))
        .unwrap_or(rest.len());
    validate_thread_email_ref(Some(&rest[..end])).ok().flatten()
}

fn compose_body_with_ref(body: &str, thread_email_ref: Option<&str>) -> Result<String, String> {
    let clean = scrub_text(body).trim().to_string();
    if clean.is_empty() {
        return Err("Message cannot be empty.".into());
    }
    let valid_ref = validate_thread_email_ref(thread_email_ref)?;
    Ok(match valid_ref {
        Some(r) if !clean.contains(&r) => format!("{clean}\n{r}"),
        _ => clean,
    })
}

fn strip_simple_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    scrub_text(&decoded).trim().to_string()
}

fn parse_matrix_message(ev: &Value, room_id: &str) -> Option<PassthroughMessageDto> {
    if ev.get("type").and_then(Value::as_str) != Some("m.room.message") {
        return None;
    }
    let id = ev
        .get("event_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let sender_id = ev
        .get("sender")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();
    let sender_name = sender_id
        .strip_prefix('@')
        .and_then(|s| s.split(':').next())
        .filter(|s| !s.is_empty())
        .unwrap_or(&sender_id)
        .to_string();
    let raw_body = ev
        .get("content")
        .and_then(|c| c.get("body"))
        .and_then(Value::as_str)?;
    let body = scrub_text(raw_body);
    let thread_email_ref = extract_email_ref(&body);
    let created_at = ev
        .get("origin_server_ts")
        .and_then(Value::as_i64)
        .map(|ms| ms / 1000)
        .unwrap_or(0);
    Some(PassthroughMessageDto {
        id,
        room_id: room_id.to_string(),
        sender_id,
        sender_name,
        body,
        created_at,
        thread_email_ref,
    })
}

pub fn build_webhook_payload(kind: &str, text: &str) -> String {
    if kind == "discord" {
        json!({ "content": text }).to_string()
    } else {
        json!({ "text": text }).to_string()
    }
}

// ---------------------------------------------------------------------------
// Matrix Client-Server v3 (BYO homeserver)
// ---------------------------------------------------------------------------

pub fn matrix_get_config(writer: &lm_store::Writer) -> Result<MatrixConfigDto, String> {
    let cfg = writer
        .write_blocking(|conn| Ok(load_stored(conn)))
        .map_err(|e| e.to_string())?;
    let has_token = read_secret(SECRET_MATRIX_TOKEN).is_some();
    let connected = !cfg.matrix_homeserver.is_empty() && has_token;
    Ok(MatrixConfigDto {
        homeserver_url: cfg.matrix_homeserver,
        user_id: cfg.matrix_user_id,
        connected,
    })
}

pub fn matrix_connect(
    writer: &lm_store::Writer,
    homeserver_url: &str,
    username_or_token: &str,
    password: Option<&str>,
    now_utc: i64,
) -> Result<MatrixConfigDto, String> {
    ensure_egress_allowed(writer)?;
    let base = validate_https_url(homeserver_url)?;
    let ident = username_or_token.trim();
    if ident.is_empty() {
        return Err("Enter your Matrix username (with password) or access token.".into());
    }
    let http = http_for_url(&base, 20)?;
    let (token, user_id) = if let Some(pw) = password.map(str::trim).filter(|s| !s.is_empty()) {
        let payload = json!({
            "type": "m.login.password",
            "identifier": {
                "type": "m.id.user",
                "user": ident,
            },
            "password": pw,
            "initial_device_display_name": "Amalgative Mail",
        })
        .to_string();
        let resp = http
            .post_json(&format!("{base}/_matrix/client/v3/login"), &[], &payload)
            .map_err(|e| format!("Matrix login failed: {e}"))?;
        if resp.status >= 400 {
            return Err(format!("Matrix login rejected (HTTP {}).", resp.status));
        }
        let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
        let tok = val
            .get("access_token")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Matrix server did not return an access_token.".to_string())?
            .to_string();
        let uid = val
            .get("user_id")
            .and_then(Value::as_str)
            .unwrap_or(ident)
            .to_string();
        (tok, uid)
    } else {
        let auth = format!("Bearer {ident}");
        let resp = http
            .get_json(
                &format!("{base}/_matrix/client/v3/account/whoami"),
                &[("Authorization", auth.as_str())],
            )
            .map_err(|e| format!("Matrix token check failed: {e}"))?;
        if resp.status >= 400 {
            return Err(format!(
                "Matrix access token rejected (HTTP {}).",
                resp.status
            ));
        }
        let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
        let uid = val
            .get("user_id")
            .and_then(Value::as_str)
            .unwrap_or("matrix-user")
            .to_string();
        (ident.to_string(), uid)
    };

    write_secret(SECRET_MATRIX_TOKEN, &token)?;
    let base_db = base.clone();
    let uid_db = user_id.clone();
    writer
        .write_blocking(move |conn| {
            let mut cfg = load_stored(conn);
            cfg.matrix_homeserver = base_db;
            cfg.matrix_user_id = uid_db;
            let _ = save_stored(conn, &cfg, now_utc);
            Ok(())
        })
        .map_err(|e| e.to_string())?;

    Ok(MatrixConfigDto {
        homeserver_url: base,
        user_id,
        connected: true,
    })
}

pub fn matrix_disconnect(writer: &lm_store::Writer, now_utc: i64) -> Result<(), String> {
    delete_secret(SECRET_MATRIX_TOKEN);
    writer
        .write_blocking(move |conn| {
            let mut cfg = load_stored(conn);
            cfg.matrix_homeserver.clear();
            cfg.matrix_user_id.clear();
            let _ = save_stored(conn, &cfg, now_utc);
            Ok(())
        })
        .map_err(|e| e.to_string())
}

fn matrix_conn_details(writer: &lm_store::Writer) -> Result<(String, String, String), String> {
    ensure_egress_allowed(writer)?;
    let cfg = writer
        .write_blocking(|conn| Ok(load_stored(conn)))
        .map_err(|e| e.to_string())?;
    let base = validate_https_url(&cfg.matrix_homeserver)?;
    let token = read_secret(SECRET_MATRIX_TOKEN)
        .ok_or_else(|| "Matrix access token missing; reconnect your homeserver.".to_string())?;
    Ok((base, token, cfg.matrix_user_id))
}

pub fn matrix_list_rooms(writer: &lm_store::Writer) -> Result<Vec<PassthroughRoomDto>, String> {
    let (base, token, _uid) = matrix_conn_details(writer)?;
    let http = http_for_url(&base, 20)?;
    let auth = format!("Bearer {token}");
    let resp = http
        .get_json(
            &format!("{base}/_matrix/client/v3/joined_rooms"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Could not load Matrix rooms: {e}"))?;
    if resp.status >= 400 {
        return Err(format!("Matrix returned HTTP {}.", resp.status));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let ids: Vec<String> = val
        .get("joined_rooms")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .take(25)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let mut out = Vec::with_capacity(ids.len());
    for room_id in ids {
        let enc: String = url::form_urlencoded::byte_serialize(room_id.as_bytes()).collect();
        let mut name = String::new();
        if let Ok(r) = http.get_json(
            &format!("{base}/_matrix/client/v3/rooms/{enc}/state/m.room.name"),
            &[("Authorization", auth.as_str())],
        ) {
            if r.status < 300 {
                if let Ok(v) = serde_json::from_str::<Value>(&r.body) {
                    if let Some(n) = v
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        name = scrub_text(n);
                    }
                }
            }
        }
        if name.is_empty() {
            if let Ok(r) = http.get_json(
                &format!("{base}/_matrix/client/v3/rooms/{enc}/state/m.room.canonical_alias"),
                &[("Authorization", auth.as_str())],
            ) {
                if r.status < 300 {
                    if let Ok(v) = serde_json::from_str::<Value>(&r.body) {
                        if let Some(a) = v
                            .get("alias")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            name = scrub_text(a.trim_start_matches('#'));
                        }
                    }
                }
            }
        }
        if name.is_empty() {
            name = room_id.chars().take(24).collect();
        }
        out.push(PassthroughRoomDto {
            id: room_id.clone(),
            name,
            kind: "matrix".into(),
            web_url: Some(format!("https://matrix.to/#/{enc}")),
        });
    }
    Ok(out)
}

pub fn matrix_room_feed(
    writer: &lm_store::Writer,
    room_id: &str,
    limit: usize,
) -> Result<PassthroughRoomFeedDto, String> {
    let room = room_id.trim();
    if room.is_empty() {
        return Err("Room ID is required.".into());
    }
    let (base, token, _uid) = matrix_conn_details(writer)?;
    let http = http_for_url(&base, 20)?;
    let auth = format!("Bearer {token}");
    let enc: String = url::form_urlencoded::byte_serialize(room.as_bytes()).collect();
    let lim = limit.clamp(1, 50);

    let msg_resp = http
        .get_json(
            &format!("{base}/_matrix/client/v3/rooms/{enc}/messages?dir=b&limit={lim}"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Could not load Matrix messages: {e}"))?;
    if msg_resp.status >= 400 {
        return Err(format!("Matrix messages error (HTTP {}).", msg_resp.status));
    }
    let msg_val: Value = serde_json::from_str(&msg_resp.body).unwrap_or(Value::Null);
    let mut messages: Vec<PassthroughMessageDto> = msg_val
        .get("chunk")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|ev| parse_matrix_message(ev, room))
                .collect()
        })
        .unwrap_or_default();
    messages.reverse();

    let mut members = Vec::new();
    if let Ok(mem_resp) = http.get_json(
        &format!("{base}/_matrix/client/v3/rooms/{enc}/joined_members"),
        &[("Authorization", auth.as_str())],
    ) {
        if mem_resp.status < 300 {
            if let Ok(v) = serde_json::from_str::<Value>(&mem_resp.body) {
                if let Some(obj) = v.get("joined").and_then(Value::as_object) {
                    for (mid, info) in obj.iter().take(40) {
                        let dn = info
                            .get("display_name")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(scrub_text)
                            .unwrap_or_else(|| {
                                mid.strip_prefix('@')
                                    .and_then(|s| s.split(':').next())
                                    .unwrap_or(mid)
                                    .to_string()
                            });
                        members.push(PassthroughMemberDto {
                            id: mid.clone(),
                            display_name: dn,
                            email: None,
                        });
                    }
                }
            }
        }
    }
    Ok(PassthroughRoomFeedDto { messages, members })
}

pub fn matrix_send_message(
    writer: &lm_store::Writer,
    room_id: &str,
    body: &str,
    thread_email_ref: Option<&str>,
    now_utc: i64,
) -> Result<PassthroughMessageDto, String> {
    let room = room_id.trim();
    if room.is_empty() {
        return Err("Room ID is required.".into());
    }
    let full_body = compose_body_with_ref(body, thread_email_ref)?;
    let (base, token, user_id) = matrix_conn_details(writer)?;
    let http = http_for_url(&base, 20)?;
    let auth = format!("Bearer {token}");
    let enc: String = url::form_urlencoded::byte_serialize(room.as_bytes()).collect();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let txn_id = format!("lm_{now_utc}_{nanos}");
    let payload = json!({
        "msgtype": "m.text",
        "body": full_body,
    })
    .to_string();
    let resp = http
        .put_json(
            &format!("{base}/_matrix/client/v3/rooms/{enc}/send/m.room.message/{txn_id}"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Could not send Matrix message: {e}"))?;
    if resp.status >= 400 {
        return Err(format!("Matrix send rejected (HTTP {}).", resp.status));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let ev_id = val
        .get("event_id")
        .and_then(Value::as_str)
        .unwrap_or(&txn_id)
        .to_string();
    let sender_name = user_id
        .strip_prefix('@')
        .and_then(|s| s.split(':').next())
        .filter(|s| !s.is_empty())
        .unwrap_or("You")
        .to_string();
    Ok(PassthroughMessageDto {
        id: ev_id,
        room_id: room.to_string(),
        sender_id: user_id,
        sender_name,
        thread_email_ref: extract_email_ref(&full_body),
        body: full_body,
        created_at: now_utc,
    })
}

// ---------------------------------------------------------------------------
// Microsoft 365 Teams (Graph /v1.0/me/chats)
// ---------------------------------------------------------------------------

pub fn teams_list_chats(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<TeamsChatListDto, String> {
    ensure_egress_allowed(writer)?;
    let (_email, token) = crate::ms_graph::load_graph_access_token(writer, account_id, now_utc)?;
    let http = http_for_url("https://graph.microsoft.com", 20)?;
    let auth = format!("Bearer {token}");
    let resp = http
        .get_json(
            "https://graph.microsoft.com/v1.0/me/chats?$top=25&$expand=members",
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Could not load Microsoft Teams chats: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Ok(TeamsChatListDto {
            scope_missing: true,
            detail: Some(
                "This Microsoft account token does not include Teams Chat.Read permission yet — use Open in Teams below."
                    .into(),
            ),
            chats: Vec::new(),
        });
    }
    if resp.status >= 400 {
        return Err(format!("Microsoft Teams returned HTTP {}.", resp.status));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let chats = val
        .get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let id = c.get("id")?.as_str()?.trim();
                    if id.is_empty() {
                        return None;
                    }
                    let topic = c
                        .get("topic")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(scrub_text);
                    let member_names: Vec<String> = c
                        .get("members")
                        .and_then(Value::as_array)
                        .map(|ms| {
                            ms.iter()
                                .filter_map(|m| m.get("displayName").and_then(Value::as_str))
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .take(3)
                                .map(scrub_text)
                                .collect()
                        })
                        .unwrap_or_default();
                    let name = topic.unwrap_or_else(|| {
                        if member_names.is_empty() {
                            "Teams Chat".into()
                        } else {
                            member_names.join(", ")
                        }
                    });
                    let web_url = c
                        .get("webUrl")
                        .and_then(Value::as_str)
                        .and_then(|u| crate::body::validate_external_url(u).ok());
                    Some(PassthroughRoomDto {
                        id: id.to_string(),
                        name,
                        kind: "teams".into(),
                        web_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(TeamsChatListDto {
        scope_missing: false,
        detail: None,
        chats,
    })
}

pub fn teams_chat_feed(
    writer: &lm_store::Writer,
    account_id: i64,
    chat_id: &str,
    now_utc: i64,
) -> Result<PassthroughRoomFeedDto, String> {
    ensure_egress_allowed(writer)?;
    let cid = chat_id.trim();
    if cid.is_empty() {
        return Err("Teams chat ID is required.".into());
    }
    let (_email, token) = crate::ms_graph::load_graph_access_token(writer, account_id, now_utc)?;
    let http = http_for_url("https://graph.microsoft.com", 20)?;
    let auth = format!("Bearer {token}");
    let enc: String = url::form_urlencoded::byte_serialize(cid.as_bytes()).collect();
    let resp = http
        .get_json(
            &format!("https://graph.microsoft.com/v1.0/me/chats/{enc}/messages?$top=30"),
            &[("Authorization", auth.as_str())],
        )
        .map_err(|e| format!("Could not load Teams messages: {e}"))?;
    if resp.status >= 400 {
        return Err(format!("Teams messages error (HTTP {}).", resp.status));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let mut messages: Vec<PassthroughMessageDto> = val
        .get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let id = m.get("id")?.as_str()?.to_string();
                    let raw = m
                        .get("body")
                        .and_then(|b| b.get("content"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let body = strip_simple_html(raw);
                    if body.is_empty() {
                        return None;
                    }
                    let user = m.get("from").and_then(|f| f.get("user"));
                    let sender_id = user
                        .and_then(|u| u.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("teams-user")
                        .to_string();
                    let sender_name = user
                        .and_then(|u| u.get("displayName"))
                        .and_then(Value::as_str)
                        .map(scrub_text)
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "Teams User".into());
                    let created_at = m
                        .get("createdDateTime")
                        .and_then(Value::as_str)
                        .and_then(|s| s.parse::<jiff::Timestamp>().ok())
                        .map(|ts| ts.as_second())
                        .unwrap_or(0);
                    let thread_email_ref = extract_email_ref(&body);
                    Some(PassthroughMessageDto {
                        id,
                        room_id: cid.to_string(),
                        sender_id,
                        sender_name,
                        body,
                        created_at,
                        thread_email_ref,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    messages.reverse();

    let mut members = Vec::new();
    if let Ok(mresp) = http.get_json(
        &format!("https://graph.microsoft.com/v1.0/me/chats/{enc}/members"),
        &[("Authorization", auth.as_str())],
    ) {
        if mresp.status < 300 {
            if let Ok(v) = serde_json::from_str::<Value>(&mresp.body) {
                if let Some(arr) = v.get("value").and_then(Value::as_array) {
                    for mem in arr.iter().take(40) {
                        let id = mem
                            .get("userId")
                            .or_else(|| mem.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let dn = mem
                            .get("displayName")
                            .and_then(Value::as_str)
                            .map(scrub_text)
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| "Member".into());
                        let email = mem
                            .get("email")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        if !id.is_empty() {
                            members.push(PassthroughMemberDto {
                                id,
                                display_name: dn,
                                email,
                            });
                        }
                    }
                }
            }
        }
    }
    Ok(PassthroughRoomFeedDto { messages, members })
}

pub fn teams_send_message(
    writer: &lm_store::Writer,
    account_id: i64,
    chat_id: &str,
    body: &str,
    thread_email_ref: Option<&str>,
    now_utc: i64,
) -> Result<PassthroughMessageDto, String> {
    ensure_egress_allowed(writer)?;
    let cid = chat_id.trim();
    if cid.is_empty() {
        return Err("Teams chat ID is required.".into());
    }
    let full_body = compose_body_with_ref(body, thread_email_ref)?;
    let (email, token) = crate::ms_graph::load_graph_access_token(writer, account_id, now_utc)?;
    let http = http_for_url("https://graph.microsoft.com", 20)?;
    let auth = format!("Bearer {token}");
    let enc: String = url::form_urlencoded::byte_serialize(cid.as_bytes()).collect();
    let payload = json!({
        "body": {
            "contentType": "text",
            "content": full_body,
        }
    })
    .to_string();
    let resp = http
        .post_json(
            &format!("https://graph.microsoft.com/v1.0/me/chats/{enc}/messages"),
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Could not send Teams message: {e}"))?;
    if resp.status >= 400 {
        return Err(format!("Teams send rejected (HTTP {}).", resp.status));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or(Value::Null);
    let id = val
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("sent")
        .to_string();
    Ok(PassthroughMessageDto {
        id,
        room_id: cid.to_string(),
        sender_id: email.clone(),
        sender_name: email,
        thread_email_ref: extract_email_ref(&full_body),
        body: full_body,
        created_at: now_utc,
    })
}

// ---------------------------------------------------------------------------
// Outbound Webhooks (Discord / Slack / Microsoft Teams / Google Chat)
// ---------------------------------------------------------------------------

pub fn webhook_list(writer: &lm_store::Writer) -> Result<Vec<WebhookChannelDto>, String> {
    let cfg = writer
        .write_blocking(|conn| Ok(load_stored(conn)))
        .map_err(|e| e.to_string())?;
    Ok(cfg
        .webhooks
        .into_iter()
        .map(|w| WebhookChannelDto {
            id: w.id,
            name: w.name,
            kind: w.kind,
            open_url: w.open_url,
        })
        .collect())
}

pub fn webhook_save(
    writer: &lm_store::Writer,
    name: &str,
    kind: &str,
    webhook_url: &str,
    open_url: Option<&str>,
    now_utc: i64,
) -> Result<WebhookChannelDto, String> {
    let clean_name = scrub_text(name).trim().to_string();
    if clean_name.is_empty() {
        return Err("Channel name is required.".into());
    }
    let clean_kind = match kind.trim().to_ascii_lowercase().as_str() {
        "discord" | "slack" | "teams" | "google_chat" => kind.trim().to_ascii_lowercase(),
        _ => return Err("Webhook kind must be discord, slack, teams, or google_chat.".into()),
    };
    let valid_hook = validate_https_url(webhook_url)?;
    let valid_open = match open_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(u) => Some(crate::body::validate_external_url(u)?),
        None => None,
    };
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let id = format!("wh_{now_utc}_{nanos}");
    write_secret(&format!("{SECRET_WEBHOOK_PREFIX}{id}"), &valid_hook)?;

    let meta = WebhookChannelMeta {
        id: id.clone(),
        name: clean_name.clone(),
        kind: clean_kind.clone(),
        open_url: valid_open.clone(),
    };
    let meta_db = meta.clone();
    writer
        .write_blocking(move |conn| {
            let mut cfg = load_stored(conn);
            cfg.webhooks.push(meta_db);
            let _ = save_stored(conn, &cfg, now_utc);
            Ok(())
        })
        .map_err(|e| e.to_string())?;

    Ok(WebhookChannelDto {
        id,
        name: clean_name,
        kind: clean_kind,
        open_url: valid_open,
    })
}

pub fn webhook_delete(writer: &lm_store::Writer, id: &str, now_utc: i64) -> Result<(), String> {
    let clean_id = id.trim().to_string();
    delete_secret(&format!("{SECRET_WEBHOOK_PREFIX}{clean_id}"));
    writer
        .write_blocking(move |conn| {
            let mut cfg = load_stored(conn);
            cfg.webhooks.retain(|w| w.id != clean_id);
            let _ = save_stored(conn, &cfg, now_utc);
            Ok(())
        })
        .map_err(|e| e.to_string())
}

pub fn webhook_send(
    writer: &lm_store::Writer,
    id: &str,
    body: &str,
    thread_email_ref: Option<&str>,
) -> Result<(), String> {
    ensure_egress_allowed(writer)?;
    let clean_id = id.trim().to_string();
    let full_body = compose_body_with_ref(body, thread_email_ref)?;
    let cfg = writer
        .write_blocking(|conn| Ok(load_stored(conn)))
        .map_err(|e| e.to_string())?;
    let meta = cfg
        .webhooks
        .iter()
        .find(|w| w.id == clean_id)
        .ok_or_else(|| "Webhook channel not found.".to_string())?;
    let hook_url = read_secret(&format!("{SECRET_WEBHOOK_PREFIX}{clean_id}"))
        .ok_or_else(|| "Webhook secret URL missing from keyring.".to_string())?;
    let valid_hook = validate_https_url(&hook_url)?;
    let http = http_for_url(&valid_hook, 15)?;
    let payload = build_webhook_payload(&meta.kind, &full_body);
    let resp = http
        .post_json(&valid_hook, &[], &payload)
        .map_err(|e| format!("Webhook post failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!("Webhook returned HTTP {}.", resp.status));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Unified Share-to-Chat targets (ReadingPane & CalendarView)
// ---------------------------------------------------------------------------

pub fn list_share_targets(writer: &lm_store::Writer) -> Result<Vec<ChatShareTargetDto>, String> {
    let mut out = Vec::new();
    for wh in webhook_list(writer)? {
        let provider = match wh.kind.as_str() {
            "discord" => "Discord",
            "slack" => "Slack",
            "teams" => "Teams",
            "google_chat" => "Google Chat",
            _ => "Webhook",
        };
        out.push(ChatShareTargetDto {
            target_id: format!("webhook:{}", wh.id),
            label: format!("#{} ({provider})", wh.name),
            kind: wh.kind,
        });
    }
    if let Ok(mcfg) = matrix_get_config(writer) {
        if mcfg.connected {
            if let Ok(rooms) = matrix_list_rooms(writer) {
                for r in rooms {
                    out.push(ChatShareTargetDto {
                        target_id: format!("matrix:{}", r.id),
                        label: format!("#{} (Matrix)", r.name),
                        kind: "matrix".into(),
                    });
                }
            }
        }
    }
    Ok(out)
}

pub fn post_share_target(
    writer: &lm_store::Writer,
    target_id: &str,
    body: &str,
    thread_email_ref: Option<&str>,
    now_utc: i64,
) -> Result<(), String> {
    if let Some(wh_id) = target_id.strip_prefix("webhook:") {
        webhook_send(writer, wh_id, body, thread_email_ref)
    } else if let Some(room_id) = target_id.strip_prefix("matrix:") {
        matrix_send_message(writer, room_id, body, thread_email_ref, now_utc).map(|_| ())
    } else {
        Err("Unsupported share target.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_https_and_rejects_unsafe_urls() {
        assert_eq!(
            validate_https_url("https://matrix.example.org/").unwrap(),
            "https://matrix.example.org"
        );
        assert_eq!(
            validate_https_url("http://127.0.0.1:8008").unwrap(),
            "http://127.0.0.1:8008"
        );
        assert!(validate_https_url("http://evil.example.com").is_err());
        assert!(validate_https_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn extracts_and_validates_email_refs() {
        assert_eq!(
            extract_email_ref("Check this out: amalgative-mail://open?messageId=42 please")
                .as_deref(),
            Some("amalgative-mail://open?messageId=42")
        );
        assert_eq!(extract_email_ref("https://example.com"), None);
        assert!(validate_thread_email_ref(Some("https://evil.com")).is_err());
        assert!(validate_thread_email_ref(Some("amalgative-mail://open?id=1 bad")).is_err());
    }

    #[test]
    fn formats_discord_and_slack_webhook_payloads() {
        let d: Value =
            serde_json::from_str(&build_webhook_payload("discord", "hello world")).unwrap();
        assert_eq!(
            d.get("content").and_then(Value::as_str),
            Some("hello world")
        );
        let s: Value =
            serde_json::from_str(&build_webhook_payload("slack", "hello world")).unwrap();
        assert_eq!(s.get("text").and_then(Value::as_str), Some("hello world"));
    }

    #[test]
    fn parses_matrix_message_and_scrubs_control_chars() {
        let ev = json!({
            "type": "m.room.message",
            "event_id": "$ev1",
            "sender": "@maya:matrix.example.org",
            "origin_server_ts": 1_798_500_000_000i64,
            "content": {
                "msgtype": "m.text",
                "body": "hi\x00\x07\namalgative-mail://open?messageId=99"
            }
        });
        let m = parse_matrix_message(&ev, "!r1:matrix.example.org").unwrap();
        assert_eq!(m.sender_name, "maya");
        assert_eq!(m.body, "hi\namalgative-mail://open?messageId=99");
        assert_eq!(
            m.thread_email_ref.as_deref(),
            Some("amalgative-mail://open?messageId=99")
        );
        assert_eq!(m.created_at, 1_798_500_000);
    }

    #[test]
    fn refuses_passthrough_in_local_only_egress_mode() {
        let dir = tempfile::tempdir().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        {
            let conn = store.conn();
            let mut s = crate::ai::get_ai_settings(conn).unwrap();
            s.egress_mode = "local-only".into();
            let _ = crate::ai::save_ai_settings(conn, s);
        }
        let (writer_task, _reader) = store.split(lm_store::PoolConfig::default()).unwrap();
        let w = writer_task.handle();
        let err = matrix_connect(&w, "https://matrix.example.org", "tok", None, 1000);
        assert!(err.is_err());
        drop(w);
        drop(writer_task);
    }
}
