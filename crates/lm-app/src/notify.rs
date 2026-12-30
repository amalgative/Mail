//! Best-effort desktop notifications (D-Bus on Linux, `osascript` on macOS, WinRT Toast on Windows).

/// Sends a single desktop notification with a 5-second timeout.
#[cfg(target_os = "linux")]
pub async fn send(title: &str, body: &str) -> Result<bool, String> {
    send_linux(title, body, None, None).await
}

/// Convert a JSON desktop-notification `action_payload` into a validated
/// `amalgative-mail://open?...` protocol URI for OS toast activation (e.g. Windows WinRT).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn action_payload_to_launch_uri(payload: Option<&str>) -> Option<String> {
    let raw = payload?.trim();
    if raw.is_empty() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    let kind = val.get("kind")?.as_str()?;
    let mut qs = url::form_urlencoded::Serializer::new(String::new());
    match kind {
        "mail" => {
            qs.append_pair("kind", "mail");
            if let Some(mid) = val.get("messageId").and_then(serde_json::Value::as_i64) {
                qs.append_pair("id", &mid.to_string());
            }
        }
        "calendar" => {
            qs.append_pair("kind", "calendar");
            if let Some(eid) = val.get("eventId").and_then(serde_json::Value::as_i64) {
                qs.append_pair("eventId", &eid.to_string());
            }
            if let Some(st) = val.get("startUtc").and_then(serde_json::Value::as_i64) {
                qs.append_pair("startUtc", &st.to_string());
            }
            if let Some(u) = val
                .get("meetingUrl")
                .and_then(serde_json::Value::as_str)
                .and_then(|s| crate::body::validate_external_url(s).ok())
            {
                qs.append_pair("meetingUrl", &u);
            }
        }
        "tasks" => {
            qs.append_pair("kind", "tasks");
        }
        _ => return None,
    }
    Some(format!("amalgative-mail://open?{}", qs.finish()))
}

/// Sends a desktop notification and, when clicked (D-Bus `ActionInvoked` on Linux or
/// `amalgative-mail://` protocol activation on Windows), focuses Amalgative Mail and
/// opens the target message, calendar event, or task list.
pub async fn send_with_action(
    app: tauri::AppHandle,
    title: &str,
    body: &str,
    action_payload: Option<String>,
) -> Result<bool, String> {
    #[cfg(target_os = "linux")]
    {
        send_linux(title, body, Some(app), action_payload).await
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        send_windows(title, body, action_payload.as_deref()).await
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (app, action_payload);
        send(title, body).await
    }
}

#[cfg(target_os = "linux")]
async fn send_linux(
    title: &str,
    body: &str,
    app: Option<tauri::AppHandle>,
    action_payload: Option<String>,
) -> Result<bool, String> {
    use std::collections::HashMap;
    use std::future::poll_fn;
    use std::time::Duration;
    use tauri::{Emitter, Manager};
    use zbus::export::futures_core::Stream;

    let conn = match zbus::Connection::session().await {
        Ok(c) => c,
        Err(_) => return Ok(false),
    };

    let watch_arg = action_payload.filter(|p| !p.trim().is_empty());
    let stream = if app.is_some() && watch_arg.is_some() {
        zbus::MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .interface("org.freedesktop.Notifications")
            .ok()
            .and_then(|b| b.member("ActionInvoked").ok())
            .map(|b| (b.build(), conn.clone()))
    } else {
        None
    };

    let sig_rx = match stream {
        Some((rule, c)) => zbus::MessageStream::for_match_rule(rule, &c, Some(8))
            .await
            .ok(),
        None => None,
    };

    let hints: HashMap<&str, zbus::zvariant::Value<'_>> = HashMap::new();
    let actions: Vec<&str> = if sig_rx.is_some() {
        vec!["default", "Open"]
    } else {
        Vec::new()
    };
    let res: Result<u32, zbus::Error> = conn
        .call_method(
            Some("org.freedesktop.Notifications"),
            "/org/freedesktop/Notifications",
            Some("org.freedesktop.Notifications"),
            "Notify",
            &(
                "Amalgative Mail",
                0u32,
                "mail-unread",
                title,
                body,
                actions,
                hints,
                5000i32,
            ),
        )
        .await
        .and_then(|msg| msg.body().deserialize());

    match res {
        Ok(notif_id) => {
            if let (Some(rx), Some(app), Some(arg)) = (sig_rx, app, watch_arg) {
                tokio::spawn(async move {
                    let wait = async move {
                        let mut rx = Box::pin(rx);
                        while let Some(item) = poll_fn(|cx| rx.as_mut().poll_next(cx)).await {
                            let Ok(msg) = item else { continue };
                            let body = msg.body();
                            let parsed = body.deserialize::<(u32, String)>();
                            let Ok((id, act)) = parsed else {
                                continue;
                            };
                            if id == notif_id && act == "default" {
                                if let Some(win) = app.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                                let _ = app.emit("notify:clicked", arg);
                                break;
                            }
                        }
                    };
                    let _ = tokio::time::timeout(Duration::from_secs(60), wait).await;
                });
            }
            Ok(true)
        }
        Err(_) => Ok(false),
    }
}

