# ADR-0011: Amalgative Server Huddle & Chat API Contract (Draft)

- **Status:** Draft spec for Amalgative Server integration
- **Client surface:** `apps/ui-next/src/components/CallChatDrawer.tsx` & `crates/lm-app/src/amalgative.rs`

## Goals
1. Keep Amalgative Mail's strict CSP (`default-src 'self'; script-src 'self'`) intact — **no arbitrary third-party iframes or remote scripts**.
2. Reuse the user's already-configured Amalgative Server base URL & bearer token (`amalgative_get_config`).
3. Support optional live room timelines and one-click Huddle launch links without making chat mandatory for standalone IMAP/CalDAV/CardDAV users.

## Proposed Server Endpoints (under `<base>/cloud/`)

### 1. List Rooms / Channels
`GET /cloud/chat/rooms`
```json
{
  "rooms": [
    {
      "id": "room_abc123",
      "name": "Studio General",
      "kind": "channel",
      "unread": 2,
      "huddleUrl": "https://huddle.example.com/studio-general",
      "projectId": "proj_1"
    }
  ]
}
```
- `kind`: `"channel" | "dm" | "project"`
- `huddleUrl`: validated `https://` URL (or `null`) — opened externally via OS handler when the user clicks **Join**.

### 2. Fetch Room Messages (paginated)
`GET /cloud/chat/rooms/{roomId}/messages?before=<msgId>&limit=50`
```json
{
  "messages": [
    {
      "id": "m_901",
      "roomId": "room_abc123",
      "senderName": "Maya Chen",
      "senderEmail": "maya@studio.example",
      "body": "Rev 2 permit set is uploaded.",
      "createdAt": 1798500000,
      "threadEmailRef": null
    }
  ],
  "hasMore": false
}
```
- Client renders `body` as plain text or sanitized Markdown (zero raw HTML).

### 3. Post Message
`POST /cloud/chat/rooms/{roomId}/messages`
```json
{
  "body": "Looks great — reviewing A-101 now.",
  "threadEmailRef": "amalgative-mail://open?messageId=101"
}
```
- Returns the created message object (`201 Created`).

### 4. Create / Start Instant Huddle
`POST /cloud/chat/huddles`
```json
{
  "title": "Canal Branch Library Standup",
  "participants": ["maya@studio.example"],
  "roomId": "room_abc123"
}
```
- Response: `{ "huddleId": "hud_1", "joinUrl": "https://huddle.example.com/...", "expiresAt": 1798507200 }`.

### 5. Live Events (reuses existing SSE channel)
Extend `/cloud/notifications/stream` with two event types:
- `chat.message`: `{ "roomId": "...", "message": { ... } }`
- `chat.huddle_started`: `{ "roomId": "...", "huddleId": "...", "title": "...", "joinUrl": "..." }`

## Security & CSP Rules
- **No direct browser fetches from the webview:** all HTTP/SSE calls flow through `crates/lm-app/src/amalgative.rs` with the configured token stored in the OS keyring / encrypted local vault.
- **Origin pinning:** Huddle `joinUrl` values must pass `body::validate_external_url` (`http://` or `https://` only; no custom schemes, control chars, or whitespace).
- **Optional Matrix bridge:** if a server bridges Matrix, the server terminates Matrix client-server API calls and exposes the simplified REST/SSE schema above so Amalgative Mail never needs a Matrix SDK dependency.
