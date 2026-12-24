//! Multi-provider Automatic Replies (Out of Office) engine:
//! 1. Gmail Vacation API (`users.settings.vacation` via Google OAuth `gmail.settings.basic`).
//! 2. JMAP `VacationResponse` (RFC 8621 §8 — Fastmail, Stalwart, Cyrus).
//! 3. ManageSieve (RFC 5804 + RFC 5230 `vacation`, strict STARTTLS upgrade via `lm-tls`).
//! 4. Amalgative Server 24/7 Relay (self-hosted `/mail/auto-reply` for DreamHost, iCloud, IMAP).
//! 5. Client-Side RFC 3834 Auto-Reply (universal local fallback with loop & cooldown guards).
//!
//! Exchange / Microsoft 365 Graph `/me/mailboxSettings` lives in `crate::ms_graph`.

use std::io::{BufRead, BufReader, Write};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use lm_oauth::providers::Kind;
use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::record::SecretRecord;
use lm_sync::account::{Security, Submission};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const GMAIL_API_HOST: &str = "gmail.googleapis.com";
const GMAIL_VACATION_URL: &str = "https://gmail.googleapis.com/gmail/v1/users/me/settings/vacation";
const JMAP_CAP_MAIL: &str = "urn:ietf:params:jmap:mail";
const JMAP_CAP_CORE: &str = "urn:ietf:params:jmap:core";
const JMAP_CAP_VACATION: &str = "urn:ietf:params:jmap:vacationresponse";
const FASTMAIL_JMAP_SESSION: &str = "https://api.fastmail.com/jmap/session";
const DEFAULT_SIEVE_SCRIPT_NAME: &str = "amalgative-ooo";
const MAX_SIEVE_BYTES: usize = 64 * 1024;
const MAX_AUTO_REPLY_AGE_SECS: i64 = 7 * 86_400;

fn kv_key_jmap_url(account_id: i64) -> String {
    format!("auto_reply.jmap_url.{account_id}")
}

fn kv_key_sieve_cfg(account_id: i64) -> String {
    format!("auto_reply.sieve_cfg.{account_id}")
}

fn kv_get(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM app_kv WHERE key = ?1", [key], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty())
}

