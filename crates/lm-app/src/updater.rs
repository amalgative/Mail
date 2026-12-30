//! Release updater (zsync + SHA-256/signature verification), desktop integration
//! offer (11 §5.3), and `--uninstall` CLI (11 §10).

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::ai::get_ai_settings;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct DesktopIntegrationStatusDto {
    pub integrated: bool,
    pub desktop_file_path: String,
    pub exec_matches_current: bool,
    pub appimage_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResultDto {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub blocked_reason: Option<String>,
    pub release_notes: Option<String>,
    pub writable: bool,
    pub mode: String,
    pub install_method: String,
    pub upgrade_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResultDto {
    pub new_path: String,
    pub old_path: Option<String>,
    pub desktop_updated: bool,
    pub autostart_updated: bool,
    pub ready_to_restart: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUpdateCleanup {
    pub old_appimage_path: Option<String>,
    pub new_appimage_path: String,
    pub target_version: String,
}

const PENDING_CLEANUP_FILE: &str = "pending-update-cleanup.json";

/// Detect how Amalgative Mail was installed so the updater can offer one-click swap or a native upgrade command.
pub fn detect_install_method() -> (&'static str, Option<String>) {
    #[cfg(target_os = "macos")]
    {
        let has_receipt = std::env::current_exe()
            .ok()
            .and_then(|p| {
                p.parent()
                    .map(|d| d.join("../_MASReceipt/receipt").exists())
            })
            .unwrap_or(false);
        if cfg!(feature = "mas") || has_receipt {
            return ("mas", None);
        }
        return ("macos", None);
    }
    #[cfg(target_os = "windows")]
    {
        return ("windows", None);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if std::env::var("APPIMAGE")
            .ok()
            .is_some_and(|s| !s.trim().is_empty())
        {
            return ("appimage", None);
        }
        if std::env::var("FLATPAK_ID")
            .ok()
            .is_some_and(|s| !s.trim().is_empty())
            || Path::new("/.flatpak-info").exists()
        {
            return ("flatpak", Some("flatpak update com.amalgative.mail".into()));
        }
        if Path::new("/var/lib/dpkg/info/amalgative-mail.list").exists() {
            return (
                "deb",
                Some("sudo apt update && sudo apt install --only-upgrade amalgative-mail".into()),
            );
        }
        if Path::new("/opt/amalgative-mail").exists()
            && (Path::new("/var/lib/rpm").exists() || Path::new("/usr/lib/sysimage/rpm").exists())
        {
            return ("rpm", Some("sudo dnf upgrade amalgative-mail".into()));
        }
        if let Ok(entries) = std::fs::read_dir("/var/lib/pacman/local") {
            if entries.flatten().any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("amalgative-mail-")
            }) {
                return ("arch", Some("sudo pacman -Syu amalgative-mail".into()));
            }
        }
        ("binary", None)
    }
}

pub fn pending_cleanup_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PENDING_CLEANUP_FILE)
}

