# Google OAuth Verification & CASA Tier 2 Submission Kit

This checklist contains everything needed to move **Amalgative Mail**'s built-in Google Desktop OAuth client out of **Testing** mode and into **Production** (verified for external `@gmail.com` and Google Workspace / university accounts).

- **GCP App Name:** `Amalgative Mail`
- **OAuth Client ID (Desktop):** `853974914099-vc66i1hnf7rkpclgk051oopmvj9vslfr.apps.googleusercontent.com`
- **Homepage:** `https://amalgative.com/software/mail/`
- **Privacy Policy:** `https://amalgative.com/legal/privacy/`
- **Authorized Domain:** `amalgative.com`
- **Source Code:** `https://github.com/amalgative/Mail`

---

## 1. Why External / University Accounts Are Currently Blocked

While the OAuth consent screen is in **Testing** mode:
- Only explicitly listed **Test users** (up to 100 Google accounts) can sign in.
- University and corporate Google Workspace domains (for example `oregonstate.edu`) also restrict unverified third-party apps that request `mail.google.com`.

### Immediate Unblock Options While Verification Runs
1. **Personal / small-team testing:** Add the Google address under **Google Auth Platform → Audience → Test users**.
2. **University / Workspace IT allowlist:** Send the snippet from **Settings → Accounts → Copy Google Workspace IT Request** to the domain admin (**Google Admin → Security → API controls → App access control → Configure new app**) using Client ID:
   `853974914099-vc66i1hnf7rkpclgk051oopmvj9vslfr.apps.googleusercontent.com`
3. **App Password fallback:** Gmail personal accounts with 2-Step Verification can connect immediately via a 16-character App Password (IMAP/SMTP) with no OAuth review.

---

## 2. Branding & Domain Verification Checklist

Before clicking **Publish app** / **Submit for verification**:
- [ ] Verify ownership of `amalgative.com` in **Google Search Console** under the same Google account that owns the Cloud project.
- [ ] Confirm **Google Auth Platform → Branding** lists:
  - App name: `Amalgative Mail`
  - User support email: `support@amalgative.com` (or `luke.r@amalgative.com`)
  - Developer contact email: `luke.r@amalgative.com`
  - App logo: `packaging/icon.png` (120×120 PNG minimum, transparent or clean background)
  - Application home page: `https://amalgative.com/software/mail/`
  - Application privacy policy link: `https://amalgative.com/legal/privacy/`
  - Authorized domain: `amalgative.com`
- [ ] Confirm the Privacy Policy includes the **Google API Services User Data Policy (Limited Use)** disclosure (already live at `https://amalgative.com/legal/privacy/`).
  - *Recommended small polish before submitting:* ensure the *Update check* and *AI assistant* bullets on `amalgative.com/legal/privacy/` also name **Amalgative Mail** alongside Redline/Draft/Sequence so reviewers see Mail's optional local/BYO-key AI clearly covered.

---

## 3. Copy-Paste Scope Justifications

Paste the matching explanation into **Google Auth Platform → Data Access / Verification Center**. Source of truth: `crates/lm-oauth/src/providers.rs`.

### `https://mail.google.com/` *(Restricted)*
> Amalgative Mail is an open-source, local-first desktop email client (Apache-2.0) for Linux, macOS, and Windows. Users connect directly to Gmail's IMAP (`imap.gmail.com:993`) and SMTP (`smtp.gmail.com:465`) endpoints using XOAUTH2. Google's IMAP/SMTP XOAUTH2 protocol mandates the `https://mail.google.com/` scope — narrower Gmail REST scopes (`gmail.readonly`, `gmail.send`) are rejected by Gmail IMAP/SMTP servers. All messages, attachments, and OAuth tokens stay strictly on the user's device (OS keyring / encrypted local vault) and are never sent to Amalgative servers, used for advertising, or used to train AI/ML models.

### `https://www.googleapis.com/auth/gmail.settings.basic` *(Sensitive)*
> Used solely inside **Settings → Auto-Replies** and **Compose** when the user configures their Gmail Vacation Responder (server-side out-of-office message) or reads send-as sender aliases. Requests go directly from the user's computer to Google's Gmail Settings API.

### `https://www.googleapis.com/auth/calendar` *(Sensitive)*
> Used for optional two-way Google Calendar synchronization in Amalgative Mail's built-in Calendar view (Day, Week, Month, Year, Agenda), allowing users to view, create, edit, delete, and RSVP to calendar events directly against Google Calendar from their desktop.

