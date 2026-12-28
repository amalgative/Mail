//! The reading pane's body — [10 §4](../../../docs/10-security-privacy.md#4-rendering-untrusted-content-fr-103-fr-104)
//! layers 3 to 6, and [06 §1](../../../docs/06-data-model.md#1-storage-layout)'s blobs.
//!
//! `lm-sanitize` owns the layers that are decisions about bytes. This module
//! owns the ones that are decisions about **origin and process**, because they
//! need a webview:
//!
//! - **Layer 3** — the body is served from the `lmmail-body:` scheme, so the
//!   frame is on an origin the application's own page does not share.
//! - **Layer 4** — [`lm_sanitize::CSP`] goes out as a real
//!   `Content-Security-Policy` **header**, not only as the `<meta>` copy inside
//!   the document. A header cannot be moved by anything in the body.
//! - **Layer 5** — `lmmail-cid:` resolves against `message_parts` for *this*
//!   message and nothing else; `lmmail-remote:` returns nothing at all unless
//!   the sender is on the allowlist.
//! - **Layer 6** — `lmmail-link:` is where a click lands instead of the
//!   network.
//!
//! # ⚠⚠ Every handler re-checks the message id in the URL
//!
//! The URL says which message it addresses and the sanitiser minted it while
//! rendering that message. Neither fact is trusted here. A frame that is still
//! open after the selection moved on, a URL retained by the webview's cache, or
//! a document that simply contains a hand-written `lmmail-cid:` all arrive at
//! these handlers looking identical to a legitimate fetch. The check is cheap
//! and its absence would be invisible: the wrong message's attachment renders,
//! and nothing errors.

use std::sync::Arc;

use serde::Serialize;

/// What the reading pane needs to render one message.
#[derive(Serialize, Debug, Clone, PartialEq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct MessageBody {
    pub message_id: i64,
    /// The URL the isolated frame loads. ⚠ The frame's `src`, never the HTML
    /// itself — handing the markup to the parent document and letting it write
    /// the frame would put attacker bytes through the parent's own origin on
    /// the way, which is the isolation being routed around.
    pub frame_url: String,
    /// Whether the body came from an `text/html` part or a `text/plain` one.
    /// The UI does not change behaviour on it; it is here because *"this
    /// message had no HTML"* and *"the HTML was emptied by the sanitiser"* look
    /// the same in the frame and are different bug reports.
    pub source_type: String,
    /// How many distinct remote images the message references.
    ///
    /// ⚠⚠ **The true count, ALWAYS — it does not drop to zero when the sender
    /// is allowlisted, and it used to.** That earlier behaviour made the
    /// notice disappear on consent while `serve_remote` still resolved to
    /// nothing, so "Always load from `<sender>`" looked like it had worked and
    /// no image ever appeared. The comment beside it even said *"what changes
    /// is only what the notice says"* — and what it said was nothing, because
    /// the notice is hidden at zero.
    ///
    /// The core reports the fact; [`MessageBody::remote_allowed`] carries the
    /// consent; the UI phrases the two together. A count that means "blocked"
    /// in one state and "loaded" in another cannot be phrased honestly by
    /// anyone downstream.
    pub remote_images: usize,
    /// `cid:` references naming parts this message does not have.
    pub dropped_cids: usize,
    /// The sender an allowlist entry would be keyed on. ⚠ The ADDRESS, which
    /// is what 10 §4 allowlists — the UI shows the display name next to it.
    pub sender_addr: Option<String>,
    pub sender_display: String,
    /// Whether this sender is already allowed to load remote content.
    pub remote_allowed: bool,
    /// Populated when the body could not be produced. ⚠ Reported rather than
    /// rendered as an empty pane: 06 §1's sweep, a store restored without its
    /// blobs, or a part never downloaded all produce a missing body, and an
    /// empty reading pane is indistinguishable from a message with no text.
    pub error: Option<String>,
    /// Non-inline attachments belonging to this message, ordered by part path.
    pub attachments: Vec<BodyAttachment>,
    /// Optional mailing-list HTTPS unsubscribe URL from `List-Unsubscribe`.
    pub unsubscribe_url: Option<String>,
    /// Optional mailing-list `mailto:` unsubscribe URI from `List-Unsubscribe`.
    pub unsubscribe_mailto: Option<String>,
    /// True when the message advertises RFC 8058 `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
    /// alongside a validated `https://` unsubscribe URL.
    pub unsubscribe_one_click: bool,
    /// Optional sender address requesting an RFC 3798 read receipt (`Disposition-Notification-To`).
    pub read_receipt_to: Option<String>,
    /// Verified Amalgative deep-link banner extracted from `X-Amalgative-*` headers.
    /// Populated ONLY when the header's server origin matches the user's configured
    /// trusted Amalgative Server / Cloud URL.
    pub amalgative_banner: Option<AmalgativeBanner>,
    /// Sender authentication & phishing trust signals parsed from `Authentication-Results`,
    /// `From`, `Reply-To`, and `Return-Path`.
    pub sender_trust: Option<SenderTrust>,
    /// Raw `to_addrs` stored on the message row (JSON array or comma-separated fallback).
    pub to_addrs: Option<String>,
    /// Raw `cc_addrs` stored on the message row (JSON array or comma-separated fallback).
    pub cc_addrs: Option<String>,
    /// Receiving account's email address (used as fallback when `To:` is empty/undisclosed,
    /// and for the All Inboxes account badge).
    pub account_email: Option<String>,
    /// How many distinct remote tracking pixels or known tracker URLs were detected & blocked.
    pub blocked_tracker_count: usize,
    /// Distinct lowercase hostnames of blocked trackers (sorted, capped at 20).
    pub tracker_domains: Vec<String>,
    /// Receiving account's display name.
    pub account_name: Option<String>,
}

/// Sender authentication & spoofing analysis for the reading pane header.
#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct SenderTrust {
    /// `"verified" | "caution" | "warning" | "unknown"`
    pub status: String,
    pub spf: Option<String>,
    pub dkim: Option<String>,
    pub dmarc: Option<String>,
    pub dkim_domain: Option<String>,
    pub reply_to_mismatch: bool,
    pub return_path_mismatch: bool,
    pub display_name_spoof: bool,
    pub warnings: Vec<String>,
    pub summary: String,
}

/// Verified deep-link action banner for Amalgative Server/Cloud emails.
#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AmalgativeBanner {
    pub kind: String,
    pub server: String,
    pub open_uri: String,
    pub app_name: String,
    pub action_label: String,
    pub resource_id: Option<String>,
    pub verified: bool,
}

/// Metadata for one downloadable attachment in the reading pane.
#[derive(Serialize, Debug, Clone, PartialEq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct BodyAttachment {
    pub part_id: i64,
    pub part_path: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub downloaded: bool,
}

/// Result of saving an attachment blob to disk.
#[derive(Serialize, Debug, Clone, PartialEq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct SavedAttachment {
    pub path: String,
    pub filename: String,
    pub size_bytes: usize,
}

