//! PGP & S/MIME signing, verification, and encryption using system `gpg`, `gpgsm`,
//! and `openssl` binaries (zero new Cargo dependencies).

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::process::{Command, Stdio};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct CryptoKeyInfo {
    pub protocol: String,
    pub key_id: String,
    pub fingerprint: String,
    pub user_id: String,
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct CryptoStatusDto {
    pub gpg_available: bool,
    pub gpgsm_available: bool,
    pub openssl_available: bool,
    pub keys: Vec<CryptoKeyInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct CryptoVerifyResult {
    /// `"none"` | `"valid"` | `"untrusted"` | `"missing_key"` | `"invalid"` | `"encrypted"` | `"unavailable"` | `"error"`
    pub status: String,
    pub protocol: Option<String>,
    pub signer: Option<String>,
    pub key_id: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct CryptoDecryptResult {
    pub protocol: String,
    pub plaintext: String,
    pub signature: Option<CryptoVerifyResult>,
}

fn bin_available(bin: &str, arg: &str) -> bool {
    Command::new(bin)
        .arg(arg)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn extract_email(uid: &str) -> Option<String> {
    let start = uid.find('<')?;
    let end = uid[start + 1..].find('>')?;
    let em = uid[start + 1..start + 1 + end].trim();
    em.contains('@').then(|| em.to_string())
}

pub fn parse_gpg_secret_keys_colons(protocol: &str, output: &str) -> Vec<CryptoKeyInfo> {
    let mut keys = Vec::new();
    let mut cur_id = String::new();
    let mut cur_fpr = String::new();
    let mut cur_uid: Option<String> = None;

    let flush = |out: &mut Vec<CryptoKeyInfo>,
                 id: &mut String,
                 fpr: &mut String,
                 uid: &mut Option<String>| {
        if !id.is_empty() || !fpr.is_empty() {
            let user_id = uid.take().unwrap_or_else(|| id.clone());
            let email = extract_email(&user_id);
            let fp = if fpr.is_empty() {
                id.clone()
            } else {
                fpr.clone()
            };
            let kid = if id.is_empty() {
                fp.chars()
                    .rev()
                    .take(16)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect()
            } else {
                id.clone()
            };
            out.push(CryptoKeyInfo {
                protocol: protocol.to_string(),
                key_id: kid,
                fingerprint: fp,
                user_id,
                email,
            });
            id.clear();
            fpr.clear();
        }
    };

    for line in output.lines() {
        let fields: Vec<&str> = line.split(':').collect();
        match fields.first().copied().unwrap_or("") {
            "sec" | "crt" => {
                flush(&mut keys, &mut cur_id, &mut cur_fpr, &mut cur_uid);
                cur_id = fields.get(4).copied().unwrap_or("").to_string();
            }
            "fpr" => {
                if cur_fpr.is_empty() {
                    cur_fpr = fields.get(9).copied().unwrap_or("").to_string();
                }
            }
            "uid" => {
                if cur_uid.is_none() {
                    let raw = fields.get(9).copied().unwrap_or("").trim();
                    if !raw.is_empty() {
                        cur_uid = Some(raw.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    flush(&mut keys, &mut cur_id, &mut cur_fpr, &mut cur_uid);
    keys
}

pub fn probe_crypto_status() -> CryptoStatusDto {
    let gpg_available = bin_available("gpg", "--version");
    let gpgsm_available = bin_available("gpgsm", "--version");
    let openssl_available = bin_available("openssl", "version");
    let mut keys = Vec::new();
    if gpg_available {
        if let Ok(out) = Command::new("gpg")
            .args(["--batch", "--list-secret-keys", "--with-colons"])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                keys.extend(parse_gpg_secret_keys_colons("pgp", &s));
            }
        }
    }
    if gpgsm_available {
        if let Ok(out) = Command::new("gpgsm")
            .args(["--batch", "--list-secret-keys", "--with-colons"])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                keys.extend(parse_gpg_secret_keys_colons("smime", &s));
            }
        }
    }
    CryptoStatusDto {
        gpg_available,
        gpgsm_available,
        openssl_available,
        keys,
    }
}

/// Detect whether raw RFC 5322 message bytes carry PGP or S/MIME signatures/ciphertext.
/// Returns `Some(("pgp"|"smime", "signed"|"encrypted"))` or `None`.
pub fn detect_crypto_kind(raw_mime: &[u8]) -> Option<(&'static str, &'static str)> {
    let s = String::from_utf8_lossy(raw_mime);
    let lower = s.to_ascii_lowercase();
    if lower.contains("application/pgp-encrypted") || s.contains("-----BEGIN PGP MESSAGE-----") {
        return Some(("pgp", "encrypted"));
    }
    if lower.contains("application/pkcs7-mime") || lower.contains("application/x-pkcs7-mime") {
        if lower.contains("smime-type=signed-data") {
            return Some(("smime", "signed"));
        }
        return Some(("smime", "encrypted"));
    }
    if lower.contains("application/pgp-signature")
        || s.contains("-----BEGIN PGP SIGNED MESSAGE-----")
    {
        return Some(("pgp", "signed"));
    }
    if lower.contains("application/pkcs7-signature")
        || lower.contains("application/x-pkcs7-signature")
    {
        return Some(("smime", "signed"));
    }
    None
}

pub fn parse_gpg_status(protocol: &str, status_output: &str) -> CryptoVerifyResult {
    let mut signer: Option<String> = None;
    let mut key_id: Option<String> = None;
    let mut good = false;
    let mut bad = false;
    let mut missing = false;
    let mut trusted = false;
    let mut err_msg: Option<String> = None;

    for line in status_output.lines() {
        let Some(rest) = line.strip_prefix("[GNUPG:] ") else {
            continue;
        };
        let mut parts = rest.splitn(3, ' ');
        let tag = parts.next().unwrap_or("");
        match tag {
            "GOODSIG" => {
                good = true;
                key_id = parts.next().map(str::to_string);
                signer = parts.next().map(str::to_string);
            }
            "VALIDSIG" => {
                if key_id.is_none() {
                    key_id = parts.next().map(str::to_string);
                }
            }
            "TRUST_ULTIMATE" | "TRUST_FULLY" | "TRUST_FULL" => {
                trusted = true;
            }
            "BADSIG" => {
                bad = true;
                key_id = parts.next().map(str::to_string);
                signer = parts.next().map(str::to_string);
            }
            "NO_PUBKEY" => {
                missing = true;
                key_id = parts.next().map(str::to_string);
            }
            "ERRSIG" => {
                err_msg = Some(rest.to_string());
            }
            _ => {}
        }
    }

    if bad {
        return CryptoVerifyResult {
            status: "invalid".into(),
            protocol: Some(protocol.into()),
            signer,
            key_id,
            detail: "Signature verification failed — message may have been altered.".into(),
        };
    }
    if good {
        return CryptoVerifyResult {
            status: if trusted { "valid" } else { "untrusted" }.into(),
            protocol: Some(protocol.into()),
            signer: signer.clone(),
            key_id,
            detail: if trusted {
                format!(
                    "Valid trusted signature from {}.",
                    signer.unwrap_or_default()
                )
            } else {
                format!(
                    "Signature matches key ({}), but key trust is not fully verified.",
                    signer.unwrap_or_default()
                )
            },
        };
    }
    if missing {
        return CryptoVerifyResult {
            status: "missing_key".into(),
            protocol: Some(protocol.into()),
            signer,
            key_id: key_id.clone(),
            detail: format!(
                "Signed message, but public key {} is not in your keyring.",
                key_id.unwrap_or_default()
            ),
        };
    }
    CryptoVerifyResult {
        status: "error".into(),
        protocol: Some(protocol.into()),
        signer,
        key_id,
        detail: err_msg.unwrap_or_else(|| "Could not verify signature.".into()),
    }
}

fn split_headers_body(raw: &[u8]) -> (&[u8], &[u8]) {
    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
        (&raw[..pos], &raw[pos + 4..])
    } else if let Some(pos) = raw.windows(2).position(|w| w == b"\n\n") {
        (&raw[..pos], &raw[pos + 2..])
    } else {
        (raw, b"")
    }
}

fn extract_boundary(headers: &str) -> Option<String> {
    let lower = headers.to_ascii_lowercase();
    let idx = lower.find("boundary=")?;
    let rest = headers[idx + 9..].trim_start();
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        Some(stripped[..end].to_string())
    } else {
        let end = rest
            .find(|c: char| c == ';' || c.is_whitespace())
            .unwrap_or(rest.len());
        Some(rest[..end].to_string())
    }
}

fn split_multipart_parts(body: &str, boundary: &str) -> Vec<String> {
    let delim = format!("--{boundary}");
    let end_delim = format!("--{boundary}--");
    let mut parts = Vec::new();
    let mut in_part = false;
    let mut buf = String::new();
    for line in body.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == end_delim {
            if in_part {
                parts.push(buf.trim_end_matches(['\r', '\n']).to_string());
            }
            break;
        }
        if trimmed == delim {
            if in_part {
                parts.push(buf.trim_end_matches(['\r', '\n']).to_string());
                buf.clear();
            }
            in_part = true;
            continue;
        }
        if in_part {
            buf.push_str(line);
        }
    }
    parts
}

fn run_stdin(
    bin: &str,
    args: &[&str],
    stdin_bytes: &[u8],
) -> Result<(bool, Vec<u8>, String), String> {
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{bin} unavailable: {e}"))?;
    if let Some(mut sin) = child.stdin.take() {
        sin.write_all(stdin_bytes)
            .map_err(|e| format!("failed writing to {bin}: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("{bin} failed: {e}"))?;
    Ok((
        out.status.success(),
        out.stdout,
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

pub fn verify_message_bytes(raw_mime: &[u8]) -> CryptoVerifyResult {
    let Some((protocol, kind)) = detect_crypto_kind(raw_mime) else {
        return CryptoVerifyResult {
            status: "none".into(),
            protocol: None,
            signer: None,
            key_id: None,
            detail: String::new(),
        };
    };
    if kind == "encrypted" {
        return CryptoVerifyResult {
            status: "encrypted".into(),
            protocol: Some(protocol.into()),
            signer: None,
            key_id: None,
            detail: format!(
                "This message is encrypted with {}. Click Decrypt to read it.",
                if protocol == "pgp" { "PGP" } else { "S/MIME" }
            ),
        };
    }

    let raw_str = String::from_utf8_lossy(raw_mime);
    let (hdr_bytes, body_bytes) = split_headers_body(raw_mime);
    let hdr_str = String::from_utf8_lossy(hdr_bytes);
    let body_str = String::from_utf8_lossy(body_bytes);

    if protocol == "pgp" {
        if !bin_available("gpg", "--version") {
            return CryptoVerifyResult {
                status: "unavailable".into(),
                protocol: Some("pgp".into()),
                signer: None,
                key_id: None,
                detail: "PGP-signed message detected, but `gpg` is not installed.".into(),
            };
        }
        // Inline clearsigned PGP
        if raw_str.contains("-----BEGIN PGP SIGNED MESSAGE-----") {
            return match run_stdin(
                "gpg",
                &["--batch", "--status-fd", "1", "--verify"],
                raw_mime,
            ) {
                Ok((_, stdout, _)) => parse_gpg_status("pgp", &String::from_utf8_lossy(&stdout)),
                Err(e) => CryptoVerifyResult {
                    status: "error".into(),
                    protocol: Some("pgp".into()),
                    signer: None,
                    key_id: None,
                    detail: e,
                },
            };
        }
        // Detached RFC 3156 multipart/signed
        if let Some(boundary) = extract_boundary(&hdr_str) {
            let parts = split_multipart_parts(&body_str, &boundary);
            if parts.len() >= 2 {
                let (_, sig_body) = split_headers_body(parts[1].as_bytes());
                let tmp = std::env::temp_dir().join(format!(
                    "lm-pgp-verify-{}-{}.tmp",
                    std::process::id(),
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0)
                ));
                let sig_path = tmp.with_extension("sig");
                let _ = std::fs::write(&tmp, parts[0].as_bytes());
                let _ = std::fs::write(&sig_path, sig_body);
                let out = Command::new("gpg")
                    .args([
                        "--batch",
                        "--status-fd",
                        "1",
                        "--verify",
                        &sig_path.to_string_lossy(),
                        &tmp.to_string_lossy(),
                    ])
                    .output();
                let _ = std::fs::remove_file(&tmp);
                let _ = std::fs::remove_file(&sig_path);
                return match out {
                    Ok(o) => parse_gpg_status("pgp", &String::from_utf8_lossy(&o.stdout)),
                    Err(e) => CryptoVerifyResult {
                        status: "error".into(),
                        protocol: Some("pgp".into()),
                        signer: None,
                        key_id: None,
                        detail: e.to_string(),
                    },
                };
            }
        }
        return CryptoVerifyResult {
            status: "error".into(),
            protocol: Some("pgp".into()),
            signer: None,
            key_id: None,
            detail: "Could not locate PGP signature part.".into(),
        };
    }

    // S/MIME
    if bin_available("gpgsm", "--version") {
        if let Ok((_, stdout, _)) = run_stdin(
            "gpgsm",
            &["--batch", "--status-fd", "1", "--verify"],
            raw_mime,
        ) {
            return parse_gpg_status("smime", &String::from_utf8_lossy(&stdout));
        }
    }
    if bin_available("openssl", "version") {
        return match run_stdin("openssl", &["cms", "-verify", "-noverify"], raw_mime) {
            Ok((true, _, _)) => CryptoVerifyResult {
                status: "untrusted".into(),
                protocol: Some("smime".into()),
                signer: None,
                key_id: None,
                detail: "S/MIME signature structurally valid (certificate chain not verified)."
                    .into(),
            },
            Ok((false, _, err)) => CryptoVerifyResult {
                status: "invalid".into(),
                protocol: Some("smime".into()),
                signer: None,
                key_id: None,
                detail: format!("S/MIME verification failed: {}", err.trim()),
            },
            Err(e) => CryptoVerifyResult {
                status: "error".into(),
                protocol: Some("smime".into()),
                signer: None,
                key_id: None,
                detail: e,
            },
        };
    }
    CryptoVerifyResult {
        status: "unavailable".into(),
        protocol: Some("smime".into()),
        signer: None,
        key_id: None,
        detail: "S/MIME message detected, but neither `gpgsm` nor `openssl` is installed.".into(),
    }
}

pub fn decrypt_message_bytes(raw_mime: &[u8]) -> Result<CryptoDecryptResult, String> {
    let Some((protocol, kind)) = detect_crypto_kind(raw_mime) else {
        return Err("message is not encrypted".into());
    };
    if kind != "encrypted" {
        return Err("message is not encrypted".into());
    }
    if protocol == "pgp" {
        if !bin_available("gpg", "--version") {
            return Err("`gpg` is not installed on this system".into());
        }
        let raw_str = String::from_utf8_lossy(raw_mime);
        let cipher_bytes = if let Some(start) = raw_str.find("-----BEGIN PGP MESSAGE-----") {
            raw_str[start..].as_bytes().to_vec()
        } else {
            raw_mime.to_vec()
        };
        let (ok, stdout, stderr) = run_stdin("gpg", &["--batch", "--decrypt"], &cipher_bytes)?;
        if !ok {
            return Err(format!("PGP decryption failed: {}", stderr.trim()));
        }
        let plaintext = String::from_utf8_lossy(&stdout).into_owned();
        let sig = if stderr.contains("Good signature") || stderr.contains("BAD signature") {
            Some(CryptoVerifyResult {
                status: if stderr.contains("Good signature") {
                    "valid".into()
                } else {
                    "invalid".into()
                },
                protocol: Some("pgp".into()),
                signer: None,
                key_id: None,
                detail: stderr.lines().next().unwrap_or("").to_string(),
            })
        } else {
            None
        };
        return Ok(CryptoDecryptResult {
            protocol: "pgp".into(),
            plaintext,
            signature: sig,
        });
    }

    if !bin_available("gpgsm", "--version") {
        return Err("`gpgsm` is not installed on this system".into());
    }
    let (ok, stdout, stderr) = run_stdin("gpgsm", &["--batch", "--decrypt"], raw_mime)?;
    if !ok {
        return Err(format!("S/MIME decryption failed: {}", stderr.trim()));
    }
    Ok(CryptoDecryptResult {
        protocol: "smime".into(),
        plaintext: String::from_utf8_lossy(&stdout).into_owned(),
        signature: None,
    })
}

pub fn wrap_multipart_signed(
    outer_headers: &str,
    inner_entity: &str,
    detached_sig: &str,
    protocol: &str,
    boundary: &str,
) -> Vec<u8> {
    let (proto_mime, sig_mime, micalg) = if protocol == "smime" {
        (
            "application/pkcs7-signature",
            "application/pkcs7-signature; name=\"smime.p7s\"",
            "sha-256",
        )
    } else {
        (
            "application/pgp-signature",
            "application/pgp-signature; name=\"signature.asc\"",
            "pgp-sha256",
        )
    };
    let mut out = String::new();
    out.push_str(outer_headers.trim_end_matches(['\r', '\n']));
    out.push_str(&format!(
        "\r\nMIME-Version: 1.0\r\nContent-Type: multipart/signed; micalg={micalg}; protocol=\"{proto_mime}\"; boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\n"
    ));
    out.push_str(inner_entity);
    out.push_str(&format!(
        "\r\n--{boundary}\r\nContent-Type: {sig_mime}\r\nContent-Description: Digital signature\r\nContent-Disposition: attachment; filename=\"signature\"\r\n\r\n{detached_sig}\r\n--{boundary}--\r\n"
    ));
    out.into_bytes()
}

pub fn wrap_pgp_encrypted(outer_headers: &str, armored_cipher: &str, boundary: &str) -> Vec<u8> {
    let mut out = String::new();
    out.push_str(outer_headers.trim_end_matches(['\r', '\n']));
    out.push_str(&format!(
        "\r\nMIME-Version: 1.0\r\nContent-Type: multipart/encrypted; protocol=\"application/pgp-encrypted\"; boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\nContent-Type: application/pgp-encrypted\r\n\r\nVersion: 1\r\n--{boundary}\r\nContent-Type: application/octet-stream; name=\"encrypted.asc\"\r\nContent-Disposition: inline; filename=\"encrypted.asc\"\r\n\r\n{armored_cipher}\r\n--{boundary}--\r\n"
    ));
    out.into_bytes()
}

fn split_outer_and_inner_mime(raw_rfc5322: &[u8]) -> (String, String) {
    let (hdr_bytes, body_bytes) = split_headers_body(raw_rfc5322);
    let hdr_str = String::from_utf8_lossy(hdr_bytes);
    let body_str = String::from_utf8_lossy(body_bytes);
    let mut outer = Vec::new();
    let mut inner = Vec::new();
    let mut cur_is_mime = false;
    for line in hdr_str.split('\n') {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            continue;
        }
        let is_cont = trimmed.starts_with(' ') || trimmed.starts_with('\t');
        if !is_cont {
            let low = trimmed.to_ascii_lowercase();
            cur_is_mime = low.starts_with("content-") || low.starts_with("mime-version:");
        }
        if cur_is_mime {
            inner.push(trimmed.to_string());
        } else {
            outer.push(trimmed.to_string());
        }
    }
    let inner_entity = if inner.is_empty() {
        format!("Content-Type: text/plain; charset=utf-8\r\n\r\n{body_str}")
    } else {
        format!("{}\r\n\r\n{body_str}", inner.join("\r\n"))
    };
    (outer.join("\r\n"), inner_entity)
}

pub fn apply_outgoing_crypto(
    raw_rfc5322: Vec<u8>,
    mode: &str,
    sign: bool,
    encrypt: bool,
    recipients: &[String],
    key_id: Option<&str>,
) -> Result<Vec<u8>, String> {
    if !sign && !encrypt {
        return Ok(raw_rfc5322);
    }
    let proto = mode.trim().to_ascii_lowercase();
    let (outer_hdrs, inner_entity) = split_outer_and_inner_mime(&raw_rfc5322);
    let boundary = format!(
        "lmcrypto{:x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(1)
    );

    if proto == "smime" {
        if !bin_available("gpgsm", "--version") {
            return Err("`gpgsm` is not installed for S/MIME signing/encryption".into());
        }
        let mut args = vec!["--batch", "--yes", "--armor"];
        if encrypt {
            if recipients.is_empty() {
                return Err("Add at least one recipient before encrypting.".into());
            }
            args.push("--encrypt");
            if sign {
                args.push("--sign");
            }
            if let Some(k) = key_id.filter(|s| !s.trim().is_empty()) {
                args.push("-u");
                args.push(k);
            }
            for r in recipients {
                args.push("-r");
                args.push(r.as_str());
            }
            let (ok, stdout, stderr) = run_stdin("gpgsm", &args, inner_entity.as_bytes())?;
            if !ok {
                return Err(format!("S/MIME encryption failed: {}", stderr.trim()));
            }
            let cipher = String::from_utf8_lossy(&stdout);
            return Ok(format!(
                "{outer_hdrs}\r\nMIME-Version: 1.0\r\nContent-Type: application/pkcs7-mime; smime-type=enveloped-data; name=\"smime.p7m\"\r\nContent-Disposition: attachment; filename=\"smime.p7m\"\r\n\r\n{cipher}\r\n"
            )
            .into_bytes());
        }
        args.push("--detach-sign");
        if let Some(k) = key_id.filter(|s| !s.trim().is_empty()) {
            args.push("-u");
            args.push(k);
        }
        let (ok, stdout, stderr) = run_stdin("gpgsm", &args, inner_entity.as_bytes())?;
        if !ok {
            return Err(format!("S/MIME signing failed: {}", stderr.trim()));
        }
        return Ok(wrap_multipart_signed(
            &outer_hdrs,
            &inner_entity,
            &String::from_utf8_lossy(&stdout),
            "smime",
            &boundary,
        ));
    }

    // Default: OpenPGP (RFC 3156)
    if !bin_available("gpg", "--version") {
        return Err("`gpg` is not installed for PGP signing/encryption".into());
    }
    let mut args = vec!["--batch", "--yes", "--armor"];
    if encrypt {
        if recipients.is_empty() {
            return Err("Add at least one recipient before encrypting.".into());
        }
        args.push("--encrypt");
        args.push("--trust-model");
        args.push("always");
        if sign {
            args.push("--sign");
        }
        if let Some(k) = key_id.filter(|s| !s.trim().is_empty()) {
            args.push("-u");
            args.push(k);
        }
        for r in recipients {
            args.push("-r");
            args.push(r.as_str());
        }
        let (ok, stdout, stderr) = run_stdin("gpg", &args, inner_entity.as_bytes())?;
        if !ok {
            return Err(format!("PGP encryption failed: {}", stderr.trim()));
        }
        return Ok(wrap_pgp_encrypted(
            &outer_hdrs,
            &String::from_utf8_lossy(&stdout),
            &boundary,
        ));
    }
    args.push("--detach-sign");
    if let Some(k) = key_id.filter(|s| !s.trim().is_empty()) {
        args.push("-u");
        args.push(k);
    }
    let (ok, stdout, stderr) = run_stdin("gpg", &args, inner_entity.as_bytes())?;
    if !ok {
        return Err(format!("PGP signing failed: {}", stderr.trim()));
    }
    Ok(wrap_multipart_signed(
        &outer_hdrs,
        &inner_entity,
        &String::from_utf8_lossy(&stdout),
        "pgp",
        &boundary,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_crypto_kind_recognises_pgp_and_smime() {
        assert_eq!(
            detect_crypto_kind(
                b"Content-Type: multipart/signed; protocol=\"application/pgp-signature\""
            ),
            Some(("pgp", "signed"))
        );
        assert_eq!(
            detect_crypto_kind(b"-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----"),
            Some(("pgp", "encrypted"))
        );
        assert_eq!(
            detect_crypto_kind(b"Content-Type: application/pkcs7-signature; name=smime.p7s"),
            Some(("smime", "signed"))
        );
        assert_eq!(
            detect_crypto_kind(b"Content-Type: application/pkcs7-mime; smime-type=enveloped-data"),
            Some(("smime", "encrypted"))
        );
        assert_eq!(
            detect_crypto_kind(b"Content-Type: text/plain\r\n\r\nHi"),
            None
        );
    }

    #[test]
    fn parse_gpg_status_handles_valid_untrusted_bad_and_missing() {
        let valid = parse_gpg_status(
            "pgp",
            "[GNUPG:] GOODSIG ABCDEF1234 Alice <alice@example.org>\n[GNUPG:] TRUST_FULL\n",
        );
        assert_eq!(valid.status, "valid");
        assert_eq!(valid.key_id.as_deref(), Some("ABCDEF1234"));

        let untrusted = parse_gpg_status(
            "pgp",
            "[GNUPG:] GOODSIG ABCDEF1234 Alice <alice@example.org>\n",
        );
        assert_eq!(untrusted.status, "untrusted");

        let bad = parse_gpg_status("pgp", "[GNUPG:] BADSIG ABCDEF1234 Eve\n");
        assert_eq!(bad.status, "invalid");

        let missing = parse_gpg_status("pgp", "[GNUPG:] NO_PUBKEY 99887766\n");
        assert_eq!(missing.status, "missing_key");
        assert_eq!(missing.key_id.as_deref(), Some("99887766"));
    }

    #[test]
    fn parse_gpg_secret_keys_colons_extracts_id_fpr_and_email() {
        let sample = "sec:u:255:22:0123456789ABCDEF:1700000000:::u:::scESC::::::23::0:\n\
fpr:::::::::AABBCCDDEEFF0011223344550123456789ABCDEF:\n\
uid:u::::1700000000::H::Alice Example <alice@example.org>::::::::0:\n";
        let keys = parse_gpg_secret_keys_colons("pgp", sample);
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].key_id, "0123456789ABCDEF");
        assert_eq!(keys[0].email.as_deref(), Some("alice@example.org"));
    }

    #[test]
    fn wrap_multipart_signed_and_encrypted_produce_rfc3156() {
        let signed = wrap_multipart_signed(
            "From: a@example.org\r\nTo: b@example.org",
            "Content-Type: text/plain\r\n\r\nHello",
            "-----BEGIN PGP SIGNATURE-----\nSIG\n-----END PGP SIGNATURE-----",
            "pgp",
            "bnd123",
        );
        let s = String::from_utf8(signed).unwrap();
        assert!(s.contains("protocol=\"application/pgp-signature\""));
        assert!(s.contains("boundary=\"bnd123\""));

        let enc = wrap_pgp_encrypted(
            "From: a@example.org\r\nTo: b@example.org",
            "-----BEGIN PGP MESSAGE-----\nCIPHER\n-----END PGP MESSAGE-----",
            "bnd456",
        );
        let e = String::from_utf8(enc).unwrap();
        assert!(e.contains("protocol=\"application/pgp-encrypted\""));
        assert!(e.contains("Version: 1"));
    }
}