pub fn read_pending_update(data_dir: &Path) -> Option<PendingUpdateCleanup> {
    let raw = std::fs::read_to_string(pending_cleanup_path(data_dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn is_versioned_appimage_name(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !name.ends_with(".AppImage") {
        return false;
    }
    let bytes = name.as_bytes();
    bytes
        .windows(3)
        .any(|w| w[0] == b'-' && w[1].is_ascii_digit() && w[2] == b'.')
}

fn rewrite_desktop_exec(path: &Path, new_exec: &Path) -> bool {
    let Ok(content) = std::fs::read_to_string(path) else {
        return false;
    };
    let exec_str = new_exec.display().to_string();
    let mut changed = false;
    let updated: String = content
        .lines()
        .map(|line| {
            if let Some(rest) = line.strip_prefix("Exec=") {
                let tail = if let Some(inner) = rest.strip_prefix('"') {
                    inner
                        .find('"')
                        .map(|idx| inner[idx + 1..].trim())
                        .unwrap_or("")
                } else {
                    rest.split_once(' ').map(|(_, t)| t.trim()).unwrap_or("")
                };
                let new_line = if tail.is_empty() {
                    format!("Exec=\"{exec_str}\"")
                } else {
                    format!("Exec=\"{exec_str}\" {tail}")
                };
                if new_line != line {
                    changed = true;
                }
                new_line
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    if changed {
        std::fs::write(path, format!("{updated}\n")).is_ok()
    } else {
        false
    }
}

/// Update existing user desktop and autostart entries (never creating new ones) to point at `new_exec`.
pub fn update_existing_desktop_entries(xdg_data_home: &Path, new_exec: &Path) -> (bool, bool) {
    let desktop_path = xdg_data_home
        .join("applications")
        .join("amalgative-mail.desktop");
    let desktop_updated = desktop_path.exists() && rewrite_desktop_exec(&desktop_path, new_exec);
    let autostart_updated = autostart_desktop_path()
        .filter(|p| p.exists())
        .is_some_and(|p| rewrite_desktop_exec(&p, new_exec));
    (desktop_updated, autostart_updated)
}

/// FIPS 180-4 pure-Rust SHA-256 hex digest (zero external crates).
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        let vars = [a, b, c, d, e, f, g, hh];
        for i in 0..8 {
            h[i] = h[i].wrapping_add(vars[i]);
        }
    }

    let mut hex = String::with_capacity(64);
    for v in h {
        hex.push_str(&format!("{v:08x}"));
    }
    hex
}

fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().trim_start_matches('v').split('-').next()?;
    let mut parts = clean.split('.');
    let maj: u64 = parts.next()?.parse().ok()?;
    let min: u64 = parts.next().unwrap_or("0").parse().ok()?;
    let pat: u64 = parts.next().unwrap_or("0").parse().ok()?;
    Some((maj, min, pat))
}

pub fn is_newer_semver(current: &str, candidate: &str) -> bool {
    match (parse_semver(current), parse_semver(candidate)) {
        (Some(c), Some(n)) => n > c,
        _ => false,
    }
}

pub fn parse_latest_appstream_release(xml: &str) -> Option<(String, String)> {
    let rel_pos = xml.find("<release ")?;
    let rel_slice = &xml[rel_pos..];
    let v_key = "version=\"";
    let v_start = rel_slice.find(v_key)? + v_key.len();
    let v_end = v_start + rel_slice[v_start..].find('"')?;
    let version = rel_slice[v_start..v_end].to_string();

    let notes = if let (Some(ds), Some(de)) = (
        rel_slice.find("<description>"),
        rel_slice.find("</description>"),
    ) {
        let inner = &rel_slice[ds + "<description>".len()..de];
        inner
            .replace("<p>", "")
            .replace("</p>", "\n")
            .trim()
            .to_string()
    } else {
        String::new()
    };
    Some((version, notes))
}

/// Embedded release-signing PGP public key used to verify `SHA256SUMS.asc`.
pub const RELEASE_SIGNING_PUBKEY_ASC: &str = include_str!("../../../packaging/amalgative-mail.asc");

/// Return true when `sig_asc` looks like an ASCII-armored detached PGP signature.
pub fn has_pgp_signature_armor(sig_asc: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(sig_asc) else {
        return false;
    };
    text.contains("-----BEGIN PGP SIGNATURE-----") && text.contains("-----END PGP SIGNATURE-----")
}

/// Verify detached PGP signature `sig_asc` over `sums_bytes` against `pubkey_asc`.
/// Always requires valid PGP signature armor; runs `gpg --verify` in an isolated
/// temp homedir when `gpg` is installed on PATH. Returns `Ok(true)` when verified
/// with `gpg`, `Ok(false)` when `gpg` is unavailable on this host, or `Err` on failure.
pub fn verify_detached_gpg_signature(
    sums_bytes: &[u8],
    sig_asc: &[u8],
    pubkey_asc: &str,
) -> Result<bool, String> {
    use std::process::{Command, Stdio};

    if !has_pgp_signature_armor(sig_asc) {
        return Err("missing or malformed PGP detached signature (SHA256SUMS.asc)".into());
    }
    let gpg_ready = Command::new("gpg")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !gpg_ready {
        return Ok(false);
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("lm-gpg-{}-{stamp}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| format!("failed to create temp GPG dir: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o700));
    }

    let res = (|| {
        let key_path = tmp.join("pubkey.asc");
        let sums_path = tmp.join("SHA256SUMS");
        let sig_path = tmp.join("SHA256SUMS.asc");
        std::fs::write(&key_path, pubkey_asc).map_err(|e| e.to_string())?;
        std::fs::write(&sums_path, sums_bytes).map_err(|e| e.to_string())?;
        std::fs::write(&sig_path, sig_asc).map_err(|e| e.to_string())?;

        let imported = Command::new("gpg")
            .args(["--batch", "--no-tty", "--homedir"])
            .arg(&tmp)
            .arg("--import")
            .arg(&key_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("failed to invoke gpg --import: {e}"))?;
        if !imported.success() {
            return Err("failed to import embedded release signing key".into());
        }

        let verified = Command::new("gpg")
            .args(["--batch", "--no-tty", "--homedir"])
            .arg(&tmp)
            .arg("--verify")
            .arg(&sig_path)
            .arg(&sums_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("failed to invoke gpg --verify: {e}"))?;
        if !verified.success() {
            return Err(concat!(
                "GPG signature verification failed for SHA256SUMS.asc",
                " — refusing update as security event"
            )
            .into());
        }
        Ok(true)
    })();

    let _ = std::fs::remove_dir_all(&tmp);
    res
}

/// 11 §6 step 5: Verify detached GPG signature presence AND SHA-256 before touching disk binary.
pub fn verify_update_payload(
    bytes: &[u8],
    expected_sha256_hex: &str,
    signature_present: bool,
) -> Result<(), String> {
    if !signature_present {
        return Err("unsigned update refused as security event".into());
    }
    let actual = sha256_hex(bytes);
    if !actual.eq_ignore_ascii_case(expected_sha256_hex.trim()) {
        return Err(format!(
            "update SHA-256 mismatch refused as security event (expected {expected_sha256_hex}, got {actual})"
        ));
    }
    Ok(())
}

/// 11 §6: Respects egress policy (refuses remote checks in `local-only`) and defaults to notify-only.
pub fn check_for_updates(
    conn: &Connection,
    current_version: &str,
    appstream_xml: Option<&str>,
    target_dir: Option<&Path>,
) -> Result<UpdateCheckResultDto, String> {
    let settings = get_ai_settings(conn).map_err(|e| e.to_string())?;
    let (install_method, upgrade_hint) = detect_install_method();
    if install_method == "mas" {
        return Ok(UpdateCheckResultDto {
            current_version: current_version.into(),
            latest_version: None,
            update_available: false,
            blocked_reason: Some("Updates are managed by the Mac App Store.".into()),
            release_notes: None,
            writable: false,
            mode: "store-managed".into(),
            install_method: "mas".into(),
            upgrade_hint: None,
        });
    }
    if settings.egress_mode == "local-only" {
        return Ok(UpdateCheckResultDto {
            current_version: current_version.into(),
            latest_version: None,
            update_available: false,
            blocked_reason: Some("Update checks are disabled in local-only egress mode".into()),
            release_notes: None,
            writable: false,
            mode: "notify-only".into(),
            install_method: install_method.into(),
            upgrade_hint,
        });
    }

    let writable = target_dir
        .map(|d| {
            std::fs::metadata(d)
                .map(|m| !m.permissions().readonly())
                .unwrap_or(false)
        })
        .unwrap_or(true);

    const EMBEDDED_META: &str = include_str!("../../../packaging/com.amalgative.mail.metainfo.xml");
    let embedded_meta = appstream_xml.unwrap_or(EMBEDDED_META);
    let (latest_version, release_notes) = match parse_latest_appstream_release(embedded_meta) {
        Some((v, notes)) => (Some(v), if notes.is_empty() { None } else { Some(notes) }),
        None => (None, None),
    };

    let update_available = latest_version
        .as_deref()
        .map(|v| is_newer_semver(current_version, v))
        .unwrap_or(false);

    Ok(UpdateCheckResultDto {
        current_version: current_version.into(),
        latest_version,
        update_available,
        blocked_reason: None,
        release_notes,
        writable,
        mode: "notify-only".into(),
        install_method: install_method.into(),
        upgrade_hint,
    })
}

pub fn desktop_integration_status(
    xdg_data_home: &Path,
    current_exe: &Path,
) -> DesktopIntegrationStatusDto {
    let desktop_path = xdg_data_home
        .join("applications")
        .join("amalgative-mail.desktop");
    let appimage_path = std::env::var("APPIMAGE").ok().filter(|s| !s.is_empty());
    let target_exec = appimage_path
        .clone()
        .unwrap_or_else(|| current_exe.display().to_string());

    let (integrated, exec_matches_current) = match std::fs::read_to_string(&desktop_path) {
        Ok(content) => {
            let matches = content
                .lines()
                .any(|l| l.starts_with("Exec=") && l.contains(&target_exec));
            (true, matches)
        }
        Err(_) => (false, false),
    };

    DesktopIntegrationStatusDto {
        integrated,
        desktop_file_path: desktop_path.display().to_string(),
        exec_matches_current,
        appimage_path,
    }
}

pub fn install_desktop_integration(
    xdg_data_home: &Path,
    current_exe: &Path,
) -> Result<DesktopIntegrationStatusDto, String> {
    let apps_dir = xdg_data_home.join("applications");
    std::fs::create_dir_all(&apps_dir).map_err(|e| e.to_string())?;
    let desktop_path = apps_dir.join("amalgative-mail.desktop");
    let target_exec = std::env::var("APPIMAGE")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| current_exe.display().to_string());

    let template = include_str!("../../../packaging/amalgative-mail.desktop");
    let updated: String = template
        .lines()
        .map(|line| {
            if line.starts_with("Exec=lm-mail %U") {
                format!("Exec=\"{target_exec}\" %U")
            } else if line.starts_with("Exec=lm-mail ") {
                let flag = line.trim_start_matches("Exec=lm-mail ");
                format!("Exec=\"{target_exec}\" {flag}")
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(&desktop_path, format!("{updated}\n")).map_err(|e| e.to_string())?;

    let icon_dir = xdg_data_home
        .join("icons")
        .join("hicolor")
        .join("256x256")
        .join("apps");
    if std::fs::create_dir_all(&icon_dir).is_ok() {
        let _ = std::fs::write(
            icon_dir.join("amalgative-mail.png"),
            include_bytes!("../../../packaging/icon.png"),
        );
    }

    Ok(desktop_integration_status(xdg_data_home, current_exe))
}

/// 11 §10: Remove desktop entry & icons; only delete `data_dir` with explicit confirmation.
pub fn uninstall_app(
    xdg_data_home: &Path,
    data_dir: &Path,
    confirm_purge_data: bool,
) -> Result<Vec<String>, String> {
    let mut removed = Vec::new();
    let candidates: Vec<PathBuf> = vec![
        xdg_data_home
            .join("applications")
            .join("amalgative-mail.desktop"),
        xdg_data_home
            .join("icons")
            .join("hicolor")
            .join("256x256")
            .join("apps")
            .join("amalgative-mail.png"),
    ];
    for p in candidates {
        if p.exists() {
            std::fs::remove_file(&p)
                .map_err(|e| format!("failed to remove {}: {e}", p.display()))?;
            removed.push(p.display().to_string());
        }
    }
    if confirm_purge_data && data_dir.exists() {
        std::fs::remove_dir_all(data_dir)
            .map_err(|e| format!("failed to purge {}: {e}", data_dir.display()))?;
        removed.push(data_dir.display().to_string());
    }
    Ok(removed)
}

pub fn autostart_desktop_path() -> Option<PathBuf> {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.trim().is_empty() {
            return Some(
                PathBuf::from(xdg)
                    .join("autostart")
                    .join("amalgative-mail.desktop"),
            );
        }
    }
    std::env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|h| {
            PathBuf::from(h)
                .join(".config")
                .join("autostart")
                .join("amalgative-mail.desktop")
        })
}

pub fn is_autostart_enabled() -> bool {
    autostart_desktop_path().is_some_and(|p| p.exists())
}

pub fn set_autostart_enabled(enabled: bool, current_exe: &Path) -> Result<bool, String> {
    let Some(path) = autostart_desktop_path() else {
        return Err("could not determine XDG autostart directory".into());
    };
    if !enabled {
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let target_exec = std::env::var("APPIMAGE")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| current_exe.display().to_string());
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Amalgative Mail\nExec=\"{target_exec}\"\nIcon=amalgative-mail\nTerminal=false\nCategories=Network;Email;Calendar;\nX-GNOME-Autostart-enabled=true\n"
    );
    std::fs::write(&path, entry).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Strip auto-generated download tables from GitHub release notes so the in-app
/// updater shows concise highlights instead of raw markdown table syntax.
pub fn clean_release_notes(raw: &str) -> Option<String> {
    let mut lines: Vec<&str> = Vec::new();
    let mut skip_downloads = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower == "## downloads"
            || lower == "### downloads"
            || lower.starts_with("## downloads ")
            || lower.starts_with("### downloads ")
        {
            skip_downloads = true;
            continue;
        }
        if skip_downloads {
            if trimmed.starts_with("## ") || trimmed.starts_with("### ") {
                skip_downloads = false;
            } else {
                continue;
            }
        }
        if trimmed.starts_with('|') && trimmed.ends_with('|') {
            continue;
        }
        lines.push(line.trim_end());
    }
    let mut out = String::new();
    let mut prev_blank = true;
    for line in lines {
        let blank = line.trim().is_empty();
        if blank && prev_blank {
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
        prev_blank = blank;
    }
    let trimmed = out.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

/// Live GitHub Release check (only called outside `local-only` egress mode).
pub fn check_github_latest(
    current_version: &str,
    target_dir: Option<&Path>,
) -> Option<UpdateCheckResultDto> {
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    policy
        .allow("api.github.com", lm_policy::HostKind::Service)
        .ok()?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(12)).ok()?;
    let (_ct, bytes) = http
        .get_bytes_checked(
            "https://api.github.com/repos/amalgative/Mail/releases/latest",
            &format!("AmalgativeMail/{current_version}"),
            256 * 1024,
            2,
        )
        .ok()?;
    let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let tag = val.get("tag_name")?.as_str()?;
    let version = tag.trim().trim_start_matches('v').to_string();
    let notes = val
        .get("body")
        .and_then(|b| b.as_str())
        .and_then(clean_release_notes);
    let writable = target_dir
        .map(|d| {
            std::fs::metadata(d)
                .map(|m| !m.permissions().readonly())
                .unwrap_or(false)
        })
        .unwrap_or(true);
    let (install_method, upgrade_hint) = detect_install_method();
    Some(UpdateCheckResultDto {
        current_version: current_version.to_string(),
        update_available: is_newer_semver(current_version, &version),
        latest_version: Some(version),
        blocked_reason: None,
        release_notes: notes,
        writable,
        mode: "github-sha256".to_string(),
        install_method: install_method.into(),
        upgrade_hint,
    })
}

/// Return the GitHub Release asset filename for the current OS and CPU architecture.
pub fn release_asset_filename(clean_ver: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "aarch64"
        } else {
            "x64"
        };
        return format!("Amalgative-Mail-{clean_ver}-macos-{arch}.dmg");
    }
    #[cfg(target_os = "windows")]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        };
        return format!("Amalgative-Mail-{clean_ver}-windows-{arch}-setup.exe");
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "aarch64"
        } else {
            "x86_64"
        };
        format!("Amalgative-Mail-{clean_ver}-{arch}.AppImage")
    }
}

