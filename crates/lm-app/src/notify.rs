//! Best-effort desktop notifications (D-Bus on Linux, `osascript` on macOS, WinRT Toast on Windows).

/// Sends a single desktop notification with a 5-second timeout.
#[cfg(target_os = "linux")]
pub async fn send(title: &str, body: &str) -> Result<bool, String> {
    send_linux(title, body, None, None).await
}

/// Sends a desktop notification and, when clicked on Linux D-Bus desktops, focuses the main window
/// and emits `"notify:clicked"` with `action_payload`.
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
    #[cfg(not(target_os = "linux"))]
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
pub async fn send(title: &str, body: &str) -> Result<bool, String> {
    let script = r#"
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $t = [System.Security.SecurityElement]::Escape($env:AM_NOTIFY_TITLE)
  $b = [System.Security.SecurityElement]::Escape($env:AM_NOTIFY_BODY)
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual></toast>")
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
        .env("AM_NOTIFY_TITLE", title)
        .env("AM_NOTIFY_BODY", body)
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
