import { openExternalUrl } from "./store";

export type VideoCallProvider =
  | "jitsi"
  | "google_meet"
  | "teams"
  | "zoom"
  | "facetime"
  | "custom";

export interface VideoCallProviderMeta {
  readonly id: VideoCallProvider;
  readonly label: string;
  readonly hint: string;
}

export const VIDEO_CALL_PROVIDERS: readonly VideoCallProviderMeta[] = [
  { id: "jitsi", label: "Jitsi Meet", hint: "Instant WebRTC room, no account needed" },
  { id: "google_meet", label: "Google Meet", hint: "Opens meet.google.com/new" },
  { id: "teams", label: "Microsoft Teams", hint: "Calls or chats directly via Teams" },
  { id: "zoom", label: "Zoom", hint: "Starts a new Zoom meeting" },
  { id: "facetime", label: "FaceTime", hint: "Opens Apple FaceTime on macOS / web" },
  { id: "custom", label: "Custom / Amalgative Huddle", hint: "Uses your custom Jitsi or Huddle base URL" },
] as const;

const KV_PROVIDER = "lm-mail:video-provider";
const KV_CUSTOM_BASE = "lm-mail:video-custom-base";
const KV_CONTACT_CALL_PREFS = "lm-mail:contact-call-prefs";

function isValidProvider(v: string | null): v is VideoCallProvider {
  return (
    v === "jitsi" ||
    v === "google_meet" ||
    v === "teams" ||
    v === "zoom" ||
    v === "facetime" ||
    v === "custom"
  );
}

export function getVideoProviderPref(): VideoCallProvider {
  try {
    const raw = localStorage.getItem(KV_PROVIDER);
    return isValidProvider(raw) ? raw : "jitsi";
  } catch {
    return "jitsi";
  }
}

export function setVideoProviderPref(provider: VideoCallProvider): void {
  try {
    localStorage.setItem(KV_PROVIDER, provider);
    window.dispatchEvent(new CustomEvent("lm-video-prefs-changed"));
  } catch {
    // ignore storage errors
  }
}

export function getVideoCustomBasePref(): string {
  try {
    return (localStorage.getItem(KV_CUSTOM_BASE) ?? "").trim();
  } catch {
    return "";
  }
}

export function setVideoCustomBasePref(url: string): void {
  try {
    const trimmed = url.trim().replace(/\/+$/, "");
    if (trimmed) {
      localStorage.setItem(KV_CUSTOM_BASE, trimmed);
    } else {
      localStorage.removeItem(KV_CUSTOM_BASE);
    }
    window.dispatchEvent(new CustomEvent("lm-video-prefs-changed"));
  } catch {
    // ignore storage errors
  }
}

export function videoProviderLabel(id: VideoCallProvider): string {
  return VIDEO_CALL_PROVIDERS.find((p) => p.id === id)?.label ?? "Jitsi Meet";
}

function randomSuffix(len = 6): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  try {
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  } catch {
    let out = "";
    for (let i = 0; i < len; i++) {
      out += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return out;
  }
}

export function generateRoomSlug(title?: string): string {
  const cleaned = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/g, "");
  const suffix = randomSuffix(6);
  return cleaned ? `amalgative-${cleaned}-${suffix}` : `amalgative-${suffix}`;
}

export function buildVideoCallUrl(
  provider: VideoCallProvider,
  opts?: { title?: string; email?: string; customBaseUrl?: string },
): string {
  const email = (opts?.email ?? "").trim();
  switch (provider) {
    case "jitsi":
      return `https://meet.jit.si/${generateRoomSlug(opts?.title)}`;
    case "google_meet":
      return "https://meet.google.com/new";
    case "teams":
      return email
        ? `https://teams.microsoft.com/l/call/0/0?users=${encodeURIComponent(email)}`
        : "https://teams.microsoft.com/l/meeting/new";
    case "zoom":
      return "https://zoom.us/start/videomeeting";
    case "facetime":
      return "https://facetime.apple.com/";
    case "custom": {
      const raw = (opts?.customBaseUrl ?? getVideoCustomBasePref()).trim().replace(/\/+$/, "");
      const safeBase = /^https?:\/\//i.test(raw) ? raw : "https://meet.jit.si";
      return `${safeBase}/${generateRoomSlug(opts?.title)}`;
    }
  }
}

export function buildChatUrl(kind: "teams" | "google_chat", email?: string): string {
  const addr = (email ?? "").trim();
  if (kind === "teams") {
    return addr
      ? `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(addr)}`
      : "https://teams.microsoft.com/";
  }
  return "https://chat.google.com/";
}

