//! Native JMAP (RFC 8620 / RFC 8621) session discovery and mailbox listing
//! for Fastmail, Stalwart, Cyrus, and compatible JMAP mail servers.
//!
//! Uses `lm_policy::HttpClient` with strict host allowlisting.

use std::time::Duration;

use lm_policy::{EgressMode, EgressPolicy, HostKind, HttpClient};
use lm_secrets::store::BlockingSecretStore;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapMailboxDto {
    pub id: String,
    pub name: String,
    pub role: Option<String>,
    pub total_emails: i64,
    pub unread_emails: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct JmapDiscoveryDto {
    pub account_id: i64,
    pub jmap_account_id: String,
    pub api_url: String,
    pub supports_mail: bool,
    pub mailboxes: Vec<JmapMailboxDto>,
}

#[derive(Debug, Deserialize)]
struct JmapSession {
    #[serde(rename = "apiUrl")]
    api_url: String,
    #[serde(rename = "primaryAccounts", default)]
    primary_accounts: serde_json::Map<String, Value>,
    #[serde(default)]
    capabilities: serde_json::Map<String, Value>,
}

const MAIL_CAP: &str = "urn:ietf:params:jmap:mail";

pub fn default_jmap_session_url(imap_host: &str) -> Option<String> {
    let lower = imap_host.trim().trim_end_matches('.').to_ascii_lowercase();
    if lower.contains("fastmail") {
        return Some("https://api.fastmail.com/jmap/session".to_string());
    }
    if lower.is_empty()
        || lower.contains("gmail.com")
        || lower.contains("icloud.com")
        || lower.contains("mail.me.com")
        || lower.contains("outlook.com")
        || lower.contains("office365.com")
    {
        return None;
    }
    Some(format!("https://{lower}/.well-known/jmap"))
}

pub fn parse_jmap_mailboxes(response: &Value) -> Vec<JmapMailboxDto> {
    let Some(method_res) = response
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|entry| entry.get(0).and_then(Value::as_str) == Some("Mailbox/get"))
        })
    else {
        return Vec::new();
    };
    let Some(list) = method_res
        .get(1)
        .and_then(|o| o.get("list"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.to_string();
            let name = item.get("name")?.as_str()?.to_string();
            let role = item
                .get("role")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let total_emails = item.get("totalEmails").and_then(Value::as_i64).unwrap_or(0);
            let unread_emails = item
                .get("unreadEmails")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            Some(JmapMailboxDto {
                id,
                name,
                role,
                total_emails,
                unread_emails,
            })
        })
        .collect()
}

fn jmap_http_for_url(url_str: &str) -> Result<HttpClient, String> {
    let parsed = url::Url::parse(url_str).map_err(|e| e.to_string())?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "JMAP URL missing host".to_string())?;
    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(host, HostKind::MailOrCalendar)
        .map_err(|e| e.to_string())?;
    HttpClient::new(policy, Duration::from_secs(20)).map_err(|e| e.to_string())
}

