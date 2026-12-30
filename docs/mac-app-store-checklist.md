# Mac App Store Submission Checklist

Amalgative Mail is pre-configured for Mac App Store (MAS) packaging once Apple Developer ID / Mac App Distribution certificates and provisioning profiles are ready.

## Files Prepared
- `crates/lm-app/Cargo.toml`: `mas` Cargo feature (disables self-update checks, download prompts, and launcher UI per App Review Guideline 2.5.2).
- `crates/lm-app/Info.plist`: Declares `ITSAppUsesNonExemptEncryption = false`, `NSLocalNetworkUsageDescription`, `mailto:` / `amalgative-mail:` URL schemes, and `.eml` / `.ics` document types.
- `crates/lm-app/entitlements.plist`: App Sandbox entitlements (`app-sandbox`, `network.client`, `network.server` for `127.0.0.1` OAuth loopback, `files.user-selected.read-write`, `files.downloads.read-write`).
- `crates/lm-app/tauri.mas.conf.json`: Override config referencing `entitlements.plist` and macOS 12.0 minimum (kept separate from `tauri.macos.conf.json` so unsigned GitHub Actions `.dmg` builds remain unaffected).

## Build Command (when certificates are installed)
```bash
cd crates/lm-app
npx --yes @tauri-apps/cli@2 build \
  --config tauri.mas.conf.json \
  --target aarch64-apple-darwin \
  --bundles app \
  -- --features mas
```
*(Follow with `productbuild` signing with your **3rd Party Mac Developer Installer** certificate and upload via Transporter / `xcrun altool`.)*

## App Store Connect Metadata
- **Category:** Productivity (Secondary: Utilities)
- **Suggested Price Tier:** Paid (one-time)
- **Age Rating:** 4+ (no objectionable content; user-generated email client)
- **Export Compliance:** `ITSAppUsesNonExemptEncryption = false` (standard TLS/HTTPS OS networking only)
- **Privacy Nutrition Labels:** **Data Not Collected** — local-first client; mail, calendar, contacts, tasks, and tokens stay on-device and talk directly to the user's chosen providers (or optional BYOK/self-hosted AI).

## App Review Notes Draft
- Amalgative Mail is a local-first IMAP/SMTP/JMAP, CalDAV/CardDAV, and Tasks client.
- No Amalgative account is required; reviewers can add any standard IMAP/SMTP account, Google/Microsoft OAuth account, or skip onboarding to inspect the workspace.
- Optional AI features default to off and require the user to configure their own local Ollama endpoint or provider API key.
- Loopback `network.server` entitlement is used exclusively on `127.0.0.1` during OAuth 2.0 PKCE browser sign-in.
