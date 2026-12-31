import { setActiveLocale, type AppLocale } from "../i18n";
import type { HeaderAddressMode } from "./format";
import {
  getCategoryOverrides,
  setSenderCategoryOverride,
  type ConcreteInboxCategory,
} from "./categories";
import { getFlagLabelsPref, setFlagLabelsPref } from "./flags";

const UNDO_KEY = "lm-mail:undo-send-secs";
const ACCENT_KEY = "lm-mail:accent";
const DENSITY_KEY = "lm-mail:density";
const LOCALE_KEY = "lm-mail:locale";
const BACKDROP_KEY = "lm-mail:backdrop";
const NOTIF_KEY = "lm-mail:notifications";
const MARK_READ_DELAY_KEY = "lm-mail:mark-read-delay-ms";
const MINIMIZE_ON_CLOSE_KEY = "lm-mail:minimize-on-close";
const READER_ZOOM_KEY = "lm-mail:reader-zoom";
const AI_ENABLED_KEY = "lm-mail:ai-enabled";

export const DEFAULT_ACCENT = "#28CD41";

export const MARK_READ_DELAY_OPTIONS = [
  { label: "Immediately", ms: 0 },
  { label: "After 2 seconds", ms: 2000 },
  { label: "Manually", ms: -1 },
] as const;

export const DEFAULT_UNDO_HOLD_SECS = 10;
export const MAX_UNDO_HOLD_SECS = 3600;
export const UNDO_HOLD_OPTIONS = [0, 5, 10, 30, 60, 120, 300, 600] as const;

export function formatHoldDuration(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  if (s === 0) return "Off";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

export type ListDensity = "comfortable" | "compact";
export type BackdropTint = "sunset" | "neutral" | "ocean" | "forest" | "amber";

export const BACKDROP_OPTIONS: readonly { readonly id: BackdropTint; readonly label: string }[] = [
  { id: "neutral", label: "Neutral" },
  { id: "sunset", label: "Cal Sunset" },
  { id: "ocean", label: "Pacific Mist" },
  { id: "forest", label: "Redwood" },
  { id: "amber", label: "Golden Hour" },
] as const;

export const ACCENT_SWATCHES = [
  { name: "Green", value: "#28CD41" },
  { name: "Blue", value: "#3478F6" },
  { name: "Purple", value: "#AF52DE" },
  { name: "Pink", value: "#FF2D55" },
  { name: "Orange", value: "#FF9500" },
] as const;

export function getUndoHoldSecs(): number {
  try {
    const raw = localStorage.getItem(UNDO_KEY);
    if (raw === null) return DEFAULT_UNDO_HOLD_SECS;
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0 && n <= MAX_UNDO_HOLD_SECS) return n;
  } catch {
    // localStorage unavailable
  }
  return DEFAULT_UNDO_HOLD_SECS;
}

export function setUndoHoldSecs(secs: number): void {
  const clamped = Math.max(0, Math.min(MAX_UNDO_HOLD_SECS, Math.round(secs)));
  try {
    localStorage.setItem(UNDO_KEY, String(clamped));
  } catch {
    // localStorage unavailable
  }
}

export function getAccentPref(): string {
  try {
    return localStorage.getItem(ACCENT_KEY) || DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
}

export function setAccentPref(color: string): void {
  try {
    localStorage.setItem(ACCENT_KEY, color);
  } catch {
    // ignore
  }
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--fill-selected", color);
  }
}