#[cfg(target_os = "macos")]
pub async fn send(title: &str, body: &str) -> Result<bool, String> {
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!(
        "display notification \"{}\" with title \"{}\"",
        esc(body),
        esc(title)
    );
    let ok = std::process::Command::new("osascript")
        .args(["-e", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    Ok(ok)
}

#[cfg(target_os = "windows")]
fn ensure_windows_protocol_registered() {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::sync::Once;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    static REG_ONCE: Once = Once::new();
    REG_ONCE.call_once(|| {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let cmd_val = format!("\"{}\" \"%1\"", exe.display());
        let base_key = r"HKCU\Software\Classes\amalgative-mail";
        let cmd_key = r"HKCU\Software\Classes\amalgative-mail\shell\open\command";
        for args in [
            vec!["add", base_key, "/ve", "/d", "URL:Amalgative Mail", "/f"],
            vec!["add", base_key, "/v", "URL Protocol", "/d", "", "/f"],
            vec!["add", cmd_key, "/ve", "/d", &cmd_val, "/f"],
        ] {
            let _ = Command::new("reg")
                .args(&args)
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    });
}

#[cfg(target_os = "windows")]
pub async fn send(title: &str, body: &str) -> Result<bool, String> {
    send_windows(title, body, None).await
}

#[cfg(target_os = "windows")]
async fn send_windows(
    title: &str,
    body: &str,
    action_payload: Option<&str>,
) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let launch_uri = action_payload_to_launch_uri(action_payload).unwrap_or_default();
    if !launch_uri.is_empty() {
        ensure_windows_protocol_registered();
    }
    let script = r#"
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $t = [System.Security.SecurityElement]::Escape($env:AM_NOTIFY_TITLE)
  $b = [System.Security.SecurityElement]::Escape($env:AM_NOTIFY_BODY)
  $u = $env:AM_NOTIFY_LAUNCH
  if ($u -and $u.Length -gt 0) {
    $ue = [System.Security.SecurityElement]::Escape($u)
    $toastOpen = "<toast activationType='protocol' launch='$ue'>"
  } else {
    $toastOpen = "<toast>"
  }
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("$toastOpen<visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual></toast>")
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('com.amalgative.mail').Show($toast)
  exit 0
} catch {
  exit 1
}
"#;
    let ok = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .env("AM_NOTIFY_TITLE", title)
        .env("AM_NOTIFY_BODY", body)
        .env("AM_NOTIFY_LAUNCH", &launch_uri)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    Ok(ok)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub async fn send(_title: &str, _body: &str) -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_payload_converts_to_safe_launch_uri() {
        assert_eq!(
            action_payload_to_launch_uri(Some(r#"{"kind":"mail","messageId":42}"#)).as_deref(),
            Some("amalgative-mail://open?kind=mail&id=42")
        );
        assert_eq!(
            action_payload_to_launch_uri(Some(r#"{"kind":"tasks"}"#)).as_deref(),
            Some("amalgative-mail://open?kind=tasks")
        );
        let cal = action_payload_to_launch_uri(Some(
            r#"{"kind":"calendar","eventId":7,"startUtc":1798500000,"meetingUrl":"https://meet.jit.si/demo"}"#,
        ))
        .unwrap();
        assert!(
            cal.starts_with("amalgative-mail://open?kind=calendar&eventId=7&startUtc=1798500000")
        );
        assert!(cal.contains("meetingUrl=https%3A%2F%2Fmeet.jit.si%2Fdemo"));

        let bad_url = action_payload_to_launch_uri(Some(
            r#"{"kind":"calendar","eventId":7,"meetingUrl":"javascript:alert(1)"}"#,
        ))
        .unwrap();
        assert!(!bad_url.contains("javascript"));
        assert_eq!(
            action_payload_to_launch_uri(Some(r#"{"kind":"unknown"}"#)),
            None
        );
        assert_eq!(action_payload_to_launch_uri(None), None);
    }
}