fn kv_set(conn: &Connection, key: &str, value: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO app_kv (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value.trim(), now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn percent_encode_query(s: &str) -> String {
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

fn url_host(raw: &str) -> Result<String, String> {
    let parsed = url::Url::parse(raw).map_err(|e| format!("invalid URL '{raw}': {e}"))?;
    if parsed.scheme() != "https" {
        return Err(format!("URL must use https://: {raw}"));
    }
    parsed
        .host_str()
        .map(str::to_string)
        .ok_or_else(|| format!("URL has no host: {raw}"))
}

fn is_fastmail_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    h == "fastmail.com"
        || h.ends_with(".fastmail.com")
        || h == "messagingengine.com"
        || h.ends_with(".messagingengine.com")
}

// ---------------------------------------------------------------------------
// Exported IPC DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AutoReplyCapabilitiesDto {
    pub account_id: i64,
    pub email: String,
    /// `"exchange" | "gmail_oauth" | "jmap" | "imap"`
    pub provider_kind: String,
    pub supports_exchange: bool,
    pub supports_gmail_vacation: bool,
    pub supports_jmap_vacation: bool,
    pub supports_amalgative_server: bool,
    pub amalgative_server_url: String,
    pub default_jmap_url: String,
    pub default_sieve_host: String,
    pub default_sieve_port: u16,
    pub supports_client_auto_reply: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct GmailVacationDto {
    pub enable_auto_reply: bool,
    pub response_subject: String,
    pub response_body_plain_text: String,
    pub restrict_to_contacts: bool,
    pub restrict_to_domain: bool,
    pub start_time_ms: Option<i64>,
    pub end_time_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapVacationDto {
    pub session_url: String,
    pub is_enabled: bool,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub subject: String,
    pub text_body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct SieveVacationDto {
    pub host: String,
    pub port: u16,
    pub enabled: bool,
    pub days: u32,
    pub subject: String,
    pub body: String,
    pub script_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeServerAutoReplyDto {
    pub configured: bool,
    pub email: String,
    pub enabled: bool,
    pub start_utc: Option<i64>,
    pub end_utc: Option<i64>,
    pub subject: String,
    pub body: String,
    pub cooldown_days: i64,
    pub contacts_only: bool,
    pub has_credentials: bool,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub replied_count: i64,
    pub last_poll_at: Option<i64>,
    pub last_error: Option<String>,
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeServerAutoReplyInput {
    pub account_id: i64,
    pub enabled: bool,
    pub start_utc: Option<i64>,
    pub end_utc: Option<i64>,
    pub subject: String,
    pub body: String,
    pub cooldown_days: i64,
    pub contacts_only: bool,
    pub sync_credentials: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct ClientAutoReplyDto {
    pub account_id: i64,
    pub enabled: bool,
    pub enabled_at: i64,
    pub start_utc: Option<i64>,
    pub end_utc: Option<i64>,
    pub subject: String,
    pub body: String,
    pub cooldown_days: i64,
    pub contacts_only: bool,
    pub replied_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSieveCfg {
    host: String,
    port: u16,
    #[serde(default = "default_sieve_script_name")]
    script_name: String,
}

fn default_sieve_script_name() -> String {
    DEFAULT_SIEVE_SCRIPT_NAME.to_string()
}

// ---------------------------------------------------------------------------
// Capabilities detection
// ---------------------------------------------------------------------------

pub fn get_capabilities(
    conn: &Connection,
    account_id: i64,
) -> Result<AutoReplyCapabilitiesDto, String> {
    let acc = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
    let host_kind = lm_oauth::providers::for_imap_host(&acc.host);
    let supports_exchange = host_kind == Some(Kind::Microsoft);

    let has_oauth_token = lm_sync::driver::KeyringCredentials::open()
        .ok()
        .and_then(|k| k.0.get(&acc.secret_handle).ok().flatten())
        .is_some_and(|r| matches!(r, SecretRecord::OAuth { .. }));

    let supports_gmail_vacation = host_kind == Some(Kind::Google) && has_oauth_token;
    let is_fastmail = is_fastmail_host(&acc.host);

    let saved_jmap = kv_get(conn, &kv_key_jmap_url(account_id));
    let default_jmap_url = saved_jmap.unwrap_or_else(|| {
        if is_fastmail {
            FASTMAIL_JMAP_SESSION.to_string()
        } else {
            format!("https://{}/.well-known/jmap", acc.host.trim())
        }
    });

    let (default_sieve_host, default_sieve_port) = kv_get(conn, &kv_key_sieve_cfg(account_id))
        .and_then(|s| serde_json::from_str::<StoredSieveCfg>(&s).ok())
        .map(|c| (c.host, c.port))
        .unwrap_or_else(|| (acc.host.clone(), 4190));

    let (supports_amalgative_server, amalgative_server_url) =
        match crate::amalgative::server_connection(conn) {
            Ok((url, _)) => (true, url),
            Err(_) => (false, String::new()),
        };

    let provider_kind = if supports_exchange {
        "exchange"
    } else if supports_gmail_vacation {
        "gmail_oauth"
    } else if is_fastmail {
        "jmap"
    } else {
        "imap"
    }
    .to_string();

    Ok(AutoReplyCapabilitiesDto {
        account_id,
        email: acc.email,
        provider_kind,
        supports_exchange,
        supports_gmail_vacation,
        supports_jmap_vacation: true,
        supports_amalgative_server,
        amalgative_server_url,
        default_jmap_url,
        default_sieve_host,
        default_sieve_port,
        supports_client_auto_reply: true,
    })
}

// ---------------------------------------------------------------------------
// Engine 1 — Gmail Vacation API
// ---------------------------------------------------------------------------

fn build_gmail_http() -> Result<HttpClient, String> {
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(GMAIL_API_HOST, HostKind::Service)
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(30)).map_err(|e| e.to_string())
}

pub(crate) fn load_google_access_token(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<(String, String), String> {
    let account = writer
        .write_blocking(move |conn| Ok(lm_sync::setup::load_one(conn, account_id)))
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

    if lm_oauth::providers::for_imap_host(&account.host) != Some(Kind::Google) {
        return Err("Account is not configured as a Gmail / Google Workspace account.".into());
    }

    let keyring = lm_sync::driver::KeyringCredentials::open()
        .map_err(|e| format!("could not open keyring: {e}"))?;
    let record = keyring
        .0
        .get(&account.secret_handle)
        .map_err(|e| format!("could not read credential from keyring: {e}"))?
        .ok_or_else(|| "No credential stored for this account; sign in again.".to_string())?;

    let access_token = match record {
        SecretRecord::OAuth {
            access,
            refresh,
            expires_at,
            ..
        } => {
            if lm_oauth::refresh_due(expires_at, now_utc) {
                let provider = writer
                    .write_blocking(|conn| {
                        Ok(crate::oauth_ipc::resolve_provider(
                            Some(conn),
                            Kind::Google,
                        ))
                    })
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| {
                        "No Google OAuth client id is configured. Add it in Settings → OAuth & Exchange."
                            .to_string()
                    })?;
                let auth_host = provider
                    .token_url
                    .split("://")
                    .nth(1)
                    .and_then(|r| r.split('/').next())
                    .unwrap_or("oauth2.googleapis.com");
                let auth_policy = EgressPolicy::new(EgressMode::Configured)
                    .with(auth_host, HostKind::Service)
                    .map_err(|e| e.to_string())?;
                let auth_http = HttpClient::new(auth_policy, Duration::from_secs(30))
                    .map_err(|e| e.to_string())?;
                let refreshed = lm_oauth::refresh(&auth_http, &provider, &refresh, now_utc)
                    .map_err(|e| format!("Google OAuth refresh failed: {e}"))?;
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
                "Gmail Vacation API requires Google OAuth (this account uses an App Password). Use Amalgative Server (24/7) or Client-Side Auto-Reply instead."
                    .into(),
            )
        }
    };
    Ok((account.email, access_token))
}

fn parse_json_i64_flexible(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

pub fn parse_gmail_vacation(val: &Value) -> GmailVacationDto {
    GmailVacationDto {
        enable_auto_reply: val
            .get("enableAutoReply")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        response_subject: val
            .get("responseSubject")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        response_body_plain_text: val
            .get("responseBodyPlainText")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        restrict_to_contacts: val
            .get("restrictToContacts")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        restrict_to_domain: val
            .get("restrictToDomain")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        start_time_ms: parse_json_i64_flexible(val.get("startTime")),
        end_time_ms: parse_json_i64_flexible(val.get("endTime")),
    }
}

pub fn build_gmail_vacation_payload(cfg: &GmailVacationDto) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("enableAutoReply".into(), json!(cfg.enable_auto_reply));
    obj.insert("responseSubject".into(), json!(cfg.response_subject));
    obj.insert(
        "responseBodyPlainText".into(),
        json!(cfg.response_body_plain_text),
    );
    obj.insert("restrictToContacts".into(), json!(cfg.restrict_to_contacts));
    obj.insert("restrictToDomain".into(), json!(cfg.restrict_to_domain));
    if let Some(st) = cfg.start_time_ms {
        obj.insert("startTime".into(), json!(st.to_string()));
    }
    if let Some(et) = cfg.end_time_ms {
        obj.insert("endTime".into(), json!(et.to_string()));
    }
    Value::Object(obj)
}

pub fn get_gmail_vacation_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    now_utc: i64,
) -> Result<GmailVacationDto, String> {
    let (_email, token) = load_google_access_token(writer, account_id, now_utc)?;
    let http = build_gmail_http()?;
    let auth = format!("Bearer {token}");
    let resp = http
        .get_json(GMAIL_VACATION_URL, &[("Authorization", auth.as_str())])
        .map_err(|e| format!("Gmail vacation fetch failed: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Err(format!(
            "Gmail vacation permission denied (HTTP {}). Click Re-consent on this Google account in Settings → Accounts to grant the gmail.settings.basic scope, or use Amalgative Server / Client-Side Auto-Reply.",
            resp.status
        ));
    }
    if resp.status >= 400 {
        return Err(format!(
            "Gmail vacation error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Gmail vacation JSON: {e}"))?;
    Ok(parse_gmail_vacation(&parsed))
}

pub fn set_gmail_vacation_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    cfg: &GmailVacationDto,
    now_utc: i64,
) -> Result<GmailVacationDto, String> {
    let (_email, token) = load_google_access_token(writer, account_id, now_utc)?;
    let http = build_gmail_http()?;
    let auth = format!("Bearer {token}");
    let payload = build_gmail_vacation_payload(cfg).to_string();
    let resp = http
        .put_json(
            GMAIL_VACATION_URL,
            &[("Authorization", auth.as_str())],
            &payload,
        )
        .map_err(|e| format!("Gmail vacation update failed: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Err(format!(
            "Gmail vacation update denied (HTTP {}). Click Re-consent on this Google account in Settings → Accounts to grant gmail.settings.basic, or use Amalgative Server / Client-Side Auto-Reply.",
            resp.status
        ));
    }
    if resp.status >= 400 {
        return Err(format!(
            "Gmail vacation update error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let parsed: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Gmail vacation response JSON: {e}"))?;
    Ok(parse_gmail_vacation(&parsed))
}

// ---------------------------------------------------------------------------
// Engine 2 — JMAP VacationResponse (RFC 8621 §8)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JmapSessionInfo {
    pub api_url: String,
    pub account_id: String,
}

pub fn parse_jmap_session(val: &Value) -> Result<JmapSessionInfo, String> {
    let caps = val.get("capabilities").and_then(Value::as_object);
    if !caps.is_some_and(|c| c.contains_key(JMAP_CAP_VACATION)) {
        return Err(
            "This JMAP server does not advertise urn:ietf:params:jmap:vacationresponse.".into(),
        );
    }
    let api_url = val
        .get("apiUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("JMAP session missing apiUrl")?
        .to_string();
    let account_id = val
        .get("primaryAccounts")
        .and_then(|p| p.get(JMAP_CAP_MAIL))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("JMAP session missing primaryAccounts[urn:ietf:params:jmap:mail]")?
        .to_string();
    Ok(JmapSessionInfo {
        api_url,
        account_id,
    })
}

pub fn build_jmap_vacation_get(jmap_account_id: &str) -> Value {
    json!({
        "using": [JMAP_CAP_CORE, JMAP_CAP_VACATION],
        "methodCalls": [
            ["VacationResponse/get", { "accountId": jmap_account_id, "ids": ["singleton"] }, "c0"]
        ]
    })
}

pub fn parse_jmap_vacation_get(val: &Value, session_url: &str) -> Result<JmapVacationDto, String> {
    let calls = val
        .get("methodResponses")
        .and_then(Value::as_array)
        .ok_or("invalid JMAP response: missing methodResponses")?;
    for call in calls {
        let Some(arr) = call.as_array() else {
            continue;
        };
        let name = arr.first().and_then(Value::as_str).unwrap_or("");
        if name == "error" {
            let desc = arr
                .get(1)
                .and_then(|e| e.get("description").or_else(|| e.get("type")))
                .and_then(Value::as_str)
                .unwrap_or("unknown JMAP error");
            return Err(format!("JMAP error: {desc}"));
        }
        if name == "VacationResponse/get" {
            let item = arr
                .get(1)
                .and_then(|r| r.get("list"))
                .and_then(Value::as_array)
                .and_then(|list| list.first())
                .cloned()
                .unwrap_or_else(|| json!({}));
            return Ok(JmapVacationDto {
                session_url: session_url.to_string(),
                is_enabled: item
                    .get("isEnabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                from_date: item
                    .get("fromDate")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned),
                to_date: item
                    .get("toDate")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned),
                subject: item
                    .get("subject")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                text_body: item
                    .get("textBody")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            });
        }
    }
    Err("JMAP response did not include VacationResponse/get".into())
}

pub fn build_jmap_vacation_set(jmap_account_id: &str, cfg: &JmapVacationDto) -> Value {
    let mut patch = serde_json::Map::new();
    patch.insert("isEnabled".into(), json!(cfg.is_enabled));
    patch.insert("subject".into(), json!(cfg.subject));
    patch.insert("textBody".into(), json!(cfg.text_body));
    patch.insert(
        "fromDate".into(),
        cfg.from_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    patch.insert(
        "toDate".into(),
        cfg.to_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    json!({
        "using": [JMAP_CAP_CORE, JMAP_CAP_VACATION],
        "methodCalls": [
            [
                "VacationResponse/set",
                {
                    "accountId": jmap_account_id,
                    "update": { "singleton": Value::Object(patch) }
                },
                "c0"
            ]
        ]
    })
}

fn load_jmap_auth_header(
    writer: &lm_store::Writer,
    account_id: i64,
) -> Result<(String, String), String> {
    let account = writer
        .write_blocking(move |conn| Ok(lm_sync::setup::load_one(conn, account_id)))
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let keyring = lm_sync::driver::KeyringCredentials::open()
        .map_err(|e| format!("could not open keyring: {e}"))?;
    let record = keyring
        .0
        .get(&account.secret_handle)
        .map_err(|e| format!("could not read credential from keyring: {e}"))?
        .ok_or_else(|| "No credential stored for this account.".to_string())?;
    let auth = match record {
        SecretRecord::Password { password } => {
            let pw = String::from_utf8_lossy(password.expose()).into_owned();
            if pw.starts_with("fmu1-") {
                format!("Bearer {pw}")
            } else {
                let raw = format!("{}:{}", account.username, pw);
                format!("Basic {}", B64.encode(raw.as_bytes()))
            }
        }
        SecretRecord::OAuth { access, .. } => {
            let tok = String::from_utf8_lossy(access.expose()).into_owned();
            format!("Bearer {tok}")
        }
    };
    Ok((account.host, auth))
}

fn fetch_jmap_session(session_url: &str, auth: &str) -> Result<JmapSessionInfo, String> {
    let mut current = session_url.trim().to_string();
    let mut last_resp = None;
    for attempt in 0..2 {
        let host = url_host(&current)?;
        let policy = EgressPolicy::new(EgressMode::Configured)
            .with(&host, HostKind::Service)
            .map_err(|e| e.to_string())?;
        let http = HttpClient::new(policy, Duration::from_secs(20)).map_err(|e| e.to_string())?;
        let resp = http
            .get_json(&current, &[("Authorization", auth)])
            .map_err(|e| format!("JMAP session request failed: {e}"))?;
        if matches!(resp.status, 301 | 302 | 307 | 308) && attempt == 0 {
            if let Some(loc) = resp.location.as_deref() {
                let base = url::Url::parse(&current).map_err(|e| e.to_string())?;
                let next = base.join(loc).map_err(|e| e.to_string())?;
                current = next.to_string();
                continue;
            }
        }
        last_resp = Some(resp);
        break;
    }
    let resp = last_resp.ok_or("JMAP session fetch produced no response")?;
    if resp.status == 401 || resp.status == 403 {
        return Err(format!(
            "JMAP authentication failed (HTTP {}). Check your username, app password, or JMAP API token.",
            resp.status
        ));
    }
    if resp.status >= 400 {
        return Err(format!(
            "JMAP session error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let val: Value =
        serde_json::from_str(&resp.body).map_err(|e| format!("invalid JMAP session JSON: {e}"))?;
    parse_jmap_session(&val)
}

pub fn get_jmap_vacation_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    session_url_override: Option<String>,
    now_utc: i64,
) -> Result<JmapVacationDto, String> {
    let (host, auth) = load_jmap_auth_header(writer, account_id)?;
    let saved_url = writer
        .write_blocking(move |conn| Ok(kv_get(conn, &kv_key_jmap_url(account_id))))
        .map_err(|e| e.to_string())?;
    let session_url = session_url_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(saved_url)
        .unwrap_or_else(|| {
            if is_fastmail_host(&host) {
                FASTMAIL_JMAP_SESSION.to_string()
            } else {
                format!("https://{}/.well-known/jmap", host.trim())
            }
        });
    let session = fetch_jmap_session(&session_url, &auth)?;
    let api_host = url_host(&session.api_url)?;
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(&api_host, HostKind::Service)
        .map_err(|e| e.to_string())?;
    let http = HttpClient::new(policy, Duration::from_secs(20)).map_err(|e| e.to_string())?;
    let body = build_jmap_vacation_get(&session.account_id).to_string();
    let resp = http
        .post_json(&session.api_url, &[("Authorization", auth.as_str())], &body)
        .map_err(|e| format!("JMAP VacationResponse/get failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "JMAP VacationResponse/get error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let val: Value =
        serde_json::from_str(&resp.body).map_err(|e| format!("invalid JMAP JSON: {e}"))?;
    let dto = parse_jmap_vacation_get(&val, &session_url)?;
    let url_save = session_url;
    let _ = writer.write_blocking(move |conn| {
        let _ = kv_set(conn, &kv_key_jmap_url(account_id), &url_save, now_utc);
        Ok(())
    });
    Ok(dto)
}

pub fn set_jmap_vacation_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    cfg: &JmapVacationDto,
    now_utc: i64,
) -> Result<JmapVacationDto, String> {
    let (_host, auth) = load_jmap_auth_header(writer, account_id)?;
    let session_url = cfg.session_url.trim().to_string();
    let session = fetch_jmap_session(&session_url, &auth)?;
    let api_host = url_host(&session.api_url)?;
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(&api_host, HostKind::Service)
        .map_err(|e| e.to_string())?;
    let http = HttpClient::new(policy, Duration::from_secs(20)).map_err(|e| e.to_string())?;
    let body = build_jmap_vacation_set(&session.account_id, cfg).to_string();
    let resp = http
        .post_json(&session.api_url, &[("Authorization", auth.as_str())], &body)
        .map_err(|e| format!("JMAP VacationResponse/set failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "JMAP VacationResponse/set error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let val: Value =
        serde_json::from_str(&resp.body).map_err(|e| format!("invalid JMAP JSON: {e}"))?;
    if let Some(calls) = val.get("methodResponses").and_then(Value::as_array) {
        for call in calls {
            let Some(arr) = call.as_array() else {
                continue;
            };
            let name = arr.first().and_then(Value::as_str).unwrap_or("");
            if name == "error" {
                let desc = arr
                    .get(1)
                    .and_then(|e| e.get("description").or_else(|| e.get("type")))
                    .and_then(Value::as_str)
                    .unwrap_or("unknown JMAP error");
                return Err(format!("JMAP error: {desc}"));
            }
            if name == "VacationResponse/set" {
                if let Some(not_upd) = arr
                    .get(1)
                    .and_then(|r| r.get("notUpdated"))
                    .and_then(|nu| nu.get("singleton"))
                {
                    let desc = not_upd
                        .get("description")
                        .or_else(|| not_upd.get("type"))
                        .and_then(Value::as_str)
                        .unwrap_or("update rejected");
                    return Err(format!("JMAP rejected vacation update: {desc}"));
                }
            }
        }
    }
    let url_save = session_url.clone();
    let _ = writer.write_blocking(move |conn| {
        let _ = kv_set(conn, &kv_key_jmap_url(account_id), &url_save, now_utc);
        Ok(())
    });
    Ok(cfg.clone())
}

// ---------------------------------------------------------------------------
// Engine 3 — ManageSieve (RFC 5804 + RFC 5230 Sieve `vacation`)
// ---------------------------------------------------------------------------

fn sieve_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' | '\n' => out.push(' '),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn sieve_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(n) = chars.next() {
                out.push(n);
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Build an RFC 5230 Sieve `vacation` script with RFC 5228 dot-stuffing.
pub fn build_sieve_vacation_script(days: u32, subject: &str, body: &str) -> String {
    let d = days.clamp(1, 90);
    let mut s = String::from("require [\"vacation\"];\r\n");
    s.push_str(&format!("vacation :days {d}"));
    if !subject.trim().is_empty() {
        s.push_str(&format!(" :subject {}", sieve_quote(subject.trim())));
    }
    s.push_str(" text:\r\n");
    let norm = body.replace("\r\n", "\n").replace('\r', "\n");
    for line in norm.split('\n') {
        if line.starts_with('.') {
            s.push('.');
        }
        s.push_str(line);
        s.push_str("\r\n");
    }
    s.push_str(".\r\n;\r\n");
    s
}

/// Parse `:days`, `:subject`, and dot-unstuffed `text:` body from a Sieve vacation script.
pub fn parse_sieve_vacation_script(src: &str) -> (u32, String, String) {
    let mut days = 7u32;
    let mut subject = String::new();
    let mut body = String::new();

    if let Some(idx) = src.find(":days") {
        let rest = src[idx + 5..].trim_start();
        let num: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(parsed) = num.parse::<u32>() {
            days = parsed.clamp(1, 90);
        }
    }
    if let Some(idx) = src.find(":subject") {
        let rest = src[idx + 8..].trim_start();
        if let Some(after_q) = rest.strip_prefix('"') {
            let mut raw = String::new();
            let mut escaped = false;
            for c in after_q.chars() {
                if escaped {
                    raw.push('\\');
                    raw.push(c);
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == '"' {
                    break;
                } else {
                    raw.push(c);
                }
            }
            subject = sieve_unescape(&raw);
        }
    }
    if let Some(idx) = src.find("text:") {
        let after = &src[idx + 5..];
        let after_nl = after
            .strip_prefix("\r\n")
            .or_else(|| after.strip_prefix('\n'))
            .unwrap_or(after);
        let mut lines = Vec::new();
        for raw_line in after_nl.split('\n') {
            let line = raw_line.trim_end_matches('\r');
            if line == "." {
                break;
            }
            if let Some(stripped) = line.strip_prefix('.') {
                lines.push(stripped);
            } else {
                lines.push(line);
            }
        }
        body = lines.join("\n");
    }
    (days, subject, body)
}

#[derive(Debug, Clone)]
struct SieveResponse {
    lines: Vec<String>,
    ok: bool,
    status_line: String,
    caps: Vec<String>,
}

fn read_sieve_literal<R: BufRead>(r: &mut R, len: usize) -> Result<String, String> {
    if len > MAX_SIEVE_BYTES {
        return Err("ManageSieve literal exceeds 64 KiB limit".into());
    }
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf)
        .map_err(|e| format!("ManageSieve literal read error: {e}"))?;
    let mut crlf = String::new();
    let _ = r.read_line(&mut crlf);
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn parse_sieve_literal_len(line: &str) -> Option<usize> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let inner = trimmed.strip_prefix('{')?.strip_suffix('}')?;
    let digits = inner.strip_suffix('+').unwrap_or(inner);
    digits.parse::<usize>().ok()
}

fn read_sieve_response<R: BufRead>(r: &mut R) -> Result<SieveResponse, String> {
    let mut lines = Vec::new();
    let mut caps = Vec::new();
    let mut line = String::new();
    loop {
        line.clear();
        let n = r
            .read_line(&mut line)
            .map_err(|e| format!("ManageSieve read failed: {e}"))?;
        if n == 0 {
            return Err("ManageSieve connection closed unexpectedly".into());
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        let upper = trimmed.to_ascii_uppercase();
        if upper == "OK" || upper.starts_with("OK ") || upper.starts_with("OK\t") {
            return Ok(SieveResponse {
                lines,
                ok: true,
                status_line: trimmed.to_string(),
                caps,
            });
        }
        if upper == "NO" || upper.starts_with("NO ") || upper == "BYE" || upper.starts_with("BYE ")
        {
            return Ok(SieveResponse {
                lines,
                ok: false,
                status_line: trimmed.to_string(),
                caps,
            });
        }
        if let Some(len) = parse_sieve_literal_len(trimmed) {
            let lit = read_sieve_literal(r, len)?;
            lines.push(lit);
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('"') {
            let end_q = rest.find('"').unwrap_or(rest.len());
            caps.push(rest[..end_q].to_ascii_uppercase());
        }
        lines.push(trimmed.to_string());
    }
}

fn sieve_send<W: Write>(w: &mut W, line: &str) -> Result<(), String> {
    w.write_all(line.as_bytes())
        .and_then(|_| w.write_all(b"\r\n"))
        .and_then(|_| w.flush())
        .map_err(|e| format!("ManageSieve write failed: {e}"))
}

fn sieve_parse_listscripts(lines: &[String]) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    for line in lines {
        let t = line.trim();
        let Some(after_q) = t.strip_prefix('"') else {
            continue;
        };
        let mut name = String::new();
        let mut escaped = false;
        let mut rest = "";
        for (i, c) in after_q.char_indices() {
            if escaped {
                name.push(c);
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                rest = &after_q[i + 1..];
                break;
            } else {
                name.push(c);
            }
        }
        let active = rest.trim().eq_ignore_ascii_case("ACTIVE");
        out.push((name, active));
    }
    out
}

fn sieve_send_io<S: std::io::Read + Write>(
    io: &mut BufReader<S>,
    line: &str,
) -> Result<(), String> {
    sieve_send(io.get_mut(), line)
}

fn sieve_session_get<S: std::io::Read + Write>(
    io: &mut BufReader<S>,
    user: &str,
    pass: &str,
    script_name: &str,
) -> Result<(bool, u32, String, String), String> {
    let sasl = B64.encode(format!("\0{user}\0{pass}").as_bytes());
    sieve_send_io(
        io,
        &format!("AUTHENTICATE \"PLAIN\" {}", sieve_quote(&sasl)),
    )?;
    let auth_resp = read_sieve_response(io)?;
    if !auth_resp.ok {
        return Err(format!(
            "ManageSieve authentication failed: {}",
            auth_resp.status_line
        ));
    }
    sieve_send_io(io, "LISTSCRIPTS")?;
    let list_resp = read_sieve_response(io)?;
    if !list_resp.ok {
        return Err(format!(
            "ManageSieve LISTSCRIPTS failed: {}",
            list_resp.status_line
        ));
    }
    let scripts = sieve_parse_listscripts(&list_resp.lines);
    let found = scripts.iter().find(|(n, _)| n == script_name);
    let active = found.is_some_and(|(_, a)| *a);
    let (days, subject, body) = if found.is_some() {
        sieve_send_io(io, &format!("GETSCRIPT {}", sieve_quote(script_name)))?;
        let get_resp = read_sieve_response(io)?;
        if get_resp.ok {
            let src = get_resp.lines.join("\n");
            parse_sieve_vacation_script(&src)
        } else {
            (7, String::new(), String::new())
        }
    } else {
        (7, String::new(), String::new())
    };
    let _ = sieve_send_io(io, "LOGOUT");
    Ok((active, days, subject, body))
}

fn sieve_session_set<S: std::io::Read + Write>(
    io: &mut BufReader<S>,
    user: &str,
    pass: &str,
    cfg: &SieveVacationDto,
) -> Result<(), String> {
    let sasl = B64.encode(format!("\0{user}\0{pass}").as_bytes());
    sieve_send_io(
        io,
        &format!("AUTHENTICATE \"PLAIN\" {}", sieve_quote(&sasl)),
    )?;
    let auth_resp = read_sieve_response(io)?;
    if !auth_resp.ok {
        return Err(format!(
            "ManageSieve authentication failed: {}",
            auth_resp.status_line
        ));
    }
    if cfg.enabled {
        let script = build_sieve_vacation_script(cfg.days, &cfg.subject, &cfg.body);
        sieve_send_io(
            io,
            &format!(
                "PUTSCRIPT {} {{{}+}}",
                sieve_quote(&cfg.script_name),
                script.len()
            ),
        )?;
        let w = io.get_mut();
        w.write_all(script.as_bytes())
            .and_then(|_| w.write_all(b"\r\n"))
            .and_then(|_| w.flush())
            .map_err(|e| format!("ManageSieve PUTSCRIPT write failed: {e}"))?;
        let put_resp = read_sieve_response(io)?;
        if !put_resp.ok {
            return Err(format!(
                "ManageSieve PUTSCRIPT rejected: {}",
                put_resp.status_line
            ));
        }
        sieve_send_io(io, &format!("SETACTIVE {}", sieve_quote(&cfg.script_name)))?;
        let act_resp = read_sieve_response(io)?;
        if !act_resp.ok {
            return Err(format!(
                "ManageSieve SETACTIVE failed: {}",
                act_resp.status_line
            ));
        }
    } else {
        sieve_send_io(io, "LISTSCRIPTS")?;
        let list_resp = read_sieve_response(io)?;
        if list_resp.ok {
            let is_ours_active = sieve_parse_listscripts(&list_resp.lines)
                .into_iter()
                .any(|(n, a)| n == cfg.script_name && a);
            if is_ours_active {
                sieve_send_io(io, "SETACTIVE \"\"")?;
                let act_resp = read_sieve_response(io)?;
                if !act_resp.ok {
                    return Err(format!(
                        "ManageSieve deactivate failed: {}",
                        act_resp.status_line
                    ));
                }
            }
        }
    }
    let _ = sieve_send_io(io, "LOGOUT");
    Ok(())
}

fn connect_sieve_starttls(host: &str, port: u16) -> Result<BufReader<lm_tls::TlsStream>, String> {
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(host, HostKind::MailOrCalendar)
        .map_err(|e| e.to_string())?;
    let sock = lm_tls::connect_plaintext(&policy, host, port, Duration::from_secs(15))
        .map_err(|e| format!("ManageSieve connect {host}:{port} failed: {e}"))?;
    let read_clone = sock.try_clone().map_err(|e| e.to_string())?;
    let mut plain_r = BufReader::new(read_clone);
    let mut plain_w = sock.try_clone().map_err(|e| e.to_string())?;

    let greeting = read_sieve_response(&mut plain_r)?;
    if !greeting.caps.iter().any(|c| c == "STARTTLS") {
        return Err(format!(
            "{host}:{port} does not advertise STARTTLS; refusing cleartext ManageSieve authentication."
        ));
    }
    sieve_send(&mut plain_w, "STARTTLS")?;
    let st_resp = read_sieve_response(&mut plain_r)?;
    if !st_resp.ok {
        return Err(format!(
            "ManageSieve STARTTLS refused: {}",
            st_resp.status_line
        ));
    }
    drop(plain_r);
    drop(plain_w);

    let tls_cfg = lm_tls::client_config(&[]).map_err(|e| e.to_string())?;
    let tls_stream = lm_tls::upgrade(sock, host, tls_cfg)
        .map_err(|e| format!("ManageSieve TLS handshake failed: {e}"))?;
    let mut io = BufReader::new(tls_stream);
    // RFC 5804 §2.2: server re-sends capability response after STARTTLS.
    let _post_tls = read_sieve_response(&mut io)?;
    io.get_mut().flush().ok();
    Ok(io)
}

fn load_sieve_password(
    writer: &lm_store::Writer,
    account_id: i64,
) -> Result<(String, String, String), String> {
    let acc = writer
        .write_blocking(move |conn| Ok(lm_sync::setup::load_one(conn, account_id)))
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let keyring = lm_sync::driver::KeyringCredentials::open()
        .map_err(|e| format!("could not open keyring: {e}"))?;
    let record = keyring
        .0
        .get(&acc.secret_handle)
        .map_err(|e| format!("could not read credential: {e}"))?
        .ok_or_else(|| "No password stored for this account.".to_string())?;
    let pass = match record {
        SecretRecord::Password { password } => {
            String::from_utf8_lossy(password.expose()).into_owned()
        }
        SecretRecord::OAuth { .. } => {
            return Err(
                "ManageSieve requires a password/app-password account (OAuth is not supported for ManageSieve PLAIN)."
                    .into(),
            )
        }
    };
    Ok((acc.host, acc.username, pass))
}

pub fn get_sieve_vacation_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    host_override: Option<String>,
    port_override: Option<u16>,
    script_name_override: Option<String>,
    now_utc: i64,
) -> Result<SieveVacationDto, String> {
    let (acc_host, user, pass) = load_sieve_password(writer, account_id)?;
    let saved = writer
        .write_blocking(move |conn| {
            Ok(kv_get(conn, &kv_key_sieve_cfg(account_id))
                .and_then(|s| serde_json::from_str::<StoredSieveCfg>(&s).ok()))
        })
        .map_err(|e| e.to_string())?;
    let host = host_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| saved.as_ref().map(|c| c.host.clone()))
        .unwrap_or(acc_host);
    let port = port_override
        .or_else(|| saved.as_ref().map(|c| c.port))
        .unwrap_or(4190);
    let script_name = script_name_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| saved.as_ref().map(|c| c.script_name.clone()))
        .unwrap_or_else(default_sieve_script_name);

    let mut io = connect_sieve_starttls(&host, port)?;
    let (enabled, days, subject, body) = sieve_session_get(&mut io, &user, &pass, &script_name)?;
    let save_cfg = StoredSieveCfg {
        host: host.clone(),
        port,
        script_name: script_name.clone(),
    };
    let _ = writer.write_blocking(move |conn| {
        if let Ok(json) = serde_json::to_string(&save_cfg) {
            let _ = kv_set(conn, &kv_key_sieve_cfg(account_id), &json, now_utc);
        }
        Ok(())
    });
    Ok(SieveVacationDto {
        host,
        port,
        enabled,
        days,
        subject,
        body,
        script_name,
    })
}

pub fn set_sieve_vacation_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
    cfg: &SieveVacationDto,
    now_utc: i64,
) -> Result<SieveVacationDto, String> {
    let (_acc_host, user, pass) = load_sieve_password(writer, account_id)?;
    let host = cfg.host.trim().to_string();
    if host.is_empty() {
        return Err("ManageSieve host is required.".into());
    }
    let port = if cfg.port == 0 { 4190 } else { cfg.port };
    let script_name = if cfg.script_name.trim().is_empty() {
        default_sieve_script_name()
    } else {
        cfg.script_name.trim().to_string()
    };
    let normalized = SieveVacationDto {
        host: host.clone(),
        port,
        enabled: cfg.enabled,
        days: cfg.days.clamp(1, 90),
        subject: cfg.subject.clone(),
        body: cfg.body.clone(),
        script_name: script_name.clone(),
    };
    let mut io = connect_sieve_starttls(&host, port)?;
    sieve_session_set(&mut io, &user, &pass, &normalized)?;
    let save_cfg = StoredSieveCfg {
        host,
        port,
        script_name,
    };
    let _ = writer.write_blocking(move |conn| {
        if let Ok(json) = serde_json::to_string(&save_cfg) {
            let _ = kv_set(conn, &kv_key_sieve_cfg(account_id), &json, now_utc);
        }
        Ok(())
    });
    Ok(normalized)
}

// ---------------------------------------------------------------------------
// Engine 4 — Amalgative Server 24/7 Relay (self-hosted `/mail/auto-reply`)
// ---------------------------------------------------------------------------

pub fn parse_amalgative_server_auto_reply(
    val: &Value,
    fallback_email: &str,
) -> AmalgativeServerAutoReplyDto {
    let imap = val.get("imap");
    let smtp = val.get("smtp");
    AmalgativeServerAutoReplyDto {
        configured: val
            .get("configured")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        email: val
            .get("email")
            .and_then(Value::as_str)
            .unwrap_or(fallback_email)
            .to_string(),
        enabled: val.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        start_utc: parse_json_i64_flexible(val.get("startUtc")),
        end_utc: parse_json_i64_flexible(val.get("endUtc")),
        subject: val
            .get("subject")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        body: val
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        cooldown_days: parse_json_i64_flexible(val.get("cooldownDays")).unwrap_or(7),
        contacts_only: val
            .get("contactsOnly")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        has_credentials: val
            .get("hasCredentials")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        imap_host: imap
            .and_then(|o| o.get("host"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        imap_port: imap
            .and_then(|o| parse_json_i64_flexible(o.get("port")))
            .unwrap_or(993) as u16,
        smtp_host: smtp
            .and_then(|o| o.get("host"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        smtp_port: smtp
            .and_then(|o| parse_json_i64_flexible(o.get("port")))
            .unwrap_or(465) as u16,
        replied_count: parse_json_i64_flexible(val.get("repliedCount")).unwrap_or(0),
        last_poll_at: parse_json_i64_flexible(val.get("lastPollAt")),
        last_error: val
            .get("lastError")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned),
        updated_at: parse_json_i64_flexible(val.get("updatedAt")),
    }
}

fn security_label(sec: Security) -> &'static str {
    match sec {
        Security::ImplicitTls => "implicit",
        Security::StartTls => "starttls",
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_amalgative_server_auto_reply_payload(
    email: &str,
    display_name: &str,
    input: &AmalgativeServerAutoReplyInput,
    imap_host: &str,
    imap_port: u16,
    imap_tls: Security,
    imap_user: &str,
    smtp_host: &str,
    smtp_port: u16,
    smtp_tls: Security,
    smtp_user: &str,
    password_opt: Option<&str>,
    allowed_contacts: Option<&[String]>,
) -> Value {
    let mut imap_obj = json!({
        "host": imap_host,
        "port": imap_port,
        "tls": security_label(imap_tls),
        "username": imap_user,
    });
    let mut smtp_obj = json!({
        "host": smtp_host,
        "port": smtp_port,
        "tls": security_label(smtp_tls),
        "username": smtp_user,
    });
    if let Some(pw) = password_opt {
        imap_obj["password"] = json!(pw);
        smtp_obj["password"] = json!(pw);
    }
    let mut payload = json!({
        "email": email,
        "displayName": display_name,
        "enabled": input.enabled,
        "startUtc": input.start_utc,
        "endUtc": input.end_utc,
        "subject": input.subject,
        "body": input.body,
        "cooldownDays": input.cooldown_days.clamp(1, 90),
        "contactsOnly": input.contacts_only,
        "imap": imap_obj,
        "smtp": smtp_obj,
    });
    if let Some(contacts) = allowed_contacts {
        payload["allowedContacts"] = json!(contacts);
    }
    payload
}

pub fn get_amalgative_server_auto_reply_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
) -> Result<AmalgativeServerAutoReplyDto, String> {
    let (base, token, email) = writer
        .write_blocking(move |conn| {
            Ok((|| -> Result<(String, String, String), String> {
                let (base, token) = crate::amalgative::server_connection(conn)?;
                let acc = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
                Ok((base, token, acc.email))
            })())
        })
        .map_err(|e| e.to_string())??;
    let http = crate::amalgative::http_for_server_url(&base, 25)?;
    let auth = format!("Bearer {token}");
    let url = format!(
        "{base}/mail/auto-reply?email={}",
        percent_encode_query(&email)
    );
    let resp = http
        .get_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| format!("Amalgative Server auto-reply fetch failed: {e}"))?;
    if resp.status == 404 {
        return Ok(AmalgativeServerAutoReplyDto {
            configured: false,
            email,
            enabled: false,
            start_utc: None,
            end_utc: None,
            subject: String::new(),
            body: String::new(),
            cooldown_days: 7,
            contacts_only: false,
            has_credentials: false,
            imap_host: String::new(),
            imap_port: 993,
            smtp_host: String::new(),
            smtp_port: 465,
            replied_count: 0,
            last_poll_at: None,
            last_error: None,
            updated_at: None,
        });
    }
    if resp.status == 403 || resp.status == 501 {
        return Err(
            "24/7 Mail Auto-Reply is only available on self-hosted Amalgative Server (not Cloud)."
                .into(),
        );
    }
    if resp.status >= 400 {
        return Err(format!(
            "Amalgative Server auto-reply error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let val: Value = serde_json::from_str(&resp.body)
        .map_err(|e| format!("invalid Amalgative Server auto-reply JSON: {e}"))?;
    Ok(parse_amalgative_server_auto_reply(&val, &email))
}

pub fn set_amalgative_server_auto_reply_blocking(
    writer: &lm_store::Writer,
    input: &AmalgativeServerAutoReplyInput,
) -> Result<AmalgativeServerAutoReplyDto, String> {
    let account_id = input.account_id;
    let contacts_only = input.contacts_only;
    let (base, token, acc, display_name, sub, contacts) = writer
        .write_blocking(move |conn| {
            Ok((|| -> Result<_, String> {
                let (base, token) = crate::amalgative::server_connection(conn)?;
                let acc = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
                let display_name: String = conn
                    .query_row(
                        "SELECT display_name FROM accounts WHERE id = ?1",
                        [account_id],
                        |r| r.get(0),
                    )
                    .unwrap_or_else(|_| acc.email.clone());
                let sub = Submission::load(conn, account_id)
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| {
                        "This account has no outgoing SMTP server configured.".to_string()
                    })?;
                let contacts = if contacts_only {
                    let mut stmt = conn
                        .prepare(
                            "SELECT DISTINCT LOWER(value) FROM contact_addresses
                              WHERE kind = 'email' AND value LIKE '%@%'",
                        )
                        .map_err(|e| e.to_string())?;
                    let list = stmt
                        .query_map([], |r| r.get::<_, String>(0))
                        .map_err(|e| e.to_string())?
                        .filter_map(Result::ok)
                        .collect::<Vec<_>>();
                    Some(list)
                } else {
                    None
                };
                Ok((base, token, acc, display_name, sub, contacts))
            })())
        })
        .map_err(|e| e.to_string())??;

    let password_opt = if input.sync_credentials {
        let keyring = lm_sync::driver::KeyringCredentials::open()
            .map_err(|e| format!("could not open OS keyring: {e}"))?;
        let record = keyring
            .0
            .get(&acc.secret_handle)
            .map_err(|e| format!("could not read account password from keyring: {e}"))?
            .ok_or_else(|| "No password stored for this account.".to_string())?;
        match record {
            SecretRecord::Password { password } => {
                Some(String::from_utf8_lossy(password.expose()).into_owned())
            }
            SecretRecord::OAuth { .. } => {
                return Err(
                    "Amalgative Server 24/7 relay uses IMAP/SMTP passwords. Use Exchange or Gmail server-side tabs for OAuth accounts, or create an app password."
                        .into(),
                );
            }
        }
    } else {
        None
    };

    let payload = build_amalgative_server_auto_reply_payload(
        &acc.email,
        &display_name,
        input,
        &acc.host,
        acc.port,
        acc.security,
        &acc.username,
        &sub.host,
        sub.port,
        sub.security,
        &sub.username,
        password_opt.as_deref(),
        contacts.as_deref(),
    )
    .to_string();

    let http = crate::amalgative::http_for_server_url(&base, 25)?;
    let auth = format!("Bearer {token}");
    let url = format!("{base}/mail/auto-reply");
    let resp = http
        .put_json(&url, &[("Authorization", auth.as_str())], &payload)
        .map_err(|e| format!("Amalgative Server auto-reply save failed: {e}"))?;
    if resp.status == 404 || resp.status == 403 || resp.status == 501 {
        return Err(format!(
            "Amalgative Server does not expose PUT /mail/auto-reply yet (HTTP {}). Update your self-hosted Amalgative Server with the 24/7 auto-reply endpoint.",
            resp.status
        ));
    }
    if resp.status >= 400 {
        return Err(format!(
            "Amalgative Server auto-reply save error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or_else(|_| json!({}));
    Ok(parse_amalgative_server_auto_reply(&val, &acc.email))
}

pub fn delete_amalgative_server_auto_reply_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
) -> Result<(), String> {
    let (base, token, email) = writer
        .write_blocking(move |conn| {
            Ok((|| -> Result<(String, String, String), String> {
                let (base, token) = crate::amalgative::server_connection(conn)?;
                let acc = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
                Ok((base, token, acc.email))
            })())
        })
        .map_err(|e| e.to_string())??;
    let http = crate::amalgative::http_for_server_url(&base, 20)?;
    let auth = format!("Bearer {token}");
    let url = format!(
        "{base}/mail/auto-reply?email={}",
        percent_encode_query(&email)
    );
    let resp = http
        .delete_json(&url, &[("Authorization", auth.as_str())])
        .map_err(|e| format!("Amalgative Server auto-reply delete failed: {e}"))?;
    if resp.status >= 400 && resp.status != 404 {
        return Err(format!(
            "Amalgative Server auto-reply delete error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    Ok(())
}

pub fn reset_amalgative_server_auto_reply_log_blocking(
    writer: &lm_store::Writer,
    account_id: i64,
) -> Result<usize, String> {
    let (base, token, email) = writer
        .write_blocking(move |conn| {
            Ok((|| -> Result<(String, String, String), String> {
                let (base, token) = crate::amalgative::server_connection(conn)?;
                let acc = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
                Ok((base, token, acc.email))
            })())
        })
        .map_err(|e| e.to_string())??;
    let http = crate::amalgative::http_for_server_url(&base, 20)?;
    let auth = format!("Bearer {token}");
    let url = format!("{base}/mail/auto-reply/reset-log");
    let body = json!({ "email": email }).to_string();
    let resp = http
        .post_json(&url, &[("Authorization", auth.as_str())], &body)
        .map_err(|e| format!("Amalgative Server reset-log failed: {e}"))?;
    if resp.status >= 400 {
        return Err(format!(
            "Amalgative Server reset-log error (HTTP {}): {}",
            resp.status,
            resp.body.chars().take(240).collect::<String>()
        ));
    }
    let val: Value = serde_json::from_str(&resp.body).unwrap_or_else(|_| json!({}));
    Ok(parse_json_i64_flexible(val.get("cleared")).unwrap_or(0) as usize)
}

// ---------------------------------------------------------------------------
// Engine 5 — Client-Side RFC 3834 Auto-Reply (local fallback for any account)
// ---------------------------------------------------------------------------

pub fn get_client_auto_reply(
    conn: &Connection,
    account_id: i64,
) -> Result<ClientAutoReplyDto, String> {
    let replied_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM client_auto_reply_log WHERE account_id = ?1",
            [account_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let row = conn
        .query_row(
            "SELECT enabled, enabled_at, start_utc, end_utc, subject, body, cooldown_days, contacts_only
               FROM client_auto_replies
              WHERE account_id = ?1",
            [account_id],
            |r| {
                Ok(ClientAutoReplyDto {
                    account_id,
                    enabled: r.get::<_, i64>(0)? != 0,
                    enabled_at: r.get(1)?,
                    start_utc: r.get(2)?,
                    end_utc: r.get(3)?,
                    subject: r.get(4)?,
                    body: r.get(5)?,
                    cooldown_days: r.get(6)?,
                    contacts_only: r.get::<_, i64>(7)? != 0,
                    replied_count,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(row.unwrap_or(ClientAutoReplyDto {
        account_id,
        enabled: false,
        enabled_at: 0,
        start_utc: None,
        end_utc: None,
        subject: String::new(),
        body: String::new(),
        cooldown_days: 7,
        contacts_only: false,
        replied_count,
    }))
}

pub fn set_client_auto_reply(
    conn: &Connection,
    cfg: &ClientAutoReplyDto,
    now: i64,
) -> Result<ClientAutoReplyDto, String> {
    let prev: Option<(i64, i64)> = conn
        .query_row(
            "SELECT enabled, enabled_at FROM client_auto_replies WHERE account_id = ?1",
            [cfg.account_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let enabled_at = if cfg.enabled {
        match prev {
            Some((1, existing_at)) if existing_at > 0 => existing_at,
            _ => now,
        }
    } else {
        0
    };
    let cooldown_days = cfg.cooldown_days.clamp(1, 90);
    conn.execute(
        "INSERT INTO client_auto_replies
            (account_id, enabled, enabled_at, start_utc, end_utc, subject, body, cooldown_days, contacts_only, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(account_id) DO UPDATE SET
            enabled = excluded.enabled,
            enabled_at = excluded.enabled_at,
            start_utc = excluded.start_utc,
            end_utc = excluded.end_utc,
            subject = excluded.subject,
            body = excluded.body,
            cooldown_days = excluded.cooldown_days,
            contacts_only = excluded.contacts_only,
            updated_at = excluded.updated_at",
        params![
            cfg.account_id,
            i64::from(cfg.enabled),
            enabled_at,
            cfg.start_utc,
            cfg.end_utc,
            cfg.subject.trim(),
            cfg.body,
            cooldown_days,
            i64::from(cfg.contacts_only),
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    get_client_auto_reply(conn, cfg.account_id)
}

pub fn clear_client_auto_reply_log(conn: &Connection, account_id: i64) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM client_auto_reply_log WHERE account_id = ?1",
        [account_id],
    )
    .map_err(|e| e.to_string())
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn is_automated_local_part(addr: &str) -> bool {
    let Some((local, _)) = addr.split_once('@') else {
        return true;
    };
    let l = local.to_ascii_lowercase();
    const BLOCKED: &[&str] = &[
        "noreply",
        "no-reply",
        "no_reply",
        "donotreply",
        "do-not-reply",
        "do_not_reply",
        "mailer-daemon",
        "postmaster",
        "bounce",
        "bounces",
        "notifications",
        "notification",
        "automated",
        "auto-reply",
        "autoreply",
        "daemon",
        "listserv",
        "majordomo",
    ];
    BLOCKED.iter().any(|p| {
        l == *p
            || l.starts_with(&format!("{p}+"))
            || l.starts_with(&format!("{p}-"))
            || l.starts_with(&format!("{p}."))
    })
}

/// RFC 3834 loop-prevention check. Returns `Some(bare_recipient_email)` iff it is
/// safe to auto-reply to this message.
pub fn should_auto_reply(
    own_email: &str,
    sender_addr: &str,
    raw_headers: &[(String, String)],
) -> Option<String> {
    if let Some(auto_sub) = header_value(raw_headers, "auto-submitted") {
        let v = auto_sub.trim().to_ascii_lowercase();
        if !v.is_empty() && v != "no" {
            return None;
        }
    }
    if let Some(prec) = header_value(raw_headers, "precedence") {
        let v = prec.trim().to_ascii_lowercase();
        if matches!(
            v.as_str(),
            "bulk" | "junk" | "list" | "auto_reply" | "autoreply"
        ) {
            return None;
        }
    }
    const SUPPRESS_HEADERS: &[&str] = &[
        "x-auto-response-suppress",
        "auto-response-suppress",
        "x-autoreply",
        "x-autorespond",
        "list-id",
        "list-unsubscribe",
        "list-post",
        "list-owner",
        "list-help",
        "mailing-list",
        "feedback-id",
    ];
    for h in SUPPRESS_HEADERS {
        if header_value(raw_headers, h).is_some_and(|v| !v.trim().is_empty()) {
            return None;
        }
    }
    if let Some(rp) = header_value(raw_headers, "return-path") {
        let t = rp.trim();
        if t.is_empty() || t == "<>" {
            return None;
        }
    }

    let reply_to_candidate = header_value(raw_headers, "reply-to")
        .filter(|v| !v.contains(','))
        .map(crate::compose::extract_bare_email)
        .filter(|s| s.contains('@') && !s.contains(' '));
    let target =
        reply_to_candidate.unwrap_or_else(|| crate::compose::extract_bare_email(sender_addr));
    let target = target.trim().to_ascii_lowercase();
    if target.is_empty() || !target.contains('@') || target.contains(' ') {
        return None;
    }
    if target.eq_ignore_ascii_case(own_email.trim()) {
        return None;
    }
    if is_automated_local_part(&target) {
        return None;
    }
    Some(target)
}

/// Evaluate a newly arrived message in `mailbox_id` for client-side auto-reply.
/// Returns `Ok(true)` if an auto-reply `Submit` operation was enqueued.
pub fn evaluate_on_arrival(
    conn: &Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    mailbox_id: i64,
    now: i64,
) -> Result<bool, String> {
    let role: Option<String> = conn
        .query_row(
            "SELECT role FROM mailboxes WHERE id = ?1",
            [mailbox_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    if role.as_deref() != Some("inbox") {
        return Ok(false);
    }

    let msg_row = conn
        .query_row(
            "SELECT account_id, date_received, sender_addr, subject, message_id_hdr, references_hdr, raw_blob
               FROM messages
              WHERE id = ?1",
            [message_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((account_id, msg_date, sender_addr_opt, subj_opt, msg_id_hdr, refs_hdr, raw_blob)) =
        msg_row
    else {
        return Ok(false);
    };

    let cfg = get_client_auto_reply(conn, account_id)?;
    if !cfg.enabled || cfg.body.trim().is_empty() {
        return Ok(false);
    }
    if let Some(st) = cfg.start_utc {
        if now < st {
            return Ok(false);
        }
    }
    if let Some(et) = cfg.end_utc {
        if now > et {
            return Ok(false);
        }
    }
    // Never reply retroactively to messages received before auto-reply was enabled.
    if cfg.enabled_at > 0 && msg_date < cfg.enabled_at.saturating_sub(60) {
        return Ok(false);
    }
    if now.saturating_sub(msg_date) > MAX_AUTO_REPLY_AGE_SECS {
        return Ok(false);
    }

    let sender_addr = sender_addr_opt.unwrap_or_default();
    let acc_row: Option<(String, String)> = conn
        .query_row(
            "SELECT email, display_name FROM accounts WHERE id = ?1",
            [account_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((own_email, display_name)) = acc_row else {
        return Ok(false);
    };

    let raw_headers = raw_blob
        .and_then(|h| blobs.get(&h).ok())
        .map(|bytes| {
            lm_mime::parse_headers(&bytes, lm_mime::Limits::default())
                .headers
                .into_iter()
                .map(|h| {
                    let (decoded, _) = lm_mime::decode_words(&h.value);
                    (h.name, decoded)
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let Some(target) = should_auto_reply(&own_email, &sender_addr, &raw_headers) else {
        return Ok(false);
    };

    if cfg.contacts_only {
        let is_contact: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM contact_addresses WHERE kind = 'email' AND LOWER(value) = LOWER(?1)",
                [&target],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n > 0)
            .unwrap_or(false);
        if !is_contact {
            return Ok(false);
        }
    }

    let last_replied: Option<i64> = conn
        .query_row(
            "SELECT replied_at FROM client_auto_reply_log WHERE account_id = ?1 AND sender_addr = ?2",
            params![account_id, target],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(prev_at) = last_replied {
        let cooldown_secs = cfg.cooldown_days.clamp(1, 90).saturating_mul(86_400);
        if prev_at.saturating_add(cooldown_secs) > now {
            return Ok(false);
        }
    }

    let from_header = if !display_name.trim().is_empty() && !display_name.contains('<') {
        format!("{} <{own_email}>", display_name.trim())
    } else {
        own_email.clone()
    };
    let reply_subject = if !cfg.subject.trim().is_empty() {
        cfg.subject.trim().to_string()
    } else {
        let orig = subj_opt.unwrap_or_default();
        if orig.to_ascii_lowercase().starts_with("re:") {
            orig
        } else if orig.trim().is_empty() {
            "Auto-Reply: Out of Office".to_string()
        } else {
            format!("Re: {}", orig.trim())
        }
    };
    let mut references = Vec::new();
    if let Some(refs) = refs_hdr {
        references.extend(refs.split_whitespace().map(str::to_string));
    }
    if let Some(ref mid) = msg_id_hdr {
        if !mid.trim().is_empty() {
            references.push(mid.trim().to_string());
        }
    }

    let nonce = lm_blob::hash(format!("ooo|{account_id}|{message_id}|{target}|{now}").as_bytes());
    let env = crate::compose::build_envelope(&from_header, std::slice::from_ref(&target), &[], &[]);
    let raw_msg = crate::compose::build_full_message(
        &crate::compose::ComposeDraft {
            from: from_header,
            to: vec![target.clone()],
            subject: reply_subject,
            body: cfg.body,
            in_reply_to: msg_id_hdr.filter(|s| !s.trim().is_empty()),
            references,
            auto_submitted: Some("auto-replied".into()),
            auto_response_suppress: Some("All".into()),
            ..Default::default()
        },
        now,
        &nonce[..32],
    );

    crate::submit::enqueue_submission_scheduled(
        conn, account_id, &env, &raw_msg, None, now, None, 0,
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO client_auto_reply_log (account_id, sender_addr, source_message_id, replied_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(account_id, sender_addr) DO UPDATE SET
            source_message_id = excluded.source_message_id,
            replied_at = excluded.replied_at",
        params![account_id, target, message_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn gmail_vacation_parse_and_build_handles_string_and_numeric_times() {
        let raw = json!({
            "enableAutoReply": true,
            "responseSubject": "Away",
            "responseBodyPlainText": "Back Monday.",
            "restrictToContacts": true,
            "restrictToDomain": false,
            "startTime": "1735000000000",
            "endTime": 1735600000000i64
        });
        let dto = parse_gmail_vacation(&raw);
        assert!(dto.enable_auto_reply);
        assert_eq!(dto.start_time_ms, Some(1_735_000_000_000));
        assert_eq!(dto.end_time_ms, Some(1_735_600_000_000));
        let built = build_gmail_vacation_payload(&dto);
        assert_eq!(built["startTime"], json!("1735000000000"));
        assert_eq!(built["endTime"], json!("1735600000000"));
        assert_eq!(built["restrictToContacts"], json!(true));
    }

    #[test]
    fn jmap_session_and_vacation_round_trip() {
        let session_json = json!({
            "capabilities": {
                "urn:ietf:params:jmap:core": {},
                "urn:ietf:params:jmap:mail": {},
                "urn:ietf:params:jmap:vacationresponse": {}
            },
            "apiUrl": "https://api.fastmail.com/jmap/api/",
            "primaryAccounts": { "urn:ietf:params:jmap:mail": "u123" }
        });
        let info = parse_jmap_session(&session_json).expect("session");
        assert_eq!(info.account_id, "u123");
        let get_req = build_jmap_vacation_get(&info.account_id);
        assert_eq!(get_req["methodCalls"][0][0], "VacationResponse/get");

        let get_resp = json!({
            "methodResponses": [[
                "VacationResponse/get",
                {
                    "list": [{
                        "id": "singleton",
                        "isEnabled": true,
                        "fromDate": "2026-12-24T00:00:00Z",
                        "toDate": "2026-12-30T00:00:00Z",
                        "subject": "Holiday",
                        "textBody": "Out for holidays"
                    }]
                },
                "c0"
            ]]
        });
        let dto = parse_jmap_vacation_get(&get_resp, FASTMAIL_JMAP_SESSION).expect("dto");
        assert!(dto.is_enabled);
        assert_eq!(dto.subject, "Holiday");
        let set_req = build_jmap_vacation_set("u123", &dto);
        assert_eq!(
            set_req["methodCalls"][0][1]["update"]["singleton"]["isEnabled"],
            json!(true)
        );
    }

    #[test]
    fn sieve_script_build_and_parse_round_trips_quotes_and_dot_stuffing() {
        let script = build_sieve_vacation_script(
            5,
            "Out \"of\" \\ Office",
            "Line 1\n.leading dot\n.\nLine 4",
        );
        assert!(script.contains("require [\"vacation\"];"));
        assert!(script.contains(":days 5"));
        assert!(script.contains("..leading dot\r\n..\r\n"));
        let (days, subject, body) = parse_sieve_vacation_script(&script);
        assert_eq!(days, 5);
        assert_eq!(subject, "Out \"of\" \\ Office");
        assert_eq!(body, "Line 1\n.leading dot\n.\nLine 4");
    }

    #[test]
    fn sieve_dialogue_get_and_set_in_memory() {
        let script = build_sieve_vacation_script(3, "Away", "Back soon");
        let transcript = format!(
            "OK \"SASL\"\r\n\
             \"amalgative-ooo\" ACTIVE\r\nOK\r\n\
             {{{}}}\r\n{}\r\nOK\r\n\
             OK \"LOGOUT\"\r\n",
            script.len(),
            script
        );
        struct MockDuplex {
            r: Cursor<Vec<u8>>,
            w: Vec<u8>,
        }
        impl std::io::Read for MockDuplex {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                self.r.read(buf)
            }
        }
        impl Write for MockDuplex {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.w.write(buf)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let mut io = BufReader::new(MockDuplex {
            r: Cursor::new(transcript.into_bytes()),
            w: Vec::new(),
        });
        let (active, days, subj, body) =
            sieve_session_get(&mut io, "alice", "pw", "amalgative-ooo").expect("get");
        assert!(active);
        assert_eq!(days, 3);
        assert_eq!(subj, "Away");
        assert_eq!(body, "Back soon");
        let sent = String::from_utf8(io.into_inner().w).unwrap();
        assert!(sent.contains("AUTHENTICATE \"PLAIN\""));
        assert!(sent.contains("LISTSCRIPTS"));
        assert!(sent.contains("GETSCRIPT \"amalgative-ooo\""));

        let set_transcript = "OK\r\nOK\r\nOK\r\nOK\r\n";
        let mut io2 = BufReader::new(MockDuplex {
            r: Cursor::new(set_transcript.as_bytes().to_vec()),
            w: Vec::new(),
        });
        sieve_session_set(
            &mut io2,
            "alice",
            "pw",
            &SieveVacationDto {
                host: "mail.example.test".into(),
                port: 4190,
                enabled: true,
                days: 4,
                subject: "Vacation".into(),
                body: "Hello".into(),
                script_name: "amalgative-ooo".into(),
            },
        )
        .expect("set");
        let sent2 = String::from_utf8(io2.into_inner().w).unwrap();
        assert!(sent2.contains("PUTSCRIPT \"amalgative-ooo\""));
        assert!(sent2.contains("SETACTIVE \"amalgative-ooo\""));
    }

    #[test]
    fn amalgative_server_payload_omits_password_unless_sync_credentials() {
        let input_no_pw = AmalgativeServerAutoReplyInput {
            account_id: 1,
            enabled: true,
            start_utc: None,
            end_utc: None,
            subject: "Away".into(),
            body: "Back soon".into(),
            cooldown_days: 7,
            contacts_only: false,
            sync_credentials: false,
        };
        let p1 = build_amalgative_server_auto_reply_payload(
            "alice@dreamhost.example",
            "Alice",
            &input_no_pw,
            "imap.dreamhost.com",
            993,
            Security::ImplicitTls,
            "alice@dreamhost.example",
            "smtp.dreamhost.com",
            465,
            Security::ImplicitTls,
            "alice@dreamhost.example",
            None,
            None,
        );
        assert!(p1["imap"].get("password").is_none());
        assert!(p1["smtp"].get("password").is_none());

        let p2 = build_amalgative_server_auto_reply_payload(
            "alice@dreamhost.example",
            "Alice",
            &input_no_pw,
            "imap.dreamhost.com",
            993,
            Security::ImplicitTls,
            "alice@dreamhost.example",
            "smtp.dreamhost.com",
            465,
            Security::ImplicitTls,
            "alice@dreamhost.example",
            Some("supersecret"),
            Some(&["bob@example.com".into()]),
        );
        assert_eq!(p2["imap"]["password"], json!("supersecret"));
        assert_eq!(p2["smtp"]["password"], json!("supersecret"));
        assert_eq!(p2["allowedContacts"][0], json!("bob@example.com"));

        let parsed = parse_amalgative_server_auto_reply(
            &json!({
                "email": "alice@dreamhost.example",
                "enabled": true,
                "hasCredentials": true,
                "repliedCount": 3,
                "imap": { "host": "imap.dreamhost.com", "port": 993 },
                "smtp": { "host": "smtp.dreamhost.com", "port": 465 }
            }),
            "fallback@example.com",
        );
        assert!(parsed.enabled);
        assert!(parsed.has_credentials);
        assert_eq!(parsed.replied_count, 3);
    }

    #[test]
    fn rfc3834_should_auto_reply_guards_loops_and_bulk_mail() {
        let own = "alice@me.com";
        assert_eq!(
            should_auto_reply(own, "bob@example.com", &[]),
            Some("bob@example.com".into())
        );
        assert_eq!(
            should_auto_reply(
                own,
                "bob@example.com",
                &[("Auto-Submitted".into(), "no".into())]
            ),
            Some("bob@example.com".into())
        );
        assert!(should_auto_reply(
            own,
            "bob@example.com",
            &[("Auto-Submitted".into(), "auto-replied".into())]
        )
        .is_none());
        assert!(should_auto_reply(
            own,
            "bob@example.com",
            &[("Precedence".into(), "bulk".into())]
        )
        .is_none());
        assert!(should_auto_reply(
            own,
            "bob@example.com",
            &[("List-Unsubscribe".into(), "<mailto:unsub@x>".into())]
        )
        .is_none());
        assert!(should_auto_reply(
            own,
            "bob@example.com",
            &[("Return-Path".into(), "<>".into())]
        )
        .is_none());
        assert!(should_auto_reply(
            own,
            "bob@example.com",
            &[("Feedback-ID".into(), "123:mail".into())]
        )
        .is_none());
        assert!(should_auto_reply(own, "noreply@example.com", &[]).is_none());
        assert!(should_auto_reply(own, "mailer-daemon@example.com", &[]).is_none());
        assert!(should_auto_reply(own, "alice@me.com", &[]).is_none());
    }

    #[test]
    fn client_auto_reply_sqlite_enforces_retroactive_cooldown_contacts_and_headers() {
        let dir = std::env::temp_dir().join(format!(
            "lm-auto-reply-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let db = dir.join("store.db");
        let blobs = lm_blob::Blobs::open(dir.join("blobs")).expect("blobs");
        let store = lm_store::Store::open(&db).expect("open store");
        let conn = store.conn();
        conn.execute(
            "INSERT INTO accounts (id, uuid, display_name, email, kind, protocol_config, secret_handle, sync_policy, state, enabled, created_at, updated_at)
             VALUES (1, 'u1', 'Alice', 'alice@me.com', 'imap', '{\"host\":\"imap.mail.me.com\"}', 'acct:1', '{}', '{}', 1, 1, 1);",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO mailboxes (id, account_id, name, path, role, unread_count, total_count)
             VALUES (10, 1, 'INBOX', 'INBOX', 'inbox', 0, 0);",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, subject, sender_addr, sender_display, date_received, message_id_hdr, body_state, created_at, updated_at)
             VALUES (100, 1, 'Old Msg', 'bob@example.com', 'Bob', 900, '<old@example.com>', 'full', 900, 900),
                    (101, 1, 'Fresh Msg', 'bob@example.com', 'Bob', 1_050, '<fresh1@example.com>', 'full', 1_050, 1_050),
                    (102, 1, 'Fresh Again', 'bob@example.com', 'Bob', 1_060, '<fresh2@example.com>', 'full', 1_060, 1_060),
                    (103, 1, 'Stranger', 'stranger@example.com', 'Stranger', 1_070, '<s1@example.com>', 'full', 1_070, 1_070);",
            [],
        )
        .unwrap();

        let saved = set_client_auto_reply(
            conn,
            &ClientAutoReplyDto {
                account_id: 1,
                enabled: true,
                enabled_at: 0,
                start_utc: None,
                end_utc: None,
                subject: String::new(),
                body: "I am away until Tuesday.".into(),
                cooldown_days: 7,
                contacts_only: false,
                replied_count: 0,
            },
            1_000,
        )
        .expect("save");
        assert_eq!(saved.enabled_at, 1_000);

        // Retroactive message before enabled_at is skipped.
        assert!(!evaluate_on_arrival(conn, &blobs, 100, 10, 1_050).expect("old"));
        // Fresh inbox message queues a Submit op with RFC 3834 headers.
        assert!(evaluate_on_arrival(conn, &blobs, 101, 10, 1_055).expect("fresh1"));
        let payload: Vec<u8> = conn
            .query_row(
                "SELECT payload FROM operations WHERE kind = 'Submit' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let text = String::from_utf8_lossy(&payload);
        assert!(text.contains("Auto-Submitted: auto-replied\r\n"), "{text}");
        assert!(text.contains("X-Auto-Response-Suppress: All\r\n"), "{text}");
        assert!(text.contains("Subject: Re: Fresh Msg\r\n"), "{text}");

        // Second message from Bob inside 7-day cooldown is skipped.
        assert!(!evaluate_on_arrival(conn, &blobs, 102, 10, 1_065).expect("fresh2"));

        // Enabling contacts_only blocks Stranger.
        let updated = set_client_auto_reply(
            conn,
            &ClientAutoReplyDto {
                contacts_only: true,
                ..saved
            },
            1_070,
        )
        .unwrap();
        assert_eq!(updated.enabled_at, 1_000, "enabled_at preserved on edit");
        assert!(!evaluate_on_arrival(conn, &blobs, 103, 10, 1_075).expect("stranger"));

        // Clearing dedup log lets Bob receive again.
        assert_eq!(clear_client_auto_reply_log(conn, 1).unwrap(), 1);
        set_client_auto_reply(
            conn,
            &ClientAutoReplyDto {
                contacts_only: false,
                ..updated
            },
            1_080,
        )
        .unwrap();
        assert!(evaluate_on_arrival(conn, &blobs, 102, 10, 1_085).expect("fresh2 after clear"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