export function getDensityPref(): ListDensity {
  try {
    return localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

export function setDensityPref(density: ListDensity): void {
  try {
    localStorage.setItem(DENSITY_KEY, density);
  } catch {
    // ignore
  }
  if (typeof document !== "undefined") {
    document.documentElement.dataset.density = density;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("lm-density-changed", { detail: density }));
  }
}

export function getLocalePref(): AppLocale {
  try {
    const v = localStorage.getItem(LOCALE_KEY);
    if (v === "system" || v === "en" || v === "es" || v === "fr" || v === "ar") {
      return v;
    }
  } catch {
    // ignore
  }
  return "en";
}

export function setLocalePref(loc: AppLocale): void {
  try {
    localStorage.setItem(LOCALE_KEY, loc);
  } catch {
    // ignore
  }
  setActiveLocale(loc);
}

export function getBackdropPref(): BackdropTint {
  try {
    const v = localStorage.getItem(BACKDROP_KEY);
    if (v === "sunset" || v === "neutral" || v === "ocean" || v === "forest" || v === "amber") {
      return v;
    }
  } catch {
    // ignore
  }
  return "neutral";
}

export function setBackdropPref(tint: BackdropTint): void {
  try {
    localStorage.setItem(BACKDROP_KEY, tint);
  } catch {
    // ignore
  }
  if (typeof document !== "undefined") {
    document.documentElement.dataset.backdrop = tint;
  }
}

export function getNotificationsPref(): boolean {
  try {
    return localStorage.getItem(NOTIF_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setNotificationsPref(on: boolean): void {
  try {
    localStorage.setItem(NOTIF_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getMarkReadDelayMs(): number {
  try {
    const raw = localStorage.getItem(MARK_READ_DELAY_KEY);
    if (raw === null) return 2000;
    const n = Number(raw);
    if (n === 0 || n === 2000 || n === -1) return n;
  } catch {
    // ignore
  }
  return 2000;
}

export function setMarkReadDelayMs(ms: number): void {
  try {
    localStorage.setItem(MARK_READ_DELAY_KEY, String(ms));
  } catch {
    // ignore
  }
}

export function getMinimizeOnClosePref(): boolean {
  try {
    return localStorage.getItem(MINIMIZE_ON_CLOSE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setMinimizeOnClosePref(on: boolean): void {
  try {
    localStorage.setItem(MINIMIZE_ON_CLOSE_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getReaderZoomPref(): number {
  try {
    const raw = Number(localStorage.getItem(READER_ZOOM_KEY));
    if (Number.isFinite(raw) && raw >= 85 && raw <= 150) return raw;
  } catch {
    // ignore
  }
  return 100;
}

export function setReaderZoomPref(pct: number): void {
  const clamped = Math.max(85, Math.min(150, Math.round(pct)));
  try {
    localStorage.setItem(READER_ZOOM_KEY, String(clamped));
  } catch {
    // ignore
  }
}

export function hasAiEnabledPref(): boolean {
  try {
    return localStorage.getItem(AI_ENABLED_KEY) !== null;
  } catch {
    return false;
  }
}

export function getAiEnabledPref(): boolean {
  try {
    return localStorage.getItem(AI_ENABLED_KEY) === "true";
  } catch {
    return false;
  }
}

export function setAiEnabledPref(on: boolean): void {
  try {
    localStorage.setItem(AI_ENABLED_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

export interface NamedSignature {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly isDefault: boolean;
}

const SIGNATURES_KEY = "lm-mail:signatures:v1";

function readAllSignatures(): Record<string, NamedSignature[]> {
  try {
    const raw = localStorage.getItem(SIGNATURES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, NamedSignature[]>) : {};
  } catch {
    return {};
  }
}

export function getNamedSignatures(accountId: string): readonly NamedSignature[] {
  const all = readAllSignatures();
  const list = all[accountId];
  return Array.isArray(list) ? list : [];
}

export function saveNamedSignatures(accountId: string, list: readonly NamedSignature[]): void {
  const all = readAllSignatures();
  all[accountId] = [...list];
  try {
    localStorage.setItem(SIGNATURES_KEY, JSON.stringify(all));
  } catch {
    // ignore
  }
}

export const DEFAULT_SIDEBAR_W = 220;
export const DEFAULT_LIST_W = 320;
const SIDEBAR_W_KEY = "lm-mail:sidebar-width";
const LIST_W_KEY = "lm-mail:list-width";

export function getPaneWidthsPref(): { sidebarW: number; listW: number } {
  let sidebarW = DEFAULT_SIDEBAR_W;
  let listW = DEFAULT_LIST_W;
  try {
    const sw = Number(localStorage.getItem(SIDEBAR_W_KEY));
    if (Number.isFinite(sw) && sw >= 160 && sw <= 480) sidebarW = Math.round(sw);
    const lw = Number(localStorage.getItem(LIST_W_KEY));
    if (Number.isFinite(lw) && lw >= 220 && lw <= 540) listW = Math.round(lw);
  } catch {
    // ignore
  }
  return { sidebarW, listW };
}

export function setSidebarWidthPref(px: number): number {
  const clamped = Math.max(160, Math.min(480, Math.round(px)));
  try {
    localStorage.setItem(SIDEBAR_W_KEY, String(clamped));
  } catch {
    // ignore
  }
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
  }
  return clamped;
}

export function setListWidthPref(px: number): number {
  const clamped = Math.max(220, Math.min(640, Math.round(px)));
  try {
    localStorage.setItem(LIST_W_KEY, String(clamped));
  } catch {
    // ignore
  }
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--list-width", `${clamped}px`);
  }
  return clamped;
}

export interface EmailTemplate {
  readonly id: string;
  readonly name: string;
  readonly subject: string;
  readonly body: string;
  readonly category?: string;
}

const TEMPLATES_KEY = "lm-mail:templates:v1";

export function getEmailTemplatesPref(): EmailTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (t): t is EmailTemplate =>
          t && typeof t.id === "string" && typeof t.name === "string" && typeof t.body === "string",
      )
      .map((t) => ({
        id: t.id,
        name: t.name,
        subject: typeof t.subject === "string" ? t.subject : "",
        body: t.body,
        ...(typeof t.category === "string" && t.category.trim()
          ? { category: t.category.trim() }
          : {}),
      }));
  } catch {
    return [];
  }
}

export function saveEmailTemplatesPref(list: readonly EmailTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export const ACCOUNT_PALETTE = [
  "#28CD41",
  "#3478F6",
  "#AF52DE",
  "#FF9500",
  "#FF2D55",
  "#30B0C7",
] as const;

const ACCOUNT_COLOURS_KEY = "lm-mail:account-colours:v1";

export function getAccountColoursMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(ACCOUNT_COLOURS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function setAccountColour(accountId: number, colour: string | null): void {
  const map = { ...getAccountColoursMap() };
  const clean = typeof colour === "string" ? colour.trim() : "";
  if (clean) map[String(accountId)] = clean;
  else delete map[String(accountId)];
  try {
    localStorage.setItem(ACCOUNT_COLOURS_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent("lm-account-colours-changed"));
  } catch {
    // ignore
  }
}

export function getAccountColour(accountId: number): string {
  const custom = getAccountColoursMap()[String(accountId)];
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  const idx = Math.abs(Math.trunc(accountId)) % ACCOUNT_PALETTE.length;
  return ACCOUNT_PALETTE[idx] ?? "#28CD41";
}

export interface CryptoPrefs {
  readonly protocol: "pgp" | "smime";
  readonly defaultKeyId: string;
  readonly signByDefault: boolean;
}

const CRYPTO_PREFS_KEY = "lm-mail:crypto-prefs:v1";

export function getCryptoPrefs(): CryptoPrefs {
  try {
    const raw = localStorage.getItem(CRYPTO_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<CryptoPrefs>;
      return {
        protocol: p.protocol === "smime" ? "smime" : "pgp",
        defaultKeyId: typeof p.defaultKeyId === "string" ? p.defaultKeyId : "",
        signByDefault: Boolean(p.signByDefault),
      };
    }
  } catch {
    // ignore
  }
  return { protocol: "pgp", defaultKeyId: "", signByDefault: false };
}

export function setCryptoPrefs(next: CryptoPrefs): void {
  try {
    localStorage.setItem(CRYPTO_PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

const MUTED_THREADS_KEY = "lm-mail:muted-threads:v1";

export function getMutedThreads(): Set<number> {
  try {
    const raw = localStorage.getItem(MUTED_THREADS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
  } catch {
    return new Set();
  }
}

export function isThreadMuted(threadKey: number): boolean {
  return getMutedThreads().has(threadKey);
}

export function setThreadMuted(threadKey: number, muted: boolean): Set<number> {
  const next = getMutedThreads();
  if (muted) next.add(threadKey);
  else next.delete(threadKey);
  try {
    localStorage.setItem(MUTED_THREADS_KEY, JSON.stringify([...next]));
  } catch {
    // ignore
  }
  return next;
}

export function toggleThreadMuted(threadKey: number): Set<number> {
  const next = getMutedThreads();
  if (next.has(threadKey)) next.delete(threadKey);
  else next.add(threadKey);
  try {
    localStorage.setItem(MUTED_THREADS_KEY, JSON.stringify([...next]));
  } catch {
    // ignore
  }
  return next;
}

export interface ContactGroup {
  readonly id: string;
  readonly name: string;
  readonly contactIds: readonly number[];
}

const CONTACT_GROUPS_KEY = "lm-mail:contact-groups:v1";

export function getContactGroups(): ContactGroup[] {
  try {
    const raw = localStorage.getItem(CONTACT_GROUPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (g): g is { id: string; name: string; contactIds?: unknown } =>
          Boolean(g) && typeof (g as { id?: unknown }).id === "string" && typeof (g as { name?: unknown }).name === "string",
      )
      .map((g) => ({
        id: g.id,
        name: g.name,
        contactIds: Array.isArray(g.contactIds)
          ? g.contactIds.filter((id): id is number => typeof id === "number" && Number.isFinite(id))
          : [],
      }));
  } catch {
    return [];
  }
}

export function saveContactGroups(groups: readonly ContactGroup[]): void {
  try {
    localStorage.setItem(CONTACT_GROUPS_KEY, JSON.stringify(groups));
  } catch {
    // ignore
  }
}

export interface AccountAlias {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly signatureId?: string;
}

const ALIASES_KEY = "lm-mail:aliases:v1";

function readAllAliases(): Record<string, AccountAlias[]> {
  try {
    const raw = localStorage.getItem(ALIASES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, AccountAlias[]>) : {};
  } catch {
    return {};
  }
}

export function getAccountAliases(accountId: string): AccountAlias[] {
  const all = readAllAliases();
  const list = all[accountId];
  return Array.isArray(list) ? list : [];
}

export function saveAccountAliases(accountId: string, list: readonly AccountAlias[]): void {
  const all = readAllAliases();
  all[accountId] = [...list];
  try {
    localStorage.setItem(ALIASES_KEY, JSON.stringify(all));
  } catch {
    // ignore
  }
}

const MDN_HANDLED_KEY = "lm-mail:mdn-handled:v1";

export function isMdnHandled(messageId: number): boolean {
  try {
    const raw = localStorage.getItem(MDN_HANDLED_KEY);
    if (!raw) return false;
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) && arr.includes(messageId);
  } catch {
    return false;
  }
}

export function markMdnHandled(messageId: number): void {
  try {
    const raw = localStorage.getItem(MDN_HANDLED_KEY);
    const arr: number[] = raw ? ((JSON.parse(raw) as number[]) ?? []) : [];
    if (!arr.includes(messageId)) {
      arr.push(messageId);
      localStorage.setItem(MDN_HANDLED_KEY, JSON.stringify(arr.slice(-500)));
    }
  } catch {
    // ignore
  }
}

export interface MailTag {
  readonly id: string;
  readonly name: string;
  readonly colour: string;
}

export const TAG_COLOURS = [
  "#3478F6",
  "#28CD41",
  "#FF9500",
  "#AF52DE",
  "#FF2D55",
  "#30B0C7",
] as const;

const DEFAULT_TAGS: readonly MailTag[] = [
  { id: "tag-work", name: "Work", colour: "#3478F6" },
  { id: "tag-personal", name: "Personal", colour: "#28CD41" },
  { id: "tag-receipts", name: "Receipts", colour: "#FF9500" },
  { id: "tag-followup", name: "Follow-Up", colour: "#AF52DE" },
];

const TAGS_KEY = "lm-mail:tags:v1";
const MSG_TAGS_KEY = "lm-mail:msg-tags:v1";

export function getMailTags(): MailTag[] {
  try {
    const raw = localStorage.getItem(TAGS_KEY);
    if (raw === null) return [...DEFAULT_TAGS];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [...DEFAULT_TAGS];
    return parsed.filter(
      (t): t is MailTag =>
        Boolean(t) &&
        typeof (t as MailTag).id === "string" &&
        typeof (t as MailTag).name === "string" &&
        typeof (t as MailTag).colour === "string",
    );
  } catch {
    return [...DEFAULT_TAGS];
  }
}

export function saveMailTags(tags: readonly MailTag[]): void {
  try {
    localStorage.setItem(TAGS_KEY, JSON.stringify(tags));
  } catch {
    // ignore
  }
}

export function getMessageTagsMap(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(MSG_TAGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

export function saveMessageTagsMap(map: Record<string, string[]>): void {
  try {
    localStorage.setItem(MSG_TAGS_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent("lm-msg-tags-changed"));
  } catch {
    // ignore
  }
}

export function toggleMessageTag(messageId: number, tagId: string): Record<string, string[]> {
  const map = getMessageTagsMap();
  const key = String(messageId);
  const cur = Array.isArray(map[key]) ? [...map[key]!] : [];
  const idx = cur.indexOf(tagId);
  if (idx >= 0) cur.splice(idx, 1);
  else cur.push(tagId);
  if (cur.length === 0) delete map[key];
  else map[key] = cur;
  saveMessageTagsMap(map);
  return map;
}

export function removeTagFromAllMessages(tagId: string): Record<string, string[]> {
  const map = getMessageTagsMap();
  for (const key of Object.keys(map)) {
    const next = (map[key] ?? []).filter((id) => id !== tagId);
    if (next.length === 0) delete map[key];
    else map[key] = next;
  }
  saveMessageTagsMap(map);
  return map;
}

const SPELLCHECK_KEY = "lm-mail:compose-spellcheck";

export function getSpellcheckPref(): boolean {
  try {
    return localStorage.getItem(SPELLCHECK_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setSpellcheckPref(on: boolean): void {
  try {
    localStorage.setItem(SPELLCHECK_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

const CAL_SECONDARY_TZ_KEY = "lm-mail:cal-secondary-tz";

export const COMMON_TIMEZONES: readonly string[] = [
  "UTC",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Australia/Sydney",
];

export function getSecondaryTzPref(): string {
  try {
    return localStorage.getItem(CAL_SECONDARY_TZ_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setSecondaryTzPref(tz: string): void {
  try {
    localStorage.setItem(CAL_SECONDARY_TZ_KEY, tz);
  } catch {
    // ignore
  }
}

const AUTO_CHECK_UPDATES_KEY = "lm-mail:auto-check-updates";
const AUTO_DOWNLOAD_UPDATES_KEY = "lm-mail:auto-download-updates";
const SKIPPED_UPDATE_KEY = "lm-mail:skipped-update-version";
const SHOW_AVATARS_KEY = "lm-mail:show-avatars";

export function getAutoCheckUpdatesPref(): boolean {
  try {
    return localStorage.getItem(AUTO_CHECK_UPDATES_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setAutoCheckUpdatesPref(on: boolean): void {
  try {
    localStorage.setItem(AUTO_CHECK_UPDATES_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getAutoDownloadUpdatesPref(): boolean {
  try {
    return localStorage.getItem(AUTO_DOWNLOAD_UPDATES_KEY) === "true";
  } catch {
    return false;
  }
}

export function setAutoDownloadUpdatesPref(on: boolean): void {
  try {
    localStorage.setItem(AUTO_DOWNLOAD_UPDATES_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getSkippedUpdateVersionPref(): string {
  try {
    return localStorage.getItem(SKIPPED_UPDATE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setSkippedUpdateVersionPref(ver: string): void {
  try {
    if (ver.trim()) localStorage.setItem(SKIPPED_UPDATE_KEY, ver.trim());
    else localStorage.removeItem(SKIPPED_UPDATE_KEY);
  } catch {
    // ignore
  }
}

export function getShowAvatarsPref(): boolean {
  try {
    return localStorage.getItem(SHOW_AVATARS_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setShowAvatarsPref(on: boolean): void {
  try {
    localStorage.setItem(SHOW_AVATARS_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

export interface AppPrefsSnapshot {
  accent: string;
  backdrop: BackdropTint;
  density: ListDensity;
  locale: AppLocale;
  undoHoldSecs: number;
  notifications: boolean;
  markReadDelayMs: number;
  minimizeOnClose: boolean;
  readerZoom: number;
  aiEnabled: boolean;
  sidebarW: number;
  listW: number;
  signatures: Record<string, NamedSignature[]>;
  templates: EmailTemplate[];
  cryptoPrefs: CryptoPrefs;
  mutedThreads: number[];
  contactGroups: ContactGroup[];
  aliases?: Record<string, AccountAlias[]>;
  tags?: MailTag[];
  messageTags?: Record<string, string[]>;
  spellcheck?: boolean;
  secondaryTz?: string;
  autoCheckUpdates?: boolean;
  autoDownloadUpdates?: boolean;
  skippedUpdateVersion?: string;
  showAvatars?: boolean;
  inboxCategories?: boolean;
  inboxCategoryOverrides?: Record<string, ConcreteInboxCategory>;
  darkMessages?: boolean;
  headerAddressMode?: HeaderAddressMode;
  compactMsgButtons?: boolean;
  showDateGroups?: boolean;
  collapsedSections?: string[];
  pinnedFolders?: number[];
  shortcuts?: ShortcutPrefs;
  flagLabels?: Record<number, string>;
  quickReplyChips?: string[];
  readerTypography?: ReaderTypographyPref;
  snoozePresets?: SnoozePresetsPref;
  calendarEventTemplates?: CalendarEventTemplate[];
  messageNotes?: Record<string, string>;
  workingHours?: WorkingHoursPref;
  weekStartDay?: WeekStartDay;
  hideWeekends?: boolean;
  pinnedMessages?: number[];
  accountColours?: Record<string, string>;
  pastePlain?: boolean;
  savedSearches?: SavedSearchEntry[];
  subscriptionFlags?: SubscriptionFlagsPref;
  contactNotes?: Record<string, string>;
  enabledSurfaces?: EnabledSurfacesPref;
}

export function exportAppPrefsSnapshot(): AppPrefsSnapshot {
  const { sidebarW, listW } = getPaneWidthsPref();
  return {
    accent: getAccentPref(),
    backdrop: getBackdropPref(),
    density: getDensityPref(),
    locale: getLocalePref(),
    undoHoldSecs: getUndoHoldSecs(),
    notifications: getNotificationsPref(),
    markReadDelayMs: getMarkReadDelayMs(),
    minimizeOnClose: getMinimizeOnClosePref(),
    readerZoom: getReaderZoomPref(),
    aiEnabled: getAiEnabledPref(),
    sidebarW,
    listW,
    signatures: readAllSignatures(),
    templates: getEmailTemplatesPref(),
    cryptoPrefs: getCryptoPrefs(),
    mutedThreads: [...getMutedThreads()],
    contactGroups: getContactGroups(),
    aliases: readAllAliases(),
    tags: getMailTags(),
    messageTags: getMessageTagsMap(),
    spellcheck: getSpellcheckPref(),
    secondaryTz: getSecondaryTzPref(),
    autoCheckUpdates: getAutoCheckUpdatesPref(),
    autoDownloadUpdates: getAutoDownloadUpdatesPref(),
    skippedUpdateVersion: getSkippedUpdateVersionPref(),
    showAvatars: getShowAvatarsPref(),
    inboxCategories: getInboxCategoriesPref(),
    inboxCategoryOverrides: getCategoryOverrides(),
    darkMessages: getDarkMessagesPref(),
    headerAddressMode: getHeaderAddressModePref(),
    compactMsgButtons: getCompactMsgButtonsPref(),
    showDateGroups: getDateGroupsPref(),
    collapsedSections: getCollapsedSectionsPref(),
    pinnedFolders: getPinnedFoldersPref(),
    shortcuts: getShortcutPrefs(),
    flagLabels: getFlagLabelsPref(),
    quickReplyChips: getQuickReplyChipsPref(),
    readerTypography: getReaderTypographyPref(),
    snoozePresets: getSnoozePresetsPref(),
    calendarEventTemplates: getCalendarEventTemplatesPref(),
    messageNotes: getMessageNotesMap(),
    workingHours: getWorkingHoursPref(),
    weekStartDay: getWeekStartDayPref(),
    hideWeekends: getHideWeekendsPref(),
    pinnedMessages: getPinnedMessageIds(),
    accountColours: getAccountColoursMap(),
    pastePlain: getPastePlainPref(),
    savedSearches: getSavedSearches(),
    subscriptionFlags: getSubscriptionFlagsPref(),
    contactNotes: getContactNotesMap(),
    enabledSurfaces: getEnabledSurfacesPref(),
  };
}

export function importAppPrefsSnapshot(snap: Partial<AppPrefsSnapshot>): void {
  if (typeof snap.accent === "string" && snap.accent.trim()) setAccentPref(snap.accent);
  if (
    snap.backdrop === "neutral" ||
    snap.backdrop === "sunset" ||
    snap.backdrop === "ocean" ||
    snap.backdrop === "forest" ||
    snap.backdrop === "amber"
  ) {
    setBackdropPref(snap.backdrop);
  }
  if (snap.density === "compact" || snap.density === "comfortable") setDensityPref(snap.density);
  if (
    snap.locale === "system" ||
    snap.locale === "en" ||
    snap.locale === "es" ||
    snap.locale === "fr" ||
    snap.locale === "ar"
  ) {
    setLocalePref(snap.locale);
  }
  if (typeof snap.undoHoldSecs === "number" && Number.isFinite(snap.undoHoldSecs)) {
    setUndoHoldSecs(snap.undoHoldSecs);
  }
  if (typeof snap.notifications === "boolean") setNotificationsPref(snap.notifications);
  if (snap.markReadDelayMs === 0 || snap.markReadDelayMs === 2000 || snap.markReadDelayMs === -1) {
    setMarkReadDelayMs(snap.markReadDelayMs);
  }
  if (typeof snap.minimizeOnClose === "boolean") setMinimizeOnClosePref(snap.minimizeOnClose);
  if (typeof snap.readerZoom === "number" && Number.isFinite(snap.readerZoom)) {
    setReaderZoomPref(snap.readerZoom);
  }
  if (typeof snap.aiEnabled === "boolean") setAiEnabledPref(snap.aiEnabled);
  if (typeof snap.sidebarW === "number" && Number.isFinite(snap.sidebarW)) {
    setSidebarWidthPref(snap.sidebarW);
  }
  if (typeof snap.listW === "number" && Number.isFinite(snap.listW)) {
    setListWidthPref(snap.listW);
  }
  if (snap.signatures && typeof snap.signatures === "object") {
    try {
      localStorage.setItem(SIGNATURES_KEY, JSON.stringify(snap.signatures));
    } catch {
      // ignore
    }
  }
  if (Array.isArray(snap.templates)) saveEmailTemplatesPref(snap.templates);
  if (snap.cryptoPrefs && typeof snap.cryptoPrefs === "object") {
    setCryptoPrefs({
      protocol: snap.cryptoPrefs.protocol === "smime" ? "smime" : "pgp",
      defaultKeyId:
        typeof snap.cryptoPrefs.defaultKeyId === "string" ? snap.cryptoPrefs.defaultKeyId : "",
      signByDefault: Boolean(snap.cryptoPrefs.signByDefault),
    });
  }
  if (Array.isArray(snap.mutedThreads)) {
    const clean = snap.mutedThreads.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    try {
      localStorage.setItem(MUTED_THREADS_KEY, JSON.stringify(clean));
    } catch {
      // ignore
    }
  }
  if (Array.isArray(snap.contactGroups)) {
    saveContactGroups(snap.contactGroups);
  }
  if (snap.aliases && typeof snap.aliases === "object") {
    try {
      localStorage.setItem(ALIASES_KEY, JSON.stringify(snap.aliases));
    } catch {
      // ignore
    }
  }
  if (Array.isArray(snap.tags)) saveMailTags(snap.tags);
  if (snap.messageTags && typeof snap.messageTags === "object") {
    saveMessageTagsMap(snap.messageTags);
  }
  if (typeof snap.spellcheck === "boolean") setSpellcheckPref(snap.spellcheck);
  if (typeof snap.secondaryTz === "string") setSecondaryTzPref(snap.secondaryTz);
  if (typeof snap.autoCheckUpdates === "boolean") setAutoCheckUpdatesPref(snap.autoCheckUpdates);
  if (typeof snap.autoDownloadUpdates === "boolean") setAutoDownloadUpdatesPref(snap.autoDownloadUpdates);
  if (typeof snap.skippedUpdateVersion === "string") setSkippedUpdateVersionPref(snap.skippedUpdateVersion);
  if (typeof snap.showAvatars === "boolean") setShowAvatarsPref(snap.showAvatars);
  if (typeof snap.inboxCategories === "boolean") setInboxCategoriesPref(snap.inboxCategories);
  if (snap.inboxCategoryOverrides && typeof snap.inboxCategoryOverrides === "object") {
    for (const [addr, cat] of Object.entries(snap.inboxCategoryOverrides)) {
      if (cat === "primary" || cat === "updates" || cat === "promotions" || cat === "social") {
        setSenderCategoryOverride(addr, cat);
      }
    }
  }
  if (typeof snap.darkMessages === "boolean") setDarkMessagesPref(snap.darkMessages);
  if (
    snap.headerAddressMode === "name" ||
    snap.headerAddressMode === "email" ||
    snap.headerAddressMode === "both"
  ) {
    setHeaderAddressModePref(snap.headerAddressMode);
  }
  if (typeof snap.compactMsgButtons === "boolean") setCompactMsgButtonsPref(snap.compactMsgButtons);
  if (typeof snap.showDateGroups === "boolean") setDateGroupsPref(snap.showDateGroups);
  if (Array.isArray(snap.collapsedSections)) {
    const clean = snap.collapsedSections.filter((s): s is string => typeof s === "string");
    setCollapsedSectionsPref(clean);
  }
  if (Array.isArray(snap.pinnedFolders)) {
    const clean = snap.pinnedFolders.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    setPinnedFoldersPref(clean);
  }
  if (snap.shortcuts && typeof snap.shortcuts === "object") {
    const p = snap.shortcuts.preset;
    setShortcutPrefs({
      preset: p === "gmail" || p === "custom" ? p : "default",
      overrides:
        snap.shortcuts.overrides && typeof snap.shortcuts.overrides === "object"
          ? snap.shortcuts.overrides
          : {},
    });
  }
  if (snap.flagLabels && typeof snap.flagLabels === "object") {
    setFlagLabelsPref(snap.flagLabels);
  }
  if (Array.isArray(snap.quickReplyChips)) {
    setQuickReplyChipsPref(snap.quickReplyChips);
  }
  if (snap.readerTypography && typeof snap.readerTypography === "object") {
    setReaderTypographyPref(snap.readerTypography);
  }
  if (snap.snoozePresets && typeof snap.snoozePresets === "object") {
    setSnoozePresetsPref(snap.snoozePresets);
  }
  if (Array.isArray(snap.calendarEventTemplates)) {
    setCalendarEventTemplatesPref(snap.calendarEventTemplates);
  }
  if (snap.messageNotes && typeof snap.messageNotes === "object") {
    try {
      localStorage.setItem(MSG_NOTES_KEY, JSON.stringify(snap.messageNotes));
      window.dispatchEvent(new Event("lm-msg-notes-changed"));
    } catch {
      // ignore
    }
  }
  if (snap.workingHours && typeof snap.workingHours === "object") {
    const startHour = Math.max(0, Math.min(22, Number(snap.workingHours.startHour ?? 9)));
    const endHour = Math.max(startHour + 1, Math.min(24, Number(snap.workingHours.endHour ?? 17)));
    setWorkingHoursPref({
      enabled: snap.workingHours.enabled !== false,
      startHour: Number.isFinite(startHour) ? startHour : 9,
      endHour: Number.isFinite(endHour) ? endHour : 17,
    });
  }
  if (snap.weekStartDay === 0 || snap.weekStartDay === 1) {
    setWeekStartDayPref(snap.weekStartDay);
  }
  if (typeof snap.hideWeekends === "boolean") {
    setHideWeekendsPref(snap.hideWeekends);
  }
  if (Array.isArray(snap.pinnedMessages)) {
    const clean = snap.pinnedMessages.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    setPinnedMessageIds(clean);
  }
  if (snap.accountColours && typeof snap.accountColours === "object") {
    try {
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(snap.accountColours)) {
        if (typeof v === "string" && v.trim()) clean[k] = v.trim();
      }
      localStorage.setItem(ACCOUNT_COLOURS_KEY, JSON.stringify(clean));
      window.dispatchEvent(new CustomEvent("lm-account-colours-changed"));
    } catch {
      // ignore
    }
  }
  if (typeof snap.pastePlain === "boolean") {
    setPastePlainPref(snap.pastePlain);
  }
  if (Array.isArray(snap.savedSearches)) {
    saveSavedSearches(snap.savedSearches);
  }
  if (snap.subscriptionFlags && typeof snap.subscriptionFlags === "object") {
    const f = snap.subscriptionFlags;
    setSubscriptionFlagsPref({
      favorites: Array.isArray(f.favorites)
        ? f.favorites.filter((s): s is string => typeof s === "string")
        : [],
      muted: Array.isArray(f.muted)
        ? f.muted.filter((s): s is string => typeof s === "string")
        : [],
    });
  }
  if (snap.enabledSurfaces && typeof snap.enabledSurfaces === "object") {
    setEnabledSurfacesPref(snap.enabledSurfaces);
  }
  if (snap.contactNotes && typeof snap.contactNotes === "object") {
    try {
      localStorage.setItem(CONTACT_NOTES_KEY, JSON.stringify(snap.contactNotes));
      window.dispatchEvent(new CustomEvent("lm-contact-notes-changed"));
    } catch {
      // ignore
    }
  }
  applyAppearancePrefs();
}

export function applyAppearancePrefs(): void {
  setAccentPref(getAccentPref());
  setDensityPref(getDensityPref());
  setBackdropPref(getBackdropPref());
  setActiveLocale(getLocalePref());
  const { sidebarW, listW } = getPaneWidthsPref();
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--sidebar-width", `${sidebarW}px`);
    document.documentElement.style.setProperty("--list-width", `${listW}px`);
  }
}

export function resetAppearancePrefs(): void {
  setAccentPref("#28CD41");
  setBackdropPref("neutral");
  setDensityPref("comfortable");
  setReaderZoomPref(100);
  setReaderTypographyPref({ fontFamily: "system", lineHeight: "normal", width: "full" });
  setDateGroupsPref(true);
  setShowAvatarsPref(true);
  setSidebarWidthPref(220);
  setListWidthPref(320);
  applyAppearancePrefs();
}

const DATE_GROUPS_KEY = "lm-mail:date-groups:v1";

export function getDateGroupsPref(): boolean {
  try {
    const raw = localStorage.getItem(DATE_GROUPS_KEY);
    if (raw === "false") return false;
  } catch {
    // ignore
  }
  return true;
}

export function setDateGroupsPref(enabled: boolean): void {
  try {
    localStorage.setItem(DATE_GROUPS_KEY, enabled ? "true" : "false");
  } catch {
    // ignore
  }
}

export interface ComposeDefaultsPref {
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly autoCc: string;
  readonly autoBcc: string;
  readonly signaturePlacement?: "above" | "below";
  readonly omitSignatureOnReply?: boolean;
}

const COMPOSE_DEFAULTS_KEY = "lm-mail:compose-defaults:v1";

export function getComposeDefaultsPref(): ComposeDefaultsPref {
  try {
    const raw = localStorage.getItem(COMPOSE_DEFAULTS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<ComposeDefaultsPref>;
      return {
        fontFamily: typeof p.fontFamily === "string" ? p.fontFamily : "",
        fontSizePx:
          typeof p.fontSizePx === "number" && p.fontSizePx >= 11 && p.fontSizePx <= 22
            ? p.fontSizePx
            : 14,
        autoCc: typeof p.autoCc === "string" ? p.autoCc : "",
        autoBcc: typeof p.autoBcc === "string" ? p.autoBcc : "",
        signaturePlacement: p.signaturePlacement === "below" ? "below" : "above",
        omitSignatureOnReply: Boolean(p.omitSignatureOnReply),
      };
    }
  } catch {
    // ignore
  }
  return {
    fontFamily: "",
    fontSizePx: 14,
    autoCc: "",
    autoBcc: "",
    signaturePlacement: "above",
    omitSignatureOnReply: false,
  };
}

export function setComposeDefaultsPref(next: ComposeDefaultsPref): void {
  try {
    localStorage.setItem(COMPOSE_DEFAULTS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export interface QuietHoursPref {
  readonly enabled: boolean;
  readonly startHour: number;
  readonly endHour: number;
  readonly allowVip: boolean;
  readonly pausedUntilUtc: number;
}

const QUIET_HOURS_KEY = "lm-mail:quiet-hours:v1";

export function getQuietHoursPref(): QuietHoursPref {
  try {
    const raw = localStorage.getItem(QUIET_HOURS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<QuietHoursPref>;
      const startHour =
        typeof p.startHour === "number" && p.startHour >= 0 && p.startHour <= 23
          ? Math.trunc(p.startHour)
          : 22;
      const endHour =
        typeof p.endHour === "number" && p.endHour >= 0 && p.endHour <= 23
          ? Math.trunc(p.endHour)
          : 7;
      return {
        enabled: Boolean(p.enabled),
        startHour,
        endHour,
        allowVip: p.allowVip !== false,
        pausedUntilUtc:
          typeof p.pausedUntilUtc === "number" && Number.isFinite(p.pausedUntilUtc)
            ? p.pausedUntilUtc
            : 0,
      };
    }
  } catch {
    // ignore
  }
  return { enabled: false, startHour: 22, endHour: 7, allowVip: true, pausedUntilUtc: 0 };
}

export function setQuietHoursPref(next: QuietHoursPref): void {
  try {
    localStorage.setItem(QUIET_HOURS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function isNotificationsQuietNow(pref: QuietHoursPref, isVipSender = false): boolean {
  const nowSec = Math.floor(Date.now() / 1000);
  if (pref.pausedUntilUtc > nowSec) {
    return true;
  }
  if (!pref.enabled) return false;
  if (isVipSender && pref.allowVip) return false;
  const hour = new Date().getHours();
  if (pref.startHour === pref.endHour) return true;
  if (pref.startHour < pref.endHour) {
    return hour >= pref.startHour && hour < pref.endHour;
  }
  return hour >= pref.startHour || hour < pref.endHour;
}

const PINNED_FOLDERS_KEY = "lm-mail:pinned-folders:v1";

export function getPinnedFoldersPref(): number[] {
  try {
    const raw = localStorage.getItem(PINNED_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0);
  } catch {
    return [];
  }
}

export function setPinnedFoldersPref(ids: readonly number[]): void {
  try {
    localStorage.setItem(PINNED_FOLDERS_KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    // ignore
  }
}

export function togglePinnedFolderPref(id: number): number[] {
  const cur = getPinnedFoldersPref();
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  setPinnedFoldersPref(next);
  return next;
}

const COLLAPSED_SECTIONS_KEY = "lm-mail:collapsed-sections";

export function getCollapsedSectionsPref(): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_SECTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

export function setCollapsedSectionsPref(keys: readonly string[]): void {
  try {
    localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify([...new Set(keys)]));
  } catch {
    // ignore
  }
}

const DARK_MESSAGES_KEY = "lm-mail:dark-messages";

export function getDarkMessagesPref(): boolean {
  try {
    return localStorage.getItem(DARK_MESSAGES_KEY) === "true";
  } catch {
    return false;
  }
}

export function setDarkMessagesPref(on: boolean): void {
  try {
    localStorage.setItem(DARK_MESSAGES_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

const HEADER_ADDR_MODE_KEY = "lm-mail:header-address-mode";

export function getHeaderAddressModePref(): HeaderAddressMode {
  try {
    const v = localStorage.getItem(HEADER_ADDR_MODE_KEY);
    if (v === "name" || v === "email" || v === "both") return v;
  } catch {
    // ignore
  }
  return "both";
}

export function setHeaderAddressModePref(mode: HeaderAddressMode): void {
  try {
    localStorage.setItem(HEADER_ADDR_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

const COMPACT_MSG_BTNS_KEY = "lm-mail:compact-msg-buttons";

export function getCompactMsgButtonsPref(): boolean {
  try {
    return localStorage.getItem(COMPACT_MSG_BTNS_KEY) === "true";
  } catch {
    return false;
  }
}

export function setCompactMsgButtonsPref(on: boolean): void {
  try {
    localStorage.setItem(COMPACT_MSG_BTNS_KEY, on ? "true" : "false");
  } catch {
    // ignore
  }
}

const SETTINGS_SIZE_KEY = "lm-mail:settings-size:v1";

export function getSettingsSizePref(): { width: number; height: number } | null {
  try {
    const raw = localStorage.getItem(SETTINGS_SIZE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown };
    if (
      typeof parsed?.width === "number" &&
      typeof parsed?.height === "number" &&
      Number.isFinite(parsed.width) &&
      Number.isFinite(parsed.height) &&
      parsed.width >= 580 &&
      parsed.height >= 440
    ) {
      return { width: Math.round(parsed.width), height: Math.round(parsed.height) };
    }
  } catch {
    // ignore
  }
  return null;
}

export function setSettingsSizePref(size: { width: number; height: number } | null): void {
  try {
    if (!size) {
      localStorage.removeItem(SETTINGS_SIZE_KEY);
      return;
    }
    localStorage.setItem(
      SETTINGS_SIZE_KEY,
      JSON.stringify({ width: Math.round(size.width), height: Math.round(size.height) }),
    );
  } catch {
    // ignore
  }
}

const COMPOSE_UI_PREFS_KEY = "lm-mail:compose-ui-prefs";

export interface ComposeUiPrefs {
  readonly showTextBar: boolean;
  readonly showCc: boolean;
  readonly showBcc: boolean;
  readonly showReplyTo: boolean;
  readonly showPriority: boolean;
  readonly showMeeting: boolean;
}

const DEFAULT_COMPOSE_UI_PREFS: ComposeUiPrefs = {
  showTextBar: true,
  showCc: false,
  showBcc: false,
  showReplyTo: false,
  showPriority: false,
  showMeeting: false,
};

export function getComposeUiPrefs(): ComposeUiPrefs {
  try {
    const raw = localStorage.getItem(COMPOSE_UI_PREFS_KEY);
    if (!raw) return DEFAULT_COMPOSE_UI_PREFS;
    const p = JSON.parse(raw) as Partial<Record<keyof ComposeUiPrefs, unknown>>;
    return {
      showTextBar: typeof p.showTextBar === "boolean" ? p.showTextBar : DEFAULT_COMPOSE_UI_PREFS.showTextBar,
      showCc: typeof p.showCc === "boolean" ? p.showCc : DEFAULT_COMPOSE_UI_PREFS.showCc,
      showBcc: typeof p.showBcc === "boolean" ? p.showBcc : DEFAULT_COMPOSE_UI_PREFS.showBcc,
      showReplyTo: typeof p.showReplyTo === "boolean" ? p.showReplyTo : DEFAULT_COMPOSE_UI_PREFS.showReplyTo,
      showPriority: typeof p.showPriority === "boolean" ? p.showPriority : DEFAULT_COMPOSE_UI_PREFS.showPriority,
      showMeeting: typeof p.showMeeting === "boolean" ? p.showMeeting : DEFAULT_COMPOSE_UI_PREFS.showMeeting,
    };
  } catch {
    return DEFAULT_COMPOSE_UI_PREFS;
  }
}

export function setComposeUiPrefs(patch: Partial<ComposeUiPrefs>): ComposeUiPrefs {
  const next: ComposeUiPrefs = {
    ...getComposeUiPrefs(),
    ...patch,
  };
  try {
    localStorage.setItem(COMPOSE_UI_PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

const INBOX_CATEGORIES_KEY = "lm-mail:inbox-categories";

export function getInboxCategoriesPref(): boolean {
  try {
    return localStorage.getItem(INBOX_CATEGORIES_KEY) === "1";
  } catch {
    return false;
  }
}

export function setInboxCategoriesPref(on: boolean): void {
  try {
    localStorage.setItem(INBOX_CATEGORIES_KEY, on ? "1" : "0");
    window.dispatchEvent(new Event("lm-inbox-categories-changed"));
  } catch {
    // ignore
  }
}

const CAL_SHOW_TASKS_KEY = "lm-mail:cal-show-tasks:v1";

export function getShowCalendarTasksPref(): boolean {
  try {
    const raw = localStorage.getItem(CAL_SHOW_TASKS_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

export function setShowCalendarTasksPref(on: boolean): void {
  try {
    localStorage.setItem(CAL_SHOW_TASKS_KEY, on ? "1" : "0");
  } catch {
    // ignore
  }
}

const WORK_OFFLINE_KEY = "lm-mail:work-offline:v1";

export function getWorkOfflinePref(): boolean {
  try {
    return localStorage.getItem(WORK_OFFLINE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setWorkOfflinePref(on: boolean): void {
  try {
    localStorage.setItem(WORK_OFFLINE_KEY, on ? "1" : "0");
    window.dispatchEvent(new Event("lm-offline-changed"));
  } catch {
    // ignore
  }
}

export type ShortcutPreset = "default" | "gmail" | "custom";

export interface ShortcutPrefs {
  readonly preset: ShortcutPreset;
  readonly overrides: Record<string, string>;
}

const SHORTCUTS_KEY = "lm-mail:shortcuts:v1";

export function getShortcutPrefs(): ShortcutPrefs {
  try {
    const raw = localStorage.getItem(SHORTCUTS_KEY);
    if (!raw) return { preset: "default", overrides: {} };
    const parsed = JSON.parse(raw) as Partial<ShortcutPrefs>;
    const preset: ShortcutPreset =
      parsed.preset === "gmail" || parsed.preset === "custom" ? parsed.preset : "default";
    const overrides =
      parsed.overrides && typeof parsed.overrides === "object" ? parsed.overrides : {};
    return { preset, overrides };
  } catch {
    return { preset: "default", overrides: {} };
  }
}

export function setShortcutPrefs(next: ShortcutPrefs): void {
  try {
    localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event("lm-shortcuts-changed"));
  } catch {
    // ignore
  }
}

export interface ReaderTypographyPref {
  readonly fontFamily: "system" | "sans" | "serif" | "mono";
  readonly lineHeight: "compact" | "normal" | "relaxed";
  readonly width: "full" | "reading";
}

const READER_TYPO_KEY = "lm-mail:reader-typo:v1";

export function getReaderTypographyPref(): ReaderTypographyPref {
  try {
    const raw = localStorage.getItem(READER_TYPO_KEY);
    if (!raw) return { fontFamily: "system", lineHeight: "normal", width: "full" };
    const p = JSON.parse(raw) as Partial<ReaderTypographyPref>;
    return {
      fontFamily:
        p.fontFamily === "sans" || p.fontFamily === "serif" || p.fontFamily === "mono"
          ? p.fontFamily
          : "system",
      lineHeight:
        p.lineHeight === "compact" || p.lineHeight === "relaxed" ? p.lineHeight : "normal",
      width: p.width === "reading" ? "reading" : "full",
    };
  } catch {
    return { fontFamily: "system", lineHeight: "normal", width: "full" };
  }
}

export function setReaderTypographyPref(next: ReaderTypographyPref): void {
  try {
    localStorage.setItem(READER_TYPO_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

const QUICK_REPLY_CHIPS_KEY = "lm-mail:quick-reply-chips:v1";
export const DEFAULT_QUICK_REPLY_CHIPS = [
  "Thanks, got it!",
  "Sounds good!",
  "Will follow up shortly.",
  "Thank you!",
] as const;

export function getQuickReplyChipsPref(): string[] {
  try {
    const raw = localStorage.getItem(QUICK_REPLY_CHIPS_KEY);
    if (!raw) return [...DEFAULT_QUICK_REPLY_CHIPS];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [...DEFAULT_QUICK_REPLY_CHIPS];
    const clean = parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    return clean.length > 0 ? clean : [...DEFAULT_QUICK_REPLY_CHIPS];
  } catch {
    return [...DEFAULT_QUICK_REPLY_CHIPS];
  }
}

export function setQuickReplyChipsPref(chips: readonly string[]): void {
  try {
    localStorage.setItem(
      QUICK_REPLY_CHIPS_KEY,
      JSON.stringify(chips.map((c) => c.trim()).filter(Boolean).slice(0, 8)),
    );
    window.dispatchEvent(new Event("lm-qr-chips-changed"));
  } catch {
    // ignore
  }
}

const MSG_NOTES_KEY = "lm-mail:msg-notes:v1";

export function getMessageNotesMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(MSG_NOTES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function getMessageNote(messageId: number): string {
  return getMessageNotesMap()[String(messageId)] ?? "";
}

export function setMessageNote(messageId: number, text: string): void {
  const map = getMessageNotesMap();
  const clean = text.trim();
  if (clean) map[String(messageId)] = clean;
  else delete map[String(messageId)];
  try {
    localStorage.setItem(MSG_NOTES_KEY, JSON.stringify(map));
    window.dispatchEvent(new Event("lm-msg-notes-changed"));
  } catch {
    // ignore
  }
}

const PINNED_MSGS_KEY = "lm-mail:pinned-msgs:v1";

export function getPinnedMessageIds(): number[] {
  try {
    const raw = localStorage.getItem(PINNED_MSGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: number[] = [];
    const seen = new Set<number>();
    for (const v of parsed) {
      if (typeof v === "number" && Number.isFinite(v) && !seen.has(v)) {
        seen.add(v);
        out.push(v);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function isMessagePinned(id: number): boolean {
  return getPinnedMessageIds().includes(id);
}

export function setPinnedMessageIds(ids: readonly number[]): void {
  const clean: number[] = [];
  const seen = new Set<number>();
  for (const v of ids) {
    if (typeof v === "number" && Number.isFinite(v) && !seen.has(v)) {
      seen.add(v);
      clean.push(v);
    }
  }
  try {
    localStorage.setItem(PINNED_MSGS_KEY, JSON.stringify(clean));
    window.dispatchEvent(new CustomEvent("lm-pinned-msgs-changed"));
  } catch {
    // ignore
  }
}

export function togglePinnedMessage(id: number): number[] {
  const cur = getPinnedMessageIds();
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  setPinnedMessageIds(next);
  return next;
}

const PASTE_PLAIN_KEY = "lm-mail:paste-plain:v1";

export function getPastePlainPref(): boolean {
  try {
    return localStorage.getItem(PASTE_PLAIN_KEY) === "1";
  } catch {
    return false;
  }
}

export function setPastePlainPref(on: boolean): void {
  try {
    if (on) localStorage.setItem(PASTE_PLAIN_KEY, "1");
    else localStorage.removeItem(PASTE_PLAIN_KEY);
  } catch {
    // ignore
  }
}

export interface SavedSearchEntry {
  readonly id: string;
  readonly name: string;
  readonly tokens: readonly { readonly field: string; readonly value: string }[];
  readonly text: string;
}

const SAVED_SEARCHES_KEY = "lm-mail:saved-searches:v1";

export function getSavedSearches(): SavedSearchEntry[] {
  try {
    const raw = localStorage.getItem(SAVED_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: SavedSearchEntry[] = [];
    for (const item of parsed) {
      if (item && typeof item === "object") {
        const s = item as Partial<SavedSearchEntry>;
        if (typeof s.id === "string" && typeof s.name === "string") {
          out.push({
            id: s.id,
            name: s.name,
            tokens: Array.isArray(s.tokens)
              ? s.tokens.filter(
                  (t): t is { field: string; value: string } =>
                    Boolean(t && typeof t === "object" && typeof t.field === "string" && typeof t.value === "string"),
                )
              : [],
            text: typeof s.text === "string" ? s.text : "",
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveSavedSearches(list: readonly SavedSearchEntry[]): void {
  try {
    localStorage.setItem(SAVED_SEARCHES_KEY, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent("lm-saved-searches-changed"));
  } catch {
    // ignore
  }
}

export interface SubscriptionFlagsPref {
  readonly favorites: readonly string[];
  readonly muted: readonly string[];
}

const SUB_FLAGS_KEY = "lm-mail:subscription-flags:v1";

export function getSubscriptionFlagsPref(): SubscriptionFlagsPref {
  try {
    const raw = localStorage.getItem(SUB_FLAGS_KEY);
    if (!raw) return { favorites: [], muted: [] };
    const p = JSON.parse(raw) as Partial<SubscriptionFlagsPref>;
    return {
      favorites: Array.isArray(p.favorites)
        ? p.favorites.filter((s): s is string => typeof s === "string" && s.length > 0)
        : [],
      muted: Array.isArray(p.muted)
        ? p.muted.filter((s): s is string => typeof s === "string" && s.length > 0)
        : [],
    };
  } catch {
    return { favorites: [], muted: [] };
  }
}

export function setSubscriptionFlagsPref(pref: SubscriptionFlagsPref): void {
  try {
    localStorage.setItem(
      SUB_FLAGS_KEY,
      JSON.stringify({
        favorites: [...new Set(pref.favorites)],
        muted: [...new Set(pref.muted)],
      }),
    );
    window.dispatchEvent(new CustomEvent("lm-sub-flags-changed"));
  } catch {
    // ignore
  }
}

const CONTACT_NOTES_KEY = "lm-mail:contact-notes:v1";

export function getContactNotesMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CONTACT_NOTES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function setContactNote(contactId: number, text: string): void {
  const map = { ...getContactNotesMap() };
  const clean = text.trim();
  if (clean) map[String(contactId)] = clean;
  else delete map[String(contactId)];
  try {
    localStorage.setItem(CONTACT_NOTES_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent("lm-contact-notes-changed"));
  } catch {
    // ignore
  }
}

export interface SnoozePresetsPref {
  readonly laterHours: number;
  readonly eveningHour: number;
  readonly morningHour: number;
  readonly followUpDays: number;
}

const SNOOZE_PRESETS_KEY = "lm-mail:snooze-presets:v1";

export function getSnoozePresetsPref(): SnoozePresetsPref {
  try {
    const raw = localStorage.getItem(SNOOZE_PRESETS_KEY);
    if (!raw) return { laterHours: 3, eveningHour: 18, morningHour: 9, followUpDays: 3 };
    const p = JSON.parse(raw) as Partial<SnoozePresetsPref>;
    return {
      laterHours: Math.max(1, Math.min(12, Number(p.laterHours) || 3)),
      eveningHour: Math.max(12, Math.min(23, Number(p.eveningHour) || 18)),
      morningHour: Math.max(5, Math.min(12, Number(p.morningHour) || 9)),
      followUpDays: Math.max(1, Math.min(30, Number(p.followUpDays) || 3)),
    };
  } catch {
    return { laterHours: 3, eveningHour: 18, morningHour: 9, followUpDays: 3 };
  }
}

export function setSnoozePresetsPref(next: SnoozePresetsPref): void {
  try {
    localStorage.setItem(SNOOZE_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export interface CalendarEventTemplate {
  readonly id: string;
  readonly name: string;
  readonly durationMins: number;
  readonly location: string;
  readonly alarmOffsetSecs: number | null;
}

const CAL_TPL_KEY = "lm-mail:cal-event-templates:v1";
const DEFAULT_CAL_TPLS: readonly CalendarEventTemplate[] = [
  { id: "tpl-1on1", name: "1:1 Check-In (30m)", durationMins: 30, location: "", alarmOffsetSecs: 600 },
  { id: "tpl-focus", name: "Focus Block (90m)", durationMins: 90, location: "", alarmOffsetSecs: 300 },
  { id: "tpl-call", name: "Client Call (45m)", durationMins: 45, location: "Video Call", alarmOffsetSecs: 900 },
];

export function getCalendarEventTemplatesPref(): CalendarEventTemplate[] {
  try {
    const raw = localStorage.getItem(CAL_TPL_KEY);
    if (!raw) return [...DEFAULT_CAL_TPLS];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed as CalendarEventTemplate[])
      : [...DEFAULT_CAL_TPLS];
  } catch {
    return [...DEFAULT_CAL_TPLS];
  }
}

export function setCalendarEventTemplatesPref(list: readonly CalendarEventTemplate[]): void {
  try {
    localStorage.setItem(CAL_TPL_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export interface WorkingHoursPref {
  readonly enabled: boolean;
  readonly startHour: number;
  readonly endHour: number;
}

const WORK_HOURS_KEY = "lm-mail:cal-working-hours:v1";

export function getWorkingHoursPref(): WorkingHoursPref {
  try {
    const raw = localStorage.getItem(WORK_HOURS_KEY);
    if (!raw) return { enabled: true, startHour: 9, endHour: 17 };
    const p = JSON.parse(raw) as Partial<WorkingHoursPref>;
    const startHour = Math.max(0, Math.min(22, Number(p.startHour ?? 9)));
    const endHour = Math.max(startHour + 1, Math.min(24, Number(p.endHour ?? 17)));
    return {
      enabled: p.enabled !== false,
      startHour: Number.isFinite(startHour) ? startHour : 9,
      endHour: Number.isFinite(endHour) ? endHour : 17,
    };
  } catch {
    return { enabled: true, startHour: 9, endHour: 17 };
  }
}

export function setWorkingHoursPref(next: WorkingHoursPref): void {
  try {
    localStorage.setItem(WORK_HOURS_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event("lm-working-hours-changed"));
  } catch {
    // ignore
  }
}

export type WeekStartDay = 0 | 1;

const WEEK_START_KEY = "lm-mail:cal-week-start:v1";

export function getWeekStartDayPref(): WeekStartDay {
  try {
    return localStorage.getItem(WEEK_START_KEY) === "1" ? 1 : 0;
  } catch {
    return 0;
  }
}

export function setWeekStartDayPref(day: WeekStartDay): void {
  try {
    localStorage.setItem(WEEK_START_KEY, String(day));
    window.dispatchEvent(new Event("lm-week-start-changed"));
  } catch {
    // ignore
  }
}

const HIDE_WEEKENDS_KEY = "lm-mail:cal-hide-weekends:v1";

export function getHideWeekendsPref(): boolean {
  try {
    return localStorage.getItem(HIDE_WEEKENDS_KEY) === "1";
  } catch {
    return false;
  }
}

export function setHideWeekendsPref(hide: boolean): void {
  try {
    localStorage.setItem(HIDE_WEEKENDS_KEY, hide ? "1" : "0");
    window.dispatchEvent(new Event("lm-hide-weekends-changed"));
  } catch {
    // ignore
  }
}

const LAST_MAIL_VIEW_KEY = "lm-mail:last-mail-view";

export type SavedMailView =
  | { kind: "unified"; unified: "all_inboxes" | "flagged" | "unread" | "vip" }
  | { kind: "mailbox"; mailboxId: number };

export function getLastMailViewPref(): SavedMailView | null {
  try {
    const raw = localStorage.getItem(LAST_MAIL_VIEW_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (
      obj.kind === "unified" &&
      (obj.unified === "all_inboxes" ||
        obj.unified === "flagged" ||
        obj.unified === "unread" ||
        obj.unified === "vip")
    ) {
      return { kind: "unified", unified: obj.unified };
    }
    if (
      obj.kind === "mailbox" &&
      typeof obj.mailboxId === "number" &&
      Number.isFinite(obj.mailboxId) &&
      obj.mailboxId > 0
    ) {
      return { kind: "mailbox", mailboxId: obj.mailboxId };
    }
    return null;
  } catch {
    return null;
  }
}

export function setLastMailViewPref(view: SavedMailView): void {
  try {
    localStorage.setItem(LAST_MAIL_VIEW_KEY, JSON.stringify(view));
  } catch {
    // ignore
  }
}

const ENABLED_SURFACES_KEY = "lm-mail:enabled-surfaces";

export type SurfaceKey = "mail" | "calendar" | "contacts" | "tasks" | "calls";

export interface EnabledSurfacesPref {
  readonly mail: boolean;
  readonly calendar: boolean;
  readonly contacts: boolean;
  readonly tasks: boolean;
  readonly calls: boolean;
}

export const SURFACE_ORDER: readonly SurfaceKey[] = [
  "mail",
  "calendar",
  "contacts",
  "tasks",
  "calls",
];

function normalizeEnabledSurfaces(raw: unknown): EnabledSurfacesPref {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mail = obj.mail !== false;
  const calendar = obj.calendar !== false;
  const contacts = obj.contacts !== false;
  const tasks = obj.tasks !== false;
  const calls = obj.calls !== false;
  if (!mail && !calendar && !contacts && !tasks && !calls) {
    return { mail: true, calendar: false, contacts: false, tasks: false, calls: false };
  }
  return { mail, calendar, contacts, tasks, calls };
}

export function getEnabledSurfacesPref(): EnabledSurfacesPref {
  try {
    const raw = localStorage.getItem(ENABLED_SURFACES_KEY);
    if (!raw) return { mail: true, calendar: true, contacts: true, tasks: true, calls: true };
    return normalizeEnabledSurfaces(JSON.parse(raw));
  } catch {
    return { mail: true, calendar: true, contacts: true, tasks: true, calls: true };
  }
}

export function setEnabledSurfacesPref(next: Partial<EnabledSurfacesPref>): EnabledSurfacesPref {
  const merged = normalizeEnabledSurfaces({ ...getEnabledSurfacesPref(), ...next });
  try {
    localStorage.setItem(ENABLED_SURFACES_KEY, JSON.stringify(merged));
    window.dispatchEvent(new Event("lm-surfaces-changed"));
  } catch {
    // ignore
  }
  return merged;
}

export function countEnabledSurfaces(p: EnabledSurfacesPref): number {
  return SURFACE_ORDER.reduce((acc, k) => acc + (p[k] ? 1 : 0), 0);
}

export function firstEnabledSurface(p: EnabledSurfacesPref): SurfaceKey {
  for (const k of SURFACE_ORDER) {
    if (p[k]) return k;
  }
  return "mail";
}