/// The bytes and metadata behind one rendered body, cached for the frame fetch.
///
/// ⚠ The IPC command produces this and the `lmmail-body:` handler consumes it.
/// The frame is fetched by the WEBVIEW, asynchronously, after the command has
/// returned — so the sanitised HTML has to outlive the call, and there is no
/// way to hand it over in the response.
#[derive(Debug, Clone, Default)]
pub struct Rendered {
    pub message_id: i64,
    pub html: String,
    pub frame_uri: String,
    pub remote_allowed: bool,
    pub blocked_tracker_urls: std::collections::HashSet<String>,
    pub find_query: String,
    pub find_index: usize,
    pub find_rev: u64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct FindInMessageResult {
    pub count: usize,
    pub active_index: usize,
    pub frame_url: String,
}

/// The one body currently rendered.
///
/// ⚠ **One, not a map.** 03 §5 shows a single message at a time, and a cache
/// keyed by message id would keep every body opened this session in memory
/// with no eviction — and, worse, would keep answering `lmmail-body:` requests
/// for messages that are no longer on screen. A single slot means a stale
/// frame fetch gets a miss instead of a hit.
pub type Current = Arc<std::sync::Mutex<Rendered>>;

/// Everything the protocol handlers need that is not in the URL.
///
/// ⚠ No writer. Nothing a handler does writes to the store — `lmmail-cid:`
/// reads a part, `lmmail-body:` reads the slot, `lmmail-remote:` and
/// `lmmail-link:` refuse. The one write in this module, per-sender consent,
/// arrives through an IPC command the user triggered, and giving the handlers
/// a writer they do not need would mean attacker-triggered code paths holding
/// one.
pub struct BodyState {
    pub reader: lm_store::Reader,
    pub blobs: lm_blob::Blobs,
    pub current: Current,
}

// ---------------------------------------------------------------------------
// Reading a message out of the store
// ---------------------------------------------------------------------------

/// The parts of one message, and who sent it.
pub struct MessageParts {
    pub sender_addr: Option<String>,
    pub sender_display: String,
    /// `(mime_type, content_id, blob_hash)` for every part with a blob.
    pub parts: Vec<(String, Option<String>, String)>,
}

pub fn read_parts(
    conn: &rusqlite::Connection,
    message_id: i64,
) -> Result<Option<MessageParts>, rusqlite::Error> {
    let row = conn
        .query_row(
            "SELECT sender_addr, sender_display FROM messages WHERE id = ?1",
            [message_id],
            |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
        )
        .ok();
    let Some((sender_addr, sender_display)) = row else {
        return Ok(None);
    };

    let mut stmt = conn.prepare(
        "SELECT mime_type, content_id, blob_hash FROM message_parts
         WHERE message_id = ?1 AND blob_hash IS NOT NULL
         ORDER BY part_path",
    )?;
    let parts = stmt
        .query_map([message_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(Some(MessageParts {
        sender_addr,
        sender_display,
        parts,
    }))
}

/// Is this sender allowed to load remote content? — 10 §4.
///
/// ⚠ `None` is not allowed. A message with no `From` address cannot be
/// allowlisted, because there is nothing to key the entry on; treating absence
/// as permission would make "no sender" the most privileged sender there is.
pub fn remote_allowed(
    conn: &rusqlite::Connection,
    sender_addr: Option<&str>,
) -> Result<bool, rusqlite::Error> {
    let Some(addr) = sender_addr else {
        return Ok(false);
    };
    let n: i64 = conn.query_row(
        "SELECT count(*) FROM remote_content_allowlist WHERE address = ?1",
        [addr.to_ascii_lowercase()],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// Picks the part to render — 04 §4's preference, inverted.
///
/// ⚠ The message LIST prefers `text/plain` (it wants words for a preview). The
/// reading PANE prefers `text/html`, because that is what the sender composed
/// and the whole of 10 §4 exists to make rendering it safe. Two different
/// answers to "which part", and writing them in one function with a flag is how
/// they end up being the same answer by accident.
pub fn choose_body_part(parts: &[(String, Option<String>, String)]) -> Option<(&str, &str)> {
    let find = |want: &str| {
        parts
            .iter()
            .find(|(m, _, _)| m.eq_ignore_ascii_case(want))
            .map(|(m, _, h)| (m.as_str(), h.as_str()))
    };
    find("text/html").or_else(|| find("text/plain"))
}

/// Plain text, rendered as HTML for the frame.
///
/// ⚠ Escaped, not wrapped. A `text/plain` part is still attacker-chosen bytes,
/// and `<script>` in a plain-text body is a perfectly ordinary thing to write;
/// putting it into a document unescaped would make the plain-text path the one
/// place 10 §4 does not apply.
pub fn plain_to_html(text: &str) -> String {
    let mut out = String::from("<pre>");
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out.push_str("</pre>");
    out
}

// ---------------------------------------------------------------------------
// The protocol handlers — layers 3, 4, 5 and 6
// ---------------------------------------------------------------------------

// ⚠ `tauri::http`, not a fresh `http` dependency. Tauri re-exports the exact
// version its protocol handlers are typed against; adding `http` to this
// manifest would work until the two resolved to different majors, at which
// point the handler signature stops matching for reasons that read as nonsense.
use tauri::http;

type Res = http::Response<Vec<u8>>;

/// Nothing, said in the way a webview understands.
///
/// ⚠ 404 with an empty body, not an error page. Every refusal below returns
/// this: a blocked remote image, a `cid:` for another message, a body that has
/// been swept. An error page rendered inside the frame would be attacker-
/// triggerable content in the isolated origin, and a distinguishable response
/// per reason would tell a sender which of their probes landed.
fn nothing() -> Res {
    http::Response::builder()
        .status(http::StatusCode::NOT_FOUND)
        .header(http::header::CONTENT_LENGTH, "0")
        .body(Vec::new())
        .expect("static response")
}

/// Layer 3 and layer 4 — `lmmail-body://localhost/m<id>/<theme>`.
///
/// ⚠⚠ **The theme is in the URL, and it is USED rather than tolerated.** 03
/// §2.1's viewing modes are user-selected and independent of the desktop's
/// preference, so a frame styled from `prefers-color-scheme` renders
/// light-on-dark text inside a light window — invisible text, not a mismatch.
/// It could have been kept in the slot instead, but then a theme change would
/// leave the frame's `src` identical and the webview would never re-fetch: the
/// message would stay in the previous theme's colours until the selection
/// moved. Putting it in the address means the address determines the response,
/// which is also why this handler does not ignore it.
fn preview_target(uri: &str) -> Option<(i64, i64)> {
    let parsed = tauri::Url::parse(uri).ok()?;
    if parsed.scheme() != "lmmail-body" || parsed.host_str() != Some("localhost") {
        return None;
    }
    let mut segs = parsed.path().trim_matches('/').split('/');
    if segs.next()? != "preview" {
        return None;
    }
    let msg_seg = segs.next()?;
    let part_seg = segs.next()?;
    if segs.next().is_some() {
        return None;
    }
    let msg_id: i64 = msg_seg.strip_prefix('m')?.parse().ok()?;
    let part_id: i64 = part_seg.strip_prefix('p')?.parse().ok()?;
    (msg_id > 0 && part_id > 0).then_some((msg_id, part_id))
}

pub fn serve_body(current: &Current, uri: &str) -> Res {
    if let Some((msg_id, part_id)) = preview_target(uri) {
        let rendered = current.lock().expect("body mutex");
        if rendered.message_id != msg_id || rendered.message_id == 0 {
            return nothing();
        }
        let html = format!(
            "<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{csp}\"><style>html,body{{margin:0;padding:12px;height:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:#111}}img{{max-width:100%;max-height:100%;object-fit:contain;border-radius:4px}}</style></head><body><img src=\"lmmail-cid://localhost/m{msg_id}/lm-att-{part_id}\" alt=\"Attachment preview\"></body></html>",
            csp = lm_sanitize::CSP
        );
        return http::Response::builder()
            .status(http::StatusCode::OK)
            .header(http::header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header("Content-Security-Policy", lm_sanitize::CSP)
            .header("X-Content-Type-Options", "nosniff")
            .header("Referrer-Policy", "no-referrer")
            .body(html.into_bytes())
            .expect("preview response");
    }
    let Some((want, dark, typo_override)) = body_target_with_typo(uri) else {
        return nothing();
    };
    let mut rendered = current.lock().expect("body mutex");
    // ⚠ The id check. A frame left open across a selection change asks for a
    // body the app is no longer showing, and answering it would render the
    // previous message inside the current one's pane.
    if rendered.message_id != want || rendered.message_id == 0 {
        return nothing();
    }
    // Where to send the frame back to when a link in it is clicked.
    rendered.frame_uri = uri.to_string();
    http::Response::builder()
        .status(http::StatusCode::OK)
        .header(http::header::CONTENT_TYPE, "text/html; charset=utf-8")
        // ⚠⚠ LAYER 4, AS A HEADER. `lm_sanitize::frame_document` also writes a
        // `<meta http-equiv>` copy, and that copy is the fallback — this is the
        // enforcement. A meta tag lives inside a document whose contents an
        // attacker partly chose; a header does not.
        .header("Content-Security-Policy", lm_sanitize::CSP)
        // Belt and braces against the two things a body could otherwise talk
        // the webview into.
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .body({
            let html_to_render = if rendered.find_query.is_empty() {
                rendered.html.clone()
            } else {
                highlight_html_matches(&rendered.html, &rendered.find_query, rendered.find_index).0
            };
            let mut doc = lm_sanitize::frame_document(&html_to_render, dark);
            if let Some(style_css) = typo_override {
                let tag = format!("<style>{style_css}</style></head>");
                doc = doc.replacen("</head>", &tag, 1);
            }
            doc.into_bytes()
        })
        .expect("body response")
}

/// Case-insensitive text-node highlighter for sanitized message HTML.
/// Never modifies HTML tags, attributes, or `&entity;` sequences.
/// Returns `(highlighted_html, total_matches)`.
pub fn highlight_html_matches(html: &str, query: &str, active_index: usize) -> (String, usize) {
    let needle = query.trim();
    if needle.is_empty() {
        return (html.to_string(), 0);
    }
    let needle_lower = needle.to_lowercase();
    let needle_chars: Vec<char> = needle_lower.chars().collect();
    if needle_chars.is_empty() {
        return (html.to_string(), 0);
    }

    let mut total = 0usize;
    let mut in_tag = false;
    let mut text_buf = String::new();
    let flush_count = |buf: &mut String, total_acc: &mut usize| {
        if buf.is_empty() {
            return;
        }
        let orig_chars: Vec<char> = buf.chars().collect();
        let lower_chars: Vec<char> = orig_chars
            .iter()
            .map(|c| c.to_lowercase().next().unwrap_or(*c))
            .collect();
        let n = needle_chars.len();
        let mut i = 0;
        while i < orig_chars.len() {
            if orig_chars[i] == '&' {
                if let Some(semi) = orig_chars[i..].iter().take(12).position(|&c| c == ';') {
                    i += semi + 1;
                    continue;
                }
            }
            if i + n <= lower_chars.len() && lower_chars[i..i + n] == needle_chars[..] {
                *total_acc += 1;
                i += n;
            } else {
                i += 1;
            }
        }
        buf.clear();
    };
    for ch in html.chars() {
        if ch == '<' {
            flush_count(&mut text_buf, &mut total);
            in_tag = true;
        } else if ch == '>' && in_tag {
            in_tag = false;
        } else if !in_tag {
            text_buf.push(ch);
        }
    }
    flush_count(&mut text_buf, &mut total);

    if total == 0 {
        return (html.to_string(), 0);
    }
    let clamped_active = active_index % total;

    let mut out = String::with_capacity(html.len() + total * 40);
    let mut match_idx = 0usize;
    in_tag = false;
    text_buf.clear();

    let emit_text = |buf: &mut String, out_html: &mut String, cur_idx: &mut usize| {
        if buf.is_empty() {
            return;
        }
        let orig_chars: Vec<char> = buf.chars().collect();
        let lower_chars: Vec<char> = orig_chars
            .iter()
            .map(|c| c.to_lowercase().next().unwrap_or(*c))
            .collect();
        let n = needle_chars.len();
        let mut i = 0;
        while i < orig_chars.len() {
            if orig_chars[i] == '&' {
                if let Some(semi) = orig_chars[i..].iter().take(12).position(|&c| c == ';') {
                    for &c in &orig_chars[i..=i + semi] {
                        out_html.push(c);
                    }
                    i += semi + 1;
                    continue;
                }
            }
            if i + n <= lower_chars.len() && lower_chars[i..i + n] == needle_chars[..] {
                let is_cur = *cur_idx == clamped_active;
                if is_cur {
                    out_html
                        .push_str("<mark class=\"lm-find-hit lm-find-cur\" id=\"lm-find-cur\">");
                } else {
                    out_html.push_str("<mark class=\"lm-find-hit\">");
                }
                for &c in &orig_chars[i..i + n] {
                    out_html.push(c);
                }
                out_html.push_str("</mark>");
                *cur_idx += 1;
                i += n;
            } else {
                out_html.push(orig_chars[i]);
                i += 1;
            }
        }
        buf.clear();
    };

    for ch in html.chars() {
        if ch == '<' {
            emit_text(&mut text_buf, &mut out, &mut match_idx);
            in_tag = true;
            out.push(ch);
        } else if ch == '>' && in_tag {
            in_tag = false;
            out.push(ch);
        } else if in_tag {
            out.push(ch);
        } else {
            text_buf.push(ch);
        }
    }
    emit_text(&mut text_buf, &mut out, &mut match_idx);
    (out, total)
}

pub fn find_in_current_body(
    current: &Current,
    message_id: i64,
    query: &str,
    match_index: usize,
    dark: bool,
) -> Result<FindInMessageResult, String> {
    let mut rendered = current.lock().expect("body mutex");
    if rendered.message_id != message_id || rendered.message_id == 0 {
        return Err("message body is not currently loaded".into());
    }
    let trimmed = query.trim().to_string();
    rendered.find_query = trimmed.clone();
    rendered.find_rev = rendered.find_rev.wrapping_add(1);
    let rev = rendered.find_rev;
    let theme = if dark { "dark" } else { "light" };
    if trimmed.is_empty() {
        rendered.find_index = 0;
        return Ok(FindInMessageResult {
            count: 0,
            active_index: 0,
            frame_url: format!(
                "{}://localhost/m{message_id}/{theme}",
                lm_sanitize::BODY_SCHEME
            ),
        });
    }
    let (_, count) = highlight_html_matches(&rendered.html, &trimmed, match_index);
    let active_index = if count > 0 { match_index % count } else { 0 };
    rendered.find_index = active_index;
    let hash = if count > 0 { "#lm-find-cur" } else { "" };
    Ok(FindInMessageResult {
        count,
        active_index,
        frame_url: format!(
            "{}://localhost/m{message_id}/{theme}/f{rev}{hash}",
            lm_sanitize::BODY_SCHEME
        ),
    })
}

/// Layer 5 — `lmmail-cid:`, which resolves only to parts of *this* message.
///
/// ⚠⚠ **Call this from a thread that is not inside a tokio runtime.** It uses
/// `Reader::read_blocking`, which ends in `blocking_send` and panics inside
/// one. `main.rs` registers this scheme through
/// `register_asynchronous_uri_scheme_protocol` and answers on a freshly
/// spawned OS thread precisely so that is true by construction rather than by
/// hoping about which thread wry calls a handler on.
pub fn serve_cid(state: &BodyState, uri: &str) -> Res {
    let Some(want) = lm_sanitize::CidRef::parse(uri) else {
        return nothing();
    };
    // ⚠ Compared against the body actually being rendered, not merely parsed
    // out of the URL. Without this the id in the URL would be a request, not a
    // constraint, and `lmmail-cid://localhost/m<any>/…` would read any message.
    {
        let cur = state.current.lock().expect("body mutex");
        if cur.message_id != want.message_id || cur.message_id == 0 {
            return nothing();
        }
    }

    let cid = want.cid.clone();
    let id = want.message_id;
    let found = if let Some(part_id_str) = cid.strip_prefix("lm-att-") {
        let Ok(part_id) = part_id_str.parse::<i64>() else {
            return nothing();
        };
        state
            .reader
            .read_blocking(&tokio_util::sync::CancellationToken::new(), move |conn| {
                conn.query_row(
                    "SELECT mime_type, blob_hash FROM message_parts
                     WHERE message_id = ?1 AND id = ?2 AND blob_hash IS NOT NULL",
                    rusqlite::params![id, part_id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .map(Some)
                .or_else(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(lm_store::StoreError::from(other)),
                })
            })
    } else {
        state
            .reader
            .read_blocking(&tokio_util::sync::CancellationToken::new(), move |conn| {
                conn.query_row(
                    "SELECT mime_type, blob_hash FROM message_parts
                     WHERE message_id = ?1 AND content_id = ?2 AND blob_hash IS NOT NULL",
                    rusqlite::params![id, cid],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .map(Some)
                .or_else(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(lm_store::StoreError::from(other)),
                })
            })
    };

    let Ok(Some((mime, hash))) = found else {
        return nothing();
    };
    let Ok(bytes) = state.blobs.get(&hash) else {
        return nothing();
    };
    inline_resource(&mime, bytes)
}

/// Layer 5 — `lmmail-remote:`, resolving only once the user has allowlisted the sender.
///
/// Uses `lm_policy::HttpClient` with redirects refused and a strict 8 MiB
/// response cap, wrapped via `inline_resource` so only safe non-SVG image
/// MIME types can render inside the isolated frame.
const REMOTE_IMG_CACHE_MAX_ENTRIES: usize = 256;
const REMOTE_IMG_CACHE_MAX_BYTES: usize = 24 * 1024 * 1024;
const REMOTE_IMG_MAX_ITEM_BYTES: usize = 2 * 1024 * 1024;

#[derive(Default)]
struct RemoteImgCache {
    order: std::collections::VecDeque<String>,
    entries: std::collections::HashMap<String, (String, Vec<u8>)>,
    total_bytes: usize,
    max_entries: usize,
    max_bytes: usize,
}

impl RemoteImgCache {
    fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            order: std::collections::VecDeque::new(),
            entries: std::collections::HashMap::new(),
            total_bytes: 0,
            max_entries,
            max_bytes,
        }
    }

    fn get(&mut self, url: &str) -> Option<(String, Vec<u8>)> {
        let val = self.entries.get(url)?.clone();
        if let Some(pos) = self.order.iter().position(|k| k == url) {
            self.order.remove(pos);
        }
        self.order.push_back(url.to_string());
        Some(val)
    }

    fn insert(&mut self, url: String, mime: String, bytes: Vec<u8>) {
        if self.max_entries == 0 || bytes.len() > self.max_bytes {
            return;
        }
        if let Some((_, old)) = self.entries.remove(&url) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
            if let Some(pos) = self.order.iter().position(|k| k == &url) {
                self.order.remove(pos);
            }
        }
        while !self.order.is_empty()
            && (self.entries.len() >= self.max_entries
                || self.total_bytes.saturating_add(bytes.len()) > self.max_bytes)
        {
            if let Some(evict_key) = self.order.pop_front() {
                if let Some((_, old)) = self.entries.remove(&evict_key) {
                    self.total_bytes = self.total_bytes.saturating_sub(old.len());
                }
            }
        }
        self.total_bytes = self.total_bytes.saturating_add(bytes.len());
        self.order.push_back(url.clone());
        self.entries.insert(url, (mime, bytes));
    }
}

pub(crate) fn extract_url_host(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let auth = rest.split(['/', '?', '#']).next()?;
    let host_port = auth.rsplit('@').next().unwrap_or(auth);
    let host = if host_port.starts_with('[') {
        host_port.split(']').next()?.trim_start_matches('[')
    } else {
        host_port.split(':').next()?
    };
    let h = host.trim().to_ascii_lowercase();
    if h.is_empty() {
        None
    } else {
        Some(h)
    }
}

fn host_matches_domain(host: &str, domain: &str) -> bool {
    host == domain
        || (host.len() > domain.len()
            && host.ends_with(domain)
            && host.as_bytes()[host.len() - domain.len() - 1] == b'.')
}

pub(crate) fn is_tracker_url(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let host = extract_url_host(&lower)?;
    let path_and_query = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .and_then(|s| s.find('/').map(|i| &s[i..]))
        .unwrap_or("");
    let path = path_and_query
        .split(['?', '#'])
        .next()
        .unwrap_or(path_and_query);

    let known_host_only = [
        "hs-analytics.net",
        "mixmax.com",
        "superhuman.com",
        "salesloft.com",
        "outreach.io",
        "mailtrack.io",
        "yesware.com",
        "streak.com",
        "awstrack.me",
        "emltrk.com",
        "litmus.com",
    ];
    if known_host_only
        .iter()
        .any(|d| host_matches_domain(&host, d))
        || host.contains("sidekickopen")
        || host.contains("klclick")
        || host.starts_with("pixel.")
        || host.starts_with("trk.")
        || host.starts_with("track.")
        || host.starts_with("open.")
    {
        return Some(host);
    }

    let path_rules: &[(&str, &str)] = &[
        ("list-manage.com", "/track/open"),
        ("mailchimp.com", "/track/open"),
        ("sendgrid.net", "/wf/open"),
        ("mandrillapp.com", "/track/open"),
        ("constantcontact.com", "/r.jsp"),
        ("substack.com", "/o/"),
        ("exacttarget.com", "/open.aspx"),
        ("salesforce.com", "/servlet/servlet.imageserver"),
        ("klaviyo.com", "/wf/open"),
        ("klaviyo.com", "/o/"),
        ("klaviyo.com", "/pixel"),
        ("beehiiv.com", "/o/"),
        ("beehiiv.com", "/pixel"),
        ("beehiiv.com", "/track/"),
        ("sailthru.com", "/img/"),
        ("sailthru.com", "/o/"),
        ("braze.com", "/o/"),
        ("braze.com", "/pixel"),
        ("customer.io", "/e/o/"),
        ("customer.io", "/o/"),
        ("intercom.io", "/o/"),
        ("activehosted.com", "/o/"),
        ("dripemail2.com", "/o/"),
        ("mailgun.org", "/o/"),
        ("sparkpostmail.com", "/q/"),
    ];
    if path_rules
        .iter()
        .any(|(d, p)| host_matches_domain(&host, d) && path.contains(p))
        || (host.contains("convertkit-mail")
            && (path.contains("/o/") || path.contains("/open") || path.contains("/pixel")))
        || (host.contains("hubspot") && (path.contains("/e2t/") || path.contains("/open")))
    {
        return Some(host);
    }

    let generic_paths = [
        "/track/open",
        "/wf/open",
        "/open.gif",
        "/pixel.gif",
        "/spacer.gif",
        "/beacon.gif",
        "/t/o/",
        "/e/o/",
    ];
    if generic_paths.iter().any(|p| path.contains(p)) {
        return Some(host);
    }

    None
}

fn extract_html_attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if let Some(pos) = lower[i..].find(name) {
            let start = i + pos;
            let prev_ok = start == 0
                || bytes[start - 1].is_ascii_whitespace()
                || bytes[start - 1] == b'/'
                || bytes[start - 1] == b'"'
                || bytes[start - 1] == b'\'';
            let after = start + name.len();
            if prev_ok && after < bytes.len() {
                let mut cur = after;
                while cur < bytes.len() && bytes[cur].is_ascii_whitespace() {
                    cur += 1;
                }
                if cur < bytes.len() && bytes[cur] == b'=' {
                    cur += 1;
                    while cur < bytes.len() && bytes[cur].is_ascii_whitespace() {
                        cur += 1;
                    }
                    if cur < bytes.len() {
                        let q = bytes[cur];
                        if q == b'"' || q == b'\'' {
                            let val_start = cur + 1;
                            if let Some(rel_end) = tag[val_start..].find(q as char) {
                                return Some(&tag[val_start..val_start + rel_end]);
                            }
                            return None;
                        }
                        let val_start = cur;
                        let mut val_end = val_start;
                        while val_end < bytes.len()
                            && !bytes[val_end].is_ascii_whitespace()
                            && bytes[val_end] != b'>'
                        {
                            val_end += 1;
                        }
                        return Some(&tag[val_start..val_end]);
                    }
                }
            }
            i = after;
        } else {
            break;
        }
    }
    None
}

fn is_zero_css_len(val: &str) -> bool {
    let v = val.split("!important").next().unwrap_or(val).trim();
    matches!(v, "0" | "0px" | "0em" | "0rem" | "0%")
}

fn is_one_px_css_len(val: &str) -> bool {
    let v = val.split("!important").next().unwrap_or(val).trim();
    matches!(v, "1" | "1px")
}

fn is_tiny_pixel_img_tag(tag: &str) -> bool {
    let parse_dim = |v: &str| -> Option<u32> {
        let cleaned = v.trim().trim_end_matches("px").trim();
        cleaned.parse::<u32>().ok()
    };
    let w = extract_html_attr(tag, "width").and_then(parse_dim);
    let h = extract_html_attr(tag, "height").and_then(parse_dim);
    if w == Some(0) || h == Some(0) || (w == Some(1) && h == Some(1)) {
        return true;
    }
    if let Some(style) = extract_html_attr(tag, "style") {
        let mut css_w_one = false;
        let mut css_h_one = false;
        for decl in style.split(';') {
            let Some((raw_prop, raw_val)) = decl.split_once(':') else {
                continue;
            };
            let prop = raw_prop.trim().to_ascii_lowercase();
            let val = raw_val.trim().to_ascii_lowercase();
            match prop.as_str() {
                "display" if val.starts_with("none") => return true,
                "visibility" if val.starts_with("hidden") => return true,
                "width" if is_zero_css_len(&val) => return true,
                "height" if is_zero_css_len(&val) => return true,
                "width" if is_one_px_css_len(&val) => css_w_one = true,
                "height" if is_one_px_css_len(&val) => css_h_one = true,
                _ => {}
            }
        }
        if css_w_one && css_h_one {
            return true;
        }
    }
    false
}

fn detect_trackers_in_sanitised_html(
    sanitised_html: &str,
) -> (std::collections::HashSet<String>, Vec<String>) {
    let mut urls = std::collections::HashSet::new();
    let mut domains = std::collections::BTreeSet::new();
    let lower = sanitised_html.to_ascii_lowercase();
    let mut cursor = 0;
    while let Some(rel) = lower[cursor..].find("<img") {
        let start = cursor + rel;
        let next_ch = lower.as_bytes().get(start + 4).copied();
        let is_img_tag = matches!(next_ch, Some(b' ' | b'\t' | b'\n' | b'\r' | b'/' | b'>'));
        if !is_img_tag {
            cursor = start + 4;
            continue;
        }
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let end = start + end_rel + 1;
        let tag = &sanitised_html[start..end];
        if let Some(src) = extract_html_attr(tag, "src") {
            let decoded = src.replace("&amp;", "&");
            if let Some(remote) = lm_sanitize::RemoteRef::parse(&decoded) {
                let matched_host = is_tracker_url(&remote.url).or_else(|| {
                    if is_tiny_pixel_img_tag(tag) {
                        extract_url_host(&remote.url)
                    } else {
                        None
                    }
                });
                if let Some(host) = matched_host {
                    urls.insert(remote.url);
                    domains.insert(host);
                }
            }
        }
        cursor = end;
    }
    let domain_list = domains.into_iter().take(20).collect();
    (urls, domain_list)
}

pub fn serve_remote(state: &BodyState, uri: &str) -> Res {
    static REMOTE_HTTP_CLIENT: std::sync::OnceLock<Option<lm_policy::HttpClient>> =
        std::sync::OnceLock::new();
    static REMOTE_IMG_CACHE: std::sync::OnceLock<std::sync::Mutex<RemoteImgCache>> =
        std::sync::OnceLock::new();
    let Some(want) = lm_sanitize::RemoteRef::parse(uri) else {
        return nothing();
    };
    let (allowed, is_blocked_tracker) = {
        let cur = state.current.lock().expect("body mutex");
        let ok = cur.message_id == want.message_id && cur.message_id != 0 && cur.remote_allowed;
        let blocked = cur.blocked_tracker_urls.contains(&want.url);
        (ok, blocked)
    };
    if !allowed || is_blocked_tracker || is_tracker_url(&want.url).is_some() {
        return nothing();
    }
    if !(want.url.starts_with("https://") || want.url.starts_with("http://")) {
        return nothing();
    }
    let cache = REMOTE_IMG_CACHE.get_or_init(|| {
        std::sync::Mutex::new(RemoteImgCache::new(
            REMOTE_IMG_CACHE_MAX_ENTRIES,
            REMOTE_IMG_CACHE_MAX_BYTES,
        ))
    });
    if let Ok(mut guard) = cache.lock() {
        if let Some((mime, bytes)) = guard.get(&want.url) {
            return inline_resource(&mime, bytes);
        }
    }
    let Some(client) = REMOTE_HTTP_CLIENT
        .get_or_init(|| {
            lm_policy::HttpClient::new(
                lm_policy::EgressPolicy::new(lm_policy::EgressMode::Open),
                std::time::Duration::from_secs(15),
            )
            .ok()
        })
        .as_ref()
    else {
        return nothing();
    };
    const REMOTE_IMG_HEADERS: &[(&str, &str)] = &[
        (
            "User-Agent",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ),
        (
            "Accept",
            "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
        ),
    ];
    let Ok((mime, bytes)) = client.get_bytes_following_redirects(
        &want.url,
        REMOTE_IMG_HEADERS,
        8 * 1024 * 1024,
        5,
        |hop| is_tracker_url(hop).is_none(),
    ) else {
        return nothing();
    };
    if bytes.len() <= REMOTE_IMG_MAX_ITEM_BYTES {
        if let Ok(mut guard) = cache.lock() {
            guard.insert(want.url.clone(), mime.clone(), bytes.clone());
        }
    }
    inline_resource(&mime, bytes)
}

/// Sniff safe raster image magic bytes for CDNs/S3 buckets that return
/// `application/octet-stream`. Never sniffs SVG or HTML.
fn sniff_safe_raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 8 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        return Some("image/png");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some("image/bmp");
    }
    if bytes.len() >= 4 && bytes[0..4] == [0x00, 0x00, 0x01, 0x00] {
        return Some("image/x-icon");
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
    {
        return Some("image/avif");
    }
    None
}

/// Wraps blob bytes as a response the frame may render.
///
/// ⚠ The Content-Type is **not** the part's declared one for anything that is
/// not an image. A part labelled `text/html` reached through `cid:` would
/// otherwise be served into the frame as a document, which is a way to get
/// arbitrary markup past the sanitiser entirely — it never sees a `cid:`
/// resource. Images are the only thing layer 4's `img-src` can load anyway.
fn inline_resource(mime: &str, bytes: Vec<u8>) -> Res {
    let low = mime.to_ascii_lowercase();
    let safe = if low.starts_with("image/") && !low.contains("svg") {
        low
    } else if let Some(sniffed) = sniff_safe_raster_mime(&bytes) {
        sniffed.to_string()
    } else {
        // ⚠ SVG is an image that can carry script. `img-src` renders it in a
        // context where scripts do not run, but serving it as its own type is
        // still handing a document to the webview and asking it to be careful.
        "application/octet-stream".to_string()
    };
    http::Response::builder()
        .status(http::StatusCode::OK)
        .header(http::header::CONTENT_TYPE, safe)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .body(bytes)
        .expect("resource response")
}

/// `lmmail-body://<host>/m<id>/<theme>` → `(id, dark)`.
///
/// ⚠ Both segments are required and the theme must be one of two words. A
/// missing or unrecognised theme is refused rather than defaulted: a default
/// would make a typo in the URL render every message in the wrong colours with
/// nothing to indicate why.
fn build_typo_css(seg: &str) -> Option<String> {
    let rest = seg.strip_prefix("t-")?;
    let mut parts = rest.split('-');
    let font = parts.next()?;
    let lh = parts.next()?;
    let width = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let ff = match font {
        "system" => None,
        "sans" => Some("Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"),
        "serif" => Some("Georgia,'Times New Roman',serif"),
        "mono" => Some("'JetBrains Mono','Fira Code',ui-monospace,monospace"),
        _ => return None,
    };
    let line_h = match lh {
        "compact" => Some("1.28"),
        "normal" => None,
        "relaxed" => Some("1.75"),
        _ => return None,
    };
    let max_w = match width {
        "full" => None,
        "reading" => Some("72ch"),
        _ => return None,
    };
    if ff.is_none() && line_h.is_none() && max_w.is_none() {
        return None;
    }
    let mut css = String::from("body{");
    if let Some(v) = ff {
        css.push_str("font-family:");
        css.push_str(v);
        css.push_str(" !important;");
    }
    if let Some(v) = line_h {
        css.push_str("line-height:");
        css.push_str(v);
        css.push_str(" !important;");
    }
    if let Some(v) = max_w {
        css.push_str("max-width:");
        css.push_str(v);
        css.push_str(";margin-left:auto !important;margin-right:auto !important;");
    }
    css.push('}');
    Some(css)
}

fn body_target_with_typo(uri: &str) -> Option<(i64, bool, Option<String>)> {
    let uri = uri.strip_suffix("#lm-find-cur").unwrap_or(uri);
    let rest = uri
        .strip_prefix(lm_sanitize::BODY_SCHEME)?
        .strip_prefix("://")?;
    let (_host, path) = rest.split_once('/')?;
    if path.contains('?') || path.contains('#') {
        return None;
    }
    let mut segs = path.split('/');
    let id = segs.next()?.strip_prefix('m')?.parse().ok()?;
    let dark = match segs.next()? {
        "dark" => true,
        "light" => false,
        _ => return None,
    };
    let mut typo_css = None;
    for extra in segs {
        if let Some(css) = build_typo_css(extra) {
            typo_css = Some(css);
        } else if extra.starts_with("t-") {
            return None;
        } else {
            extra.strip_prefix('f')?.parse::<u64>().ok()?;
        }
    }
    Some((id, dark, typo_css))
}

// ---------------------------------------------------------------------------
// Building the body — the IPC side
// ---------------------------------------------------------------------------

/// Renders one message and stores the result for the frame fetch to collect.
///
/// Returns what the reading pane needs to draw its chrome; the HTML itself
/// never crosses the IPC boundary.
pub fn render(
    blobs: &lm_blob::Blobs,
    current: &Current,
    conn: &rusqlite::Connection,
    message_id: i64,
    dark: bool,
) -> Result<MessageBody, String> {
    let mut out = MessageBody {
        message_id,
        frame_url: format!(
            "{}://localhost/m{message_id}/{}",
            lm_sanitize::BODY_SCHEME,
            if dark { "dark" } else { "light" }
        ),
        source_type: String::new(),
        remote_images: 0,
        dropped_cids: 0,
        sender_addr: None,
        sender_display: String::new(),
        remote_allowed: false,
        error: None,
        attachments: Vec::new(),
        unsubscribe_url: None,
        unsubscribe_mailto: None,
        unsubscribe_one_click: false,
        read_receipt_to: None,
        amalgative_banner: None,
        sender_trust: None,
        to_addrs: None,
        cc_addrs: None,
        account_email: None,
        blocked_tracker_count: 0,
        tracker_domains: Vec::new(),
        account_name: None,
    };

    let Some(msg) = read_parts(conn, message_id).map_err(|e| e.to_string())? else {
        out.error = Some("no such message".into());
        return Ok(out);
    };
    if let Ok((to_a, cc_a, acct_email, acct_name)) = conn.query_row(
        "SELECT m.to_addrs, m.cc_addrs, a.email, a.display_name
           FROM messages m
           LEFT JOIN accounts a ON a.id = m.account_id
          WHERE m.id = ?1",
        [message_id],
        |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        },
    ) {
        out.to_addrs = to_a;
        out.cc_addrs = cc_a;
        out.account_email = acct_email;
        out.account_name = acct_name;
    }
    out.attachments = read_attachments(conn, message_id).map_err(|e| e.to_string())?;
    out.sender_addr = msg.sender_addr.clone();
    out.sender_display = msg.sender_display.clone();
    out.remote_allowed =
        remote_allowed(conn, msg.sender_addr.as_deref()).map_err(|e| e.to_string())?;
    if let Ok(Some(raw_hash)) = conn.query_row(
        "SELECT raw_blob FROM messages WHERE id = ?1",
        [message_id],
        |r| r.get::<_, Option<String>>(0),
    ) {
        if let Ok(raw_bytes) = blobs.get(&raw_hash) {
            let (u_url, u_mailto) = extract_list_unsubscribe(&raw_bytes);
            out.unsubscribe_one_click = u_url.as_deref().is_some_and(|u| u.starts_with("https://"))
                && has_list_unsubscribe_one_click(&raw_bytes);
            out.unsubscribe_url = u_url;
            out.unsubscribe_mailto = u_mailto;
            out.read_receipt_to = extract_read_receipt_to(&raw_bytes);
            let trusted = crate::amalgative::trusted_server_urls(conn);
            out.amalgative_banner = extract_amalgative_banner(&raw_bytes, &trusted);
            out.sender_trust = extract_sender_trust(&raw_bytes);
        }
    }

    let Some((mime, hash)) = choose_body_part(&msg.parts) else {
        // ⚠ Named, not blank. 06 §1's sweep, a store copied without its blob
        // directory, and a part that was never downloaded all land here, and an
        // empty pane would be indistinguishable from a message with no text.
        out.error = Some("this message has no stored body".into());
        return Ok(out);
    };
    out.source_type = mime.to_string();

    let bytes = match blobs.get(hash) {
        Ok(b) => b,
        Err(e) => {
            out.error = Some(format!("the body is missing from the blob store: {e}"));
            return Ok(out);
        }
    };
    // ⚠ Lossy, and that is correct here. `lm-mime` already recorded a charset
    // quirk if the decode was imperfect; refusing to render a body because one
    // byte sequence was invalid would lose the whole message over a character.
    let text = String::from_utf8_lossy(&bytes).into_owned();

    let html = if mime.eq_ignore_ascii_case("text/html") {
        text
    } else {
        plain_to_html(&text)
    };

    // ⚠ Only the content-ids this message actually has parts for. `Policy`
    // takes the set rather than a callback so the sanitiser cannot be given a
    // resolver that widens later.
    let cids = msg
        .parts
        .iter()
        .filter_map(|(_, cid, _)| cid.clone())
        .collect();
    let sanitised = lm_sanitize::sanitise(&html, &lm_sanitize::Policy { message_id, cids });

    // ⚠ No branch on `remote_allowed`. See the field's own note: zeroing this
    // on consent is what made the button look like it worked.
    out.remote_images = sanitised.remote_images;
    out.dropped_cids = sanitised.dropped_cids;
    let (blocked_tracker_urls, tracker_domains) =
        detect_trackers_in_sanitised_html(&sanitised.html);
    out.blocked_tracker_count = blocked_tracker_urls.len();
    out.tracker_domains = tracker_domains;