export function extractMeetingUrl(
  location?: string | null,
  description?: string | null,
  customBaseUrl?: string,
): { url: string; label: string } | null {
  const hay = `${location ?? ""}\n${description ?? ""}`;
  const matches = hay.match(/https?:\/\/[^\s<>"')]+/gi);
  if (!matches) return null;
  let customHost = "";
  const rawCustom = (customBaseUrl ?? getVideoCustomBasePref()).trim();
  if (rawCustom) {
    try {
      customHost = new URL(rawCustom).hostname.toLowerCase();
    } catch {
      customHost = "";
    }
  }
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;!?]+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    if (customHost && host === customHost) {
      return { url: cleaned, label: "Huddle" };
    }
    if (parsed.protocol !== "https:") continue;
    if (host === "zoom.us" || host.endsWith(".zoom.us")) {
      return { url: cleaned, label: "Zoom" };
    }
    if (host === "meet.google.com") {
      return { url: cleaned, label: "Google Meet" };
    }
    if (host === "teams.microsoft.com" || host === "teams.live.com") {
      return { url: cleaned, label: "Teams" };
    }
    if (host === "webex.com" || host.endsWith(".webex.com")) {
      return { url: cleaned, label: "Webex" };
    }
    if (host === "meet.jit.si") {
      return { url: cleaned, label: "Jitsi" };
    }
    if (host === "facetime.apple.com") {
      return { url: cleaned, label: "FaceTime" };
    }
    if (host === "app.slack.com" && parsed.pathname.toLowerCase().includes("/huddle")) {
      return { url: cleaned, label: "Slack Huddle" };
    }
    if (
      host === "discord.gg" ||
      (host.endsWith("discord.com") && parsed.pathname.toLowerCase().startsWith("/channels/"))
    ) {
      return { url: cleaned, label: "Discord" };
    }
    if (host === "whereby.com" || host.endsWith(".whereby.com")) {
      return { url: cleaned, label: "Whereby" };
    }
    if (
      host === "gotomeet.me" ||
      host === "global.gotomeeting.com" ||
      (host === "goto.com" && parsed.pathname.toLowerCase().startsWith("/meeting"))
    ) {
      return { url: cleaned, label: "GoTo Meeting" };
    }
    if (host === "matrix.to" || host === "app.element.io") {
      return { url: cleaned, label: "Matrix" };
    }
  }
  return null;
}

export function getContactCallPref(email?: string | null): VideoCallProvider | null {
  const key = (email ?? "").trim().toLowerCase();
  if (!key) return null;
  try {
    const raw = localStorage.getItem(KV_CONTACT_CALL_PREFS);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    const val = map[key] ?? null;
    return isValidProvider(val) ? val : null;
  } catch {
    return null;
  }
}

export function setContactCallPref(email: string, provider: VideoCallProvider | null): void {
  const key = email.trim().toLowerCase();
  if (!key) return;
  try {
    const raw = localStorage.getItem(KV_CONTACT_CALL_PREFS);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    if (provider) {
      map[key] = provider;
    } else {
      delete map[key];
    }
    localStorage.setItem(KV_CONTACT_CALL_PREFS, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent("lm-video-prefs-changed"));
  } catch {
    // ignore storage errors
  }
}

export interface SavedCallRoom {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly kind: "call" | "chat";
}

const KV_SAVED_ROOMS = "lm-mail:saved-rooms";

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function listSavedCallRooms(): SavedCallRoom[] {
  try {
    const raw = localStorage.getItem(KV_SAVED_ROOMS);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r): r is SavedCallRoom => {
      if (!r || typeof r !== "object") return false;
      const o = r as Record<string, unknown>;
      return (
        typeof o.id === "string" &&
        typeof o.name === "string" &&
        typeof o.url === "string" &&
        isSafeHttpUrl(o.url) &&
        (o.kind === "call" || o.kind === "chat")
      );
    });
  } catch {
    return [];
  }
}

export function saveCallRoom(input: {
  name: string;
  url: string;
  kind: "call" | "chat";
}): SavedCallRoom | null {
  const name = input.name.trim();
  const url = input.url.trim();
  if (!name || !isSafeHttpUrl(url)) return null;
  const room: SavedCallRoom = {
    id: `room-${Date.now()}-${randomSuffix(4)}`,
    name,
    url,
    kind: input.kind,
  };
  const next = [room, ...listSavedCallRooms()];
  try {
    localStorage.setItem(KV_SAVED_ROOMS, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent("lm-saved-rooms-changed"));
  } catch {
    // ignore storage errors
  }
  return room;
}

export function deleteSavedCallRoom(id: string): SavedCallRoom[] {
  const next = listSavedCallRooms().filter((r) => r.id !== id);
  try {
    localStorage.setItem(KV_SAVED_ROOMS, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent("lm-saved-rooms-changed"));
  } catch {
    // ignore storage errors
  }
  return next;
}

export async function launchExternalCall(url: string): Promise<void> {
  try {
    if (typeof window !== "undefined" && "__TAURI__" in window) {
      await openExternalUrl(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
