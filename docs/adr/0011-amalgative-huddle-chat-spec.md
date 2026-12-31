# ADR-0011: 100% Pass-Through Chat & Video Architecture

- **Status:** Implemented (supersedes first-party Amalgative chat server draft)
- **Client surface:** `apps/ui-next/src/components/CallChatDrawer.tsx` & `crates/lm-app/src/chat_passthrough.rs`

## Decision
Amalgative Mail does **not** host, store, relay, or moderate first-party chat rooms or user-generated content. All chat and video integrations operate strictly as a local pass-through client to services owned or chosen by the user — identical in trust boundary to IMAP, SMTP, CalDAV, and CardDAV.

## Supported Pass-Through Transports
1. **BYO Matrix Homeserver (`/_matrix/client/v3`):**
   - Users enter their own homeserver URL (`https://matrix.example.org` or self-hosted Synapse/Conduit/Dendrite; no public server directory is shipped).
   - Access tokens are stored exclusively in the OS keyring (`lm-secrets`, handle `chat:matrix:token`).
   - Supports joined rooms, message timeline, room members, sending `m.room.message`, and clickable `amalgative-mail://open?...` email references.
2. **Microsoft 365 Teams (Graph `/v1.0/me/chats`):**
   - Reuses the user's existing Microsoft OAuth token via `ms_graph::load_graph_access_token`.
   - When the token lacks `Chat.Read`/`Chat.ReadWrite` consent, degrades cleanly to a 1-click **Open in Microsoft Teams** deep-link handoff.
3. **Outbound Incoming Webhooks (Discord / Slack / Microsoft Teams / Google Chat):**
   - Users paste their own channel Incoming Webhook URL (stored in OS keyring under `chat:webhook:<id>`).
   - Posts plain text & optional `amalgative-mail://open?...` references directly to the user's external channel (`content` for Discord, `text` for Slack/Teams/Google Chat).
4. **External Video & Chat Deep Links (`apps/ui-next/src/lib/videoCall.ts`):**
   - Auto-detects 11 providers (Zoom, Google Meet, Microsoft Teams, Jitsi, Webex, FaceTime, Slack Huddle, Discord, Matrix/Element, Whereby, GoTo Meeting, plus custom Huddle domains) from Calendar invites and Inbox messages and opens them in the user's installed desktop app or browser.

## Security, Privacy & App Store Compliance
- **Zero Amalgative-hosted UGC:** No chat data ever traverses Amalgative LLC servers; privacy nutrition labels remain **Data Not Collected**.
- **Strict CSP & `lm-policy` egress:** Zero third-party iframes or remote scripts; all HTTP requests flow through `lm_policy::HttpClient` off `lm-store-writer` and are refused in `local-only` egress mode.
- **Local sender muting:** The client provides per-sender **Mute / Unmute** controls persisted locally (`localStorage`) for any live Matrix or Teams chat feed.