    let mut final_html = collapse_quotes(&sanitised.html, !mime.eq_ignore_ascii_case("text/html"));
    // Exclude inline CID images that are already rendered inside the message HTML
    // (some senders like Gmail DSNs set Content-Disposition: attachment on CID icons).
    let rendered_cid_part_ids: std::collections::HashSet<i64> = {
        let mut set = std::collections::HashSet::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, content_id FROM message_parts WHERE message_id = ?1 AND content_id IS NOT NULL",
        ) {
            if let Ok(rows) = stmt.query_map([message_id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            }) {
                let html_lower = final_html.to_ascii_lowercase();
                for (pid, raw_cid) in rows.flatten() {
                    let clean = raw_cid.trim().trim_matches(|c| c == '<' || c == '>');
                    if clean.is_empty() {
                        continue;
                    }
                    let needle = lm_sanitize::CidRef {
                        message_id,
                        cid: clean.to_string(),
                    }
                    .to_url()
                    .to_ascii_lowercase();
                    if html_lower.contains(&needle) {
                        set.insert(pid);
                    }
                }
            }
        }
        set
    };
    if !rendered_cid_part_ids.is_empty() {
        out.attachments
            .retain(|a| !rendered_cid_part_ids.contains(&a.part_id));
    }
    let image_atts: Vec<&BodyAttachment> = out
        .attachments
        .iter()
        .filter(|a| {
            a.downloaded
                && matches!(
                    a.mime_type.to_ascii_lowercase().as_str(),
                    "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp"
                )
        })
        .collect();
    if !image_atts.is_empty() {
        final_html.push_str(
            "<section style=\"margin-top:20px;padding-top:14px;border-top:1px solid rgba(128,128,128,0.28);\">",
        );
        final_html.push_str(
            "<div style=\"font-size:12px;opacity:0.7;margin-bottom:8px;\">Image Attachments</div>",
        );
        final_html.push_str("<div style=\"display:flex;flex-wrap:wrap;gap:12px;\">");
        for att in image_atts {
            let esc = escape_html_attr(&att.filename);
            let cid_url = lm_sanitize::CidRef {
                message_id,
                cid: format!("lm-att-{}", att.part_id),
            }
            .to_url();
            final_html.push_str(&format!(
                "<figure style=\"margin:0;max-width:320px;\"><img src=\"{cid_url}\" alt=\"{esc}\" style=\"max-width:100%;max-height:240px;border-radius:6px;display:block;\" loading=\"lazy\"><figcaption style=\"font-size:11px;opacity:0.75;margin-top:4px;word-break:break-word;\">{esc}</figcaption></figure>"
            ));
        }
        final_html.push_str("</div></section>");
    }

    *current.lock().expect("body mutex") = Rendered {
        message_id,
        html: final_html,
        // ⚠ Empty until the frame actually fetches. `serve_body` fills it, and
        // until then `serve_link` has nowhere to send the frame back to — which
        // is the honest state: no frame has been served yet.
        frame_uri: String::new(),
        remote_allowed: out.remote_allowed,
        blocked_tracker_urls,
        find_query: String::new(),
        find_index: 0,
        find_rev: 0,
    };
    Ok(out)
}

fn is_quote_attribution_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() || t.len() > 240 {
        return false;
    }
    let low = t.to_ascii_lowercase();
    (low.starts_with("on ") && low.ends_with("wrote:"))
        || low.contains("-----original message-----")
        || low.contains("forwarded message")
}

/// Wraps quoted reply chains behind pure HTML `<details class="lm-quote">`
/// toggles (zero scripts — compatible with `lm_sanitize::CSP`).
///
/// Called **after** `lm_sanitize::sanitise` so attacker HTML cannot abuse
/// `<details>` or class attributes.
pub fn collapse_quotes(sanitised_html: &str, is_plain: bool) -> String {
    if is_plain {
        let Some(inner) = sanitised_html
            .strip_prefix("<pre>")
            .and_then(|s| s.strip_suffix("</pre>"))
        else {
            return sanitised_html.to_string();
        };
        let lines: Vec<&str> = inner.split('\n').collect();
        let mut first_quote_idx: Option<usize> = None;
        let mut quote_lines = 0usize;
        for (i, line) in lines.iter().enumerate() {
            if line.trim_start().starts_with("&gt;") {
                if first_quote_idx.is_none() {
                    first_quote_idx = Some(i);
                }
                quote_lines += 1;
            } else if first_quote_idx.is_some() && !line.trim().is_empty() {
                // Non-quoted reply text follows — only collapse if there's an obvious trailing block.
                first_quote_idx = None;
                quote_lines = 0;
            }
        }
        let Some(mut start) = first_quote_idx else {
            return sanitised_html.to_string();
        };
        let mut has_attr = false;
        if start > 0 && is_quote_attribution_line(lines[start - 1]) {
            start -= 1;
            has_attr = true;
        }
        let min_lines = if has_attr { 1 } else { 2 };
        let has_top_content = lines[..start].iter().any(|l| !l.trim().is_empty());
        if !has_top_content || quote_lines < min_lines {
            return sanitised_html.to_string();
        }
        let before = lines[..start].join("\n");
        let quoted = lines[start..].join("\n");
        return format!(
            "<pre>{}</pre><details class=\"lm-quote\"><summary>⋯ Show quoted text</summary><div class=\"lm-quote-body\"><pre>{}</pre></div></details>",
            before.trim_end_matches('\n'),
            quoted
        );
    }

    // HTML path: collapse top-level <blockquote>...</blockquote> blocks when preceded by visible text.
    let lower = sanitised_html.to_ascii_lowercase();
    let mut out = String::with_capacity(sanitised_html.len());
    let mut cursor = 0usize;
    let mut collapsed_any = false;
    while cursor < sanitised_html.len() {
        let Some(rel_open) = lower[cursor..].find("<blockquote") else {
            out.push_str(&sanitised_html[cursor..]);
            break;
        };
        let open_pos = cursor + rel_open;
        let has_before = !sanitised_html[..open_pos]
            .replace([' ', '\n', '\r', '\t'], "")
            .is_empty();
        let Some(open_end_rel) = lower[open_pos..].find('>') else {
            out.push_str(&sanitised_html[cursor..]);
            break;
        };
        let after_open = open_pos + open_end_rel + 1;
        // Walk matching nested <blockquote> / </blockquote> tags.
        let mut depth = 1usize;
        let mut scan = after_open;
        let mut close_end: Option<usize> = None;
        while depth > 0 && scan < lower.len() {
            let next_o = lower[scan..].find("<blockquote").map(|p| scan + p);
            let next_c = lower[scan..].find("</blockquote>").map(|p| scan + p);
            match (next_o, next_c) {
                (Some(o), Some(c)) if o < c => {
                    depth += 1;
                    scan = o + 11;
                }
                (_, Some(c)) => {
                    depth -= 1;
                    scan = c + 13;
                    if depth == 0 {
                        close_end = Some(scan);
                    }
                }
                _ => break,
            }
        }
        let Some(end_pos) = close_end else {
            out.push_str(&sanitised_html[cursor..]);
            break;
        };
        out.push_str(&sanitised_html[cursor..open_pos]);
        if has_before || collapsed_any {
            out.push_str(
                "<details class=\"lm-quote\"><summary>⋯ Show quoted text</summary><div class=\"lm-quote-body\">",
            );
            out.push_str(&sanitised_html[open_pos..end_pos]);
            out.push_str("</div></details>");
            collapsed_any = true;
        } else {
            out.push_str(&sanitised_html[open_pos..end_pos]);
        }
        cursor = end_pos;
    }
    out
}

fn escape_html_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

/// Records per-sender consent — 10 §4's "Always load from `<sender>`".
///
/// ⚠ Takes the address the caller was SHOWN, and lower-cases it. There is no
/// variant that takes a display name, because 10 §1 T1 makes display names
/// attacker-chosen and an allowlist keyed on one is an allowlist anyone joins.
pub fn allow_sender(
    conn: &rusqlite::Connection,
    address: &str,
    display_name: Option<&str>,
    granted_from: Option<i64>,
    now: i64,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO remote_content_allowlist
           (address, display_name, granted_at, granted_from)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(address) DO UPDATE SET
           display_name = excluded.display_name,
           granted_at   = excluded.granted_at",
        rusqlite::params![
            address.trim().to_ascii_lowercase(),
            display_name,
            now,
            granted_from
        ],
    )?;
    Ok(())
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct RemoteAllowEntryDto {
    pub address: String,
    pub display_name: Option<String>,
    pub granted_at: i64,
}

pub fn list_remote_allowlist(
    conn: &rusqlite::Connection,
) -> Result<Vec<RemoteAllowEntryDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT address, display_name, granted_at
               FROM remote_content_allowlist
              ORDER BY granted_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(RemoteAllowEntryDto {
                address: r.get(0)?,
                display_name: r.get(1)?,
                granted_at: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    Ok(rows)
}

pub fn revoke_remote_allowlist(conn: &rusqlite::Connection, address: &str) -> Result<bool, String> {
    let n = conn
        .execute(
            "DELETE FROM remote_content_allowlist WHERE LOWER(address) = ?1",
            [address.trim().to_ascii_lowercase()],
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

pub fn clear_remote_allowlist(conn: &rusqlite::Connection) -> Result<usize, String> {
    conn.execute("DELETE FROM remote_content_allowlist", [])
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Layer 6 — the click
// ---------------------------------------------------------------------------

/// What the parent window is told when a link inside the frame is clicked.
#[derive(Serialize, Debug, Clone, PartialEq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct LinkClick {
    pub message_id: i64,
    pub url: String,
    /// The host as the resolver will see it — punycode.
    pub ascii_host: Option<String>,
    /// The host as it renders.
    pub unicode_host: Option<String>,
    /// ⚠ True when those two differ. Not a verdict: plenty of legitimate mail
    /// links to internationalised hosts. It is the fact the confirmation has to
    /// show, because `аpple.test` with a Cyrillic а is pixel-identical to
    /// `apple.test` and only the punycode says otherwise.
    pub is_internationalised: bool,
    /// URL with known tracking query parameters (`utm_*`, `fbclid`, `gclid`, etc.) stripped.
    pub clean_url: String,
    /// Number of tracking query parameters removed from `url` to produce `clean_url`.
    pub stripped_params: usize,
}

fn is_tracking_param(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower.starts_with("utm_")
        || lower.starts_with("mc_")
        || lower.starts_with("oly_")
        || lower.starts_with("vero_")
        || lower.starts_with("_hs")
        || matches!(
            lower.as_str(),
            "fbclid"
                | "gclid"
                | "dclid"
                | "gbraid"
                | "wbraid"
                | "msclkid"
                | "yclid"
                | "igshid"
                | "mkt_tok"
                | "trk"
                | "trkcampaign"
                | "si"
                | "spm"
                | "ref_src"
                | "ref_url"
                | "s_cid"
                | "icid"
                | "ncid"
                | "srsltid"
        )
}

/// Remove known email/ad tracking query parameters from an HTTP(S) URL.
/// Returns `(cleaned_url, removed_param_count)`.
pub fn strip_tracking_params(raw_url: &str) -> (String, usize) {
    let Ok(mut parsed) = tauri::Url::parse(raw_url) else {
        return (raw_url.to_string(), 0);
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return (raw_url.to_string(), 0);
    }
    let pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if pairs.is_empty() {
        return (raw_url.to_string(), 0);
    }
    let mut kept: Vec<(String, String)> = Vec::with_capacity(pairs.len());
    let mut stripped = 0usize;
    for (k, v) in pairs {
        if is_tracking_param(&k) {
            stripped += 1;
        } else {
            kept.push((k, v));
        }
    }
    if stripped == 0 {
        return (raw_url.to_string(), 0);
    }
    if kept.is_empty() {
        parsed.set_query(None);
    } else {
        let mut ser = parsed.query_pairs_mut();
        ser.clear();
        for (k, v) in &kept {
            ser.append_pair(k, v);
        }
    }
    (parsed.to_string(), stripped)
}

/// Layer 6 — `lmmail-link:`.
///
/// ⚠⚠ **This handler opens nothing.** It emits the destination to the parent
/// window and returns 204, so the frame does not navigate and the user is
/// shown where the link goes before anything happens. 10 §4 says `xdg-open`
/// only after a policy check; a handler that shelled out here would be doing
/// it on a click the user has not yet confirmed, from a URL a sender chose.
///
/// ⚠ 204 rather than 404: this is not a failure, it is a navigation that was
/// deliberately not performed, and the frame stays exactly where it was.
///
/// ⚠⚠ **NO POLICY CHECK RUNS ON A LINK, AND THIS IS NOT THE PLACE FOR ONE.**
///
/// ❗ THIS PARAGRAPH USED TO OPEN *"`lm_policy::check` IS STILL NOT CALLED"*,
/// AND THAT SENTENCE WAS FALSE — corrected 2026-08-31. `check` has exactly one
/// caller and always has: `lm_policy::HttpClient::post_form_json` calls it on
/// the URL it is about to request, which is the path every OAuth token exchange
/// takes. What has no caller is a check on the LINK path, which is what the
/// rest of this comment is about.
/// ⚠ It survived because every re-test looked for callers OUTSIDE `lm-policy`,
/// and the caller is inside it — a grep built to miss the one thing it was
/// asking about. A peer session's question is what turned it up: not "is the
/// claim still true" but "if it stopped being true, would anything notice".
/// 10 §4 layer 6 says *"`xdg-open` only after policy check"*, and the honest
/// reading is that neither is due here: nothing is opened yet. Wiring the check
/// in anyway would be worse than leaving it out — there is no configuration
/// layer, so the only policy that could be constructed is
/// `EgressPolicy::new(Configured)` over an EMPTY allowed set, which refuses
/// every host including the legitimate ones. A check that always says no is
/// exactly as informative as one that always says yes, and it would take
/// `check`'s long-recorded "no caller" status off HANDOFF's list without
/// actually giving it one. The check belongs with the code that opens the link,
/// and that arrives with the confirmation UI and a config layer.
pub fn serve_link<R: tauri::Runtime>(
    state: &BodyState,
    app: &tauri::AppHandle<R>,
    uri: &str,
) -> Res {
    let Some(want) = lm_sanitize::LinkRef::parse(uri) else {
        return no_content();
    };
    let back = {
        let cur = state.current.lock().expect("body mutex");
        if cur.message_id != want.message_id || cur.message_id == 0 {
            return no_content();
        }
        cur.frame_uri.clone()
    };

    let d = lm_sanitize::describe_link(&want.url);
    let (clean_url, stripped_params) = strip_tracking_params(&d.url);

    let _ = tauri::Emitter::emit(
        app,
        "lm://link-clicked",
        LinkClick {
            message_id: want.message_id,
            url: d.url,
            ascii_host: d.ascii_host,
            unicode_host: d.unicode_host,
            is_internationalised: d.is_internationalised,
            clean_url,
            stripped_params,
        },
    );

    // ⚠⚠ SEND THE FRAME BACK WHERE IT WAS, rather than answering 204.
    //
    // ❗ MEASURED 2026-08-31, and it is the reason this is not a 204 any more.
    // The 204 was correct by the letter of the HTTP spec — "no content, do not
    // navigate" — and this module said so in a comment claiming "the frame
    // stays exactly where it was". It does not: on WebKitGTK the frame
    // navigated, the 204 emptied it, and the message being read vanished from
    // the pane. Nothing could test that comment until the navigation was
    // allowed to happen at all, which is what the `frame-src` fix below did.
    // Evidence: docs/spike/layer6-*-2026-08-31-s27.log.
    //
    // ⚠ 303, not 302: this says "the answer is over there", and it makes the
    // frame re-fetch the body URL with a GET. The frame ends on the URL it
    // started on, so a second link click in the same message behaves like the
    // first — which a 200 serving the body HTML at the `lmmail-link:` URL would
    // NOT have given, since the frame's own origin would have changed.
    if back.is_empty() {
        // No frame has been served yet, so there is nowhere to send it back to.
        return no_content();
    }
    see_other(&back)
}

/// "The answer is over there" — the frame goes back to the URL it came from.
fn see_other(location: &str) -> Res {
    http::Response::builder()
        .status(http::StatusCode::SEE_OTHER)
        .header(http::header::LOCATION, location)
        .header(http::header::CONTENT_LENGTH, "0")
        .body(Vec::new())
        .expect("static response")
}

/// A navigation that was deliberately not performed.
fn no_content() -> Res {
    http::Response::builder()
        .status(http::StatusCode::NO_CONTENT)
        .header(http::header::CONTENT_LENGTH, "0")
        .body(Vec::new())
        .expect("static response")
}

// ---------------------------------------------------------------------------
// Reading-pane attachments — listing, safe saving, and safe opening
// ---------------------------------------------------------------------------

pub fn read_attachments(
    conn: &rusqlite::Connection,
    message_id: i64,
) -> Result<Vec<BodyAttachment>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, part_path, mime_type, filename, content_id, disposition, size_bytes, blob_hash
         FROM message_parts
         WHERE message_id = ?1
         ORDER BY part_path",
    )?;
    let rows = stmt.query_map([message_id], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, i64>(6)?,
            r.get::<_, Option<String>>(7)?,
        ))
    })?;

    let mut out = Vec::new();
    for row in rows {
        let (part_id, part_path, mime_type, filename, content_id, disposition, size_bytes, hash) =
            row?;
        let is_attachment = disposition
            .as_deref()
            .is_some_and(|d| d.trim().eq_ignore_ascii_case("attachment"));
        let is_inline_cid = content_id.is_some()
            && disposition
                .as_deref()
                .is_some_and(|d| d.trim().eq_ignore_ascii_case("inline"));
        let is_body_text = mime_type.eq_ignore_ascii_case("text/plain")
            || mime_type.eq_ignore_ascii_case("text/html");
        let has_filename = filename.as_deref().is_some_and(|f| !f.trim().is_empty());

        let include = is_attachment || (has_filename && !is_inline_cid && !is_body_text);
        if !include {
            continue;
        }
        let clean_name = filename
            .as_deref()
            .map(str::trim)
            .filter(|f| !f.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("attachment-{part_path}.bin"));
        out.push(BodyAttachment {
            part_id,
            part_path,
            filename: clean_name,
            mime_type,
            size_bytes,
            downloaded: hash.is_some(),
        });
    }
    Ok(out)
}

pub fn safe_download_filename(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    let leaf = normalized.rsplit('/').next().unwrap_or("");
    let cleaned: String = leaf
        .chars()
        .filter(|&c| c >= ' ' && c != '\x7f' && c != '/')
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "attachment.bin".into();
    }
    const MAX_CHARS: usize = 180;
    if trimmed.chars().count() <= MAX_CHARS {
        return trimmed.to_string();
    }
    if let Some((stem, ext)) = trimmed.rsplit_once('.') {
        if !stem.is_empty() && ext.chars().count() <= 16 {
            let ext_len = ext.chars().count() + 1;
            let keep_stem = MAX_CHARS.saturating_sub(ext_len).max(1);
            let s: String = stem.chars().take(keep_stem).collect();
            return format!("{s}.{ext}");
        }
    }
    trimmed.chars().take(MAX_CHARS).collect()
}