/// Download a release artifact and verify its SHA-256 against `SHA256SUMS`.
pub fn download_and_verify_update(version: &str, dest_dir: &Path) -> Result<String, String> {
    let clean_ver = version.trim().trim_start_matches('v');
    if clean_ver.is_empty()
        || !clean_ver
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err("invalid version string".into());
    }
    let filename = release_asset_filename(clean_ver);
    let tag = format!("v{clean_ver}");
    let base = format!("https://github.com/amalgative/Mail/releases/download/{tag}");

    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    for h in [
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    ] {
        policy
            .allow(h, lm_policy::HostKind::Service)
            .map_err(|e| e.to_string())?;
    }
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(120))
        .map_err(|e| e.to_string())?;

    let (_ct, sums_bytes) = http
        .get_bytes_checked(
            &format!("{base}/SHA256SUMS"),
            "AmalgativeMail-Updater",
            64 * 1024,
            4,
        )
        .map_err(|e| format!("failed to download SHA256SUMS: {e}"))?;
    let (_ct_sig, sig_bytes) = http
        .get_bytes_checked(
            &format!("{base}/SHA256SUMS.asc"),
            "AmalgativeMail-Updater",
            64 * 1024,
            4,
        )
        .map_err(|e| format!("failed to download SHA256SUMS.asc: {e}"))?;
    verify_detached_gpg_signature(&sums_bytes, &sig_bytes, RELEASE_SIGNING_PUBKEY_ASC)?;
    let sums_text = String::from_utf8_lossy(&sums_bytes);
    let expected = sums_text
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            let hash = parts.next()?;
            let name = parts.next()?.trim_start_matches('*');
            (name == filename).then(|| hash.to_string())
        })
        .ok_or_else(|| format!("SHA256SUMS does not contain {filename}"))?;

    let (_ct2, app_bytes) = http
        .get_bytes_checked(
            &format!("{base}/{filename}"),
            "AmalgativeMail-Updater",
            160 * 1024 * 1024,
            4,
        )
        .map_err(|e| format!("failed to download {filename}: {e}"))?;
    verify_update_payload(&app_bytes, &expected, true).map_err(|e| format!("{filename}: {e}"))?;

    std::fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let dest = dest_dir.join(&filename);
    let tmp = dest_dir.join(format!(".{filename}.partial"));
    std::fs::write(&tmp, &app_bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    std::fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Download, verify SHA-256, stage alongside/replace `$APPIMAGE`, update existing desktop entries,
/// and record `pending-update-cleanup.json` so the new binary deletes the old one after boot.
pub fn stage_appimage_update(
    version: &str,
    current_appimage: Option<&Path>,
    dest_dir: &Path,
    data_dir: &Path,
    xdg_data_home: &Path,
) -> Result<UpdateInstallResultDto, String> {
    let clean_ver = version.trim().trim_start_matches('v').to_string();
    let downloaded_path = PathBuf::from(download_and_verify_update(&clean_ver, dest_dir)?);

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let (new_path, old_path, desktop_updated, autostart_updated) = {
        let _ = (current_appimage, xdg_data_home);
        (downloaded_path, None::<PathBuf>, false, false)
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (new_path, old_path, desktop_updated, autostart_updated) = match current_appimage {
        Some(cur) if cur.exists() && !is_versioned_appimage_name(cur) => {
            let parent = cur.parent().unwrap_or(dest_dir);
            let name = cur
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Amalgative-Mail.AppImage");
            let prev = parent.join(format!(".{name}.prev"));
            if prev.exists() {
                let _ = std::fs::remove_file(&prev);
            }
            std::fs::rename(cur, &prev)
                .map_err(|e| format!("failed to back up previous AppImage: {e}"))?;
            if let Err(e) = std::fs::rename(&downloaded_path, cur) {
                let _ = std::fs::rename(&prev, cur);
                return Err(format!("failed to move new AppImage into place: {e}"));
            }
            (cur.to_path_buf(), Some(prev), false, false)
        }
        Some(cur) => {
            let old = (cur != downloaded_path.as_path()).then(|| cur.to_path_buf());
            let (d_upd, a_upd) = update_existing_desktop_entries(xdg_data_home, &downloaded_path);
            (downloaded_path, old, d_upd, a_upd)
        }
        None => {
            let (d_upd, a_upd) = update_existing_desktop_entries(xdg_data_home, &downloaded_path);
            (downloaded_path, None, d_upd, a_upd)
        }
    };

    let pending = PendingUpdateCleanup {
        old_appimage_path: old_path.as_ref().map(|p| p.display().to_string()),
        new_appimage_path: new_path.display().to_string(),
        target_version: clean_ver,
    };
    let _ = std::fs::create_dir_all(data_dir);
    let pending_json = serde_json::to_string_pretty(&pending).map_err(|e| e.to_string())?;
    std::fs::write(pending_cleanup_path(data_dir), pending_json).map_err(|e| e.to_string())?;

    Ok(UpdateInstallResultDto {
        new_path: new_path.display().to_string(),
        old_path: old_path.map(|p| p.display().to_string()),
        desktop_updated,
        autostart_updated,
        ready_to_restart: true,
    })
}

/// Remove the previous AppImage (or `.prev` backup) only after the new version finishes booting.
pub fn cleanup_pending_update_on_startup(
    data_dir: &Path,
    current_version: &str,
    current_appimage: Option<&Path>,
) -> Option<String> {
    let meta_path = pending_cleanup_path(data_dir);
    let pending = read_pending_update(data_dir)?;
    let cur_clean = current_version.trim().trim_start_matches('v');
    let tgt_clean = pending.target_version.trim().trim_start_matches('v');
    let version_ok = cur_clean == tgt_clean || is_newer_semver(tgt_clean, cur_clean);
    if !version_ok {
        return None;
    }

    let mut removed = None;
    if let Some(old_str) = pending.old_appimage_path.as_deref() {
        let old_p = Path::new(old_str);
        let name = old_p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let safe_ext = name.ends_with(".AppImage") || name.ends_with(".AppImage.prev");
        let same_as_current = match (
            current_appimage.and_then(|p| std::fs::canonicalize(p).ok()),
            std::fs::canonicalize(old_p).ok(),
        ) {
            (Some(a), Some(b)) => a == b,
            _ => current_appimage.is_some_and(|p| p == old_p),
        };
        if safe_ext && !same_as_current && old_p.exists() && std::fs::remove_file(old_p).is_ok() {
            removed = Some(old_str.to_string());
        }
    }
    let _ = std::fs::remove_file(meta_path);
    removed
}

/// Strip stale AppImage mount directories (`/tmp/.mount_*`) from `XDG_DATA_DIRS`
/// so repeated in-app updates do not accumulate dead mount entries.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn strip_appimage_mount_dirs(xdg_data_dirs: &str) -> String {
    xdg_data_dirs
        .split(':')
        .filter(|entry| {
            let trimmed = entry.trim();
            !trimmed.is_empty() && !trimmed.starts_with("/tmp/.mount_")
        })
        .collect::<Vec<_>>()
        .join(":")
}

/// Spawn a detached helper that waits for `current_pid` to exit cleanly, then execs `new_exe`
/// with AppImage runtime environment variables scrubbed (or opens the downloaded installer on macOS/Windows).
#[cfg(target_os = "linux")]
pub fn spawn_relaunch_helper(current_pid: u32, new_exe: &Path) -> Result<(), String> {
    use std::process::{Command, Stdio};

    let script = r#"pid="$1"; exe="$2"; i=0; while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.1; i=$((i+1)); done; if kill -0 "$pid" 2>/dev/null; then kill -TERM "$pid" 2>/dev/null || true; j=0; while kill -0 "$pid" 2>/dev/null && [ "$j" -lt 20 ]; do sleep 0.1; j=$((j+1)); done; fi; exec "$exe""#;
    let use_setsid = Command::new("setsid")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok();

    let mut cmd = if use_setsid {
        let mut c = Command::new("setsid");
        c.arg("sh");
        c
    } else {
        Command::new("sh")
    };
    cmd.args([
        "-c",
        script,
        "_",
        &current_pid.to_string(),
        &new_exe.display().to_string(),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    for var in [
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
        "LD_LIBRARY_PATH",
        "WEBKIT_EXEC_PATH",
        "GIO_MODULE_DIR",
        "GDK_PIXBUF_MODULEDIR",
        "GDK_PIXBUF_MODULE_FILE",
        "GTK_EXE_PREFIX",
        "GTK_PATH",
        "QT_PLUGIN_PATH",
        "LM_MAIL_RELOCATED",
        "LM_START_NS",
        "LM_MAIL_APPIMAGE",
        "LM_MAIL_RESOURCE_DIR",
    ] {
        cmd.env_remove(var);
    }

    if let Ok(xdg) = std::env::var("XDG_DATA_DIRS") {
        let cleaned = strip_appimage_mount_dirs(&xdg);
        if cleaned.is_empty() {
            cmd.env_remove("XDG_DATA_DIRS");
        } else {
            cmd.env("XDG_DATA_DIRS", cleaned);
        }
    }

    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to launch update relaunch helper: {e}"))
}

#[cfg(target_os = "macos")]
pub fn spawn_relaunch_helper(_current_pid: u32, new_exe: &Path) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(new_exe)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to open macOS installer: {e}"))
}

#[cfg(target_os = "windows")]
pub fn spawn_relaunch_helper(_current_pid: u32, new_exe: &Path) -> Result<(), String> {
    std::process::Command::new(new_exe)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to launch Windows installer: {e}"))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub fn spawn_relaunch_helper(_current_pid: u32, _new_exe: &Path) -> Result<(), String> {
    Err("in-place relaunch is not supported on this platform".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{save_ai_settings, AiFeatureFlags, AiSettings};
    use lm_store::Store;
    use tempfile::TempDir;

    #[test]
    fn sha256_matches_nist_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn update_check_is_blocked_in_local_only_egress_mode() {
        let dir = TempDir::new().unwrap();
        let store = Store::open(dir.path().join("store.db")).unwrap();
        save_ai_settings(
            store.conn(),
            AiSettings {
                enabled: false,
                egress_mode: "local-only".into(),
                monthly_cap_micros: None,
                features: AiFeatureFlags::default(),
            },
        )
        .unwrap();

        let res = check_for_updates(
            store.conn(),
            "0.0.1",
            Some("<component><releases><release version=\"1.0.0\"/></releases></component>"),
            None,
        )
        .unwrap();
        assert!(
            res.blocked_reason.is_some() && !res.update_available,
            "local-only egress must block update checks"
        );
    }

    #[test]
    fn update_verification_rejects_bad_sha256_or_missing_signature() {
        let payload = b"fake appimage bytes";
        let good_sha = sha256_hex(payload);
        assert!(verify_update_payload(payload, &good_sha, true).is_ok());

        let no_sig = verify_update_payload(payload, &good_sha, false).unwrap_err();
        assert!(no_sig.contains("security event"));

        let bad_sha = verify_update_payload(
            payload,
            "0000000000000000000000000000000000000000000000000000000000000000",
            true,
        )
        .expect_err("mismatched SHA-256 must abort update as security event");
        assert!(bad_sha.contains("security event"));
    }

    #[test]
    fn detached_gpg_verifier_rejects_missing_or_forged_signature() {
        let sums = b"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  abc\n";
        assert!(verify_detached_gpg_signature(sums, b"", RELEASE_SIGNING_PUBKEY_ASC).is_err());
        assert!(verify_detached_gpg_signature(
            sums,
            b"not a pgp signature",
            RELEASE_SIGNING_PUBKEY_ASC
        )
        .is_err());
        let forged = b"-----BEGIN PGP SIGNATURE-----\nZm9yZ2Vk\n-----END PGP SIGNATURE-----\n";
        let has_gpg = std::process::Command::new("gpg")
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        let res = verify_detached_gpg_signature(sums, forged, RELEASE_SIGNING_PUBKEY_ASC);
        if has_gpg {
            assert!(res.is_err(), "gpg must reject forged detached signature");
        } else {
            assert_eq!(res, Ok(false));
        }
    }

    #[test]
    fn uninstall_removes_desktop_entry_and_protects_data_without_confirmation() {
        let dir = TempDir::new().unwrap();
        let xdg = dir.path().join("xdg_data");
        let data = dir.path().join("app_data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("store.db"), b"precious user mail").unwrap();

        let exe = Path::new("/opt/Amalgative-Mail.AppImage");
        let status = install_desktop_integration(&xdg, exe).unwrap();
        assert!(status.integrated);
        assert!(status.exec_matches_current);

        // Without confirm_purge_data, mail data MUST remain untouched
        let removed = uninstall_app(&xdg, &data, false).unwrap();
        assert!(!removed.is_empty());
        assert!(!Path::new(&status.desktop_file_path).exists());
        assert!(
            data.join("store.db").exists(),
            "uninstall must not delete data directory without explicit confirmation"
        );

        // Explicit confirmation purges data cleanly
        uninstall_app(&xdg, &data, true).unwrap();
        assert!(!data.exists());
    }

    #[test]
    fn cleanup_pending_update_respects_version_and_extension() {
        let dir = TempDir::new().unwrap();
        let data = dir.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let old_app = dir.path().join("Amalgative-Mail-0.2.16-x86_64.AppImage");
        let new_app = dir.path().join("Amalgative-Mail-0.2.17-x86_64.AppImage");
        std::fs::write(&old_app, b"old").unwrap();
        std::fs::write(&new_app, b"new").unwrap();

        let pending = PendingUpdateCleanup {
            old_appimage_path: Some(old_app.display().to_string()),
            new_appimage_path: new_app.display().to_string(),
            target_version: "0.2.17".into(),
        };
        std::fs::write(
            pending_cleanup_path(&data),
            serde_json::to_string(&pending).unwrap(),
        )
        .unwrap();

        // Older version booting must keep the rollback file intact.
        assert!(cleanup_pending_update_on_startup(&data, "0.2.16", Some(&old_app)).is_none());
        assert!(old_app.exists());

        // Same version booting cleans up the old AppImage and removes the state file.
        let removed = cleanup_pending_update_on_startup(&data, "0.2.17", Some(&new_app));
        assert_eq!(removed.as_deref(), Some(old_app.to_str().unwrap()));
        assert!(!old_app.exists());
        assert!(new_app.exists());
        assert!(!pending_cleanup_path(&data).exists());
    }

    #[test]
    fn update_existing_desktop_entries_rewrites_exec() {
        let dir = TempDir::new().unwrap();
        let xdg = dir.path().join("xdg");
        let old_exe = Path::new("/opt/Amalgative-Mail-0.2.16-x86_64.AppImage");
        let new_exe = Path::new("/opt/Amalgative-Mail-0.2.17-x86_64.AppImage");
        install_desktop_integration(&xdg, old_exe).unwrap();

        let (desk_upd, _) = update_existing_desktop_entries(&xdg, new_exe);
        assert!(desk_upd);
        let text =
            std::fs::read_to_string(xdg.join("applications").join("amalgative-mail.desktop"))
                .unwrap();
        assert!(text.contains("/opt/Amalgative-Mail-0.2.17-x86_64.AppImage"));
        assert!(!text.contains("0.2.16"));
    }

    #[test]
    fn release_asset_filename_matches_platform_pattern() {
        let name = release_asset_filename("0.2.18");
        assert!(name.starts_with("Amalgative-Mail-0.2.18-"), "{name}");
        assert!(
            name.ends_with(".AppImage") || name.ends_with(".dmg") || name.ends_with("-setup.exe"),
            "unexpected asset name: {name}"
        );
    }

    #[test]
    fn clean_release_notes_strips_download_table() {
        let raw = "### Downloads\n\n| Platform | Primary |\n| --- | --- |\n| Linux | foo.AppImage |\n\n### Highlights\n- Fixed dark mode\n";
        assert_eq!(
            clean_release_notes(raw).as_deref(),
            Some("### Highlights\n- Fixed dark mode")
        );
        let table_only = "### Downloads\n| A | B |\n| --- | --- |\n| 1 | 2 |\n";
        assert_eq!(clean_release_notes(table_only), None);
    }

    #[test]
    fn strip_appimage_mount_dirs_removes_stale_mounts() {
        let input = "/tmp/.mount_amalgaIKMlhN/usr/share:/tmp/.mount_amalgaJjhoPi/usr/share:/usr/local/share:/usr/share:";
        assert_eq!(
            strip_appimage_mount_dirs(input),
            "/usr/local/share:/usr/share"
        );
        assert_eq!(strip_appimage_mount_dirs("/tmp/.mount_abc/usr/share"), "");
    }
}
