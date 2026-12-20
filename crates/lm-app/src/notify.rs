//! Best-effort desktop notifications (D-Bus on Linux, `osascript` on macOS, WinRT Toast on Windows).

/// Sends a single desktop notification with a 5-second timeout.
#[cfg(target_os = "linux")]
pub async fn send(title: &str, body: &str) -> Result<bool, String> {
    use std::collections::HashMap;
    let conn = match zbus::Connection::session().await {
        Ok(c) => c,
        Err(_) => return Ok(false),
    };
    let hints: HashMap<&str, zbus::zvariant::Value<'_>> = HashMap::new();
    let actions: Vec<&str> = Vec::new();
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
        Ok(_) => Ok(true),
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