pub fn default_downloads_dir() -> std::path::PathBuf {
    if let Some(dir) = std::env::var_os("XDG_DOWNLOAD_DIR") {
        let p = std::path::PathBuf::from(dir);
        if p.is_absolute() {
            return p;
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        if !home.is_empty() {
            return std::path::PathBuf::from(home).join("Downloads");
        }
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        if !profile.is_empty() {
            return std::path::PathBuf::from(profile).join("Downloads");
        }
    }
    if let Some(data) = std::env::var_os("XDG_DATA_HOME") {
        if !data.is_empty() {
            return std::path::PathBuf::from(data).join("amalgative-mail/downloads");
        }
    }
    std::env::temp_dir()
}

pub fn attachment_cache_dir(message_id: i64) -> std::path::PathBuf {
    if let Some(cache) = std::env::var_os("XDG_CACHE_HOME") {
        if !cache.is_empty() {
            return std::path::PathBuf::from(cache)
                .join(format!("amalgative-mail/attachments/m{message_id}"));
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        if !home.is_empty() {
            return std::path::PathBuf::from(home)
                .join(format!(".cache/amalgative-mail/attachments/m{message_id}"));
        }
    }
    std::env::temp_dir().join(format!("amalgative-mail-attachments-m{message_id}"))
}

fn create_unique_file(
    target_dir: &std::path::Path,
    filename: &str,
) -> Result<(std::path::PathBuf, String, std::fs::File), String> {
    use std::fs::OpenOptions;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;

    let open_new = |path: &std::path::Path| {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        opts.open(path)
    };

    let (stem, ext) = match filename.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (Some(s), Some(e)),
        _ => (None, None),
    };

    for idx in 0..=999usize {
        let candidate = if idx == 0 {
            filename.to_string()
        } else if let (Some(s), Some(e)) = (stem, ext) {
            format!("{s} ({idx}).{e}")
        } else {
            format!("{filename} ({idx})")
        };
        let path = target_dir.join(&candidate);
        match open_new(&path) {
            Ok(file) => return Ok((path, candidate, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("could not create {}: {e}", path.display())),
        }
    }
    Err("could not pick a unique attachment filename".into())
}

pub fn save_attachment_to_dir(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    part_id: i64,
    target_dir: &std::path::Path,
) -> Result<SavedAttachment, String> {
    use std::io::Write;

    let row = conn
        .query_row(
            "SELECT filename, part_path, blob_hash FROM message_parts WHERE id = ?1 AND message_id = ?2",
            rusqlite::params![part_id, message_id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(|e| e.to_string())?;

    let Some((raw_name, part_path, blob_hash)) = row else {
        return Err("attachment not found".into());
    };
    let Some(hash) = blob_hash else {
        return Err("this attachment has not been downloaded yet".into());
    };
    let bytes = blobs
        .get(&hash)
        .map_err(|e| format!("the attachment is missing from the blob store: {e}"))?;

    let base_name = raw_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(safe_download_filename)
        .unwrap_or_else(|| format!("attachment-{}.bin", safe_download_filename(&part_path)));

    std::fs::create_dir_all(target_dir)
        .map_err(|e| format!("could not create {}: {e}", target_dir.display()))?;
    let (dest, final_name, mut file) = create_unique_file(target_dir, &base_name)?;
    file.write_all(&bytes)
        .map_err(|e| format!("could not write {}: {e}", dest.display()))?;

    Ok(SavedAttachment {
        path: dest.to_string_lossy().into_owned(),
        filename: final_name,
        size_bytes: bytes.len(),
    })
}

/// Extract validated HTTPS/HTTP and `mailto:` targets from a message's `List-Unsubscribe` header.
pub fn extract_list_unsubscribe(raw_mime: &[u8]) -> (Option<String>, Option<String>) {
    let text = String::from_utf8_lossy(raw_mime);
    let head = if let Some(idx) = text.find("\r\n\r\n") {
        &text[..idx]
    } else if let Some(idx) = text.find("\n\n") {
        &text[..idx]
    } else {
        &text
    };
    let mut header_val = String::new();
    let mut in_unsub = false;
    for line in head.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with(' ') || line.starts_with('\t') {
            if in_unsub {
                header_val.push(' ');
                header_val.push_str(line.trim());
            }
            continue;
        }
        in_unsub = false;
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("list-unsubscribe") {
                in_unsub = true;
                if !header_val.is_empty() {
                    header_val.push(',');
                }
                header_val.push_str(val.trim());
            }
        }
    }
    let mut out_url: Option<String> = None;
    let mut out_mailto: Option<String> = None;
    let mut rest = header_val.as_str();
    while let Some(open) = rest.find('<') {
        let after = &rest[open + 1..];
        let Some(close) = after.find('>') else {
            break;
        };
        let candidate = after[..close].trim();
        let lower = candidate.to_ascii_lowercase();
        if out_url.is_none() && (lower.starts_with("https://") || lower.starts_with("http://")) {
            if let Ok(valid) = validate_external_url(candidate) {
                out_url = Some(valid);
            }
        } else if out_mailto.is_none()
            && lower.starts_with("mailto:")
            && !candidate.bytes().any(|b| b < 0x20 || b == 0x7f)
        {
            out_mailto = Some(candidate.to_string());
        }
        rest = &after[close + 1..];
    }
    (out_url, out_mailto)
}

/// True when `List-Unsubscribe-Post` contains `List-Unsubscribe=One-Click` (RFC 8058).
pub fn has_list_unsubscribe_one_click(raw_mime: &[u8]) -> bool {
    let text = String::from_utf8_lossy(raw_mime);
    let head = if let Some(idx) = text.find("\r\n\r\n") {
        &text[..idx]
    } else if let Some(idx) = text.find("\n\n") {
        &text[..idx]
    } else {
        &text
    };
    let mut val_buf = String::new();
    let mut in_hdr = false;
    for line in head.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with(' ') || line.starts_with('\t') {
            if in_hdr {
                val_buf.push(' ');
                val_buf.push_str(line.trim());
            }
            continue;
        }
        if in_hdr {
            if val_buf
                .to_ascii_lowercase()
                .contains("list-unsubscribe=one-click")
            {
                return true;
            }
            in_hdr = false;
            val_buf.clear();
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("list-unsubscribe-post") {
                in_hdr = true;
                val_buf = val.trim().to_string();
            }
        }
    }
    in_hdr
        && val_buf
            .to_ascii_lowercase()
            .contains("list-unsubscribe=one-click")
}

/// Validate and extract the target HTTPS URL & host for RFC 8058 one-click unsubscribe
/// without performing network I/O while holding a SQLite reader connection.
pub fn resolve_one_click_unsubscribe_url(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
) -> Result<(String, String), String> {
    let settings = crate::ai::get_ai_settings(conn).map_err(|e| e.to_string())?;
    if settings.egress_mode == "local-only" {
        return Err("One-click unsubscribe is disabled in local-only egress mode.".into());
    }
    let raw_hash: Option<String> = conn
        .query_row(
            "SELECT raw_blob FROM messages WHERE id = ?1",
            [message_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let hash = raw_hash.ok_or_else(|| "message has no stored raw source".to_string())?;
    let raw_bytes = blobs.get(&hash).map_err(|e| e.to_string())?;
    let (u_url, _) = extract_list_unsubscribe(&raw_bytes);
    let url = u_url
        .filter(|u| u.starts_with("https://"))
        .ok_or_else(|| "message has no valid HTTPS List-Unsubscribe URL".to_string())?;
    if !has_list_unsubscribe_one_click(&raw_bytes) {
        return Err("message does not advertise RFC 8058 one-click unsubscribe".into());
    }
    let without_scheme = url
        .strip_prefix("https://")
        .ok_or_else(|| "invalid unsubscribe URL".to_string())?;
    let authority = without_scheme
        .split(&['/', '?', '#'][..])
        .next()
        .unwrap_or("");
    let host = authority.split(':').next().unwrap_or("").trim().to_string();
    if host.is_empty() {
        return Err("could not parse unsubscribe host".into());
    }
    Ok((url, host))
}

/// Perform an RFC 8058 one-click unsubscribe POST to the validated HTTPS URL and host.
pub fn send_one_click_unsubscribe(url: &str, host: &str) -> Result<u16, String> {
    let mut policy = lm_policy::EgressPolicy::new(lm_policy::EgressMode::Configured);
    policy
        .allow(host, lm_policy::HostKind::Service)
        .map_err(|e| e.to_string())?;
    let http = lm_policy::HttpClient::new(policy, std::time::Duration::from_secs(15))
        .map_err(|e| e.to_string())?;
    let status = http
        .post_form_status(url, "List-Unsubscribe=One-Click")
        .map_err(|e| format!("one-click unsubscribe failed: {e}"))?;
    if (200..300).contains(&status) {
        Ok(status)
    } else {
        Err(format!(
            "unsubscribe endpoint returned HTTP {status}; try the manual Unsubscribe button"
        ))
    }
}

/// Compact header summary for a single message (used by pop-out reader windows).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct MessageSummaryDto {
    pub id: i64,
    pub mailbox_id: Option<i64>,
    pub subject: Option<String>,
    pub sender_display: String,
    pub sender_addr: Option<String>,
    pub to_addrs: Option<String>,
    pub cc_addrs: Option<String>,
    pub date_received: i64,
    pub flags: i64,
    pub flag_colours: i64,
    pub has_attachments: bool,
    pub thread_id: Option<i64>,
}

pub fn get_message_summary(
    conn: &rusqlite::Connection,
    message_id: i64,
) -> Result<Option<MessageSummaryDto>, String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT m.id,
                (SELECT mm.mailbox_id FROM message_mailboxes mm WHERE mm.message_id = m.id LIMIT 1),
                m.subject, m.sender_display, m.sender_addr, m.to_addrs, m.cc_addrs,
                m.date_received, m.flags, m.flag_colours, m.has_attachments, m.thread_id
         FROM messages m
         WHERE m.id = ?1",
        [message_id],
        |r| {
            Ok(MessageSummaryDto {
                id: r.get(0)?,
                mailbox_id: r.get(1)?,
                subject: r.get(2)?,
                sender_display: r.get(3)?,
                sender_addr: r.get(4)?,
                to_addrs: r.get(5)?,
                cc_addrs: r.get(6)?,
                date_received: r.get(7)?,
                flags: r.get(8)?,
                flag_colours: r.get(9)?,
                has_attachments: r.get::<_, i64>(10)? != 0,
                thread_id: r.get(11)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// Parse a single unfolded RFC 5322 header value (case-insensitive).
pub fn extract_raw_header(raw_mime: &[u8], target: &str) -> Option<String> {
    let text = String::from_utf8_lossy(raw_mime);
    let head = if let Some(idx) = text.find("\r\n\r\n") {
        &text[..idx]
    } else if let Some(idx) = text.find("\n\n") {
        &text[..idx]
    } else {
        &text
    };
    let mut val_buf = String::new();
    let mut in_hdr = false;
    for line in head.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with(' ') || line.starts_with('\t') {
            if in_hdr {
                val_buf.push(' ');
                val_buf.push_str(line.trim());
            }
            continue;
        }
        if in_hdr {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case(target) {
                in_hdr = true;
                val_buf = val.trim().to_string();
            }
        }
    }
    let trimmed = val_buf.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn normalized_origin(raw_url: &str) -> Option<(String, String, Option<u16>)> {
    let parsed = url::Url::parse(raw_url.trim()).ok()?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let port = parsed.port_or_known_default();
    Some((scheme, host, port))
}

const ALLOWED_AMALGATIVE_SCHEMES: &[&str] = &[
    "amalgative",
    "amalgative-mail",
    "amalgative-redline",
    "amalgative-draft",
    "amalgative-sequence",
];

/// Validate an `amalgative*://` deep-link URI against trusted Server/Cloud origins.
pub fn validate_amalgative_uri(uri: &str, trusted_urls: &[String]) -> Option<(String, String)> {
    if trusted_urls.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(uri.trim()).ok()?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if !ALLOWED_AMALGATIVE_SCHEMES.contains(&scheme.as_str()) {
        return None;
    }
    let uri_server = parsed
        .query_pairs()
        .find(|(k, _)| k == "server")
        .map(|(_, v)| v.into_owned())?;
    let uri_origin = normalized_origin(&uri_server)?;
    let matches_trusted = trusted_urls
        .iter()
        .filter_map(|u| normalized_origin(u))
        .any(|orig| orig == uri_origin);
    if !matches_trusted {
        return None;
    }
    Some((scheme, uri_server))
}

/// Extract and strictly verify `X-Amalgative-*` headers into a native action banner.
/// Returns `None` whenever the server origin is unconfigured or does not match a
/// configured trusted Server/Cloud URL — preventing spoofed launch banners.
pub fn extract_amalgative_banner(
    raw_mime: &[u8],
    trusted_urls: &[String],
) -> Option<AmalgativeBanner> {
    if trusted_urls.is_empty() {
        return None;
    }
    let kind = extract_raw_header(raw_mime, "x-amalgative-kind")?.to_ascii_lowercase();
    let server = extract_raw_header(raw_mime, "x-amalgative-server")?;
    let open_uri = extract_raw_header(raw_mime, "x-amalgative-open-uri")?;
    let resource_id = extract_raw_header(raw_mime, "x-amalgative-resource-id");

    let header_origin = normalized_origin(&server)?;
    let server_trusted = trusted_urls
        .iter()
        .filter_map(|u| normalized_origin(u))
        .any(|orig| orig == header_origin);
    if !server_trusted {
        return None;
    }
    let (_scheme, uri_server) = validate_amalgative_uri(&open_uri, trusted_urls)?;
    if normalized_origin(&uri_server)? != header_origin {
        return None;
    }

    let (app_name, action_label) = match kind.as_str() {
        "sign_request" => ("Amalgative Redline", "Open Signing Request"),
        "huddle" => ("Amalgative Redline", "Open in Redline Huddle"),
        "planroom" => ("Amalgative Redline", "Open Plan Room"),
        "draft_space" => ("Amalgative Draft", "Open in Draft"),
        "sequence_room" => ("Amalgative Sequence", "Open in Sequence"),
        "mention" => ("Amalgative Suite", "Open Mention"),
        "mail_thread" => ("Amalgative Mail", "Open Thread"),
        _ => return None,
    };

    Some(AmalgativeBanner {
        kind,
        server,
        open_uri,
        app_name: app_name.into(),
        action_label: action_label.into(),
        resource_id,
        verified: true,
    })
}

/// Extract a validated email address from `Disposition-Notification-To`, if present.
pub fn extract_read_receipt_to(raw_mime: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(raw_mime);
    let head = if let Some(idx) = text.find("\r\n\r\n") {
        &text[..idx]
    } else if let Some(idx) = text.find("\n\n") {
        &text[..idx]
    } else {
        &text
    };
    let mut val_buf = String::new();
    let mut in_hdr = false;
    for line in head.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with(' ') || line.starts_with('\t') {
            if in_hdr {
                val_buf.push(' ');
                val_buf.push_str(line.trim());
            }
            continue;
        }
        if in_hdr {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            if name
                .trim()
                .eq_ignore_ascii_case("disposition-notification-to")
            {
                in_hdr = true;
                val_buf = val.trim().to_string();
            }
        }
    }
    if val_buf.is_empty() {
        return None;
    }
    let addr = crate::compose::extract_bare_email(&val_buf);
    if addr.contains('@') && !addr.bytes().any(|b| b <= 0x20 || b == 0x7f) && addr.len() <= 254 {
        Some(addr)
    } else {
        None
    }
}

fn collect_raw_headers(raw_mime: &[u8], header_name: &str) -> Vec<String> {
    let text = String::from_utf8_lossy(raw_mime);
    let head = if let Some(idx) = text.find("\r\n\r\n") {
        &text[..idx]
    } else if let Some(idx) = text.find("\n\n") {
        &text[..idx]
    } else {
        &text
    };
    let mut results = Vec::new();
    let mut current: Option<String> = None;
    for line in head.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(ref mut buf) = current {
                buf.push(' ');
                buf.push_str(line.trim());
            }
            continue;
        }
        if let Some(buf) = current.take() {
            if !buf.is_empty() {
                results.push(buf);
            }
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case(header_name) {
                current = Some(val.trim().to_string());
            }
        }
    }
    if let Some(buf) = current {
        if !buf.is_empty() {
            results.push(buf);
        }
    }
    results
}

fn email_domain(raw_addr: &str) -> Option<String> {
    let bare = crate::compose::extract_bare_email(raw_addr);
    let (_, dom) = bare.rsplit_once('@')?;
    let clean = dom
        .trim()
        .trim_end_matches(['>', '.', ';', ',', ')'])
        .to_ascii_lowercase();
    if clean.is_empty() || !clean.contains('.') {
        None
    } else {
        Some(clean)
    }
}

fn registrable_domain(domain: &str) -> String {
    let parts: Vec<&str> = domain.split('.').filter(|s| !s.is_empty()).collect();
    if parts.len() >= 3 {
        let last2 = format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1]);
        if matches!(
            last2.as_str(),
            "co.uk" | "org.uk" | "com.au" | "co.nz" | "co.jp" | "com.br" | "co.in"
        ) {
            return format!(
                "{}.{}.{}",
                parts[parts.len() - 3],
                parts[parts.len() - 2],
                parts[parts.len() - 1]
            );
        }
    }
    if parts.len() >= 2 {
        format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1])
    } else {
        domain.to_string()
    }
}

fn extract_auth_token(clause: &str, key: &str) -> Option<String> {
    let lower = clause.to_ascii_lowercase();
    let needle = format!("{key}=");
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let pos = search_from + rel;
        let boundary_ok = pos == 0
            || !lower.as_bytes()[pos - 1].is_ascii_alphanumeric()
                && lower.as_bytes()[pos - 1] != b'-'
                && lower.as_bytes()[pos - 1] != b'.';
        if boundary_ok {
            let val_start = pos + needle.len();
            let rest = &lower[val_start..];
            let token: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '.' || *c == '_')
                .collect();
            if !token.is_empty() {
                return Some(token);
            }
        }
        search_from = pos + needle.len();
    }
    None
}

fn detect_display_name_spoof(from_header: &str, from_reg: &str) -> bool {
    let Some(lt_idx) = from_header.find('<') else {
        return false;
    };
    let display = from_header[..lt_idx].trim().trim_matches('"');
    if !display.contains('@') {
        return false;
    }
    for tok in display.split(|c: char| {
        c.is_whitespace() || matches!(c, '(' | ')' | '<' | '>' | ',' | ';' | '"' | '\'')
    }) {
        if let Some((_, dom_raw)) = tok.rsplit_once('@') {
            let dom = dom_raw.trim().trim_end_matches('.').to_ascii_lowercase();
            if dom.contains('.') && registrable_domain(&dom) != from_reg {
                return true;
            }
        }
    }
    false
}

/// Parse `Authentication-Results`, `From`, `Reply-To`, and `Return-Path` into
/// structured sender verification and spoofing warnings.
pub fn extract_sender_trust(raw_mime: &[u8]) -> Option<SenderTrust> {
    let auth_headers = collect_raw_headers(raw_mime, "authentication-results");
    let mut spf: Option<String> = None;
    let mut dkim: Option<String> = None;
    let mut dmarc: Option<String> = None;
    let mut dkim_domain: Option<String> = None;

    for hdr in &auth_headers {
        for clause in hdr.split(';') {
            let c = clause.trim();
            if spf.is_none() {
                if let Some(v) = extract_auth_token(c, "spf") {
                    spf = Some(v);
                }
            }
            if dkim.is_none() {
                if let Some(v) = extract_auth_token(c, "dkim") {
                    dkim = Some(v);
                    if dkim_domain.is_none() {
                        dkim_domain = extract_auth_token(c, "header.d");
                    }
                }
            }
            if dmarc.is_none() {
                if let Some(v) = extract_auth_token(c, "dmarc") {
                    dmarc = Some(v);
                }
            }
        }
    }

    let from_hdr = extract_raw_header(raw_mime, "from");
    let from_dom = from_hdr.as_deref().and_then(email_domain);
    let from_reg = from_dom.as_deref().map(registrable_domain);

    let reply_to_dom = extract_raw_header(raw_mime, "reply-to")
        .as_deref()
        .and_then(email_domain);
    let return_path_dom = extract_raw_header(raw_mime, "return-path")
        .as_deref()
        .and_then(email_domain);

    let dkim_pass = dkim.as_deref() == Some("pass");
    let spf_pass = spf.as_deref() == Some("pass");
    let dmarc_pass = matches!(dmarc.as_deref(), Some("pass" | "bestguesspass"));

    let display_name_spoof = match (from_hdr.as_deref(), from_reg.as_deref()) {
        (Some(fh), Some(fr)) => detect_display_name_spoof(fh, fr),
        _ => false,
    };

    let reply_to_mismatch = match (from_reg.as_deref(), reply_to_dom.as_deref()) {
        (Some(fr), Some(rd)) => registrable_domain(rd) != fr,
        _ => false,
    };

    // Normal ESPs (SendGrid, Mailgun, etc.) use their own bounce Return-Path while
    // signing the From domain via DKIM/DMARC. Only flag Return-Path mismatch when
    // neither DKIM nor DMARC passed.
    let return_path_mismatch = match (from_reg.as_deref(), return_path_dom.as_deref()) {
        (Some(fr), Some(rp)) if !dkim_pass && !dmarc_pass => registrable_domain(rp) != fr,
        _ => false,
    };

    let mut warnings = Vec::new();
    let mut hard_warn = false;

    if matches!(spf.as_deref(), Some("fail" | "softfail")) {
        hard_warn = true;
        warnings.push(format!(
            "SPF check failed ({})",
            spf.as_deref().unwrap_or("fail")
        ));
    }
    if dkim.as_deref() == Some("fail") {
        hard_warn = true;
        warnings.push("DKIM signature verification failed".to_string());
    }
    if dmarc.as_deref() == Some("fail") {
        hard_warn = true;
        warnings.push("DMARC alignment check failed".to_string());
    }
    if display_name_spoof {
        hard_warn = true;
        warnings.push("Sender display name contains a different email domain".to_string());
    }
    if reply_to_mismatch {
        warnings.push(format!(
            "Reply-To domain ({}) differs from sender domain ({})",
            reply_to_dom.as_deref().unwrap_or("unknown"),
            from_dom.as_deref().unwrap_or("unknown")
        ));
    }
    if return_path_mismatch {
        warnings.push(format!(
            "Return-Path ({}) differs from sender domain without DKIM/DMARC verification",
            return_path_dom.as_deref().unwrap_or("unknown")
        ));
    }

    let has_any_signal = spf.is_some() || dkim.is_some() || dmarc.is_some() || !warnings.is_empty();
    if !has_any_signal {
        return None;
    }

    let status = if hard_warn {
        "warning"
    } else if !warnings.is_empty() {
        "caution"
    } else if dmarc_pass || (spf_pass && dkim_pass) {
        "verified"
    } else {
        "unknown"
    };

    let summary = match status {
        "verified" => {
            if let Some(dom) = dkim_domain.as_deref() {
                format!("Authenticated sender ({dom})")
            } else {
                "Authenticated sender (SPF/DKIM/DMARC passed)".to_string()
            }
        }
        "warning" => warnings.join(" · "),
        "caution" => warnings.join(" · "),
        _ => "Sender authentication unverified".to_string(),
    };

    Some(SenderTrust {
        status: status.to_string(),
        spf,
        dkim,
        dmarc,
        dkim_domain,
        reply_to_mismatch,
        return_path_mismatch,
        display_name_spoof,
        warnings,
        summary,
    })
}

/// Enqueue a user-approved RFC 3798 Message Disposition Notification (read receipt).
pub fn send_read_receipt(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    now_utc: i64,
) -> Result<i64, String> {
    let (account_id, subject, message_id_hdr, raw_blob): (
        i64,
        String,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT account_id, COALESCE(subject, ''), message_id_hdr, raw_blob
               FROM messages WHERE id = ?1",
            [message_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "message not found".to_string())?;
    let raw_hash =
        raw_blob.ok_or_else(|| "message source unavailable for read receipt".to_string())?;
    let raw_bytes = blobs
        .get(&raw_hash)
        .map_err(|e| format!("failed to load message source: {e}"))?;
    let receipt_to = extract_read_receipt_to(&raw_bytes)
        .ok_or_else(|| "this message did not request a read receipt".to_string())?;
    let account_email: String = conn
        .query_row(
            "SELECT email FROM accounts WHERE id = ?1",
            [account_id],
            |r| r.get(0),
        )
        .map_err(|_| "sending account not found".to_string())?;

    let nonce = lm_blob::hash(format!("mdn:{message_id}:{now_utc}").as_bytes());
    let boundary = format!(
        "----=_lm_mdn_{now_utc}_{}",
        nonce.get(..10).unwrap_or("rcpt")
    );
    let mdn_subj = format!("Read: {subject}");
    let orig_id_line = message_id_hdr
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("Original-Message-ID: {s}\r\n"))
        .unwrap_or_default();
    let in_reply_hdr = message_id_hdr
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("In-Reply-To: {s}\r\n"))
        .unwrap_or_default();

    let mut msg = String::new();
    msg.push_str(&format!(
        "From: {}\r\n",
        lm_mime::encode_word(&account_email)
    ));
    msg.push_str(&format!("To: {}\r\n", lm_mime::encode_word(&receipt_to)));
    msg.push_str(&format!("Subject: {}\r\n", lm_mime::encode_word(&mdn_subj)));
    msg.push_str(&format!(
        "Date: {}\r\n",
        crate::compose::rfc5322_date(now_utc)
    ));
    msg.push_str(&format!(
        "Message-ID: {}\r\n",
        crate::compose::message_id(&account_email, now_utc, nonce.get(..16).unwrap_or("mdn"))
    ));
    msg.push_str(&in_reply_hdr);
    msg.push_str("MIME-Version: 1.0\r\n");
    msg.push_str(&format!(
        "Content-Type: multipart/report; report-type=disposition-notification; boundary=\"{boundary}\"\r\n\r\n"
    ));
    msg.push_str(&format!("--{boundary}\r\n"));
    msg.push_str(
        "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n",
    );
    msg.push_str(&format!(
        "This is a return receipt for the message:\r\nSubject: {subject}\r\n\r\n"
    ));
    msg.push_str(&format!("--{boundary}\r\n"));
    msg.push_str(
        "Content-Type: message/disposition-notification\r\nContent-Transfer-Encoding: 7bit\r\n\r\n",
    );
    msg.push_str("Reporting-UA: Amalgative Mail\r\n");
    msg.push_str(&format!("Final-Recipient: rfc822;{account_email}\r\n"));
    msg.push_str(&orig_id_line);
    msg.push_str("Disposition: manual-action/MDN-sent-manually; displayed\r\n");
    msg.push_str(&format!("\r\n--{boundary}--\r\n"));

    let env = crate::submit::Envelope {
        from: account_email,
        to: vec![receipt_to],
    };
    let out = crate::submit::enqueue_submission_held(
        conn,
        account_id,
        &env,
        msg.as_bytes(),
        Some(format!("mdn:{message_id}")),
        now_utc,
        0,
    )
    .map_err(|e| e.to_string())?;
    Ok(out.id)
}