### `https://www.googleapis.com/auth/contacts` *(Sensitive)*
> Used for optional two-way Google Contacts and contact-group synchronization in Amalgative Mail's built-in Contacts view and recipient autocomplete inside Compose.

### `https://www.googleapis.com/auth/tasks` *(Sensitive)*
> Used for optional two-way Google Tasks synchronization inside Amalgative Mail's built-in Tasks (`VTODO`) view so users can view, create, update, and complete tasks alongside their email and calendar.

---

## 4. Required Unlisted YouTube Demo Video (6-Scene Script)

Google Trust & Safety requires an **unlisted** (or public) English YouTube video demonstrating the OAuth consent flow and every requested scope in action. Keep the **browser address bar** clearly visible during scenes 2–3 so reviewers can verify `client_id=853974914099-vc66i1hnf7rkpclgk051oopmvj9vslfr.apps.googleusercontent.com`.

1. **Scene 1 — App launch & Add Account (0:00–0:20):** Open Amalgative Mail, click **Add Account**, choose **Gmail / Google Workspace**, and show the Sign in with Google button (mention it is open-source desktop software with local-only storage).
2. **Scene 2 — OAuth URL & Consent Screen (0:20–0:55):** Click Sign in. In the browser, keep the full address bar visible showing `accounts.google.com` and `client_id=853974914099-vc66i1hnf7rkpclgk051oopmvj9vslfr.apps.googleusercontent.com`. Show the consent screen listing the scopes clearly, explain each scope briefly, and approve.
3. **Scene 3 — Gmail IMAP/SMTP (`mail.google.com`) (0:55–1:30):** Return to Amalgative Mail, show inbox messages syncing via XOAUTH2, open a message, and send a short test reply.
4. **Scene 4 — Auto-Replies & Aliases (`gmail.settings.basic`) (1:30–1:55):** Open **Settings → Auto-Replies**, show the Gmail Vacation Responder section loading directly from Google.
5. **Scene 5 — Calendar & Contacts (`calendar`, `contacts`) (1:55–2:30):** Switch to **Calendar** and create/view a synced Google Calendar event; switch to **Contacts** and show synced Google Contacts and groups.
6. **Scene 6 — Tasks (`tasks`) & Privacy (2:30–3:00):** Switch to **Tasks**, create/check off a task, and show **Settings → Security & Encryption** noting tokens live in the local OS keyring with zero Amalgative cloud storage.

---

## 5. Free ($0) CASA Tier 2 Self-Scan (Local-Only Desktop App)

Because `https://mail.google.com/` is a **Restricted** scope, Google requires an annual **CASA Tier 2** security assessment.

Amalgative Mail is **eligible for the free ($0) local-desktop self-scan path** because:
- It has **zero Amalgative servers** storing or processing Google user data or OAuth tokens.
- All traffic is directly between the user's desktop OS and Google APIs (`imap.gmail.com`, `smtp.gmail.com`, `*.googleapis.com`).
- The source code is fully public under Apache-2.0 (`https://github.com/amalgative/Mail`).

### Steps
1. After Google accepts your Brand + Scope justification + demo video, they email you a **CASA Tier 2 assessment invitation** linking to the **App Defense Alliance (ADA)** portal (usually via **TAC Security** or **Fluid Attacks**).
2. Select **Tier 2 — Self-Assessment / Open-Source Local Application** (confirm the scope covers the desktop app with **no web backend**).
3. Run the prescribed automated static/DAST scan locally (e.g., Fluid Attacks / ZAP / Semgrep rules specified by the ADA lab for the repo) and attach the clean scan report + architecture note citing:
   - `docs/10-security-privacy.md` (isolated `lmmail-body:` renderer, `ammonia` HTML sanitization, OS keyring/vault, `lm-policy` egress control)
   - `crates/lm-oauth/` (RFC 8252 loopback `127.0.0.1` PKCE flow, zero server relay)
   - CI gates in `.github/workflows/ci.yml` (`cargo-deny`, `cargo-audit`, `clippy -D warnings`, `command-registry.sh`)
4. Submit the questionnaire and attestation; once Google marks **Letter of Validation (LoV)** complete, the "Google hasn't verified this app" screen is removed permanently for external Gmail and Google Workspace users.