pub fn discover_jmap_mailboxes_blocking(
    conn: &Connection,
    account_id: i64,
    session_url_override: Option<&str>,
) -> Result<JmapDiscoveryDto, String> {
    let acct = lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string())?;
    let session_url = match session_url_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(u) => u.to_string(),
        None => default_jmap_session_url(&acct.host).ok_or_else(|| {
            format!(
                "no default JMAP endpoint for {}; supply a custom session URL",
                acct.host
            )
        })?,
    };
    let secret = BlockingSecretStore::open()
        .and_then(|s| s.get(&acct.secret_handle))
        .map_err(|e| format!("failed to load account credential: {e}"))?;
    let auth_header = match secret {
        Some(lm_secrets::record::SecretRecord::Password { password }) => {
            let token = String::from_utf8(password.expose().to_vec())
                .map_err(|_| "credential is not valid UTF-8".to_string())?;
            if acct.host.to_ascii_lowercase().contains("fastmail") && token.starts_with("fmu1-") {
                format!("Bearer {token}")
            } else {
                use base64::Engine as _;
                let user = if acct.username.trim().is_empty() {
                    acct.email.as_str()
                } else {
                    acct.username.as_str()
                };
                let encoded =
                    base64::engine::general_purpose::STANDARD.encode(format!("{user}:{token}"));
                format!("Basic {encoded}")
            }
        }
        Some(lm_secrets::record::SecretRecord::OAuth { .. }) => {
            return Err("JMAP discovery requires an app password or API token".into());
        }
        None => {
            return Err("account credential not found in keyring".into());
        }
    };

    let http = jmap_http_for_url(&session_url)?;
    let resp = http
        .get_json(&session_url, &[("Authorization", auth_header.as_str())])
        .map_err(|e| format!("JMAP session fetch failed: {e}"))?;
    if resp.status == 401 || resp.status == 403 {
        return Err("JMAP authentication failed (401/403)".into());
    }
    if !(200..300).contains(&resp.status) {
        return Err(format!("JMAP session returned HTTP {}", resp.status));
    }
    let session: JmapSession =
        serde_json::from_str(&resp.body).map_err(|e| format!("invalid JMAP session: {e}"))?;
    let supports_mail = session.capabilities.contains_key(MAIL_CAP)
        || session.primary_accounts.contains_key(MAIL_CAP);
    let jmap_account_id = session
        .primary_accounts
        .get(MAIL_CAP)
        .and_then(Value::as_str)
        .ok_or_else(|| "JMAP session does not expose a primary mail account".to_string())?
        .to_string();

    let api_http = jmap_http_for_url(&session.api_url)?;
    let body = json!({
        "using": ["urn:ietf:params:jmap:core", MAIL_CAP],
        "methodCalls": [
            [
                "Mailbox/get",
                {
                    "accountId": jmap_account_id,
                    "properties": ["id", "name", "role", "totalEmails", "unreadEmails"]
                },
                "m0"
            ]
        ]
    });
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    let api_resp = api_http
        .post_json(
            &session.api_url,
            &[("Authorization", auth_header.as_str())],
            &body_str,
        )
        .map_err(|e| format!("JMAP Mailbox/get failed: {e}"))?;
    if !(200..300).contains(&api_resp.status) {
        return Err(format!("JMAP API returned HTTP {}", api_resp.status));
    }
    let parsed: Value =
        serde_json::from_str(&api_resp.body).map_err(|e| format!("invalid JMAP response: {e}"))?;
    let mailboxes = parse_jmap_mailboxes(&parsed);

    Ok(JmapDiscoveryDto {
        account_id,
        jmap_account_id,
        api_url: session.api_url,
        supports_mail,
        mailboxes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_jmap_url_maps_fastmail_and_self_hosted() {
        assert_eq!(
            default_jmap_session_url("imap.fastmail.com").as_deref(),
            Some("https://api.fastmail.com/jmap/session")
        );
        assert_eq!(
            default_jmap_session_url("mail.example.org").as_deref(),
            Some("https://mail.example.org/.well-known/jmap")
        );
        assert_eq!(default_jmap_session_url("imap.gmail.com"), None);
    }

    #[test]
    fn parses_jmap_mailbox_get_response() {
        let sample = json!({
            "methodResponses": [
                [
                    "Mailbox/get",
                    {
                        "list": [
                            { "id": "mb-1", "name": "Inbox", "role": "inbox", "totalEmails": 42, "unreadEmails": 3 },
                            { "id": "mb-2", "name": "Projects", "role": null, "totalEmails": 7, "unreadEmails": 0 }
                        ]
                    },
                    "m0"
                ]
            ]
        });
        let got = parse_jmap_mailboxes(&sample);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].role.as_deref(), Some("inbox"));
        assert_eq!(got[0].unread_emails, 3);
        assert_eq!(got[1].name, "Projects");
        assert_eq!(got[1].role, None);
    }
}