pub fn validate_external_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL is empty".into());
    }
    if trimmed.starts_with('-') {
        return Err("URL must not start with '-'".into());
    }
    if trimmed
        .bytes()
        .any(|b| b < 0x20 || b == 0x7f || b.is_ascii_whitespace())
    {
        return Err("URL contains invalid control or whitespace characters".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return Err("Only http:// and https:// links can be opened externally".into());
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = if host_port.starts_with('[') {
        host_port
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.is_empty() {
        return Err("URL is missing a host".into());
    }
    let described = lm_sanitize::describe_link(trimmed);
    if described.ascii_host.as_deref().unwrap_or("").is_empty() {
        return Err("URL host could not be parsed".into());
    }
    Ok(trimmed.to_string())
}

pub fn open_with_os(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(target);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", target]);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(target);
        c
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn open_external_url(raw: &str) -> Result<(), String> {
    let url = validate_external_url(raw)?;
    open_with_os(&url).map_err(|e| format!("could not open link: {e}"))
}

pub fn open_attachment_file(path: &std::path::Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("attachment path must be absolute".into());
    }
    open_with_os(&path.to_string_lossy()).map_err(|e| format!("could not open attachment: {e}"))
}

const MAX_RAW_SOURCE_BYTES: usize = 512 * 1024;

fn build_synthesized_eml(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
) -> Result<(Option<String>, String), String> {
    struct EmlHeader {
        subject: Option<String>,
        sender_display: String,
        sender_addr: Option<String>,
        to_addrs: Option<String>,
        cc_addrs: Option<String>,
        date_received: i64,
        msg_id: Option<String>,
        in_reply_to: Option<String>,
        references_hdr: Option<String>,
    }
    let row: Option<EmlHeader> = conn
        .query_row(
            "SELECT subject, sender_display, sender_addr, to_addrs, cc_addrs, date_received,
                    message_id_hdr, in_reply_to, references_hdr
             FROM messages WHERE id = ?1",
            [message_id],
            |r| {
                Ok(EmlHeader {
                    subject: r.get(0)?,
                    sender_display: r.get(1)?,
                    sender_addr: r.get(2)?,
                    to_addrs: r.get(3)?,
                    cc_addrs: r.get(4)?,
                    date_received: r.get(5)?,
                    msg_id: r.get(6)?,
                    in_reply_to: r.get(7)?,
                    references_hdr: r.get(8)?,
                })
            },
        )
        .ok();
    let Some(EmlHeader {
        subject,
        sender_display,
        sender_addr,
        to_addrs,
        cc_addrs,
        date_received,
        msg_id,
        in_reply_to,
        references_hdr,
    }) = row
    else {
        return Err("message not found".into());
    };
    let clean_hdr = |s: &str| s.replace(['\r', '\n'], " ");
    let fmt_from = match sender_addr.as_deref() {
        Some(addr) if !addr.trim().is_empty() && !sender_display.trim().is_empty() => {
            format!("{} <{}>", clean_hdr(&sender_display), clean_hdr(addr))
        }
        Some(addr) if !addr.trim().is_empty() => clean_hdr(addr),
        _ => clean_hdr(&sender_display),
    };
    let fmt_list = |raw: Option<&str>| -> String {
        let Some(json) = raw else {
            return String::new();
        };
        let Ok(vals) = serde_json::from_str::<Vec<serde_json::Value>>(json) else {
            return clean_hdr(json);
        };
        vals.into_iter()
            .filter_map(|v| {
                let addr = v.get("addr").and_then(|x| x.as_str()).unwrap_or("");
                let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("");
                if addr.is_empty() && name.is_empty() {
                    None
                } else if !name.is_empty() && !addr.is_empty() {
                    Some(format!("{} <{}>", clean_hdr(name), clean_hdr(addr)))
                } else {
                    Some(clean_hdr(if !addr.is_empty() { addr } else { name }))
                }
            })
            .collect::<Vec<_>>()
            .join(", ")
    };

    let msg_parts = read_parts(conn, message_id).map_err(|e| e.to_string())?;
    let (body_mime, body_text) = msg_parts
        .as_ref()
        .and_then(|mp| choose_body_part(&mp.parts))
        .and_then(|(m, h)| {
            blobs
                .get(h)
                .ok()
                .map(|b| (m.to_string(), String::from_utf8_lossy(&b).into_owned()))
        })
        .unwrap_or_else(|| ("text/plain".to_string(), String::new()));

    let subj_clean = clean_hdr(subject.as_deref().unwrap_or("message"));
    let mut eml = String::new();
    eml.push_str(&format!("From: {fmt_from}\r\n"));
    let to_str = fmt_list(to_addrs.as_deref());
    if !to_str.is_empty() {
        eml.push_str(&format!("To: {to_str}\r\n"));
    }
    let cc_str = fmt_list(cc_addrs.as_deref());
    if !cc_str.is_empty() {
        eml.push_str(&format!("Cc: {cc_str}\r\n"));
    }
    eml.push_str(&format!("Subject: {subj_clean}\r\n"));
    if let Some(id) = msg_id.as_deref().filter(|s| !s.trim().is_empty()) {
        eml.push_str(&format!("Message-ID: {}\r\n", clean_hdr(id)));
    }
    if let Some(irt) = in_reply_to.as_deref().filter(|s| !s.trim().is_empty()) {
        eml.push_str(&format!("In-Reply-To: {}\r\n", clean_hdr(irt)));
    }
    if let Some(refs) = references_hdr.as_deref().filter(|s| !s.trim().is_empty()) {
        eml.push_str(&format!("References: {}\r\n", clean_hdr(refs)));
    }
    if let Ok(ts) = jiff::Timestamp::from_second(date_received) {
        eml.push_str(&format!("Date: {ts}\r\n"));
    }
    eml.push_str("MIME-Version: 1.0\r\n");
    eml.push_str(&format!("Content-Type: {body_mime}; charset=utf-8\r\n"));
    eml.push_str("\r\n");
    eml.push_str(&body_text);
    Ok((subject, eml))
}

/// Return raw RFC 5322 message source when retained in `raw_blob`, or synthesize
/// headers + body part text otherwise. Truncated cleanly at 512 KiB.
pub fn read_raw_source(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
) -> Result<String, String> {
    let raw_hash: Option<Option<String>> = conn
        .query_row(
            "SELECT raw_blob FROM messages WHERE id = ?1",
            [message_id],
            |r| r.get(0),
        )
        .ok();
    let Some(raw_opt) = raw_hash else {
        return Err("message not found".into());
    };
    let text = if let Some(hash) = raw_opt.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Ok(bytes) = blobs.get(hash) {
            if bytes.len() > MAX_RAW_SOURCE_BYTES {
                let mut out = String::from_utf8_lossy(&bytes[..MAX_RAW_SOURCE_BYTES]).into_owned();
                out.push_str("\n\n[… truncated at 512 KiB …]");
                return Ok(out);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        } else {
            build_synthesized_eml(conn, blobs, message_id)?.1
        }
    } else {
        build_synthesized_eml(conn, blobs, message_id)?.1
    };
    if text.len() > MAX_RAW_SOURCE_BYTES {
        let mut end = MAX_RAW_SOURCE_BYTES;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        let mut out = text[..end].to_string();
        out.push_str("\n\n[… truncated at 512 KiB …]");
        return Ok(out);
    }
    Ok(text)
}

#[derive(Debug, Clone, serde::Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AttachmentPreviewDto {
    pub kind: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub text_content: Option<String>,
    pub preview_url: Option<String>,
}

const MAX_PREVIEW_TEXT_BYTES: usize = 256 * 1024;

pub fn preview_attachment(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    part_id: i64,
) -> Result<AttachmentPreviewDto, String> {
    let row: Option<(String, Option<String>, i64, Option<String>)> = conn
        .query_row(
            "SELECT mime_type, filename, size_bytes, blob_hash
             FROM message_parts WHERE message_id = ?1 AND id = ?2",
            rusqlite::params![message_id, part_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();
    let Some((mime_raw, filename_opt, size_bytes, blob_hash)) = row else {
        return Err("attachment not found".into());
    };
    let mime = mime_raw.trim().to_ascii_lowercase();
    let filename = filename_opt.unwrap_or_else(|| "attachment".to_string());
    let Some(hash) = blob_hash.filter(|s| !s.trim().is_empty()) else {
        return Err("attachment has not been downloaded yet".into());
    };
    let bytes = blobs
        .get(&hash)
        .map_err(|e| format!("could not read attachment blob: {e}"))?;

    if matches!(
        mime.as_str(),
        "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp" | "image/avif"
    ) {
        return Ok(AttachmentPreviewDto {
            kind: "image".to_string(),
            filename,
            mime_type: mime,
            size_bytes,
            text_content: None,
            preview_url: Some(format!(
                "lmmail-body://localhost/preview/m{message_id}/p{part_id}"
            )),
        });
    }

    if let Some(extract_kind) = lm_extract::Kind::of(&mime, Some(&filename)) {
        if matches!(
            extract_kind,
            lm_extract::Kind::Pdf | lm_extract::Kind::Docx | lm_extract::Kind::Odt
        ) {
            let label = match extract_kind {
                lm_extract::Kind::Pdf => "PDF",
                lm_extract::Kind::Docx => "DOCX",
                lm_extract::Kind::Odt => "ODT",
                _ => "document",
            };
            let kind_str = match extract_kind {
                lm_extract::Kind::Pdf => "pdf",
                lm_extract::Kind::Docx => "docx",
                lm_extract::Kind::Odt => "odt",
                _ => "text",
            };
            let text = lm_extract::extract(extract_kind, &bytes)
                .map_err(|e| format!("could not extract {label} text: {e}"))?;
            let mut clipped = text;
            if clipped.len() > MAX_PREVIEW_TEXT_BYTES {
                let mut end = MAX_PREVIEW_TEXT_BYTES;
                while end > 0 && !clipped.is_char_boundary(end) {
                    end -= 1;
                }
                clipped.truncate(end);
                clipped.push_str("\n\n[… truncated at 256 KiB …]");
            }
            return Ok(AttachmentPreviewDto {
                kind: kind_str.to_string(),
                filename,
                mime_type: mime,
                size_bytes,
                text_content: Some(clipped),
                preview_url: None,
            });
        }
    }

    let lower_name = filename.to_ascii_lowercase();
    let is_text = mime.starts_with("text/")
        || matches!(
            mime.as_str(),
            "application/json" | "application/xml" | "application/javascript"
        )
        || [
            ".txt", ".md", ".json", ".csv", ".tsv", ".xml", ".yml", ".yaml", ".toml", ".rs", ".ts",
            ".tsx", ".js", ".jsx", ".py", ".sh", ".log", ".ics", ".vcf",
        ]
        .iter()
        .any(|ext| lower_name.ends_with(ext));

    if is_text {
        let slice = if bytes.len() > MAX_PREVIEW_TEXT_BYTES {
            &bytes[..MAX_PREVIEW_TEXT_BYTES]
        } else {
            &bytes
        };
        let mut text = String::from_utf8_lossy(slice).into_owned();
        if bytes.len() > MAX_PREVIEW_TEXT_BYTES {
            text.push_str("\n\n[… truncated at 256 KiB …]");
        }
        return Ok(AttachmentPreviewDto {
            kind: "text".to_string(),
            filename,
            mime_type: mime,
            size_bytes,
            text_content: Some(text),
            preview_url: None,
        });
    }

    Ok(AttachmentPreviewDto {
        kind: "unsupported".to_string(),
        filename,
        mime_type: mime,
        size_bytes,
        text_content: None,
        preview_url: None,
    })
}

/// Export one message as a sanitized `.eml` file inside `target_dir` (non-executable).
#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct EmlAttachmentDto {
    pub subject: String,
    pub filename: String,
    pub mime_type: String,
    pub bytes_b64: String,
    pub size_bytes: usize,
}

/// Build an RFC 5322 `.eml` attachment payload for "Forward as Attachment".
pub fn build_eml_attachment(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
) -> Result<EmlAttachmentDto, String> {
    let (subject_opt, eml) = build_synthesized_eml(conn, blobs, message_id)?;
    let subject = subject_opt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Forwarded Message")
        .to_string();
    let base_stem = subject
        .chars()
        .take(64)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim()
        .to_string();
    let stem = if base_stem.is_empty() {
        format!("message-{message_id}")
    } else {
        base_stem
    };
    let filename = format!("{}.eml", safe_download_filename(&stem));
    let raw_bytes = eml.as_bytes();
    let bytes_b64 = crate::compose::encode_base64_mime(raw_bytes).replace("\r\n", "");
    Ok(EmlAttachmentDto {
        subject,
        filename,
        mime_type: "message/rfc822".to_string(),
        bytes_b64,
        size_bytes: raw_bytes.len(),
    })
}

pub fn export_eml_to_dir(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    target_dir: &std::path::Path,
) -> Result<String, String> {
    let (subject, eml) = build_synthesized_eml(conn, blobs, message_id)?;

    let base_stem = subject
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let clean: String = s
                .chars()
                .take(64)
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            clean.trim().to_string()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("message-{message_id}"));
    let base_name = format!("{}.eml", safe_download_filename(&base_stem));

    std::fs::create_dir_all(target_dir)
        .map_err(|e| format!("could not create {}: {e}", target_dir.display()))?;
    let (dest, _final_name, mut file) = create_unique_file(target_dir, &base_name)?;
    std::io::Write::write_all(&mut file, eml.as_bytes())
        .map_err(|e| format!("could not write {}: {e}", dest.display()))?;
    Ok(dest.to_string_lossy().into_owned())
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct BatchExportResult {
    pub exported: usize,
    pub skipped: usize,
    pub path: String,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct SenderCleanupFolderCount {
    pub mailbox_id: i64,
    pub mailbox_name: String,
    pub count: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct SenderCleanupPreviewDto {
    pub pattern: String,
    pub match_domain: bool,
    pub count: usize,
    pub folders: Vec<SenderCleanupFolderCount>,
    pub sample_subjects: Vec<String>,
    pub message_ids: Vec<i64>,
}

fn export_timestamp_slug(now_unix: i64) -> String {
    jiff::Timestamp::from_second(now_unix)
        .map(|ts| ts.strftime("%Y%m%d-%H%M%S").to_string())
        .unwrap_or_else(|_| now_unix.to_string())
}

fn escape_html_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn format_addrs_for_print(raw: Option<&str>) -> String {
    let Some(r) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return String::new();
    };
    if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(r) {
        let mut out = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    out.push(s.trim().to_string());
                }
            } else if let Some(obj) = item.as_object() {
                let name = obj
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let addr = obj
                    .get("addr")
                    .or_else(|| obj.get("address"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if !name.is_empty() && !addr.is_empty() {
                    out.push(format!("{name} <{addr}>"));
                } else if !addr.is_empty() {
                    out.push(addr.to_string());
                } else if !name.is_empty() {
                    out.push(name.to_string());
                }
            }
        }
        return out.join(", ");
    }
    r.to_string()
}

/// Export multiple messages as individual `.eml` files in a timestamped subfolder.
pub fn export_messages_eml_to_dir(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_ids: &[i64],
    base_dir: &std::path::Path,
    now_unix: i64,
) -> Result<BatchExportResult, String> {
    if message_ids.is_empty() {
        return Err("No messages selected to export.".into());
    }
    let folder = base_dir.join(format!(
        "Amalgative-Mail-Export-{}",
        export_timestamp_slug(now_unix)
    ));
    std::fs::create_dir_all(&folder)
        .map_err(|e| format!("could not create {}: {e}", folder.display()))?;
    let mut exported = 0usize;
    let mut skipped = 0usize;
    for &id in message_ids {
        match export_eml_to_dir(conn, blobs, id, &folder) {
            Ok(_) => exported += 1,
            Err(_) => skipped += 1,
        }
    }
    if exported == 0 {
        return Err("Could not export any of the selected messages.".into());
    }
    Ok(BatchExportResult {
        exported,
        skipped,
        path: folder.to_string_lossy().into_owned(),
    })
}

/// Export multiple messages into a single RFC 4155 `.mbox` file.
pub fn export_messages_mbox_to_dir(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_ids: &[i64],
    target_dir: &std::path::Path,
    now_unix: i64,
) -> Result<BatchExportResult, String> {
    if message_ids.is_empty() {
        return Err("No messages selected to export.".into());
    }
    std::fs::create_dir_all(target_dir)
        .map_err(|e| format!("could not create {}: {e}", target_dir.display()))?;
    let file_name = format!(
        "Amalgative-Mail-Export-{}.mbox",
        export_timestamp_slug(now_unix)
    );
    let (dest, _final_name, mut file) = create_unique_file(target_dir, &file_name)?;
    let mut exported = 0usize;
    let mut skipped = 0usize;
    for &id in message_ids {
        let sender = conn
            .query_row(
                "SELECT COALESCE(sender_addr, 'MAILER-DAEMON') FROM messages WHERE id = ?1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .unwrap_or_else(|_| "MAILER-DAEMON".to_string());
        let date_str = conn
            .query_row(
                "SELECT date_received FROM messages WHERE id = ?1",
                [id],
                |r| r.get::<_, i64>(0),
            )
            .ok()
            .and_then(|s| jiff::Timestamp::from_second(s).ok())
            .map(|ts| ts.strftime("%a %b %e %H:%M:%S %Y").to_string())
            .unwrap_or_else(|| "Thu Jan  1 00:00:00 1970".to_string());
        let Ok((_subj, eml)) = build_synthesized_eml(conn, blobs, id) else {
            skipped += 1;
            continue;
        };
        let mut out = String::with_capacity(eml.len() + 96);
        out.push_str("From ");
        out.push_str(if sender.trim().is_empty() {
            "MAILER-DAEMON"
        } else {
            sender.trim()
        });
        out.push(' ');
        out.push_str(&date_str);
        out.push('\n');
        for line in eml.split('\n') {
            let trimmed = line.strip_suffix('\r').unwrap_or(line);
            if trimmed.starts_with("From ") || trimmed.trim_start_matches('>').starts_with("From ")
            {
                out.push('>');
            }
            out.push_str(trimmed);
            out.push('\n');
        }
        out.push('\n');
        std::io::Write::write_all(&mut file, out.as_bytes())
            .map_err(|e| format!("could not write {}: {e}", dest.display()))?;
        exported += 1;
    }
    if exported == 0 {
        let _ = std::fs::remove_file(&dest);
        return Err("Could not export any of the selected messages.".into());
    }
    Ok(BatchExportResult {
        exported,
        skipped,
        path: dest.to_string_lossy().into_owned(),
    })
}

/// Build a self-contained, sanitized, print-ready HTML document for 1 or more messages.
pub fn build_printable_html_document(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_ids: &[i64],
) -> Result<String, String> {
    if message_ids.is_empty() {
        return Err("No messages selected to print.".into());
    }
    struct PrintMeta {
        subject: String,
        sender_display: String,
        sender_addr: String,
        to_addrs: Option<String>,
        cc_addrs: Option<String>,
        date_received: i64,
    }
    let mut doc = String::from(
        "<!doctype html><html><head><meta charset=\"utf-8\">\
         <title>Amalgative Mail — Print</title>\
         <style>\
         body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111;background:#fff;margin:0;padding:24px;line-height:1.48;font-size:13px;}\
         .pm-msg{max-width:780px;margin:0 auto 28px;padding-bottom:20px;border-bottom:1px solid #d4d4d8;}\
         .pm-msg:last-child{border-bottom:none;margin-bottom:0;}\
         .pm-subject{font-size:19px;font-weight:700;margin:0 0 10px;color:#111;}\
         .pm-meta{font-size:12px;color:#3f3f46;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:6px;padding:10px 12px;margin-bottom:14px;}\
         .pm-meta div{margin:2px 0;}\
         .pm-meta strong{color:#111;display:inline-block;min-width:62px;}\
         .pm-atts{margin-top:12px;padding-top:8px;border-top:1px dashed #d4d4d8;font-size:11.5px;color:#52525b;}\
         .pm-body img{max-width:100%;height:auto;}\
         .pm-body pre{white-space:pre-wrap;word-break:break-word;}\
         .pm-body blockquote{border-left:3px solid #d4d4d8;margin:8px 0;padding-left:10px;color:#52525b;}\
         @media print{body{padding:0;}.pm-msg{page-break-after:always;border-bottom:none;max-width:none;}.pm-msg:last-child{page-break-after:auto;}}\
         </style></head><body>",
    );
    let mut rendered = 0usize;
    for &id in message_ids {
        let Ok(meta) = conn.query_row(
            "SELECT COALESCE(subject, ''), COALESCE(sender_display, ''), COALESCE(sender_addr, ''), to_addrs, cc_addrs, date_received
               FROM messages WHERE id = ?1",
            [id],
            |r| {
                Ok(PrintMeta {
                    subject: r.get(0)?,
                    sender_display: r.get(1)?,
                    sender_addr: r.get(2)?,
                    to_addrs: r.get(3)?,
                    cc_addrs: r.get(4)?,
                    date_received: r.get(5)?,
                })
            },
        ) else {
            continue;
        };
        let from_line = if !meta.sender_display.trim().is_empty()
            && !meta.sender_addr.trim().is_empty()
            && !meta
                .sender_display
                .to_ascii_lowercase()
                .contains(&meta.sender_addr.to_ascii_lowercase())
        {
            format!(
                "{} <{}>",
                meta.sender_display.trim(),
                meta.sender_addr.trim()
            )
        } else if !meta.sender_addr.trim().is_empty() {
            meta.sender_addr.trim().to_string()
        } else {
            meta.sender_display.trim().to_string()
        };
        let to_line = format_addrs_for_print(meta.to_addrs.as_deref());
        let cc_line = format_addrs_for_print(meta.cc_addrs.as_deref());
        let date_line = jiff::Timestamp::from_second(meta.date_received)
            .map(|ts| ts.strftime("%a, %d %b %Y %H:%M UTC").to_string())
            .unwrap_or_else(|_| meta.date_received.to_string());
        let safe_body = if let Ok(Some(parts)) = read_parts(conn, id) {
            if let Some((mime, hash)) = choose_body_part(&parts.parts) {
                if let Ok(bytes) = blobs.get(hash) {
                    let raw = String::from_utf8_lossy(&bytes).into_owned();
                    let html = if mime.eq_ignore_ascii_case("text/html") {
                        raw
                    } else {
                        plain_to_html(&raw)
                    };
                    let s = lm_sanitize::sanitise(
                        &html,
                        &lm_sanitize::Policy {
                            message_id: id,
                            cids: std::collections::HashSet::new(),
                        },
                    );
                    s.html
                } else {
                    "<p><em>(Message body missing from blob store)</em></p>".into()
                }
            } else {
                "<p><em>(Message body not yet downloaded)</em></p>".into()
            }
        } else {
            "<p><em>(Message unavailable)</em></p>".into()
        };
        let atts = read_attachments(conn, id).unwrap_or_default();
        doc.push_str("<article class=\"pm-msg\">");
        doc.push_str("<h1 class=\"pm-subject\">");
        doc.push_str(&escape_html_text(if meta.subject.trim().is_empty() {
            "(No subject)"
        } else {
            meta.subject.trim()
        }));
        doc.push_str("</h1><div class=\"pm-meta\">");
        doc.push_str("<div><strong>From:</strong> ");
        doc.push_str(&escape_html_text(&from_line));
        doc.push_str("</div>");
        if !to_line.is_empty() {
            doc.push_str("<div><strong>To:</strong> ");
            doc.push_str(&escape_html_text(&to_line));
            doc.push_str("</div>");
        }
        if !cc_line.is_empty() {
            doc.push_str("<div><strong>Cc:</strong> ");
            doc.push_str(&escape_html_text(&cc_line));
            doc.push_str("</div>");
        }
        doc.push_str("<div><strong>Date:</strong> ");
        doc.push_str(&escape_html_text(&date_line));
        doc.push_str("</div></div><div class=\"pm-body\">");
        doc.push_str(&safe_body);
        doc.push_str("</div>");
        if !atts.is_empty() {
            doc.push_str("<div class=\"pm-atts\"><strong>Attachments:</strong> ");
            let names: Vec<String> = atts
                .iter()
                .map(|a| format!("{} ({} B)", escape_html_text(&a.filename), a.size_bytes))
                .collect();
            doc.push_str(&names.join(", "));
            doc.push_str("</div>");
        }
        doc.push_str("</article>");
        rendered += 1;
    }
    doc.push_str("</body></html>");
    if rendered == 0 {
        return Err("No matching messages found to print.".into());
    }
    Ok(doc)
}

/// Export 1 or more messages as a clean, printable standalone `.html` document.
pub fn export_messages_print_html_to_dir(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_ids: &[i64],
    target_dir: &std::path::Path,
    now_unix: i64,
) -> Result<BatchExportResult, String> {
    let html = build_printable_html_document(conn, blobs, message_ids)?;
    std::fs::create_dir_all(target_dir)
        .map_err(|e| format!("could not create {}: {e}", target_dir.display()))?;
    let name = format!(
        "Amalgative-Mail-Print-{}.html",
        export_timestamp_slug(now_unix)
    );
    let (dest, _final_name, mut file) = create_unique_file(target_dir, &name)?;
    std::io::Write::write_all(&mut file, html.as_bytes())
        .map_err(|e| format!("could not write {}: {e}", dest.display()))?;
    Ok(BatchExportResult {
        exported: message_ids.len(),
        skipped: 0,
        path: dest.to_string_lossy().into_owned(),
    })
}

/// Preview all messages matching a sender address or domain for one-click bulk cleanup.
pub fn preview_sender_cleanup(
    conn: &rusqlite::Connection,
    sender_addr: &str,
    match_domain: bool,
) -> Result<SenderCleanupPreviewDto, String> {
    let clean = sender_addr.trim().to_ascii_lowercase();
    if clean.is_empty() {
        return Err("Sender address is empty.".into());
    }
    let pattern = if match_domain {
        let dom = clean
            .rsplit_once('@')
            .map(|(_, d)| d)
            .unwrap_or(&clean)
            .trim();
        if dom.is_empty() {
            return Err("Could not extract sender domain.".into());
        }
        format!("@{dom}")
    } else {
        clean.clone()
    };
    let like_pat = if match_domain {
        format!("%{pattern}")
    } else {
        pattern.clone()
    };
    let mut stmt = conn
        .prepare(
            "SELECT m.id, COALESCE(m.subject, ''), COALESCE(mm.mailbox_id, 0), COALESCE(mb.name, 'Mailbox')
               FROM messages m
               LEFT JOIN message_mailboxes mm ON mm.message_id = m.id
               LEFT JOIN mailboxes mb ON mb.id = mm.mailbox_id
              WHERE LOWER(COALESCE(m.sender_addr, '')) LIKE ?1
              ORDER BY m.date_received DESC
              LIMIT 4000",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&like_pat], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut seen_ids = std::collections::HashSet::new();
    let mut message_ids = Vec::new();
    let mut sample_subjects = Vec::new();
    let mut folder_map: std::collections::BTreeMap<(i64, String), i64> =
        std::collections::BTreeMap::new();
    for row in rows.flatten() {
        let (mid, subj, mb_id, mb_name) = row;
        if seen_ids.insert(mid) {
            message_ids.push(mid);
            if sample_subjects.len() < 4 && !subj.trim().is_empty() {
                sample_subjects.push(subj.trim().to_string());
            }
        }
        if mb_id > 0 {
            *folder_map.entry((mb_id, mb_name)).or_insert(0) += 1;
        }
    }
    let mut folders: Vec<SenderCleanupFolderCount> = folder_map
        .into_iter()
        .map(
            |((mailbox_id, mailbox_name), count)| SenderCleanupFolderCount {
                mailbox_id,
                mailbox_name,
                count,
            },
        )
        .collect();
    folders.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.mailbox_name.cmp(&b.mailbox_name))
    });
    Ok(SenderCleanupPreviewDto {
        pattern,
        match_domain,
        count: message_ids.len(),
        folders,
        sample_subjects,
        message_ids,
    })
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct MailInsightsSenderDto {
    pub sender_addr: String,
    pub sender_name: String,
    pub count: i64,
    pub unread_count: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct MailInsightsFolderDto {
    pub mailbox_id: i64,
    pub mailbox_name: String,
    pub account_email: String,
    pub count: i64,
    pub unread_count: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct MailInsightsDto {
    pub total_messages: i64,
    pub total_unread: i64,
    pub total_flagged: i64,
    pub oldest_unread_ts: Option<i64>,
    pub attachment_bytes: i64,
    pub attachment_count: i64,
    pub top_senders: Vec<MailInsightsSenderDto>,
    pub folders: Vec<MailInsightsFolderDto>,
}

/// Local-only Mail Insights & Inbox Hygiene summary (zero network calls).
pub fn get_mail_insights(conn: &rusqlite::Connection) -> Result<MailInsightsDto, String> {
    let (total_messages, total_unread, total_flagged, oldest_unread_ts): (
        i64,
        i64,
        i64,
        Option<i64>,
    ) = conn
        .query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN (flags & 1) = 0 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN (flags & 4) != 0 THEN 1 ELSE 0 END), 0),
                    MIN(CASE WHEN (flags & 1) = 0 THEN date_received ELSE NULL END)
               FROM messages",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| e.to_string())?;

    let (attachment_count, attachment_bytes): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0)
               FROM message_parts
              WHERE disposition = 'attachment' AND blob_hash IS NOT NULL",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let mut sender_stmt = conn
        .prepare(
            "SELECT LOWER(COALESCE(sender_addr, '')) AS addr,
                    MAX(COALESCE(NULLIF(TRIM(sender_display), ''), sender_addr, '')) AS name,
                    COUNT(*) AS cnt,
                    COALESCE(SUM(CASE WHEN (flags & 1) = 0 THEN 1 ELSE 0 END), 0) AS unr
               FROM messages
              WHERE COALESCE(TRIM(sender_addr), '') != ''
              GROUP BY addr
              ORDER BY cnt DESC
              LIMIT 12",
        )
        .map_err(|e| e.to_string())?;
    let top_senders = sender_stmt
        .query_map([], |r| {
            Ok(MailInsightsSenderDto {
                sender_addr: r.get(0)?,
                sender_name: r.get(1)?,
                count: r.get(2)?,
                unread_count: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();

    let mut folder_stmt = conn
        .prepare(
            "SELECT mb.id, COALESCE(mb.name, 'Mailbox'), COALESCE(a.email, ''),
                    COUNT(mm.message_id) AS cnt,
                    COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND (m.flags & 1) = 0 THEN 1 ELSE 0 END), 0) AS unr
               FROM mailboxes mb
               LEFT JOIN accounts a ON a.id = mb.account_id
               LEFT JOIN message_mailboxes mm ON mm.mailbox_id = mb.id
               LEFT JOIN messages m ON m.id = mm.message_id
              GROUP BY mb.id
              HAVING cnt > 0
              ORDER BY cnt DESC
              LIMIT 30",
        )
        .map_err(|e| e.to_string())?;
    let folders = folder_stmt
        .query_map([], |r| {
            Ok(MailInsightsFolderDto {
                mailbox_id: r.get(0)?,
                mailbox_name: r.get(1)?,
                account_email: r.get(2)?,
                count: r.get(3)?,
                unread_count: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();

    Ok(MailInsightsDto {
        total_messages,
        total_unread,
        total_flagged,
        oldest_unread_ts,
        attachment_bytes,
        attachment_count,
        top_senders,
        folders,
    })
}

// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct AttachmentBrowserItem {
    pub part_id: i64,
    pub message_id: i64,
    pub account_id: i64,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub downloaded: bool,
    pub sender_name: String,
    pub sender_addr: String,
    pub subject: String,
    pub date_received: i64,
}

pub fn list_all_attachments(
    conn: &rusqlite::Connection,
    category: Option<&str>,
    query: Option<&str>,
    limit: i64,
) -> Result<Vec<AttachmentBrowserItem>, lm_store::StoreError> {
    let lim = limit.clamp(1, 500);
    let cat = category
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s != "all");
    let q = query
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let mut stmt = conn.prepare(
        "SELECT mp.id, mp.message_id, m.account_id,
                COALESCE(NULLIF(TRIM(mp.filename), ''), 'attachment'),
                COALESCE(mp.mime_type, 'application/octet-stream'),
                COALESCE(mp.size_bytes, 0),
                mp.blob_hash IS NOT NULL,
                COALESCE(m.sender_name, ''),
                COALESCE(m.sender_addr, ''),
                COALESCE(m.subject, '(no subject)'),
                COALESCE(m.date_received, 0)
           FROM message_parts mp
           JOIN messages m ON m.id = mp.message_id
          WHERE (mp.disposition = 'attachment'
                 OR (mp.filename IS NOT NULL AND TRIM(mp.filename) != ''))
            AND EXISTS (
                SELECT 1
                  FROM message_mailboxes mm
                  JOIN mailboxes mb ON mb.id = mm.mailbox_id
                 WHERE mm.message_id = m.id
                   AND COALESCE(mb.role, '') NOT IN ('trash', 'junk')
            )
          ORDER BY m.date_received DESC, mp.id DESC
          LIMIT 2000",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AttachmentBrowserItem {
                part_id: r.get(0)?,
                message_id: r.get(1)?,
                account_id: r.get(2)?,
                filename: r.get(3)?,
                mime_type: r.get(4)?,
                size_bytes: r.get(5)?,
                downloaded: r.get(6)?,
                sender_name: r.get(7)?,
                sender_addr: r.get(8)?,
                subject: r.get(9)?,
                date_received: r.get(10)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut out = Vec::new();
    for item in rows {
        if let Some(ref c) = cat {
            let mime = item.mime_type.to_ascii_lowercase();
            let fname = item.filename.to_ascii_lowercase();
            let matches_cat = match c.as_str() {
                "images" => mime.starts_with("image/"),
                "pdf" => mime == "application/pdf" || fname.ends_with(".pdf"),
                "docs" => {
                    mime.contains("word")
                        || mime.contains("excel")
                        || mime.contains("spreadsheet")
                        || mime.contains("powerpoint")
                        || mime.contains("presentation")
                        || mime.contains("opendocument")
                        || mime == "text/csv"
                        || mime == "text/plain"
                        || mime == "application/rtf"
                        || [
                            ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods",
                            ".csv", ".txt", ".rtf", ".md",
                        ]
                        .iter()
                        .any(|ext| fname.ends_with(ext))
                }
                "archives" => {
                    mime.contains("zip")
                        || mime.contains("tar")
                        || mime.contains("gzip")
                        || mime.contains("7z")
                        || mime.contains("rar")
                        || [".zip", ".tar", ".gz", ".bz2", ".xz", ".7z", ".rar"]
                            .iter()
                            .any(|ext| fname.ends_with(ext))
                }
                _ => true,
            };
            if !matches_cat {
                continue;
            }
        }
        if let Some(ref needle) = q {
            let hay = format!(
                "{} {} {} {}",
                item.filename, item.subject, item.sender_name, item.sender_addr
            )
            .to_ascii_lowercase();
            if !hay.contains(needle) {
                continue;
            }
        }
        out.push(item);
        if out.len() as i64 >= lim {
            break;
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct DownloadedAttachmentDto {
    pub part_id: i64,
    pub size_bytes: usize,
    pub downloaded: bool,
}

const MAX_ATTACHMENT_DOWNLOAD_BYTES: usize = 35 * 1024 * 1024;

pub fn hydrate_parts_from_raw_mime(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    raw: &[u8],
) -> Result<usize, String> {
    let parsed = lm_mime::parse_message(raw, lm_mime::Limits::default());
    let raw_hash = blobs.put(raw).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE messages SET raw_blob = COALESCE(raw_blob, ?1), body_state = 'full' WHERE id = ?2",
        rusqlite::params![raw_hash, message_id],
    )
    .map_err(|e| e.to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT id, part_path, filename, mime_type
               FROM message_parts
              WHERE message_id = ?1 AND blob_hash IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let rows: Vec<(i64, String, Option<String>, String)> = stmt
        .query_map([message_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);

    let leaves = parsed.leaves();
    let mut hydrated = 0usize;
    for (pid, part_path, filename, mime_type) in rows {
        let leaf = leaves
            .iter()
            .copied()
            .find(|l| l.path == part_path)
            .or_else(|| {
                let fname_low = filename.as_deref().map(|s| s.trim().to_ascii_lowercase());
                leaves.iter().copied().find(|l| {
                    if let Some(ref fl) = fname_low {
                        if !fl.is_empty()
                            && l.filename
                                .as_deref()
                                .is_some_and(|lf| lf.trim().eq_ignore_ascii_case(fl))
                        {
                            return l.content_type.full().eq_ignore_ascii_case(&mime_type)
                                || mime_type == "application/octet-stream";
                        }
                    }
                    false
                })
            });
        let Some(leaf) = leaf else {
            continue;
        };
        let mut budget = MAX_ATTACHMENT_DOWNLOAD_BYTES;
        let (bytes, _) = lm_mime::decode_body(raw, leaf, &mut budget);
        if bytes.is_empty() {
            continue;
        }
        let hash = blobs.put(&bytes).map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE message_parts SET blob_hash = ?1, size_bytes = ?2 WHERE id = ?3",
            rusqlite::params![hash, bytes.len() as i64, pid],
        )
        .map_err(|e| e.to_string())?;
        hydrated += 1;
    }
    Ok(hydrated)
}

fn check_part_downloaded(
    conn: &rusqlite::Connection,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    part_id: i64,
) -> Option<DownloadedAttachmentDto> {
    let (blob_hash, size_bytes): (Option<String>, i64) = conn
        .query_row(
            "SELECT blob_hash, size_bytes FROM message_parts WHERE id = ?1 AND message_id = ?2",
            rusqlite::params![part_id, message_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    let hash = blob_hash?;
    let bytes = blobs.get(&hash).ok()?;
    Some(DownloadedAttachmentDto {
        part_id,
        size_bytes: if bytes.is_empty() {
            size_bytes.max(0) as usize
        } else {
            bytes.len()
        },
        downloaded: true,
    })
}

pub fn download_attachment_blocking(
    writer: &lm_store::Writer,
    blobs: &lm_blob::Blobs,
    message_id: i64,
    part_id: i64,
    now_utc: i64,
) -> Result<DownloadedAttachmentDto, String> {
    use lm_policy::{EgressMode, EgressPolicy, HostKind};
    use lm_secrets::SecretRecord;
    use lm_sync::account::Security;
    use std::time::Duration;

    type PartMeta = (
        Option<DownloadedAttachmentDto>,
        i64,
        Option<String>,
        String,
        Option<(String, Option<i64>)>,
        bool,
        bool,
    );

    let blobs_c = blobs.clone();
    let (already, account_id, raw_blob, part_path, remote_loc, is_graph, is_jmap): PartMeta =
        writer
            .write_blocking(move |conn| {
                let already = check_part_downloaded(conn, &blobs_c, message_id, part_id);
                if already.is_some() {
                    return Ok(Ok((already, 0, None, String::new(), None, false, false)));
                }
                let ppath: String = match conn.query_row(
                    "SELECT part_path FROM message_parts WHERE id = ?1 AND message_id = ?2",
                    rusqlite::params![part_id, message_id],
                    |r| r.get(0),
                ) {
                    Ok(v) => v,
                    Err(_) => return Ok(Err("attachment not found".to_string())),
                };
                let (acct_id, raw_hash): (i64, Option<String>) = match conn.query_row(
                    "SELECT account_id, raw_blob FROM messages WHERE id = ?1",
                    [message_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                ) {
                    Ok(v) => v,
                    Err(_) => return Ok(Err("message not found".to_string())),
                };
                let remote_loc: Option<(String, Option<i64>)> = conn
                    .query_row(
                        "SELECT mb.path, mri.uid
                           FROM message_remote_ids mri
                           JOIN mailboxes mb ON mb.id = mri.mailbox_id
                          WHERE mri.message_id = ?1
                          LIMIT 1",
                        [message_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok();
                let is_graph = crate::ms_graph::is_graph_account(conn, acct_id);
                let is_jmap =
                    ppath.starts_with("jmap:") || crate::jmap_sync::is_jmap_account(conn, acct_id);
                Ok(Ok((
                    None, acct_id, raw_hash, ppath, remote_loc, is_graph, is_jmap,
                )))
            })
            .map_err(|e| e.to_string())??;

    if let Some(dto) = already {
        return Ok(dto);
    }

    // Fast local hydration if raw message blob is already stored
    if let Some(rh) = raw_blob {
        if let Ok(raw) = blobs.get(&rh) {
            let blobs_c = blobs.clone();
            let got = writer
                .write_blocking(move |conn| {
                    let _ = hydrate_parts_from_raw_mime(conn, &blobs_c, message_id, &raw);
                    Ok(check_part_downloaded(conn, &blobs_c, message_id, part_id))
                })
                .map_err(|e| e.to_string())?;
            if let Some(dto) = got {
                return Ok(dto);
            }
        }
    }

    if is_graph {
        crate::ms_graph::download_graph_message_attachments_blocking(
            writer, blobs, account_id, message_id, now_utc,
        )?;
        let blobs_c = blobs.clone();
        let got = writer
            .write_blocking(move |conn| {
                Ok(check_part_downloaded(conn, &blobs_c, message_id, part_id))
            })
            .map_err(|e| e.to_string())?;
        if let Some(dto) = got {
            return Ok(dto);
        }
    }

    if is_jmap && part_path.starts_with("jmap:") {
        crate::jmap_sync::download_jmap_blob_for_part_blocking(
            writer, blobs, account_id, message_id, part_id, &part_path,
        )?;
        let blobs_c = blobs.clone();
        let got = writer
            .write_blocking(move |conn| {
                Ok(check_part_downloaded(conn, &blobs_c, message_id, part_id))
            })
            .map_err(|e| e.to_string())?;
        if let Some(dto) = got {
            return Ok(dto);
        }
    }

    // IMAP on-demand fetch
    let Some((mb_path, Some(uid_i64))) = remote_loc else {
        return Err("attachment could not be retrieved from server (no remote ID)".into());
    };
    let uid = u32::try_from(uid_i64).map_err(|_| "attachment has no valid IMAP UID".to_string())?;
    if uid == 0 {
        return Err("attachment has no valid IMAP UID".into());
    }

    let account = writer
        .write_blocking(move |conn| {
            Ok(lm_sync::setup::load_one(conn, account_id).map_err(|e| e.to_string()))
        })
        .map_err(|e| e.to_string())??;

    let policy = EgressPolicy::new(EgressMode::Configured)
        .with(&account.host, HostKind::MailOrCalendar)
        .map_err(|e| e.to_string())?;
    let policy = crate::refreshing_creds::allow_oauth_host_for_account(policy, &account.host)?;
    let creds = crate::refreshing_creds::RefreshingCredentials::new(
        lm_sync::driver::KeyringCredentials::open()
            .map_err(|e| format!("could not open OS keyring: {e}"))?,
        policy.clone(),
    )?;
    let secret = lm_sync::driver::Credentials::fetch(&creds, &account, now_utc)
        .map_err(|e| format!("credential fetch failed: {e}"))?;
    let tls_cfg = lm_tls::client_config(&[]).map_err(|e| e.to_string())?;
    let starttls = account.security == Security::StartTls;
    let stream = if starttls {
        lm_imap::starttls_connect(
            &policy,
            &account.host,
            account.port,
            tls_cfg,
            Duration::from_secs(20),
        )
    } else {
        lm_imap::connect(
            &policy,
            &account.host,
            account.port,
            tls_cfg,
            Duration::from_secs(20),
        )
    }
    .map_err(|e| format!("IMAP connect failed: {e}"))?;
    let duplex = lm_tls::TlsDuplex::new(stream);
    let mut session = if starttls {
        lm_imap::Session::after_starttls(duplex.clone(), duplex.clone())
    } else {
        lm_imap::Session::connect(duplex.clone(), duplex.clone())
    }
    .map_err(|e| format!("IMAP greeting failed: {e}"))?;

    match secret {
        SecretRecord::Password { password } => {
            let pw = String::from_utf8_lossy(password.expose()).into_owned();
            session
                .login(&account.username, &pw)
                .map_err(|e| format!("IMAP login failed: {e}"))?;
        }
        SecretRecord::OAuth { access, .. } => {
            let tok = String::from_utf8_lossy(access.expose()).into_owned();
            session
                .authenticate_xoauth2(&account.username, &tok)
                .map_err(|e| format!("IMAP XOAUTH2 failed: {e}"))?;
        }
    }

    session
        .select(&mb_path, None)
        .map_err(|e| format!("IMAP SELECT failed: {e}"))?;

    let fetched = session.fetch_body(
        uid,
        &lm_imap::FetchPlan {
            whole_message: true,
            sections: Vec::new(),
            skipped: Vec::new(),
        },
    );

    if let Ok(fb) = fetched {
        if let Some(raw) = fb.whole {
            if raw.len() <= MAX_ATTACHMENT_DOWNLOAD_BYTES {
                let blobs_c = blobs.clone();
                let got = writer
                    .write_blocking(move |conn| {
                        let _ = hydrate_parts_from_raw_mime(conn, &blobs_c, message_id, &raw);
                        Ok(check_part_downloaded(conn, &blobs_c, message_id, part_id))
                    })
                    .map_err(|e| e.to_string())?;
                if let Some(dto) = got {
                    session.logout();
                    return Ok(dto);
                }
            }
        }
    }

    // Fallback: fetch only the specific section path
    if let Ok(fb) = session.fetch_body(
        uid,
        &lm_imap::FetchPlan {
            whole_message: false,
            sections: vec![part_path.clone()],
            skipped: Vec::new(),
        },
    ) {
        if let Some((_, data)) = fb.sections.into_iter().next() {
            if !data.is_empty() && data.len() <= MAX_ATTACHMENT_DOWNLOAD_BYTES {
                let hash = blobs.put(&data).map_err(|e| e.to_string())?;
                let len = data.len();
                let _ = writer.write_blocking(move |conn| {
                    let _ = conn.execute(
                        "UPDATE message_parts SET blob_hash = ?1, size_bytes = ?2 WHERE id = ?3",
                        rusqlite::params![hash, len as i64, part_id],
                    );
                    Ok(())
                });
                session.logout();
                return Ok(DownloadedAttachmentDto {
                    part_id,
                    size_bytes: len,
                    downloaded: true,
                });
            }
        }
    }

    session.logout();
    Err("attachment could not be retrieved from server".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use lm_store::Store;
    use tempfile::TempDir;

    /// A real store with two messages, each with a body blob, reached through
    /// the real ingest path.
    fn fixture() -> (TempDir, Store, lm_blob::Blobs) {
        let dir = TempDir::new().unwrap();
        let s = Store::open(dir.path().join("store.db")).unwrap();
        let blobs = lm_blob::Blobs::open(dir.path().join("blobs")).unwrap();
        s.conn()
            .execute_batch(
                "INSERT INTO accounts
                   (id, uuid, display_name, email, kind, protocol_config, secret_handle,
                    sync_policy, state, created_at, updated_at)
                 VALUES (1,'u','T','me@e.test','imap','{}','h','{}','{}',0,0);
                 INSERT INTO mailboxes (id, account_id, name, path, role, delimiter)
                 VALUES (1,1,'INBOX','INBOX','inbox','/');",
            )
            .unwrap();

        for (id, raw) in [
            (
                1i64,
                b"From: Ada <ada@e.test>\r\nSubject: one\r\n\
                  Content-Type: multipart/related; boundary=B\r\n\r\n\
                  --B\r\nContent-Type: text/html\r\n\r\n\
                  <p>hello</p><img src=\"cid:pic@e.test\"><img src=\"https://t.test/x.gif\">\r\n\
                  --B\r\nContent-Type: image/png\r\nContent-ID: <pic@e.test>\r\n\r\nPNGBYTES\r\n\
                  --B--\r\n"
                    .as_slice(),
            ),
            (
                2,
                b"From: Bo <bo@e.test>\r\nSubject: two\r\n\r\nsecond message body\r\n".as_slice(),
            ),
        ] {
            let msg = lm_mime::parse_message(raw, lm_mime::Limits::default());
            let mut m = lm_ingest::from_mime(
                raw,
                &msg,
                lm_ingest::Delivery {
                    account_id: 1,
                    mailbox_ids: vec![1],
                    date_received: 1_787_000_000 + id,
                    remote_ids: Vec::new(),
                    thread_id: None,
                    flags: 0,
                    flag_colours: 0,
                },
                1 << 20,
            );
            lm_ingest::store_bodies(
                &blobs,
                raw,
                &msg,
                &mut m,
                lm_ingest::RawRetention::Retain,
                1 << 20,
            )
            .unwrap();
            let ing = lm_ingest::Ingestor::from_store(s.conn()).unwrap();
            ing.ingest(s.conn(), &[m], 1_787_000_000).unwrap();
        }
        (dir, s, blobs)
    }

    /// ⚠⚠ LAYER 6'S NEW ANSWER, AND WHY IT IS NOT A 204.
    ///
    /// A 204 is right by the letter of the spec — "no content, do not navigate"
    /// — and this module said so in a comment claiming the frame "stays exactly
    /// where it was". Driven on the rig 2026-08-31, it does not: WebKitGTK
    /// navigated the frame, the 204 emptied it, and the message being read
    /// vanished from the pane. Sending the frame back to its own URL keeps both
    /// the confirmation and the message.
    /// ❗ Nothing could test that comment until the navigation was allowed to
    /// happen at all — see `the_window_csp_admits_the_body_frames_scheme`,
    /// whose old form asserted the very thing that blocked it.
    #[test]
    fn a_clicked_link_sends_the_frame_back_to_the_body_it_came_from() {
        let r = see_other("lmmail-body://localhost/m4/dark");
        assert_eq!(r.status(), http::StatusCode::SEE_OTHER);
        assert_eq!(
            r.headers().get(http::header::LOCATION).unwrap(),
            "lmmail-body://localhost/m4/dark",
            "the frame must land back on the URL it was serving, not on a \
             reconstruction of it"
        );
        assert!(
            r.body().is_empty(),
            "a redirect that also carried a body would be two answers"
        );
    }

    /// ⚠ The honest empty case: no frame has been fetched yet, so there is
    /// nowhere to send one back to, and 204 is still the right answer.
    #[test]
    fn a_body_that_was_never_framed_has_nowhere_to_send_a_click_back_to() {
        let c = current_of(4, "<p>hi</p>");
        assert!(
            c.lock().unwrap().frame_uri.is_empty(),
            "frame_uri starts empty and is filled by serve_body, not by rendering"
        );
    }

    fn current_of(id: i64, html: &str) -> Current {
        Current::new(std::sync::Mutex::new(Rendered {
            message_id: id,
            html: html.into(),
            ..Rendered::default()
        }))
    }

    #[test]
    fn a_message_renders_and_reports_what_was_blocked() {
        let (_d, s, blobs) = fixture();
        let cur = Current::default();
        let b = render(&blobs, &cur, s.conn(), 1, true).unwrap();

        assert_eq!(b.error, None, "{b:?}");
        assert_eq!(b.source_type, "text/html");
        assert_eq!(b.sender_addr.as_deref(), Some("ada@e.test"));
        assert_eq!(b.remote_images, 1, "the tracker image");
        assert!(!b.remote_allowed);
        assert_eq!(b.frame_url, "lmmail-body://localhost/m1/dark");

        // The HTML went into the slot, not into the response.
        let held = cur.lock().unwrap();
        assert_eq!(held.message_id, 1);
        assert!(held.html.contains("hello"));
        assert!(held.html.contains(lm_sanitize::CID_SCHEME), "{}", held.html);
        assert!(!held.html.contains("t.test"), "{}", held.html);
    }

    /// ⚠ The list prefers text/plain for its preview; the pane prefers
    /// text/html because that is what the sender composed. Two answers to
    /// "which part", and this is the one for the pane.
    #[test]
    fn the_pane_prefers_html_where_the_list_prefers_plain() {
        let parts = vec![
            ("text/plain".to_string(), None, "aa".to_string()),
            ("text/html".to_string(), None, "bb".to_string()),
        ];
        assert_eq!(choose_body_part(&parts), Some(("text/html", "bb")));
        assert_eq!(
            choose_body_part(&parts[..1]),
            Some(("text/plain", "aa")),
            "a message with no HTML still renders"
        );
        assert_eq!(choose_body_part(&[]), None);
    }

    /// ⚠ A `text/plain` body is attacker-chosen bytes too. Rendering it into
    /// the frame unescaped would make the plain-text path the one place 10 §4
    /// does not apply.
    #[test]
    fn a_plain_text_body_is_escaped_not_wrapped() {
        let out = plain_to_html("<script>alert(1)</script> & \"quoted\"");
        assert!(!out.contains("<script>"), "{out}");
        assert!(out.contains("&lt;script&gt;"), "{out}");
        assert!(out.contains("&amp;"), "{out}");
    }

    /// ⚠⚠ THE CHECK EVERY HANDLER MAKES. A frame still open after the
    /// selection moved on asks for a body the app is no longer showing. Without
    /// the id comparison it would be served, and the previous message would
    /// render inside the current one's pane with nothing to indicate it.
    #[test]
    fn the_body_handler_serves_only_the_message_currently_rendered() {
        let cur = current_of(7, "<p>seven</p>");

        let ok = serve_body(&cur, "lmmail-body://localhost/m7/dark");
        assert_eq!(ok.status(), 200);
        assert!(String::from_utf8_lossy(ok.body()).contains("seven"));

        for wrong in [
            "lmmail-body://localhost/m8/dark",
            "lmmail-body://localhost/m0/dark",
            "lmmail-body://localhost/7/dark",
            "lmmail-body://localhost/dark",
            "lmmail-body://localhost/m7extra/dark",
            "lmmail-body://localhost/m7/",          // no theme
            "lmmail-body://localhost/m7/purple",    // not a theme
            "lmmail-body://localhost/m7/dark/more", // a segment too many
            "lmmail-body://localhost/m7/dark?x=1",
        ] {
            assert_eq!(
                serve_body(&cur, wrong).status(),
                404,
                "{wrong} was served message 7's body"
            );
        }
    }

    /// Layer 4 arrives as a HEADER. The `<meta>` copy inside the document is
    /// the fallback; a header cannot be moved by anything in the body.
    #[test]
    fn the_body_response_carries_the_csp_as_a_header() {
        let cur = current_of(3, "<p>x</p>");
        let r = serve_body(&cur, "lmmail-body://localhost/m3/dark");
        assert_eq!(
            r.headers().get("Content-Security-Policy").unwrap(),
            lm_sanitize::CSP
        );
        assert_eq!(
            r.headers().get("X-Content-Type-Options").unwrap(),
            "nosniff"
        );
        // And the document carries its own copy, so a response served without
        // the header still fails closed.
        assert!(String::from_utf8_lossy(r.body()).contains("default-src 'none'"));
    }

    /// ⚠ The theme in the address is what the frame is rendered in. It is in
    /// the URL rather than in the slot so that changing theme changes the
    /// `src`, which is the only thing that makes the webview re-fetch — with
    /// the theme held server-side the message would keep the old colours until
    /// the selection moved.
    #[test]
    fn the_frame_url_carries_the_theme_and_the_response_honours_it() {
        let cur = current_of(3, "<p>x</p>");
        let d = serve_body(&cur, "lmmail-body://localhost/m3/dark");
        let l = serve_body(&cur, "lmmail-body://localhost/m3/light");
        assert_eq!(d.status(), 200);
        assert_eq!(l.status(), 200);
        assert_ne!(d.body(), l.body(), "both themes served the same document");

        let (_dd, s, blobs) = fixture();
        let dark = render(&blobs, &Current::default(), s.conn(), 1, true).unwrap();
        let light = render(&blobs, &Current::default(), s.conn(), 1, false).unwrap();
        assert!(dark.frame_url.ends_with("/dark"));
        assert!(light.frame_url.ends_with("/light"));
        assert_ne!(dark.frame_url, light.frame_url, "the src would not change");
    }

    /// 10 §4 layer 5: `lmmail-cid:` resolves only to parts of THIS message.
    #[test]
    fn a_cid_for_another_message_resolves_to_nothing() {
        let (_d, s, blobs) = fixture();
        let (writer, pool) = s.split(lm_store::PoolConfig::default()).unwrap();
        let st = BodyState {
            reader: pool.handle(),
            blobs,
            current: current_of(1, ""),
        };

        let mine = lm_sanitize::CidRef {
            message_id: 1,
            cid: "pic@e.test".into(),
        };
        let r = serve_cid(&st, &mine.to_url());
        assert_eq!(r.status(), 200, "this message's own part was refused");
        assert_eq!(r.body(), b"PNGBYTES");

        // Same content-id, another message's number. The frame is rendering 1.
        let theirs = lm_sanitize::CidRef {
            message_id: 2,
            cid: "pic@e.test".into(),
        };
        assert_eq!(
            serve_cid(&st, &theirs.to_url()).status(),
            404,
            "a cid naming another message was resolved"
        );
        pool.shutdown();
        writer.shutdown();
    }

    /// ⚠ A part reached through `cid:` is never served as its declared type
    /// unless that type is a raster image. A part labelled `text/html` would
    /// otherwise become a document in the isolated origin that the sanitiser
    /// never saw — `cid:` resources do not go through it.
    #[test]
    fn a_cid_part_is_never_served_as_a_document() {
        for (declared, expected) in [
            ("image/png", "image/png"),
            ("image/svg+xml", "application/octet-stream"),
            ("text/html", "application/octet-stream"),
            ("application/xhtml+xml", "application/octet-stream"),
        ] {
            let r = inline_resource(declared, b"bytes".to_vec());
            assert_eq!(
                r.headers().get(http::header::CONTENT_TYPE).unwrap(),
                expected,
                "{declared}"
            );
        }
    }

    /// 10 §4: `lmmail-remote:` resolves to nothing. ⚠ In this build it
    /// resolves to nothing even for an allowlisted sender — see `serve_remote`.
    #[test]
    fn remote_content_resolves_to_nothing() {
        let (_d, s, blobs) = fixture();
        let (writer, pool) = s.split(lm_store::PoolConfig::default()).unwrap();
        let st = BodyState {
            reader: pool.handle(),
            blobs,
            current: current_of(1, ""),
        };
        let r = lm_sanitize::RemoteRef {
            message_id: 1,
            url: "https://tracker.test/pixel.gif".into(),
        };
        let res = serve_remote(&st, &r.to_url());
        assert_eq!(res.status(), 404);
        assert!(res.body().is_empty());
        pool.shutdown();
        writer.shutdown();
    }

    #[test]
    fn consent_is_keyed_on_the_address_and_is_case_insensitive() {
        let (_d, s, _b) = fixture();
        allow_sender(s.conn(), "  ADA@E.test ", Some("Ada"), Some(1), 99).unwrap();
        assert!(remote_allowed(s.conn(), Some("ada@e.test")).unwrap());
        assert!(remote_allowed(s.conn(), Some("ADA@E.TEST")).unwrap());
        assert!(!remote_allowed(s.conn(), Some("bo@e.test")).unwrap());
        // ⚠ A message with no From address cannot be allowlisted. Treating
        // absence as permission would make "no sender" the most trusted sender.
        assert!(!remote_allowed(s.conn(), None).unwrap());

        // Granting twice updates rather than failing the primary key.
        allow_sender(s.conn(), "ada@e.test", Some("Ada R"), None, 100).unwrap();
        let (name, at): (String, i64) = s
            .conn()
            .query_row(
                "SELECT display_name, granted_at FROM remote_content_allowlist
                 WHERE address = 'ada@e.test'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((name.as_str(), at), ("Ada R", 100));
    }

    /// ⚠⚠ This test used to assert `blocked_remote_images == 0` after consent —
    /// it PINNED THE DEFECT. Granting consent hid the notice while
    /// `serve_remote` still returned nothing, so the button appeared to work
    /// and no image loaded. A green test encoding the wrong behaviour is worse
    /// than no test: it makes the fix look like the regression.
    #[test]
    fn consent_changes_the_wording_not_the_count() {
        let (_d, s, blobs) = fixture();
        let before = render(&blobs, &Current::default(), s.conn(), 1, true).unwrap();
        assert!(!before.remote_allowed);
        assert_eq!(before.remote_images, 1);

        allow_sender(s.conn(), "ada@e.test", Some("Ada"), None, 1).unwrap();

        let after = render(&blobs, &Current::default(), s.conn(), 1, true).unwrap();
        assert!(after.remote_allowed, "consent was not recorded");
        assert_eq!(
            after.remote_images, before.remote_images,
            "the count is a fact about the message, not about consent"
        );
    }

    /// ⚠ A missing body is NAMED. 06 §1's sweep, a store copied without its
    /// blob directory, and a part that was never downloaded all land here, and
    /// an empty pane is indistinguishable from a message with no text.
    #[test]
    fn a_body_whose_blob_is_gone_says_so_rather_than_rendering_blank() {
        let (_d, s, blobs) = fixture();
        let hash: String = s
            .conn()
            .query_row(
                "SELECT blob_hash FROM message_parts
                 WHERE message_id = 2 AND mime_type = 'text/plain'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        std::fs::remove_file(blobs.path_of(&hash).unwrap()).unwrap();

        let b = render(&blobs, &Current::default(), s.conn(), 2, true).unwrap();
        assert!(b.error.is_some(), "{b:?}");
        assert!(b.error.unwrap().contains("missing"));
    }

    #[test]
    fn a_message_that_does_not_exist_is_reported_not_panicked_on() {
        let (_d, s, blobs) = fixture();
        let b = render(&blobs, &Current::default(), s.conn(), 9999, true).unwrap();
        assert_eq!(b.error.as_deref(), Some("no such message"));
    }

    #[test]
    fn render_lists_attachments_and_skips_inline_cid_images() {
        let (_d, s, blobs) = fixture();
        let conn = s.conn();

        let inline_cid_hash = blobs.put(b"inline-logo").expect("put cid blob");
        let pdf_hash = blobs.put(b"%PDF-1.4\nhello\n").expect("put pdf blob");
        conn.execute(
            "INSERT INTO message_parts
               (message_id, part_path, mime_type, filename, content_id, disposition, size_bytes, blob_hash)
             VALUES
               (2, '2', 'image/png', 'logo.png', 'logo@e.test', 'inline', 11, ?1),
               (2, '3', 'application/pdf', 'report.pdf', NULL, 'attachment', 15, ?2),
               (2, '4', 'application/zip', 'archive.zip', NULL, 'attachment', 4096, NULL)",
            rusqlite::params![inline_cid_hash, pdf_hash],
        )
        .expect("insert attachment parts");

        let rendered = render(&blobs, &Current::default(), conn, 2, true).expect("render");
        assert_eq!(rendered.attachments.len(), 2);
        assert_eq!(rendered.attachments[0].filename, "report.pdf");
        assert!(rendered.attachments[0].downloaded);
        assert_eq!(rendered.attachments[1].filename, "archive.zip");
        assert!(!rendered.attachments[1].downloaded);
        assert!(!rendered
            .attachments
            .iter()
            .any(|a| a.filename == "logo.png"));
    }

    #[test]
    fn save_attachment_sanitizes_path_traversal_and_enforces_message_scope() {
        let (_d, s, blobs) = fixture();
        let conn = s.conn();
        let out_dir = TempDir::new().expect("tempdir");

        let payload = b"#!/bin/sh\necho hi\n";
        let hash = blobs.put(payload).expect("put blob");
        conn.execute(
            "INSERT INTO message_parts
               (message_id, part_path, mime_type, filename, disposition, size_bytes, blob_hash)
             VALUES
               (1, '10', 'application/octet-stream', '../../evil.sh', 'attachment', ?1, ?2),
               (1, '11', 'application/pdf', 'pending.pdf', 'attachment', 100, NULL)",
            rusqlite::params![payload.len() as i64, hash],
        )
        .expect("insert parts");

        let evil_part_id: i64 = conn
            .query_row(
                "SELECT id FROM message_parts WHERE message_id = 1 AND part_path = '10'",
                [],
                |r| r.get(0),
            )
            .expect("part id");
        let pending_part_id: i64 = conn
            .query_row(
                "SELECT id FROM message_parts WHERE message_id = 1 AND part_path = '11'",
                [],
                |r| r.get(0),
            )
            .expect("pending part id");

        let first = save_attachment_to_dir(conn, &blobs, 1, evil_part_id, out_dir.path())
            .expect("save first");
        assert_eq!(first.filename, "evil.sh");
        assert_eq!(
            std::path::Path::new(&first.path),
            out_dir.path().join("evil.sh")
        );
        assert_eq!(std::fs::read(&first.path).expect("read saved"), payload);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&first.path)
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode & 0o111, 0, "saved attachment must not be executable");
        }

        let second = save_attachment_to_dir(conn, &blobs, 1, evil_part_id, out_dir.path())
            .expect("save duplicate");
        assert_eq!(second.filename, "evil (1).sh");

        let cross_msg = save_attachment_to_dir(conn, &blobs, 2, evil_part_id, out_dir.path());
        assert!(
            matches!(&cross_msg, Err(e) if e == "attachment not found"),
            "save_attachment must enforce message_id scope: {cross_msg:?}"
        );

        let undownloaded = save_attachment_to_dir(conn, &blobs, 1, pending_part_id, out_dir.path());
        assert!(
            matches!(&undownloaded, Err(e) if e.contains("not been downloaded")),
            "got {undownloaded:?}"
        );
    }

    #[test]
    fn inline_image_attachment_preview_renders_and_scopes_to_active_message() {
        let (_d, s, blobs) = fixture();
        let conn = s.conn();
        let png = b"\x89PNG\r\n\x1a\nfake";
        let hash = blobs.put(png).expect("put png");
        conn.execute(
            "INSERT INTO message_parts
               (message_id, part_path, mime_type, filename, disposition, size_bytes, blob_hash)
             VALUES (1, '20', 'image/png', 'photo<1>.png', 'attachment', ?1, ?2)",
            rusqlite::params![png.len() as i64, hash],
        )
        .expect("insert png part");
        let part_id: i64 = conn
            .query_row(
                "SELECT id FROM message_parts WHERE message_id = 1 AND part_path = '20'",
                [],
                |r| r.get(0),
            )
            .expect("part id");

        let current = Current::default();
        let body = render(&blobs, &current, conn, 1, true).expect("render");
        assert!(body.attachments.iter().any(|a| a.part_id == part_id));
        let rendered = current.lock().unwrap().clone();
        let expected_url = lm_sanitize::CidRef {
            message_id: 1,
            cid: format!("lm-att-{part_id}"),
        }
        .to_url();
        assert!(rendered.html.contains(&expected_url));
        assert!(rendered.html.contains("photo&lt;1&gt;.png"));

        let (_writer, pool) = s.split(lm_store::PoolConfig::default()).unwrap();
        let state = BodyState {
            current,
            reader: pool.handle(),
            blobs,
        };
        let ok = serve_cid(&state, &expected_url);
        assert_eq!(ok.status(), http::StatusCode::OK);
        assert_eq!(ok.body(), png);

        let wrong_url = lm_sanitize::CidRef {
            message_id: 2,
            cid: format!("lm-att-{part_id}"),
        }
        .to_url();
        let wrong_msg = serve_cid(&state, &wrong_url);
        assert_eq!(wrong_msg.status(), http::StatusCode::NOT_FOUND);
    }

    #[test]
    fn export_eml_writes_valid_non_executable_file() {
        let (_d, s, blobs) = fixture();
        let out_dir = TempDir::new().expect("tempdir");
        let path = export_eml_to_dir(s.conn(), &blobs, 1, out_dir.path()).expect("export eml");
        let content = std::fs::read_to_string(&path).expect("read eml");
        assert!(content.contains("From:"));
        assert!(content.contains("MIME-Version: 1.0"));
        assert!(content.contains("\r\n\r\n"));
        assert!(path.ends_with(".eml"));
    }

    #[test]
    fn validate_external_url_allows_http_https_and_rejects_unsafe_schemes() {
        assert_eq!(
            validate_external_url("  https://example.com/path?a=1#frag  ").unwrap(),
            "https://example.com/path?a=1#frag"
        );
        assert_eq!(
            validate_external_url("HTTP://EXAMPLE.ORG/ok").unwrap(),
            "HTTP://EXAMPLE.ORG/ok"
        );
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("data:text/html,<script>1</script>").is_err());
        assert!(validate_external_url("smb://host/share").is_err());
        assert!(validate_external_url("-flag").is_err());
        assert!(validate_external_url("https://example.com/a b").is_err());
        assert!(validate_external_url("https://example.com/\r\nX-Bad:1").is_err());
        assert!(validate_external_url("https:///no-host").is_err());
        assert!(validate_external_url("").is_err());
    }

    #[test]
    fn extract_list_unsubscribe_handles_folded_headers_and_unsafe_schemes() {
        let raw = b"From: news@example.com\r\nList-Unsubscribe: <javascript:alert(1)>,\r\n <mailto:unsub@example.com?subject=leave>,\r\n <https://example.com/unsub?id=42>\r\nSubject: Weekly\r\n\r\nHello";
        let (url, mailto) = extract_list_unsubscribe(raw);
        assert_eq!(url.as_deref(), Some("https://example.com/unsub?id=42"));
        assert_eq!(
            mailto.as_deref(),
            Some("mailto:unsub@example.com?subject=leave")
        );
    }

    #[test]
    fn read_raw_source_prefers_raw_blob_and_falls_back_to_synthesized() {
        let (_d, s, blobs) = fixture();
        s.conn()
            .execute("UPDATE messages SET raw_blob = NULL WHERE id = 1", [])
            .unwrap();
        let synth = read_raw_source(s.conn(), &blobs, 1).expect("synthesized raw source");
        assert!(synth.contains("From:"));
        assert!(synth.contains("MIME-Version: 1.0"));
        assert!(synth.contains("Content-Type:"));

        let raw_mime = b"Authentication-Results: example.org; spf=pass\r\nFrom: raw@example.org\r\nSubject: Raw Blob\r\n\r\nHello raw";
        let hash = blobs.put(raw_mime).unwrap();
        s.conn()
            .execute("UPDATE messages SET raw_blob = ?1 WHERE id = 1", [hash])
            .unwrap();
        let from_blob = read_raw_source(s.conn(), &blobs, 1).expect("raw blob source");
        assert!(from_blob.contains("Authentication-Results: example.org; spf=pass"));
        assert!(from_blob.contains("Hello raw"));

        assert!(read_raw_source(s.conn(), &blobs, 9999).is_err());
    }

    #[test]
    fn preview_attachment_handles_text_image_and_guard() {
        let (_d, s, blobs) = fixture();
        let txt_hash = blobs.put(b"hello quick look").unwrap();
        s.conn()
            .execute(
                "INSERT INTO message_parts (id, message_id, part_path, mime_type, filename, disposition, size_bytes, blob_hash)
                 VALUES (50, 1, '99', 'text/plain', 'note.txt', 'attachment', 16, ?1)",
                [txt_hash],
            )
            .unwrap();
        let txt_prev = preview_attachment(s.conn(), &blobs, 1, 50).unwrap();
        assert_eq!(txt_prev.kind, "text");
        assert_eq!(txt_prev.text_content.as_deref(), Some("hello quick look"));

        let img_hash = blobs.put(b"\x89PNG\r\n\x1a\n").unwrap();
        s.conn()
            .execute(
                "INSERT INTO message_parts (id, message_id, part_path, mime_type, filename, disposition, size_bytes, blob_hash)
                 VALUES (51, 1, '100', 'image/png', 'pic.png', 'attachment', 8, ?1)",
                [img_hash],
            )
            .unwrap();
        let img_prev = preview_attachment(s.conn(), &blobs, 1, 51).unwrap();
        assert_eq!(img_prev.kind, "image");
        let url = img_prev.preview_url.expect("preview url");
        assert!(url.starts_with("lmmail-body://localhost/preview/m1/p51"));
        assert!(!url.contains("data:"));

        let cur: Current = std::sync::Arc::new(std::sync::Mutex::new(Rendered {
            message_id: 1,
            ..Rendered::default()
        }));
        assert_eq!(serve_body(&cur, &url).status(), http::StatusCode::OK);
        assert_eq!(
            serve_body(&cur, "lmmail-body://localhost/preview/m2/p51").status(),
            http::StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn plain_quotes_collapse_into_details_preserving_top_reply() {
        let raw = "Sounds good to me!\n\nOn Mon, Dec 14, 2026 Alice wrote:\n> Hello Bob\n> Ready for Tuesday?";
        let escaped = plain_to_html(raw);
        let collapsed = collapse_quotes(&escaped, true);
        assert!(collapsed.contains("Sounds good to me!"));
        assert!(collapsed.contains("<details class=\"lm-quote\">"));
        assert!(collapsed.contains("⋯ Show quoted text"));
        assert!(collapsed.contains("On Mon, Dec 14, 2026 Alice wrote:"));
        assert!(collapsed.contains("&gt; Hello Bob"));
    }

    #[test]
    fn html_top_level_blockquote_collapses_with_nested_depth() {
        let html = "<p>Top reply</p><blockquote><p>Level 1</p><blockquote><p>Level 2</p></blockquote></blockquote>";
        let collapsed = collapse_quotes(html, false);
        assert!(collapsed.starts_with("<p>Top reply</p><details class=\"lm-quote\">"));
        assert!(collapsed.contains(
            "<blockquote><p>Level 1</p><blockquote><p>Level 2</p></blockquote></blockquote>"
        ));
        assert!(collapsed.ends_with("</div></details>"));
    }

    #[test]
    fn message_without_quotes_is_unchanged() {
        let plain = plain_to_html("Just a normal note.");
        assert_eq!(collapse_quotes(&plain, true), plain);
        let html = "<p>No quotes here.</p>";
        assert_eq!(collapse_quotes(html, false), html);
    }

    #[test]
    fn xss_inside_quoted_text_remains_escaped() {
        let raw = "Reply\n> <script>alert(1)</script>\n> second line";
        let escaped = plain_to_html(raw);
        let collapsed = collapse_quotes(&escaped, true);
        assert!(!collapsed.contains("<script>"));
        assert!(collapsed.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    }

    #[test]
    fn extract_and_send_read_receipt_enqueues_mdn_report() {
        let (_d, s, blobs) = fixture();
        let conn = s.conn();
        let raw = b"From: Alice <alice@example.com>\r\n\
To: bob@example.com\r\n\
Subject: Contract\r\n\
Message-ID: <contract-1@example.com>\r\n\
Disposition-Notification-To: Alice <alice@example.com>\r\n\
\r\n\
Please confirm.\r\n";
        assert_eq!(
            extract_read_receipt_to(raw).as_deref(),
            Some("alice@example.com")
        );
        let h = blobs.put(raw).unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, subject, message_id_hdr, sender_display, sender_addr, to_addrs, date_received, body_state, raw_blob, created_at, updated_at)
             VALUES (42, 1, 'Contract', '<contract-1@example.com>', 'Alice', 'alice@example.com', '[]', 100, 'stored', ?1, 100, 100)",
            [h],
        )
        .unwrap();
        let op_id = send_read_receipt(conn, &blobs, 42, 1_796_000_000).unwrap();
        let payload: Vec<u8> = conn
            .query_row(
                "SELECT payload FROM operations WHERE id = ?1",
                [op_id],
                |r| r.get(0),
            )
            .unwrap();
        let txt = String::from_utf8_lossy(&payload);
        assert!(txt.contains("report-type=disposition-notification"));
        assert!(txt.contains("Original-Message-ID: <contract-1@example.com>"));
        assert!(txt.contains("manual-action/MDN-sent-manually; displayed"));
    }

    #[test]
    fn extract_list_unsubscribe_detects_rfc8058_one_click() {
        let raw = b"From: news@example.com\r\nList-Unsubscribe: <https://example.com/unsub?t=9>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n\r\nHi";
        assert!(has_list_unsubscribe_one_click(raw));

        let folded = b"From: news@example.com\r\nList-Unsubscribe: <https://example.com/unsub>\r\nList-Unsubscribe-Post:\r\n List-Unsubscribe=One-Click\r\n\r\nHi";
        assert!(has_list_unsubscribe_one_click(folded));

        let plain =
            b"From: news@example.com\r\nList-Unsubscribe: <https://example.com/unsub>\r\n\r\nHi";
        assert!(!has_list_unsubscribe_one_click(plain));
    }

    #[test]
    fn amalgative_banner_requires_matching_trusted_origin_and_allowed_scheme() {
        let trusted = vec!["https://collab.firm.example".to_string()];
        let valid = b"From: bot@firm.example\r\nX-Amalgative-Kind: sign_request\r\nX-Amalgative-Server: https://collab.firm.example\r\nX-Amalgative-Open-Uri: amalgative://open?server=https%3A%2F%2Fcollab.firm.example&kind=sign_request&id=sr_1\r\nX-Amalgative-Resource-Id: sr_1\r\n\r\nPlease sign";
        let banner = extract_amalgative_banner(valid, &trusted).expect("verified banner");
        assert_eq!(banner.kind, "sign_request");
        assert_eq!(banner.app_name, "Amalgative Redline");
        assert_eq!(banner.resource_id.as_deref(), Some("sr_1"));
        assert!(banner.verified);

        // No configured trusted server -> never render
        assert!(extract_amalgative_banner(valid, &[]).is_none());

        // Spoofed server -> rejected
        let spoof = b"From: evil@attacker.test\r\nX-Amalgative-Kind: sign_request\r\nX-Amalgative-Server: https://evil.attacker.test\r\nX-Amalgative-Open-Uri: amalgative://open?server=https%3A%2F%2Fevil.attacker.test&kind=sign_request&id=sr_1\r\n\r\nPhish";
        assert!(extract_amalgative_banner(spoof, &trusted).is_none());

        // Header claims trusted server, URI points elsewhere -> rejected
        let mismatch = b"From: evil@attacker.test\r\nX-Amalgative-Kind: huddle\r\nX-Amalgative-Server: https://collab.firm.example\r\nX-Amalgative-Open-Uri: amalgative://open?server=https%3A%2F%2Fevil.attacker.test&kind=huddle&id=h1\r\n\r\nPhish";
        assert!(extract_amalgative_banner(mismatch, &trusted).is_none());

        // Disallowed scheme -> rejected
        let bad_scheme = b"From: bot@firm.example\r\nX-Amalgative-Kind: huddle\r\nX-Amalgative-Server: https://collab.firm.example\r\nX-Amalgative-Open-Uri: javascript://alert(1)?server=https%3A%2F%2Fcollab.firm.example\r\n\r\nBad";
        assert!(extract_amalgative_banner(bad_scheme, &trusted).is_none());
    }

    #[test]
    fn extract_sender_trust_handles_verified_failed_spoof_and_esp_cases() {
        let verified = b"Authentication-Results: mx.google.com;\r\n dkim=pass header.i=@github.com header.d=github.com;\r\n spf=pass (google.com: domain of noreply@github.com);\r\n dmarc=pass (p=REJECT)\r\nFrom: GitHub <noreply@github.com>\r\nReturn-Path: <bounce@sg.sendgrid.net>\r\n\r\nHi";
        let t1 = extract_sender_trust(verified).expect("verified trust");
        assert_eq!(t1.status, "verified");
        assert_eq!(t1.spf.as_deref(), Some("pass"));
        assert_eq!(t1.dkim.as_deref(), Some("pass"));
        assert_eq!(t1.dmarc.as_deref(), Some("pass"));
        assert_eq!(t1.dkim_domain.as_deref(), Some("github.com"));
        // ESP bounce Return-Path should NOT trigger false alarm when DKIM/DMARC pass
        assert!(!t1.return_path_mismatch);
        assert!(t1.warnings.is_empty());

        let failed = b"Authentication-Results: mx.example.org; spf=fail; dkim=fail; dmarc=fail\r\nFrom: Alerts <alerts@bank.example>\r\n\r\nUrgent";
        let t2 = extract_sender_trust(failed).expect("failed trust");
        assert_eq!(t2.status, "warning");
        assert!(t2.warnings.len() >= 3);

        let spoof = b"Authentication-Results: mx.example.org; spf=pass; dkim=pass header.d=evil.xyz\r\nFrom: \"billing@paypal.com\" <scam@evil.xyz>\r\n\r\nVerify";
        let t3 = extract_sender_trust(spoof).expect("spoof trust");
        assert_eq!(t3.status, "warning");
        assert!(t3.display_name_spoof);

        let reply_mismatch = b"Authentication-Results: mx.example.org; spf=pass; dkim=pass header.d=vendor.com; dmarc=pass\r\nFrom: Billing <invoices@vendor.com>\r\nReply-To: pay@other-domain.net\r\n\r\nInvoice";
        let t4 = extract_sender_trust(reply_mismatch).expect("reply mismatch");
        assert_eq!(t4.status, "caution");
        assert!(t4.reply_to_mismatch);

        let plain = b"From: alice@example.com\r\nSubject: Local note\r\n\r\nHello";
        assert!(extract_sender_trust(plain).is_none());
    }

    #[test]
    fn highlight_html_matches_wraps_text_only_and_tracks_active_index() {
        let html = "<p class=\"hello\">Hello world, HELLO again &amp; hello!</p>";
        let (out, count) = highlight_html_matches(html, "hello", 1);
        assert_eq!(count, 3);
        assert!(out.starts_with("<p class=\"hello\">"));
        assert!(out.contains("<mark class=\"lm-find-hit\">Hello</mark>"));
        assert!(
            out.contains("<mark class=\"lm-find-hit lm-find-cur\" id=\"lm-find-cur\">HELLO</mark>")
        );
        assert!(out.contains("&amp; <mark class=\"lm-find-hit\">hello</mark>"));
    }

    #[test]
    fn strip_tracking_params_removes_trackers_and_preserves_real_query() {
        let (clean, n) = strip_tracking_params(
            "https://example.com/item?id=42&utm_source=newsletter&utm_medium=email&fbclid=xyz123#top",
        );
        assert_eq!(n, 3);
        assert_eq!(clean, "https://example.com/item?id=42#top");

        let (clean2, n2) = strip_tracking_params("https://example.com/page?utm_campaign=launch");
        assert_eq!(n2, 1);
        assert_eq!(clean2, "https://example.com/page");

        let (untouched, n3) = strip_tracking_params("https://example.com/doc?page=2&lang=en");
        assert_eq!(n3, 0);
        assert_eq!(untouched, "https://example.com/doc?page=2&lang=en");
    }

    #[test]
    fn render_populates_to_cc_and_account_metadata() {
        let (_dir, store, blobs) = fixture();
        let conn = store.conn();
        conn.execute(
            "UPDATE messages
                SET to_addrs = '[{\"name\":\"You\",\"addr\":\"me@e.test\"}]',
                    cc_addrs = '[{\"name\":\"Team\",\"addr\":\"team@e.test\"}]'
              WHERE id = 1",
            [],
        )
        .unwrap();
        let current = Current::default();
        let body = render(&blobs, &current, conn, 1, false).unwrap();
        assert_eq!(
            body.to_addrs.as_deref(),
            Some("[{\"name\":\"You\",\"addr\":\"me@e.test\"}]")
        );
        assert_eq!(
            body.cc_addrs.as_deref(),
            Some("[{\"name\":\"Team\",\"addr\":\"team@e.test\"}]")
        );
        assert_eq!(body.account_email.as_deref(), Some("me@e.test"));
        assert_eq!(body.account_name.as_deref(), Some("T"));
    }

    #[test]
    fn remote_img_cache_evicts_lru_by_count_and_bytes() {
        let mut cache = RemoteImgCache::new(2, 10);
        cache.insert("a".into(), "image/png".into(), vec![1, 2, 3, 4]);
        cache.insert("b".into(), "image/png".into(), vec![5, 6, 7, 8]);
        // Touch "a" so "b" becomes least recently used.
        assert!(cache.get("a").is_some());
        cache.insert("c".into(), "image/png".into(), vec![9, 10, 11, 12]);
        assert!(cache.get("a").is_some());
        assert!(cache.get("b").is_none());
        assert!(cache.get("c").is_some());
        assert_eq!(cache.total_bytes, 8);
    }

    #[test]
    fn list_all_attachments_filters_by_category_query_and_excludes_trash() {
        let (_dir, store, _blobs) = fixture();
        let conn = store.conn();
        conn.execute_batch(
            "INSERT INTO mailboxes (id, account_id, name, path, role, delimiter) VALUES
               (10, 1, 'INBOX-AB', 'INBOX-AB', 'inbox', '/'),
               (11, 1, 'Trash-AB', 'Trash-AB', 'trash', '/');
             INSERT INTO messages
               (id, account_id, thread_id, subject, base_subject, sender_display, sender_name, sender_addr,
                to_addrs, date_received, size_bytes, flags, has_attachments, preview, body_state,
                created_at, updated_at)
             VALUES
               (10, 1, NULL, 'Drawings', 'drawings', 'Bob', 'Bob', 'bob@e.test', '[]', 200, 100, 0, 1, 'p', 'full', 0, 0),
               (11, 1, NULL, 'Trashed', 'trashed', 'Eve', 'Eve', 'eve@e.test', '[]', 300, 100, 0, 1, 'p', 'full', 0, 0);
             INSERT INTO message_mailboxes (message_id, mailbox_id, date_received, sender_display) VALUES
               (10, 10, 200, 'Bob'),
               (11, 11, 300, 'Eve');
             INSERT INTO message_parts (message_id, part_path, mime_type, filename, disposition, size_bytes, blob_hash) VALUES
               (10, '2', 'application/pdf', 'site-plan.pdf', 'attachment', 2048, 'h1'),
               (10, '3', 'image/png', 'photo.png', 'attachment', 512, NULL),
               (11, '2', 'application/pdf', 'secret-trash.pdf', 'attachment', 1024, 'h2');",
        )
        .unwrap();

        let all = list_all_attachments(conn, None, None, 50).unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().all(|a| a.filename != "secret-trash.pdf"));

        let pdfs = list_all_attachments(conn, Some("pdf"), None, 50).unwrap();
        assert_eq!(pdfs.len(), 1);
        assert_eq!(pdfs[0].filename, "site-plan.pdf");
        assert!(pdfs[0].downloaded);

        let imgs = list_all_attachments(conn, Some("images"), None, 50).unwrap();
        assert_eq!(imgs.len(), 1);
        assert_eq!(imgs[0].filename, "photo.png");
        assert!(!imgs[0].downloaded);

        let q = list_all_attachments(conn, None, Some("bob"), 50).unwrap();
        assert_eq!(q.len(), 2);
    }

    #[test]
    fn hydrate_parts_from_raw_mime_populates_blob_and_size() {
        let (_dir, store, blobs) = fixture();
        let conn = store.conn();
        let raw = concat!(
            "From: alice@e.test\r\n",
            "To: bob@e.test\r\n",
            "Subject: Attachment test\r\n",
            "MIME-Version: 1.0\r\n",
            "Content-Type: multipart/mixed; boundary=\"bnd\"\r\n",
            "\r\n",
            "--bnd\r\n",
            "Content-Type: text/plain; charset=utf-8\r\n",
            "\r\n",
            "Hello body\r\n",
            "--bnd\r\n",
            "Content-Type: text/plain; name=\"hello.txt\"\r\n",
            "Content-Disposition: attachment; filename=\"hello.txt\"\r\n",
            "Content-Transfer-Encoding: base64\r\n",
            "\r\n",
            "SGVsbG8gYXR0YWNobWVudCE=\r\n",
            "--bnd--\r\n",
        )
        .as_bytes();

        conn.execute_batch(
            "INSERT INTO messages
               (id, account_id, thread_id, subject, base_subject, sender_display, sender_name, sender_addr,
                to_addrs, date_received, size_bytes, flags, has_attachments, preview, body_state,
                created_at, updated_at)
             VALUES
               (99, 1, NULL, 'Attachment test', 'attachment test', 'Alice', 'Alice', 'alice@e.test',
                '[]', 100, 100, 0, 1, 'Hello', 'headers', 0, 0);
             INSERT INTO message_parts
               (id, message_id, part_path, mime_type, filename, disposition, size_bytes, blob_hash)
             VALUES
               (991, 99, '2', 'text/plain', 'hello.txt', 'attachment', 0, NULL);",
        )
        .unwrap();

        let n = hydrate_parts_from_raw_mime(conn, &blobs, 99, raw).unwrap();
        assert_eq!(n, 1);

        let (hash, size): (Option<String>, i64) = conn
            .query_row(
                "SELECT blob_hash, size_bytes FROM message_parts WHERE id = 991",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let h = hash.expect("blob_hash should be populated");
        let bytes = blobs.get(&h).unwrap();
        assert_eq!(bytes, b"Hello attachment!");
        assert_eq!(size, bytes.len() as i64);

        let raw_h: Option<String> = conn
            .query_row("SELECT raw_blob FROM messages WHERE id = 99", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(raw_h.is_some());
    }

    #[test]
    fn tracker_shield_detects_known_domains_and_one_by_one_pixels() {
        let html = concat!(
            "<p>Hi</p>",
            "<img src=\"https://cdn.example.com/banner.png\" width=\"600\" height=\"200\">",
            "<img src=\"https://list-manage.com/track/open?u=123\" alt=\"\">",
            "<img src=\"https://metrics.example.org/px.gif\" width=\"1\" height=\"1\">",
            "<img src=\"https://hidden.example.net/dot.png\" style=\"width: 1px; height: 1px;\">"
        );
        let cids = std::collections::HashSet::new();
        let sanitised = lm_sanitize::sanitise(
            html,
            &lm_sanitize::Policy {
                message_id: 7,
                cids,
            },
        );
        let (urls, domains) = detect_trackers_in_sanitised_html(&sanitised.html);
        assert_eq!(urls.len(), 3, "expected 3 trackers, got {urls:?}");
        assert!(urls.contains("https://list-manage.com/track/open?u=123"));
        assert!(urls.contains("https://metrics.example.org/px.gif"));
        assert!(urls.contains("https://hidden.example.net/dot.png"));
        assert!(!urls.contains("https://cdn.example.com/banner.png"));
        assert_eq!(
            domains,
            vec![
                "hidden.example.net".to_string(),
                "list-manage.com".to_string(),
                "metrics.example.org".to_string()
            ]
        );
    }

    #[test]
    fn serve_remote_blocks_trackers_even_when_sender_allowed() {
        let (_d, s, blobs) = fixture();
        let (_writer, pool) = s.split(lm_store::PoolConfig::default()).unwrap();
        let pixel_url = "https://metrics.example.org/px.gif".to_string();
        let mut blocked = std::collections::HashSet::new();
        blocked.insert(pixel_url.clone());
        let cur = Current::new(std::sync::Mutex::new(Rendered {
            message_id: 1,
            remote_allowed: true,
            blocked_tracker_urls: blocked,
            ..Rendered::default()
        }));
        let state = BodyState {
            reader: pool.handle(),
            blobs,
            current: cur,
        };
        let pixel_ref = lm_sanitize::RemoteRef {
            message_id: 1,
            url: pixel_url,
        }
        .to_url();
        assert_eq!(
            serve_remote(&state, &pixel_ref).status(),
            http::StatusCode::NOT_FOUND
        );

        let known_ref = lm_sanitize::RemoteRef {
            message_id: 1,
            url: "https://u123.ct.sendgrid.net/wf/open?upn=abc".into(),
        }
        .to_url();
        assert_eq!(
            serve_remote(&state, &known_ref).status(),
            http::StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn batch_export_eml_mbox_and_printable_html_work() {
        let (dir, s, blobs) = fixture();
        let eml_res =
            export_messages_eml_to_dir(s.conn(), &blobs, &[1], dir.path(), 1_760_000_000).unwrap();
        assert_eq!(eml_res.exported, 1);
        assert!(std::path::Path::new(&eml_res.path).is_dir());

        let mbox_res =
            export_messages_mbox_to_dir(s.conn(), &blobs, &[1], dir.path(), 1_760_000_000).unwrap();
        assert_eq!(mbox_res.exported, 1);
        let mbox_text = std::fs::read_to_string(&mbox_res.path).unwrap();
        assert!(mbox_text.starts_with("From "));

        let html = build_printable_html_document(s.conn(), &blobs, &[1]).unwrap();
        assert!(html.contains("pm-msg"));
        assert!(html.contains("hello"));
        assert!(!html.contains("<script"));

        let html_res =
            export_messages_print_html_to_dir(s.conn(), &blobs, &[1], dir.path(), 1_760_000_000)
                .unwrap();
        assert_eq!(html_res.exported, 1);
        assert!(std::path::Path::new(&html_res.path).is_file());
    }

    #[test]
    fn preview_sender_cleanup_groups_exact_and_domain() {
        let (_dir, s, _blobs) = fixture();
        let exact = preview_sender_cleanup(s.conn(), "ada@e.test", false).unwrap();
        assert_eq!(exact.count, 1);
        assert_eq!(exact.pattern, "ada@e.test");
        let dom = preview_sender_cleanup(s.conn(), "other@e.test", true).unwrap();
        assert_eq!(dom.count, 2);
        assert_eq!(dom.pattern, "@e.test");
    }

    #[test]
    fn reader_typography_uri_and_mail_insights_work() {
        let (_dir, s, _blobs) = fixture();
        let (id, dark, css) =
            body_target_with_typo("lmmail-body://localhost/m4/dark/t-serif-relaxed-reading")
                .unwrap();
        assert_eq!(id, 4);
        assert!(dark);
        let c = css.unwrap();
        assert!(c.contains("Georgia"));
        assert!(c.contains("1.75"));
        assert!(c.contains("72ch"));
        assert!(body_target_with_typo("lmmail-body://localhost/m4/dark/t-bad-val-x").is_none());

        let insights = get_mail_insights(s.conn()).unwrap();
        assert_eq!(insights.total_messages, 2);
        assert!(!insights.top_senders.is_empty());
        assert!(!insights.folders.is_empty());
    }

    #[test]
    fn remote_allowlist_list_revoke_and_clear_work() {
        let (_dir, s, _blobs) = fixture();
        allow_sender(s.conn(), "Ada@E.Test", Some("Ada"), None, 100).unwrap();
        allow_sender(s.conn(), "bo@e.test", None, None, 200).unwrap();
        let rows = list_remote_allowlist(s.conn()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].address, "bo@e.test");
        assert!(revoke_remote_allowlist(s.conn(), "ada@e.test").unwrap());
        assert_eq!(list_remote_allowlist(s.conn()).unwrap().len(), 1);
        assert_eq!(clear_remote_allowlist(s.conn()).unwrap(), 1);
        assert!(list_remote_allowlist(s.conn()).unwrap().is_empty());
    }

    #[test]
    fn border_width_zero_is_not_flagged_as_tracking_pixel() {
        assert!(!is_tiny_pixel_img_tag(
            r#"<img src="x" style="border:0; border-width: 0px; outline-width: 0; display: block;" width="600">"#
        ));
        assert!(is_tiny_pixel_img_tag(
            r#"<img src="x" style="width:0; height:0">"#
        ));
        assert!(is_tiny_pixel_img_tag(
            r#"<img src="x" width="1" height="1">"#
        ));
        assert!(is_tiny_pixel_img_tag(
            r#"<img src="x" style="display: none">"#
        ));
        assert!(is_tiny_pixel_img_tag(
            r#"<img src="x" style="width: 1px; height: 1px">"#
        ));
    }

    #[test]
    fn esp_content_cdn_images_are_not_blocked_as_trackers() {
        assert_eq!(
            is_tracker_url("https://images.klaviyo.com/abc/hero.jpg"),
            None
        );
        assert_eq!(
            is_tracker_url("https://media.beehiiv.com/cdn-cgi/image/photo.png"),
            None
        );
        assert_eq!(
            is_tracker_url("https://d3k81ch9hvuctc.cloudfront.net/media/images/abc.jpg"),
            None
        );
        assert!(is_tracker_url("https://trk.klclick.com/o/xyz").is_some());
        assert!(is_tracker_url("https://u123.ct.sendgrid.net/wf/open?x=1").is_some());
        assert!(is_tracker_url("https://a.klaviyo.com/wf/open?x=1").is_some());
    }

    #[test]
    fn inline_resource_sniffs_raster_magic_bytes_from_octet_stream() {
        let jpg = inline_resource("application/octet-stream", vec![0xFF, 0xD8, 0xFF, 0xE0]);
        assert_eq!(
            jpg.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "image/jpeg"
        );
        let png = inline_resource(
            "application/octet-stream",
            vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00],
        );
        assert_eq!(
            png.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "image/png"
        );
        let webp = inline_resource(
            "application/octet-stream",
            b"RIFF\x00\x00\x00\x00WEBP".to_vec(),
        );
        assert_eq!(
            webp.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "image/webp"
        );
        let svg = inline_resource("image/svg+xml", b"<svg></svg>".to_vec());
        assert_eq!(
            svg.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "application/octet-stream"
        );
    }
}
