import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { WindowControls, type WinAction } from "./WindowControls";
import { buttonLayout, callHost, modifierDefault, windowCommand } from "../lib/host";
import { matchShortcut } from "../lib/shortcuts";
import {
  formatHoldDuration,
  getAccountAliases,
  getAccountColoursMap,
  getAiEnabledPref,
  getComposeDefaultsPref,
  getComposeUiPrefs,
  getCryptoPrefs,
  getEmailTemplatesPref,
  getNamedSignatures,
  getPastePlainPref,
  getSnoozePresetsPref,
  getSpellcheckPref,
  getUndoHoldSecs,
  saveEmailTemplatesPref,
  setComposeUiPrefs,
  setPastePlainPref,
  setSpellcheckPref,
  type EmailTemplate,
  type NamedSignature,
} from "../lib/prefs";
import { markdownToSafeHtml } from "../lib/markdown";
import { evaluateComposeSafety } from "../lib/composeSafety";
import { computeFreeSlots, formatAvailabilityText } from "../lib/availability";
import { buildVideoCallUrl, getVideoProviderPref } from "../lib/videoCall";
import { fmtKeyCombo } from "../lib/menus";
import {
  amalgativeGetConfig,
  amalgativeOffloadAttachment,
  composeAndQueue,
  getJmapEnabled,
  getOAuthProviderConfig,
  listIdentities,
  loadOccurrences,
  sendJmapMail,
  loadBody,
  loadCryptoStatus,
  pickLocalPath,
  sendMicrosoftGraphMail,
  setFollowUp,
  setWindowTheme,
  suggestRecipients,
  type AmalgativeConfigDto,
  type CryptoKeyInfo,
  type IdentityDto,
} from "../lib/store";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { ComposeSeed } from "../ipc/ComposeSeed";
import type { RecipientSuggestion } from "../ipc/RecipientSuggestion";
import type { SavedDraft } from "../ipc/SavedDraft";

interface Recipient {
  readonly value: string;
  readonly ok: boolean;
}

interface AttachedFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly dataBase64: string;
  readonly contentId?: string;
}

interface InlineImageItem {
  readonly cid: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly dataBase64: string;
  readonly blobUrl: string;
}

interface DraftSnapshot {
  readonly recipients: readonly Recipient[];
  readonly cc: readonly Recipient[];
  readonly bcc: readonly Recipient[];
  readonly showCc: boolean;
  readonly showBcc: boolean;
  readonly showReplyTo: boolean;
  readonly replyTo: string;
  readonly showPriority: boolean;
  readonly priority: "normal" | "high" | "low";
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly richText: boolean;
  readonly attachments: readonly AttachedFile[];
  readonly inReplyTo: string | null;
  readonly references: readonly string[];
}

const EMOJI_CATEGORIES: readonly {
  readonly id: string;
  readonly label: string;
  readonly items: readonly string[];
}[] = [
  {
    id: "smileys",
    label: "Smileys",
    items: [
      "😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "😉",
      "😊", "😇", "🥰", "😍", "🤩", "😘", "😋", "😛", "😜", "🤔",
      "🤫", "🤭", "🤨", "😐", "😑", "😶", "😏", "😒", "🙄", "😬",
      "😌", "😴", "😔", "😕", "🙁", "😮", "😲", "😳", "🥺", "😢",
      "😭", "😤", "😠", "🤯", "🥳", "😎", "🤓", "🧐", "🤗", "🫠",
    ],
  },
  {
    id: "gestures",
    label: "Gestures",
    items: [
      "👍", "👎", "👌", "✌️", "🤞", "🤟", "🤘", "🤙", "👏", "🙌",
      "👐", "🤝", "🙏", "👋", "🤚", "✋", "🖐️", "💪", "🫶", "☝️",
      "👆", "👇", "👈", "👉", "🫡", "✍️", "👀", "🧠", "🗣️", "🤷",
    ],
  },
  {
    id: "hearts",
    label: "Hearts",
    items: [
      "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🤎", "💖",
      "💗", "💓", "💞", "💕", "💘", "💝", "❣️", "✨", "🌟", "⭐",
      "🔥", "💯", "🎉", "🎊", "🎈", "🎁", "🏆", "🥇", "🚀", "🌈",
    ],
  },
  {
    id: "work",
    label: "Work",
    items: [
      "📧", "📨", "📩", "📎", "📋", "📌", "📍", "📅", "📆", "⏰",
      "⏳", "💡", "📝", "📄", "📊", "📈", "📉", "💼", "💻", "🖥️",
      "📱", "☎️", "🔒", "🔑", "🛠️", "⚙️", "🔗", "🗂️", "✅", "❌",
      "⚠️", "ℹ️", "❓", "❗", "➡️", "⬅️", "⬆️", "⬇️", "🔄", "🎯",
    ],
  },
  {
    id: "nature",
    label: "Nature",
    items: [
      "☀️", "🌤️", "⛅", "🌧️", "⛈️", "❄️", "🌙", "🌸", "🌺", "🌻",
      "🌹", "🌿", "🍀", "🌲", "🌳", "🌴", "🍂", "🍁", "🌊", "⛰️",
      "🐶", "🐱", "🐼", "🦊", "🦁", "🐧", "🦉", "🐝", "🦋", "🐢",
      "☕", "🍵", "🍕", "🍔", "🥗", "🍎", "🍓", "🍰", "🍷", "🍺",
    ],
  },
] as const;

const HOLD_PRESETS: readonly { readonly label: string; readonly value: number | null }[] = [
  { label: "Default", value: null },
  { label: "Off", value: 0 },
  { label: "10s", value: 10 },
  { label: "30s", value: 30 },
  { label: "2m", value: 120 },
  { label: "5m", value: 300 },
] as const;

function buildMeetingIcsBase64(opts: {
  title: string;
  startLocal: string;
  endLocal: string;
  location: string;
  organizer: string;
  attendees: readonly string[];
}): string {
  const fmt = (isoLocal: string): string => {
    const ms = Date.parse(isoLocal);
    const d = Number.isFinite(ms) ? new Date(ms) : new Date(Date.now() + 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return (
      `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
      `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`
    );
  };
  const esc = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  const uid = `lm-${Date.now()}@amalgative.local`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Amalgative Mail//Compose//EN",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${fmt(new Date().toISOString())}`,
    `DTSTART:${fmt(opts.startLocal)}`,
    `DTEND:${fmt(opts.endLocal)}`,
    `SUMMARY:${esc(opts.title.trim() || "Meeting")}`,
    ...(opts.location.trim() ? [`LOCATION:${esc(opts.location.trim())}`] : []),
    `ORGANIZER:mailto:${opts.organizer.trim()}`,
    ...opts.attendees.map((a) => `ATTENDEE;RSVP=TRUE:mailto:${a.trim()}`),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const ics = lines.join("\r\n") + "\r\n";
  const bytes = new TextEncoder().encode(ics);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function defaultLocalDatetime(offsetMs: number): string {
  const d = new Date(Date.now() + offsetMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
const WARN_ATTACH_BYTES = 10 * 1024 * 1024;
const LOCAL_AUTOSAVE_MS = 5000;
const REMOTE_AUTOSAVE_MS = 30000;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 12288; // multiple of 3 so intermediate chunks have no padding
  let out = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    let bin = "";
    for (let j = 0; j < slice.length; j++) {
      bin += String.fromCharCode(slice[j]!);
    }
    out += btoa(bin);
  }
  return out;
}

type ComposeMode = "reply" | "reply_all" | "forward";

const isComposeMode = (v: string | null | undefined): v is ComposeMode =>
  v === "reply" || v === "reply_all" || v === "forward";

/** Deliberately permissive: this decides amber vs accent, not whether the user
 *  may send. §7 is explicit that an unresolvable address warns. */
const looksLikeAddress = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim());

const splitAddresses = (list: readonly string[]): Recipient[] =>
  list.map((value) => ({ value, ok: looksLikeAddress(value) }));

function RecipientField({
  id,
  label,
  recipients,
  raw,
  onRawChange,
  onChange,
  trailing,
}: {
  readonly id: string;
  readonly label: string;
  readonly recipients: readonly Recipient[];
  readonly raw: string;
  readonly onRawChange: (v: string) => void;
  readonly onChange: (next: readonly Recipient[]) => void;
  readonly trailing?: ReactNode;
}) {
  const [suggestions, setSuggestions] = useState<readonly RecipientSuggestion[]>([]);
  const [focused, setFocused] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [userNavigated, setUserNavigated] = useState(false);
  const optionRefs = useRef<(HTMLLIElement | null)[]>([]);

  const add = (v: string) => {
    const value = v.trim().replace(/[,;]$/, "");
    if (!value) return;
    onChange([...recipients, { value, ok: looksLikeAddress(value) }]);
  };

  const commitSuggestion = (s: RecipientSuggestion) => {
    const formatted =
      s.name && s.name.toLowerCase() !== s.addr.toLowerCase()
        ? `${s.name} <${s.addr}>`
        : s.addr;
    add(formatted);
    onRawChange("");
    setSuggestions([]);
    setActiveIdx(-1);
    setUserNavigated(false);
  };

  useEffect(() => {
    const q = raw.trim();
    if (!focused || !q) {
      setSuggestions([]);
      setActiveIdx(-1);
      setUserNavigated(false);
      return;
    }
    let active = true;
    const t = setTimeout(() => {
      void suggestRecipients(q, null, 6).then((items) => {
        if (!active) return;
        setSuggestions(items);
        if (items.length > 0 && !looksLikeAddress(q)) {
          setActiveIdx(0);
        } else {
          setActiveIdx(-1);
        }
        setUserNavigated(false);
      });
    }, 90);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [raw, focused]);

  useEffect(() => {
    if (activeIdx >= 0) {
      optionRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIdx]);

  const listOpen = focused && suggestions.length > 0;
  const listId = `${id}-ac-list`;

  return (
    <div className="cfield ac-anchor">
      <label htmlFor={id}>{label}{recipients.length >= 2 ? ` (${recipients.length})` : ""}</label>
      <span className="ctokens">
        {recipients.map((r, i) => (
          <span
            key={`${r.value}-${i}`}
            className={`rcpt${r.ok ? "" : " unresolved"}`}
            title={r.ok ? undefined : "This does not look like an address"}
          >
            {r.value}
            <span
              className="rcpt-x"
              role="button"
              tabIndex={0}
              aria-label={`Remove ${r.value}`}
              onClick={() => onChange(recipients.filter((_, n) => n !== i))}
            >
              <Icon name="close" size={9} />
            </span>
          </span>
        ))}
      </span>
      <input
        id={id}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={listOpen}
        aria-controls={listOpen ? listId : undefined}
        aria-activedescendant={
          listOpen && activeIdx >= 0 && suggestions[activeIdx]
            ? `${id}-ac-${activeIdx}`
            : undefined
        }
        value={raw}
        onFocus={() => setFocused(true)}
        onChange={(e) => onRawChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && suggestions.length > 0) {
            e.preventDefault();
            setUserNavigated(true);
            setActiveIdx((cur) => (cur + 1) % suggestions.length);
          } else if (e.key === "ArrowUp" && suggestions.length > 0) {
            e.preventDefault();
            setUserNavigated(true);
            setActiveIdx((cur) => (cur <= 0 ? suggestions.length - 1 : cur - 1));
          } else if (e.key === "Tab" && suggestions.length > 0 && activeIdx >= 0 && (userNavigated || !looksLikeAddress(raw.trim()))) {
            const pick = suggestions[activeIdx];
            if (pick) {
              e.preventDefault();
              commitSuggestion(pick);
            }
          } else if (e.key === "Enter") {
            e.preventDefault();
            const pick =
              activeIdx >= 0 && (userNavigated || !looksLikeAddress(raw.trim()))
                ? suggestions[activeIdx]
                : undefined;
            if (pick) {
              commitSuggestion(pick);
            } else {
              add(raw);
              onRawChange("");
              setSuggestions([]);
              setActiveIdx(-1);
              setUserNavigated(false);
            }
          } else if (e.key === "," || e.key === ";") {
            e.preventDefault();
            add(raw);
            onRawChange("");
            setSuggestions([]);
            setActiveIdx(-1);
            setUserNavigated(false);
          } else if (e.key === "Escape") {
            if (suggestions.length > 0) {
              e.preventDefault();
              setSuggestions([]);
              setActiveIdx(-1);
              setUserNavigated(false);
            }
          } else if (e.key === "Backspace" && !raw && recipients.length) {
            onChange(recipients.slice(0, -1));
          }
        }}
        onBlur={() => {
          setFocused(false);
          setSuggestions([]);
          setActiveIdx(-1);
          setUserNavigated(false);
          add(raw);
          onRawChange("");
        }}
      />
      {trailing}
      {listOpen && (
        <ul id={listId} className="ac-dropdown" role="listbox" aria-label={`${label} suggestions`}>
          {suggestions.map((s, idx) => (
            <li
              key={s.addr}
              id={`${id}-ac-${idx}`}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              className={`ac-option${idx === activeIdx ? " is-active" : ""}`}
              role="option"
              aria-selected={idx === activeIdx}
              onMouseEnter={() => {
                setActiveIdx(idx);
                setUserNavigated(true);
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                commitSuggestion(s);
              }}
            >
              <span>{s.name ? `${s.name} <${s.addr}>` : s.addr}</span>
              <span className="ac-tag">{s.isVip ? "VIP" : s.source}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * §7: compose is a separate WINDOW, not a sheet — "because the reference
 * behaviour is that composing does not block reading", and a sheet blocks by
 * construction. The Rust side opens this document with ?compose=1.
 */
/**
 * The three modes `tokens.css` knows. ⚠ Anything else is dropped rather than
 * applied: `data-theme` is written to the document element, and a value from a
 * URL is not a value this window chose.
 */
const THEMES = ["light", "dark", "oled"] as const;
type ComposeTheme = (typeof THEMES)[number];

const isTheme = (v: string | null | undefined): v is ComposeTheme =>
  !!v && (THEMES as readonly string[]).includes(v);

/**
 * ⚠⚠ APPLIED AT MODULE SCOPE, BEFORE REACT MOUNTS, AND THAT IS THE POINT.
 * `tokens.css` carries a pre-JS default *"so the first paint is not a flash of
 * the wrong theme"*; setting this from a `useEffect` would put the flash back,
 * because the effect runs after the first commit.
 * ❗ This window had NO theme at all until 2026-09-09: it mounts `<Compose/>`
 * rather than `<App/>`, where the theme state and the `data-theme` write both
 * live, and `:root:not([data-theme])` takes the DARK token set unconditionally
 * — so a user who chose Light and pressed New Message got a dark window, every
 * time, since the window was drawn. `LM_MAIL_THEME` being ignored here was the
 * symptom that got noticed, because a harness was watching it; the user-facing
 * half was not.
 */
function applyTheme(mode: ComposeTheme) {
  document.documentElement.setAttribute("data-theme", mode);
  void setWindowTheme(mode);
}

{
  // 1. The opener's choice, carried on the URL by `open_compose` so it is in
  //    force before the first paint.
  const fromUrl = new URLSearchParams(location.search).get("theme");
  if (isTheme(fromUrl)) applyTheme(fromUrl);

  // 2. `LM_MAIL_THEME`, which `main.rs` evaluates into EVERY window from
  //    `on_page_load`. ⚠ `main.tsx`'s stub only records into `__pendingTheme`;
  //    `App` drains it on mount and this window never did, so the value was
  //    written and dropped.
  const pending = window.__pendingTheme;
  if (isTheme(pending)) {
    applyTheme(pending);
    window.__pendingTheme = undefined;
  }

  // 3. And replace the recording stub, so an eval arriving AFTER this module
  //    has run still lands. `on_page_load` can fire either side of it.
  window.__setTheme = (m) => {
    if (isTheme(m)) applyTheme(m);
  };
}

export function Compose() {
  const [recipients, setRecipients] = useState<readonly Recipient[]>([]);
  const [raw, setRaw] = useState("");
  const [composeDefaults] = useState(() => getComposeDefaultsPref());
  const [cc, setCc] = useState<readonly Recipient[]>(() => {
    const def = getComposeDefaultsPref().autoCc.trim();
    return def ? splitAddresses(def.split(/[,;]/)) : [];
  });
  const [rawCc, setRawCc] = useState("");
  const [bcc, setBcc] = useState<readonly Recipient[]>(() => {
    const def = getComposeDefaultsPref().autoBcc.trim();
    return def ? splitAddresses(def.split(/[,;]/)) : [];
  });
  const [rawBcc, setRawBcc] = useState("");
  const [composeUiInit] = useState(() => getComposeUiPrefs());
  const [showCc, setShowCc] = useState(
    () => composeUiInit.showCc || getComposeDefaultsPref().autoCc.trim().length > 0,
  );
  const [showBcc, setShowBcc] = useState(
    () => composeUiInit.showBcc || getComposeDefaultsPref().autoBcc.trim().length > 0,
  );
  const [showReplyTo, setShowReplyTo] = useState(() => composeUiInit.showReplyTo);
  const [replyTo, setReplyTo] = useState("");
  const [acctColours, setAcctColours] = useState<Record<string, string>>(() => getAccountColoursMap());
  useEffect(() => {
    const sync = () => setAcctColours(getAccountColoursMap());
    window.addEventListener("lm-account-colours-changed", sync);
    return () => window.removeEventListener("lm-account-colours-changed", sync);
  }, []);
  const [showPriority, setShowPriority] = useState(() => composeUiInit.showPriority);
  const [priority, setPriority] = useState<"normal" | "high" | "low">("normal");
  const [showMeeting, setShowMeeting] = useState(() => composeUiInit.showMeeting);
  const [meetingTitle, setMeetingTitle] = useState("");
  const [meetingStart, setMeetingStart] = useState(() => defaultLocalDatetime(3600 * 1000));
  const [meetingEnd, setMeetingEnd] = useState(() => defaultLocalDatetime(2 * 3600 * 1000));
  const [meetingLocation, setMeetingLocation] = useState("");
  const [richText, setRichText] = useState(true);
  const [showTextBar, setShowTextBar] = useState(() => composeUiInit.showTextBar);
  const [fmtMoreOpen, setFmtMoreOpen] = useState(false);
  const [pastePlain, setPastePlain] = useState<boolean>(() => getPastePlainPref());
  const forcePlainPasteRef = useRef(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findMatchIdx, setFindMatchIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [subject, setSubject] = useState("");
  const [inReplyTo, setInReplyTo] = useState<string | null>(null);
  const [references, setReferences] = useState<readonly string[]>([]);
  const [seedMessageId, setSeedMessageId] = useState<number | null>(null);
  const [attachments, setAttachments] = useState<readonly AttachedFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const [templates, setTemplates] = useState<readonly EmailTemplate[]>(() =>
    getEmailTemplatesPref(),
  );
  const [tplName, setTplName] = useState("");
  const [tplFilter, setTplFilter] = useState("");
  const [cryptoMode, setCryptoMode] = useState<"pgp" | "smime">(() => getCryptoPrefs().protocol);
  const [cryptoSign, setCryptoSign] = useState<boolean>(() => getCryptoPrefs().signByDefault);
  const [cryptoEncrypt, setCryptoEncrypt] = useState(false);
  const [cryptoKeyId, setCryptoKeyId] = useState<string>(() => getCryptoPrefs().defaultKeyId);
  const [cryptoKeys, setCryptoKeys] = useState<readonly CryptoKeyInfo[]>([]);
  const [amCfg, setAmCfg] = useState<AmalgativeConfigDto | null>(null);
  const [graphEnabled, setGraphEnabled] = useState(false);
  const [sendViaGraph, setSendViaGraph] = useState(false);
  const [followUpDays, setFollowUpDays] = useState<number>(0);
  const [offloadBusy, setOffloadBusy] = useState(false);
  const [offloadNote, setOffloadNote] = useState("");
  const [requestReadReceipt, setRequestReadReceipt] = useState(false);
  const [selectedIdentityKey, setSelectedIdentityKey] = useState<string>("");
  const [dbIdentities, setDbIdentities] = useState<readonly IdentityDto[]>([]);
  const [spellcheckOn, setSpellcheckOn] = useState<boolean>(() => getSpellcheckPref());
  const [markdownMode, setMarkdownMode] = useState(false);
  const [mdText, setMdText] = useState("");
  const [mdPreview, setMdPreview] = useState(false);
  const [inlineImages, setInlineImages] = useState<readonly InlineImageItem[]>([]);
  const inlineImgInputRef = useRef<HTMLInputElement | null>(null);
  const inlineUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    const urls = inlineUrlsRef.current;
    return () => {
      for (const u of urls) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
    };
  }, []);

  useEffect(() => {
    void loadCryptoStatus().then((st) => {
      if (st) setCryptoKeys(st.keys);
    });
    void amalgativeGetConfig().then((cfg) => setAmCfg(cfg));
    void getOAuthProviderConfig().then((cfg) => {
      if (cfg?.microsoftGraphEnabled) setGraphEnabled(true);
    });
    void listIdentities().then((list) => setDbIdentities(list));
  }, []);

  const insertOffloadCard = (res: {
    filename: string;
    sizeBytes: number;
    sha256: string;
    downloadUrl: string;
  }) => {
    const sizeText = formatBytes(res.sizeBytes);
    const shortSha = res.sha256.slice(0, 12);
    const el = bodyRef.current;
    if (el) {
      if (richText) {
        const cardHtml = `<p style="padding:10px 12px;border:1px solid #d4d4d8;border-radius:6px;background:#f8fafc;"><strong>Shared file:</strong> ${res.filename} (${sizeText})<br><a href="${res.downloadUrl}">${res.downloadUrl}</a><br><small>SHA-256: ${shortSha}…</small></p>`;
        el.innerHTML = `${el.innerHTML}${cardHtml}`;
      } else {
        const textCard = `\n\nShared file: ${res.filename} (${sizeText})\nDownload: ${res.downloadUrl}\nSHA-256: ${shortSha}…\n`;
        el.innerText = `${el.innerText}${textCard}`;
      }
    }
    markDirty();
  };

  const offloadChip = async (idx: number, a: AttachedFile) => {
    setOffloadBusy(true);
    setOffloadNote("");
    try {
      const res = await amalgativeOffloadAttachment({
        filename: a.filename,
        contentType: a.mimeType,
        contentBase64: a.dataBase64,
        targetKind: "mail-share",
        targetId: "",
      });
      setAttachments((xs) => xs.filter((_, n) => n !== idx));
      insertOffloadCard(res);
      setOffloadNote(`Offloaded ${a.filename} — download link added to message.`);
    } catch (e) {
      setOffloadNote(`Offload failed: ${String(e)}`);
    } finally {
      setOffloadBusy(false);
    }
  };

  const offloadFromDisk = async () => {
    setOffloadBusy(true);
    setOffloadNote("");
    try {
      const picked = await pickLocalPath("file", "Select file to offload to Amalgative Server");
      if (!picked) {
        setOffloadBusy(false);
        return;
      }
      const res = await amalgativeOffloadAttachment({
        filePath: picked,
        targetKind: "mail-share",
        targetId: "",
      });
      insertOffloadCard(res);
      setOffloadNote(`Uploaded ${res.filename} to Amalgative Server — link inserted.`);
    } catch (e) {
      setOffloadNote(`Offload failed: ${String(e)}`);
    } finally {
      setOffloadBusy(false);
    }
  };
  const [undo, setUndo] = useState<{
    opId: number;
    remaining: number;
    scheduledAt?: number;
    snapshot: DraftSnapshot;
  } | null>(null);
  const [openPopover, setOpenPopover] = useState<
    null | "schedule" | "emoji" | "options" | "templates" | "ai"
  >(null);
  const [perMessageHoldSecs, setPerMessageHoldSecs] = useState<number | null>(null);
  const [customSendAt, setCustomSendAt] = useState(() => defaultLocalDatetime(3600 * 1000));
  const [emojiTab, setEmojiTab] = useState("smileys");
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("lm-mail:recent-emojis:v1");
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === "string").slice(0, 8)
        : [];
    } catch {
      return [];
    }
  });
  const [emojiQuery, setEmojiQuery] = useState("");
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const mdAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [aiEnabled] = useState<boolean>(() => getAiEnabledPref());
  const [namedSigs, setNamedSigs] = useState<readonly NamedSignature[]>([]);
  const [activeSigId, setActiveSigId] = useState<string>("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // ⚠⚠ The account is FETCHED, not assumed. This window showed a hard-coded
  // "Lucas Rose <lucas@me.com>" from the day it was drawn — placeholder text in
  // the one field that decides who a message comes from.
  const [accounts, setAccounts] = useState<readonly AccountStatus[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const preferredAccountIdRef = useRef<string | null>(null);
  const [status, setStatus] = useState("Draft saved");
  const [sending, setSending] = useState(false);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [savedDrafts, setSavedDrafts] = useState<readonly SavedDraft[]>([]);
  const [revOpen, setRevOpen] = useState(false);
  const [draftRevs, setDraftRevs] = useState<
    { ts: number; subject: string; bodyPlain: string; bodyHtml: string | null; richText: boolean }[]
  >([]);
  const [lastDiscarded, setLastDiscarded] = useState<{
    subject: string;
    bodyPlain: string;
    bodyHtml: string | null;
    richText: boolean;
  } | null>(() => {
    try {
      const raw = localStorage.getItem("lm-mail:last-discarded-draft:v1");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [dirtyTick, setDirtyTick] = useState(0);
  const [safetyWarnings, setSafetyWarnings] = useState<readonly string[]>([]);
  const lastRemoteSyncRef = useRef<number>(0);
  // ⚠ A ref, not state. The body is `contentEditable`, and making React own its
  // children fights the browser over the caret on every keystroke.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const markDirty = useCallback(() => {
    setSafetyWarnings([]);
    setDirtyTick((n) => n + 1);
  }, []);

  const slashItems = useMemo(() => {
    if (slashQuery === null) return [] as { id: string; label: string; hint: string; text: string }[];
    const q = slashQuery.toLowerCase();
    const now = new Date();
    const builtins = [
      {
        id: "builtin-date",
        label: "/date",
        hint: "Insert today's date",
        text: now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
      },
      {
        id: "builtin-today",
        label: "/today",
        hint: "Insert ISO date (YYYY-MM-DD)",
        text: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
      },
      {
        id: "builtin-time",
        label: "/time",
        hint: "Insert current time",
        text: now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
      },
    ];
    const tplItems = getEmailTemplatesPref().map((tpl) => ({
      id: `tpl-${tpl.id}`,
      label: `/${tpl.name.toLowerCase().replace(/\s+/g, "-")}`,
      hint: tpl.category ? `[${tpl.category}] ${tpl.name}` : tpl.name,
      text: tpl.body,
    }));
    const all = [...builtins, ...tplItems];
    return q ? all.filter((it) => it.label.includes(q) || it.hint.toLowerCase().includes(q)) : all;
  }, [slashQuery]);

  const detectSlash = useCallback(() => {
    if (markdownMode) {
      const el = mdAreaRef.current;
      if (!el) return setSlashQuery(null);
      const before = el.value.slice(0, el.selectionStart ?? el.value.length);
      const m = /(?:^|\s)\/([a-z0-9_-]{0,24})$/i.exec(before);
      if (m) {
        setSlashQuery(m[1] ?? "");
        setSlashIdx(0);
      } else {
        setSlashQuery(null);
      }
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !bodyRef.current?.contains(sel.anchorNode)) {
      setSlashQuery(null);
      return;
    }
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) {
      setSlashQuery(null);
      return;
    }
    const before = (node.textContent ?? "").slice(0, sel.anchorOffset);
    const m = /(?:^|\s)\/([a-z0-9_-]{0,24})$/i.exec(before);
    if (m) {
      setSlashQuery(m[1] ?? "");
      setSlashIdx(0);
    } else {
      setSlashQuery(null);
    }
  }, [markdownMode]);

  const applySlashItem = useCallback(
    (item: { text: string }) => {
      const tokenLen = (slashQuery ?? "").length + 1;
      setSlashQuery(null);
      if (markdownMode) {
        const el = mdAreaRef.current;
        if (!el) return;
        const pos = el.selectionStart ?? el.value.length;
        const start = Math.max(0, pos - tokenLen);
        const next = el.value.slice(0, start) + item.text + el.value.slice(pos);
        setMdText(next);
        markDirty();
        requestAnimationFrame(() => {
          el.focus();
          const nextPos = start + item.text.length;
          el.setSelectionRange(nextPos, nextPos);
        });
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const node = sel.anchorNode;
      if (node && node.nodeType === Node.TEXT_NODE) {
        const pos = sel.anchorOffset;
        const start = Math.max(0, pos - tokenLen);
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, pos);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand("insertText", false, item.text);
        markDirty();
      }
    },
    [slashQuery, markdownMode, markDirty],
  );

  const account =
    accounts.find((a) => String(a.id) === selectedAccountId) ?? accounts[0];

  // ⚠⚠ ADDED 2026-08-19, after looking at this window on the viewport rig.
  // It runs `decorations: false` like the main one, drew NO window controls,
  // and mounts `<Compose/>` rather than `<App/>` — so §12's `⌘W` handler,
  // which lives in App, never existed here either. **The window could not be
  // closed by any means the app provided**; only the window manager's own
  // Alt+F4 got out of it, and a desktop is not obliged to offer one.
  //
  // Invisible to the matrix by construction: it runs headless, and the compose
  // window is checked for RENDERING, not for what it renders. Found by looking,
  // which is now the third user-visible defect found that way and none other.
  const [wm, setWm] = useState<{ side: string; order: readonly string[] }>({
    side: "right",
    order: ["minimise", "maximise", "close"],
  });
  const [modifier, setModifier] = useState<"ctrl" | "super">("ctrl");

  useEffect(() => {
    void (async () => {
      const [layoutInfo, mod] = await Promise.all([buttonLayout(), modifierDefault()]);
      setWm({ side: layoutInfo.side, order: layoutInfo.order });
      setModifier(mod);
    })();
  }, []);

  const onWindowAction = useCallback((a: WinAction) => {
    void windowCommand(a);
  }, []);

  // The compose window's liveness signal — the self-test deliberately does not
  // run here, because two windows reporting would give the matrix two verdicts
  // for one launch.
  //
  // ⚠ It reports the window-control COUNT, so "this window can be closed" is
  // gated on all nine images rather than being something somebody looked at
  // once. It shipped un-closable precisely because nothing checked: the matrix
  // asserted the window RENDERED and never what it rendered.
  //
  // ⚠⚠ Reported from an EFFECT, which runs after commit. The first version
  // fired from `main.tsx` inside `requestAnimationFrame` and reported
  // `controls=0` for a window whose controls were visible in a screenshot —
  // React 19 commits asynchronously, so the DOM was not there yet.
  useEffect(() => {
    const tauri = (window as unknown as {
      __TAURI__?: { core?: { invoke: (c: string, a?: unknown) => Promise<unknown> } };
    }).__TAURI__;
    void tauri?.core?.invoke("compose_ready", {
      webkit: /AppleWebKit\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? "?",
      controls: document.querySelectorAll("#wincontrols .wc").length,
      // ⚠ Read back off the DOCUMENT rather than reported from the value this
      // module applied. A theme that was computed and not applied is exactly
      // the bug this window had, and an intent-based report would have called
      // it fixed.
      theme: document.documentElement.getAttribute("data-theme") ?? "none",
    });
  }, []);

  // 03 §11's accounts are the only source of a From address.
  useEffect(() => {
    void (async () => {
      const all = await callHost<AccountStatus[]>("account_status");
      // ⚠ Only ENABLED ones. A paused account cannot send, and offering it
      // as the sender would fail at dispatch rather than here.
      const enabled = (all ?? []).filter((a) => a.enabled);
      setAccounts(enabled);
      const pref = preferredAccountIdRef.current;
      const match = pref ? enabled.find((a) => String(a.id) === pref) : undefined;
      if (match) {
        setSelectedAccountId(String(match.id));
      } else if (enabled[0]) {
        setSelectedAccountId(String(enabled[0].id));
      }
      const drafts = await callHost<SavedDraft[]>("list_drafts");
      if (drafts) {
        setSavedDrafts(drafts);
        try {
          const wantIdRaw = localStorage.getItem("lm-mail:compose-draft-id");
          if (wantIdRaw) {
            localStorage.removeItem("lm-mail:compose-draft-id");
            const wantId = Number(wantIdRaw);
            const found = drafts.find((d) => Number(d.id) === wantId);
            if (found) {
              setDraftId(Number(found.id));
              setRecipients(splitAddresses(found.to));
              setCc(splitAddresses(found.cc));
              setBcc(splitAddresses(found.bcc));
              setShowCc(found.cc.length > 0);
              setShowBcc(found.bcc.length > 0);
              setSubject(found.subject);
              setRichText(found.richText);
              setInReplyTo(found.inReplyTo);
              setReferences(found.references);
              if (bodyRef.current) {
                if (found.richText && found.bodyHtml) bodyRef.current.innerHTML = found.bodyHtml;
                else bodyRef.current.innerText = found.bodyPlain;
              }
              setStatus("Draft resumed");
            }
          }
        } catch {
          // ignore
        }
      }
    })();
  }, []);

  useEffect(() => {
    if (!account) return;
    let active = true;
    const saved = getNamedSignatures(String(account.id));
    if (saved.length > 0) {
      setNamedSigs(saved);
      const def = saved.find((s) => s.isDefault) ?? saved[0]!;
      setActiveSigId(def.id);
      if (dirtyTick === 0 && draftId === null && bodyRef.current && bodyRef.current.innerText.trim().length === 0 && def.text.trim()) {
        if (richText) {
          const esc = (s: string) =>
            s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          const sigHtml = def.text
            .split(/\r?\n/)
            .map((line) => `<div>${line ? esc(line) : "<br>"}</div>`)
            .join("");
          bodyRef.current.innerHTML = `<div><br></div><div><br></div><div>-- </div>${sigHtml}`;
        } else {
          bodyRef.current.innerText = `\n\n-- \n${def.text}`;
        }
      }
      return;
    }
    setNamedSigs([]);
    setActiveSigId("");
    void callHost<string | null>("get_signature", {
      accountId: Number(account.id),
    }).then((sig) => {
      if (!active || !sig || !sig.trim()) return;
      if (dirtyTick > 0 || draftId !== null) return;
      if (!bodyRef.current || bodyRef.current.innerText.trim().length > 0) return;
      if (richText) {
        const esc = (s: string) =>
          s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const sigHtml = sig
          .split(/\r?\n/)
          .map((line) => `<div>${line ? esc(line) : "<br>"}</div>`)
          .join("");
        bodyRef.current.innerHTML = `<div><br></div><div><br></div><div>-- </div>${sigHtml}`;
      } else {
        bodyRef.current.innerText = `\n\n-- \n${sig}`;
      }
    });
    return () => {
      active = false;
    };
  }, [account, dirtyTick, draftId, richText]);

  const applySignatureChoice = useCallback(
    (sigId: string) => {
      setActiveSigId(sigId);
      if (!bodyRef.current) return;
      const chosen = namedSigs.find((s) => s.id === sigId);
      const nextText = chosen?.text ?? "";
      const markerIdx = bodyRef.current.innerText.lastIndexOf("\n-- \n");
      const base = markerIdx >= 0 ? bodyRef.current.innerText.slice(0, markerIdx) : bodyRef.current.innerText.trimEnd();
      if (richText) {
        const esc = (s: string) =>
          s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const baseHtml = base
          .split(/\r?\n/)
          .map((line) => `<div>${line ? esc(line) : "<br>"}</div>`)
          .join("");
        const sigHtml = nextText.trim()
          ? `<div><br></div><div>-- </div>` +
            nextText
              .split(/\r?\n/)
              .map((line) => `<div>${line ? esc(line) : "<br>"}</div>`)
              .join("")
          : "";
        bodyRef.current.innerHTML = baseHtml + sigHtml;
      } else {
        bodyRef.current.innerText = nextText.trim() ? `${base}\n\n-- \n${nextText}` : base;
      }
      markDirty();
    },
    [namedSigs, richText, markDirty],
  );

  const loadSeed = useCallback(async (mode: ComposeMode, messageId: number) => {
    const seed = await callHost<ComposeSeed | null>("prepare_compose", {
      messageId,
      mode,
    });
    if (!seed) return;
    const pref = String(seed.accountId);
    preferredAccountIdRef.current = pref;
    setSelectedAccountId(pref);
    setRecipients(splitAddresses(seed.to));
    setRaw("");
    const autoCcRaw = composeDefaults.autoCc.trim()
      ? composeDefaults.autoCc.split(/[,;]/)
      : [];
    const autoBccList = composeDefaults.autoBcc.trim()
      ? splitAddresses(composeDefaults.autoBcc.split(/[,;]/))
      : [];
    const mergedCc = splitAddresses([...seed.cc, ...autoCcRaw]);
    setCc(mergedCc);
    setRawCc("");
    setBcc(autoBccList);
    setRawBcc("");
    setShowCc(mergedCc.length > 0);
    setShowBcc(autoBccList.length > 0);
    setSeedMessageId(messageId);
    setSubject(seed.subject);
    setInReplyTo(seed.inReplyTo);
    setReferences(seed.references);
    if (mode === "reply" || mode === "reply_all") {
      void Promise.all([loadBody(messageId, false), listIdentities()]).then(([origBody, ids]) => {
        if (!origBody || ids.length === 0) return;
        const addrText = [origBody.toAddrs, origBody.ccAddrs].filter(Boolean).join(" ");
        const matches = addrText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
        const targetEmails = new Set(matches.map((m) => m.toLowerCase()));
        const match = ids.find((row) => targetEmails.has(row.email.trim().toLowerCase()));
        if (match) {
          setSelectedIdentityKey(`db:${match.id}`);
          setSelectedAccountId(String(match.accountId));
          if (match.replyTo) {
            setReplyTo(match.replyTo);
            setShowReplyTo(true);
          }
        }
      });
    }
    let initialBody = seed.body;
    try {
      const quickPrefix = localStorage.getItem("lm-mail:compose-quick-prefix");
      if (quickPrefix) {
        localStorage.removeItem("lm-mail:compose-quick-prefix");
        initialBody = `${quickPrefix.trimEnd()}\n\n${seed.body}`;
      }
    } catch {
      // ignore
    }
    const cDef = getComposeDefaultsPref();
    if (!cDef.omitSignatureOnReply && !initialBody.includes("\n-- \n")) {
      const savedSigs = getNamedSignatures(String(seed.accountId));
      const defSig = savedSigs.find((s) => s.isDefault) ?? savedSigs[0];
      let sigTxt = defSig?.text.trim() ?? "";
      if (!sigTxt) {
        const fetched = await callHost<string | null>("get_signature", {
          accountId: Number(seed.accountId),
        }).catch(() => null);
        sigTxt = (fetched ?? "").trim();
      }
      if (sigTxt) {
        initialBody =
          cDef.signaturePlacement === "below"
            ? `${initialBody.trimEnd()}\n\n-- \n${sigTxt}`
            : `\n\n-- \n${sigTxt}\n\n${initialBody.trimStart()}`;
      }
    }
    if (bodyRef.current) {
      bodyRef.current.innerText = initialBody;
    }
    if (mode === "forward") {
      document.getElementById("c-to")?.focus();
    } else if (bodyRef.current) {
      bodyRef.current.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.setStart(bodyRef.current, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }, []);

  useEffect(() => {
    window.__loadComposeSeed = (mode, messageId) => {
      void loadSeed(mode, messageId);
    };
    const params = new URLSearchParams(location.search);
    const mode = params.get("mode");
    const replyTo = Number(params.get("replyTo"));
    if (isComposeMode(mode) && Number.isInteger(replyTo) && replyTo > 0) {
      void loadSeed(mode, replyTo);
    } else {
      try {
        const preMailto = localStorage.getItem("lm-mail:compose-mailto");
        if (preMailto) {
          localStorage.removeItem("lm-mail:compose-mailto");
          const parsed = JSON.parse(preMailto) as {
            to?: string[];
            cc?: string[];
            bcc?: string[];
            subject?: string;
            body?: string;
          };
          if (parsed.to && parsed.to.length > 0) setRecipients(splitAddresses(parsed.to));
          if (parsed.cc && parsed.cc.length > 0) {
            setCc(splitAddresses(parsed.cc));
            setShowCc(true);
          }
          if (parsed.bcc && parsed.bcc.length > 0) {
            setBcc(splitAddresses(parsed.bcc));
            setShowBcc(true);
          }
          if (typeof parsed.subject === "string" && parsed.subject) setSubject(parsed.subject);
          if (typeof parsed.body === "string" && parsed.body && bodyRef.current) {
            bodyRef.current.innerText = parsed.body;
          }
        }
        const preEml = localStorage.getItem("lm-mail:compose-eml-forward");
        if (preEml) {
          localStorage.removeItem("lm-mail:compose-eml-forward");
          const parsed = JSON.parse(preEml) as {
            subject?: string;
            attachment?: AttachedFile;
          };
          if (typeof parsed.subject === "string" && parsed.subject) setSubject(parsed.subject);
          if (parsed.attachment && parsed.attachment.filename && parsed.attachment.dataBase64) {
            setAttachments((prev) => [...prev, parsed.attachment!]);
          }
        }
        const preTo = localStorage.getItem("lm-mail:compose-to");
        if (preTo) {
          localStorage.removeItem("lm-mail:compose-to");
          setRecipients(
            splitAddresses(
              preTo
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean),
            ),
          );
        }
      } catch {
        // ignore
      }
    }
  }, [loadSeed]);

  const addFiles = useCallback(
    async (files: FileList | readonly File[] | null) => {
      if (!files || files.length === 0) return;
      let total = attachments.reduce((sum, a) => sum + a.size, 0);
      const added: AttachedFile[] = [];
      for (const f of Array.from(files)) {
        if (total + f.size > MAX_ATTACH_BYTES) {
          setStatus("Attachments exceed the 25 MB limit");
          break;
        }
        const buf = new Uint8Array(await f.arrayBuffer());
        total += buf.byteLength;
        added.push({
          filename: f.name || "attachment.bin",
          mimeType: f.type || "application/octet-stream",
          size: buf.byteLength,
          dataBase64: bytesToBase64(buf),
        });
      }
      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added]);
      }
    },
    [attachments],
  );

  const insertInlineImages = useCallback(
    async (files: readonly File[]) => {
      const imgs = files.filter((f) => f.type.startsWith("image/") && !f.type.includes("svg"));
      if (imgs.length === 0) return false;
      let total =
        attachments.reduce((s, a) => s + a.size, 0) +
        inlineImages.reduce((s, a) => s + a.size, 0);
      const added: InlineImageItem[] = [];
      for (const f of imgs) {
        if (total + f.size > MAX_ATTACH_BYTES) {
          setStatus("Attachments exceed the 25 MB limit");
          break;
        }
        const buf = new Uint8Array(await f.arrayBuffer());
        total += buf.byteLength;
        const cid = `lm-inline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@amalgative.local`;
        const blobUrl = URL.createObjectURL(f);
        inlineUrlsRef.current.push(blobUrl);
        added.push({
          cid,
          filename: f.name || "image.png",
          mimeType: f.type || "image/png",
          size: buf.byteLength,
          dataBase64: bytesToBase64(buf),
          blobUrl,
        });
      }
      if (added.length === 0) return false;
      setInlineImages((prev) => [...prev, ...added]);
      if (bodyRef.current && !markdownMode) {
        bodyRef.current.focus();
        for (const img of added) {
          const el = document.createElement("img");
          el.src = img.blobUrl;
          el.alt = img.filename;
          el.dataset.lmCid = img.cid;
          el.style.maxWidth = "100%";
          el.style.height = "auto";
          el.style.borderRadius = "4px";
          bodyRef.current.appendChild(el);
        }
        markDirty();
      }
      return true;
    },
    [attachments, inlineImages, markdownMode, markDirty],
  );

  useEffect(() => {
    if (!undo) return;
    if (undo.remaining <= 0) {
      setUndo(null);
      setStatus("Queued to send");
      return;
    }
    const timer = setTimeout(() => {
      setUndo((u) => (u ? { ...u, remaining: u.remaining - 1 } : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [undo]);

  const cancelUndo = useCallback(async () => {
    if (!undo) return;
    const current = undo;
    const cancelled = await callHost<boolean>("cancel_submission", {
      opId: current.opId,
      saveAsDraft: false,
    });
    setUndo(null);
    if (!cancelled) {
      setStatus("Too late to recall \u2014 already sending");
      return;
    }
    const s = current.snapshot;
    setRecipients(s.recipients);
    setRaw("");
    setCc(s.cc);
    setRawCc("");
    setBcc(s.bcc);
    setRawBcc("");
    setShowCc(s.showCc);
    setShowBcc(s.showBcc);
    setShowReplyTo(s.showReplyTo);
    setReplyTo(s.replyTo);
    setShowPriority(s.showPriority);
    setPriority(s.priority);
    setSubject(s.subject);
    setRichText(s.richText);
    setAttachments(s.attachments);
    setInReplyTo(s.inReplyTo);
    setReferences(s.references);
    if (bodyRef.current) {
      if (s.richText) bodyRef.current.innerHTML = s.html;
      else bodyRef.current.innerText = s.text;
    }
    setStatus("Message recalled");
    markDirty();
  }, [undo, markDirty]);

  const sendNowFromUndo = useCallback(async () => {
    if (!undo) return;
    const current = undo;
    const sent = await callHost<boolean>("send_submission_now", {
      opId: current.opId,
    });
    setUndo(null);
    setStatus(sent ? "Queued to send" : "Already sending");
  }, [undo]);

  const saveCurrentDraft = useCallback(
    async (syncRemote: boolean) => {
      if (!account || sending || undo) return;
      const flush = (list: readonly Recipient[], r: string) => {
        const pending = r.trim().replace(/[,;]$/, "");
        return [...list.map((x) => x.value), ...(pending ? [pending] : [])];
      };
      const toList = flush(recipients, raw);
      const ccList = flush(cc, rawCc);
      const bccList = flush(bcc, rawBcc);
      const plainBody = bodyRef.current?.innerText ?? "";
      const htmlBody = richText ? (bodyRef.current?.innerHTML ?? "") : null;
      if (
        toList.length === 0 &&
        ccList.length === 0 &&
        bccList.length === 0 &&
        !subject.trim() &&
        !plainBody.trim()
      ) {
        return;
      }
      try {
        const id = await callHost<number>("save_draft", {
          draftId,
          accountId: Number(account.id),
          from: account.email,
          to: toList,
          cc: ccList,
          bcc: bccList,
          subject,
          bodyPlain: plainBody,
          bodyHtml: htmlBody && htmlBody.trim() ? htmlBody : null,
          richText,
          inReplyTo,
          references,
          syncRemote,
        });
        if (id !== undefined) {
          setDraftId(Number(id));
          setStatus(syncRemote ? "Draft synced" : "Draft saved");
          if (syncRemote) {
            lastRemoteSyncRef.current = Date.now();
          }
          setDraftRevs((prev) => {
            const top = prev[0];
            if (top && top.subject === subject && top.bodyPlain === plainBody) return prev;
            const next = [
              { ts: Date.now(), subject, bodyPlain: plainBody, bodyHtml: htmlBody, richText },
              ...prev,
            ].slice(0, 5);
            try {
              localStorage.setItem(`lm-mail:draft-revs:${String(id)}`, JSON.stringify(next));
            } catch {
              // ignore
            }
            return next;
          });
        }
      } catch (e) {
        setStatus(String(e));
      }
    },
    [
      account,
      bcc,
      cc,
      draftId,
      inReplyTo,
      raw,
      rawBcc,
      rawCc,
      recipients,
      references,
      richText,
      sending,
      subject,
      undo,
    ],
  );

  useEffect(() => {
    if (dirtyTick === 0 || undo || sending) return;
    const t = setTimeout(() => void saveCurrentDraft(false), LOCAL_AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [dirtyTick, undo, sending, saveCurrentDraft]);

  useEffect(() => {
    if (dirtyTick === 0 || undo || sending) return;
    const delay =
      lastRemoteSyncRef.current === 0
        ? REMOTE_AUTOSAVE_MS
        : Math.max(1000, REMOTE_AUTOSAVE_MS - (Date.now() - lastRemoteSyncRef.current));
    const t = setTimeout(() => void saveCurrentDraft(true), delay);
    return () => clearTimeout(t);
  }, [dirtyTick, undo, sending, saveCurrentDraft]);

  const resumeDraft = useCallback((d: SavedDraft) => {
    const acc = String(d.accountId);
    preferredAccountIdRef.current = acc;
    setSelectedAccountId(acc);
    setRecipients(splitAddresses(d.to));
    setRaw("");
    setCc(splitAddresses(d.cc));
    setRawCc("");
    setBcc(splitAddresses(d.bcc));
    setRawBcc("");
    setShowCc(d.cc.length > 0);
    setShowBcc(d.bcc.length > 0);
    setSubject(d.subject);
    setRichText(d.richText);
    setInReplyTo(d.inReplyTo);
    setReferences(d.references);
    if (bodyRef.current) {
      if (d.richText && d.bodyHtml) bodyRef.current.innerHTML = d.bodyHtml;
      else bodyRef.current.innerText = d.bodyPlain;
    }
    setDraftId(Number(d.id));
    try {
      const rawRevs = localStorage.getItem(`lm-mail:draft-revs:${String(d.id)}`);
      const parsed = rawRevs ? (JSON.parse(rawRevs) as unknown) : [];
      setDraftRevs(Array.isArray(parsed) ? parsed : []);
    } catch {
      setDraftRevs([]);
    }
    setRevOpen(false);
    setDirtyTick(0);
    setStatus("Draft loaded");
  }, []);

  const discardDraft = useCallback(async () => {
    const snapPlain = bodyRef.current?.innerText ?? "";
    const snapHtml = richText ? (bodyRef.current?.innerHTML ?? "") : null;
    if (subject.trim() || snapPlain.trim()) {
      const disc = { subject, bodyPlain: snapPlain, bodyHtml: snapHtml, richText };
      setLastDiscarded(disc);
      try {
        localStorage.setItem("lm-mail:last-discarded-draft:v1", JSON.stringify(disc));
      } catch {
        // ignore
      }
    }
    if (draftId !== null) {
      const removedId = draftId;
      await callHost<boolean>("delete_draft", { draftId: removedId });
      setSavedDrafts((xs) => xs.filter((d) => Number(d.id) !== removedId));
    }
    setRecipients([]);
    setRaw("");
    setCc([]);
    setRawCc("");
    setBcc([]);
    setRawBcc("");
    setSubject("");
    setAttachments([]);
    setInReplyTo(null);
    setReferences([]);
    if (bodyRef.current) {
      bodyRef.current.innerHTML = "";
    }
    setDraftId(null);
    setDraftRevs([]);
    setRevOpen(false);
    setDirtyTick(0);
    setStatus("Draft discarded");
  }, [draftId, subject, richText]);

  const send = useCallback(
    async (skipSafety = false, sendAtUnix?: number) => {
      if (sending) return;
      // ⚠ Whatever is still in the input counts as a recipient. Requiring the
      // user to press Enter first loses the address they just typed, silently.
      const flush = (list: readonly Recipient[], r: string) => {
        const pending = r.trim().replace(/[,;]$/, "");
        return [...list.map((x) => x.value), ...(pending ? [pending] : [])];
      };
      const toList = flush(recipients, raw);
      const ccList = flush(cc, rawCc);
      const bccList = flush(bcc, rawBcc);
      if (!account) {
        setStatus("No account is set up to send from");
        return;
      }
      if (toList.length + ccList.length + bccList.length === 0) {
        setStatus("Add at least one recipient");
        return;
      }
      const hasRichFormatting = (html: string): boolean =>
        /<(b|strong|i|em|u|s|strike|a|ul|ol|li|blockquote|h[1-6]|font|img|table|hr|pre|code)\b|style\s*=/i.test(
          html,
        );
      const plainBody = markdownMode ? mdText : (bodyRef.current?.innerText ?? "");
      let htmlBody: string | null = markdownMode
        ? markdownToSafeHtml(mdText)
        : richText
          ? (bodyRef.current?.innerHTML ?? "")
          : null;
      if (htmlBody && inlineImages.length > 0) {
        for (const img of inlineImages) {
          htmlBody = htmlBody.split(img.blobUrl).join(`cid:${img.cid}`);
        }
        htmlBody = htmlBody.replace(/\s+data-lm-cid="[^"]*"/g, "");
      }
      if (
        !markdownMode &&
        richText &&
        inlineImages.length === 0 &&
        htmlBody &&
        !hasRichFormatting(htmlBody)
      ) {
        htmlBody = null;
      }
      const identityOptions = accounts.flatMap((a) => {
        const key = String(a.id);
        const dn = a.displayName?.trim() ?? "";
        const primary = {
          key: `primary:${key}`,
          acct: a,
          fromHeader: dn && dn.toLowerCase() !== a.email.toLowerCase() ? `${dn} <${a.email}>` : a.email,
          fromEmail: a.email,
        };
        const aliases = getAccountAliases(key).map((al) => ({
          key: `alias:${key}:${al.id}`,
          acct: a,
          fromHeader: al.name ? `${al.name} <${al.email}>` : al.email,
          fromEmail: al.email,
        }));
        const dbRows = dbIdentities
          .filter((r) => String(r.accountId) === key)
          .map((r) => ({
            key: `db:${r.id}`,
            acct: a,
            fromHeader: r.displayName ? `${r.displayName} <${r.email}>` : r.email,
            fromEmail: r.email,
          }));
        return [primary, ...dbRows, ...aliases];
      });
      const chosenIdentity =
        identityOptions.find((x) => x.key === selectedIdentityKey) ??
        identityOptions.find((x) => x.acct.id === account.id);
      const fromHeader = chosenIdentity?.fromHeader ?? account.email;
      const fromEmail = chosenIdentity?.fromEmail ?? account.email;
      if (!skipSafety) {
        const warnings = evaluateComposeSafety({
          fromEmail,
          recipients: [...toList, ...ccList, ...bccList],
          plainBody,
          attachmentCount: attachments.length + inlineImages.length,
          subject,
        });
        if (warnings.length > 0) {
          setSafetyWarnings(warnings);
          setStatus("Review warning before sending");
          return;
        }
      }
      setSafetyWarnings([]);
    const snapshot: DraftSnapshot = {
      recipients: splitAddresses(toList),
      cc: splitAddresses(ccList),
      bcc: splitAddresses(bccList),
      showCc: showCc || ccList.length > 0,
      showBcc: showBcc || bccList.length > 0,
      showReplyTo: showReplyTo && replyTo.trim().length > 0,
      replyTo,
      showPriority: showPriority && priority !== "normal",
      priority,
      subject,
      html: htmlBody ?? "",
      text: plainBody,
      richText,
      attachments,
      inReplyTo,
      references,
    };
    const inlineAttachments: AttachedFile[] = markdownMode
      ? []
      : inlineImages.map((img) => ({
          filename: img.filename,
          mimeType: img.mimeType,
          size: img.size,
          dataBase64: img.dataBase64,
          contentId: img.cid,
        }));
    const finalAttachments: readonly AttachedFile[] = showMeeting
      ? [
          ...attachments,
          ...inlineAttachments,
          {
            filename: "invite.ics",
            mimeType: "text/calendar; charset=utf-8; method=REQUEST",
            size: 512,
            dataBase64: buildMeetingIcsBase64({
              title: meetingTitle.trim() || subject.trim() || "Meeting",
              startLocal: meetingStart,
              endLocal: meetingEnd,
              location: meetingLocation,
              organizer: fromEmail,
              attendees: [...toList, ...ccList],
            }),
          },
        ]
      : [...attachments, ...inlineAttachments];
    const nowSec = Math.floor(Date.now() / 1000);
    const isScheduled = typeof sendAtUnix === "number" && sendAtUnix > nowSec;
    const holdSecs = isScheduled ? 0 : (perMessageHoldSecs ?? getUndoHoldSecs());
    setSending(true);
    setUndo(null);
    setOpenPopover(null);
    setStatus(isScheduled ? "Scheduling\u2026" : "Queueing\u2026");
    try {
      if (sendViaGraph && !isScheduled) {
        await sendMicrosoftGraphMail({
          accountId: Number(account.id),
          to: toList,
          cc: ccList,
          bcc: bccList,
          subject,
          body: htmlBody && htmlBody.trim() ? htmlBody : plainBody,
          isHtml: Boolean(htmlBody && htmlBody.trim()),
        });
        setStatus("Sent via Microsoft Graph.");
        setRecipients([]);
        setRaw("");
        setCc([]);
        setRawCc("");
        setBcc([]);
        setRawBcc("");
        setSubject("");
        setAttachments([]);
        setInlineImages([]);
        setMdText("");
        setMdPreview(false);
        if (bodyRef.current) bodyRef.current.innerHTML = "";
        setDirtyTick(0);
        setSending(false);
        return;
      }
      if (
        !isScheduled &&
        !cryptoSign &&
        !cryptoEncrypt &&
        (await getJmapEnabled(Number(account.id)))
      ) {
        await sendJmapMail({
          accountId: Number(account.id),
          to: toList,
          cc: ccList,
          bcc: bccList,
          subject,
          textBody: plainBody,
          htmlBody: htmlBody && htmlBody.trim() ? htmlBody : null,
          inReplyTo: inReplyTo ?? null,
          attachments: finalAttachments.map((a) => ({
            filename: a.filename,
            mimeType: a.mimeType,
            dataBase64: a.dataBase64,
            ...(a.contentId ? { contentId: a.contentId } : {}),
          })),
        });
        setStatus("Sent via native JMAP.");
        setRecipients([]);
        setRaw("");
        setCc([]);
        setRawCc("");
        setBcc([]);
        setRawBcc("");
        setSubject("");
        setAttachments([]);
        setInlineImages([]);
        setMdText("");
        setMdPreview(false);
        if (bodyRef.current) bodyRef.current.innerHTML = "";
        setDirtyTick(0);
        setSending(false);
        return;
      }
      const opId = await composeAndQueue({
        accountId: account.id,
        from: fromHeader,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject,
        body: plainBody,
        htmlBody: htmlBody && htmlBody.trim() ? htmlBody : null,
        attachments: finalAttachments.map((a) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          dataBase64: a.dataBase64,
          ...(a.contentId ? { contentId: a.contentId } : {}),
        })),
        inReplyTo,
        references,
        holdSecs,
        sendAt: isScheduled ? sendAtUnix : null,
        replyTo: showReplyTo && replyTo.trim() ? replyTo.trim() : null,
        priority: showPriority && priority !== "normal" ? priority : null,
        cryptoMode: cryptoSign || cryptoEncrypt ? cryptoMode : null,
        cryptoSign,
        cryptoEncrypt,
        cryptoKeyId: cryptoKeyId.trim() ? cryptoKeyId.trim() : null,
        requestReadReceipt,
        followUpDays: followUpDays > 0 && seedMessageId === null ? followUpDays : null,
      });
      setInlineImages([]);
      setMdText("");
      setMdPreview(false);
      setRequestReadReceipt(false);
      setRecipients([]);
      setRaw("");
      setCc([]);
      setRawCc("");
      setBcc([]);
      setRawBcc("");
      setAttachments([]);
      setInReplyTo(null);
      setReferences([]);
      if (followUpDays > 0 && seedMessageId !== null) {
        const remindAt = Math.floor(Date.now() / 1000) + followUpDays * 86400;
        void setFollowUp(seedMessageId, remindAt, `Waiting on ${toList[0] ?? "reply"}`);
      }
      setFollowUpDays(0);
      setSeedMessageId(null);
      setShowMeeting(false);
      setReplyTo("");
      setPriority("normal");
      setPerMessageHoldSecs(null);
      if (bodyRef.current) {
        bodyRef.current.innerHTML = "";
      }
      if (draftId !== null) {
        const sentDraftId = draftId;
        void callHost<boolean>("delete_draft", { draftId: sentDraftId });
        setSavedDrafts((xs) => xs.filter((d) => Number(d.id) !== sentDraftId));
        setDraftId(null);
      }
      setDirtyTick(0);
      if (isScheduled && opId !== undefined) {
        setUndo({
          opId: Number(opId),
          remaining: sendAtUnix - nowSec,
          scheduledAt: sendAtUnix,
          snapshot,
        });
        setStatus(`Scheduled for ${new Date(sendAtUnix * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`);
      } else if (holdSecs > 0 && opId !== undefined) {
        setUndo({ opId: Number(opId), remaining: holdSecs, snapshot });
        setStatus(`Sending in ${formatHoldDuration(holdSecs)}`);
      } else {
        // ⚠⚠ "Queued", not "Sent", and the difference is the whole point of §7's
        // queue: the row is durable and the dispatcher sends it, so this window
        // does not wait on a server and a closed app does not lose the message.
        // ❗ Claiming "Sent" here would be a lie the user could act on.
        setStatus("Queued to send");
      }
    } catch (e) {
      // ⚠ The reason, verbatim. "Could not send" tells the user nothing they
      // can act on, and the Rust side already returns a sentence.
      setStatus(String(e));
    } finally {
      setSending(false);
    }
  }, [
    account,
    attachments,
    bcc,
    cc,
    draftId,
    inReplyTo,
    raw,
    rawBcc,
    rawCc,
    recipients,
    references,
    richText,
    sending,
    showCc,
    showBcc,
    showReplyTo,
    replyTo,
    showPriority,
    priority,
    showMeeting,
    sendViaGraph,
    followUpDays,
    meetingTitle,
    meetingStart,
    meetingEnd,
    meetingLocation,
    perMessageHoldSecs,
    subject,
  ]);

  const saveSelectionRange = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !bodyRef.current) return;
    const range = sel.getRangeAt(0);
    if (bodyRef.current.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange();
    }
  }, []);

  const restoreSelectionRange = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (sel && savedRangeRef.current) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    }
  }, []);

  const runExec = useCallback(
    (cmd: string, value?: string) => {
      if (!richText) setRichText(true);
      bodyRef.current?.focus();
      document.execCommand(cmd, false, value);
      markDirty();
    },
    [markDirty, richText],
  );

  const insertEmoji = useCallback(
    (emoji: string) => {
      restoreSelectionRange();
      document.execCommand("insertText", false, emoji);
      setRecentEmojis((prev) => {
        const next = [emoji, ...prev.filter((x) => x !== emoji)].slice(0, 8);
        try {
          localStorage.setItem("lm-mail:recent-emojis:v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      markDirty();
      setOpenPopover(null);
    },
    [restoreSelectionRange, markDirty],
  );

  const runAiDraft = useCallback(
    async (instruction: string) => {
      if (aiBusy) return;
      if (seedMessageId === null) {
        setAiNote("AI drafting uses the message you are replying to. Open a reply to draft with AI, or configure a provider in Settings → AI & MCP.");
        return;
      }
      setAiBusy(true);
      setAiNote(null);
      try {
        const res = await callHost<{ body: string }>("ai_draft_reply", {
          messageId: seedMessageId,
          intent: instruction,
        });
        if (res?.body && bodyRef.current) {
          bodyRef.current.innerText = res.body;
          markDirty();
          setOpenPopover(null);
        } else {
          setAiNote("Configure an AI provider in Settings → AI & MCP first.");
        }
      } catch (e) {
        setAiNote(String(e));
      } finally {
        setAiBusy(false);
      }
    },
    [aiBusy, seedMessageId, markDirty],
  );

  // §12. ⚠ Escape closes as well as `⌘W`, and `⌘⇧D` sends from anywhere in the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (findOpen) {
          setFindOpen(false);
          return;
        }
        if (openPopover !== null || linkOpen) {
          setOpenPopover(null);
          setLinkOpen(false);
          return;
        }
        void windowCommand("close");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "h")) {
        e.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
        return;
      }
      const cmd = matchShortcut(e, modifier);
      if (cmd === "closeWindow") {
        e.preventDefault();
        void windowCommand("close");
      } else if (cmd === "send") {
        e.preventDefault();
        void send();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modifier, send, openPopover, linkOpen, findOpen]);

  const activeEmojiList = emojiQuery.trim()
    ? EMOJI_CATEGORIES.flatMap((c) => c.items)
    : (EMOJI_CATEGORIES.find((c) => c.id === emojiTab)?.items ?? EMOJI_CATEGORIES[0]!.items);

  const totalAttachBytes = attachments.reduce((sum, a) => sum + a.size, 0);

  return (
    <div
      id="compose"
      data-richtext={richText ? "on" : "off"}
      className={dragOver ? "drop-active" : undefined}
      onDragEnter={(e) => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragOver(false);
        void addFiles(e.dataTransfer?.files ?? null);
      }}
    >
      {dragOver && (
        <div className="compose-drop-overlay" aria-hidden="true">
          Drop files to attach
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          void addFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <div id="compose-bar" data-tauri-drag-region>
        {wm.side === "left" && (
          <WindowControls side={wm.side} order={wm.order} onAction={onWindowAction} />
        )}
        <span className="cbar-actions">
          {/* 1. Send — §7: "Send is the only filled button in the window." */}
          <span
            className="btn-send"
            role="button"
            tabIndex={0}
            aria-disabled={sending}
            onClick={() => void send()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void send();
              }
            }}
          >
            Send
          </span>

          {/* 2. Send delay / timer */}
          <span className="schedule-anchor">
            <span
              className={`tb btn-schedule${openPopover === "schedule" || perMessageHoldSecs !== null ? " is-active" : ""}`}
              role="button"
              tabIndex={0}
              aria-label="Send Later and delay"
              aria-expanded={openPopover === "schedule"}
              title="Send Later & recall delay"
              onClick={() => setOpenPopover((p) => (p === "schedule" ? null : "schedule"))}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setOpenPopover((p) => (p === "schedule" ? null : "schedule"));
                }
              }}
            >
              <Icon name="clock" size={14} />
            </span>
            {openPopover === "schedule" && (() => {
              const sp = getSnoozePresetsPref();
              const fmtHr = (h: number) =>
                new Date(2000, 0, 1, h, 0).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
              return (
              <div className="schedule-popover" role="dialog" aria-label="Schedule send">
                <div className="schedule-title">Send Later</div>
                <button
                  type="button"
                  className="schedule-opt"
                  onClick={() => void send(false, Math.floor(Date.now() / 1000) + 3600)}
                >
                  In 1 hour
                </button>
                <button
                  type="button"
                  className="schedule-opt"
                  onClick={() => {
                    const d = new Date();
                    if (d.getHours() < sp.eveningHour - 1) d.setHours(sp.eveningHour, 0, 0, 0);
                    else d.setTime(d.getTime() + sp.laterHours * 3600 * 1000);
                    void send(false, Math.floor(d.getTime() / 1000));
                  }}
                >
                  Later today ({fmtHr(sp.eveningHour)})
                </button>
                <button
                  type="button"
                  className="schedule-opt"
                  onClick={() => {
                    const d = new Date();
                    d.setDate(d.getDate() + 1);
                    d.setHours(sp.morningHour, 0, 0, 0);
                    void send(false, Math.floor(d.getTime() / 1000));
                  }}
                >
                  Tomorrow morning ({fmtHr(sp.morningHour)})
                </button>
                <button
                  type="button"
                  className="schedule-opt"
                  onClick={() => {
                    const d = new Date();
                    const daysUntilMon = ((8 - d.getDay()) % 7) || 7;
                    d.setDate(d.getDate() + daysUntilMon);
                    d.setHours(sp.morningHour, 0, 0, 0);
                    void send(false, Math.floor(d.getTime() / 1000));
                  }}
                >
                  Monday morning ({fmtHr(sp.morningHour)})
                </button>
                <div className="schedule-custom">
                  <input
                    type="datetime-local"
                    aria-label="Custom send date and time"
                    value={customSendAt}
                    onChange={(e) => setCustomSendAt(e.currentTarget.value)}
                  />
                  <button
                    type="button"
                    className="btn-undo"
                    onClick={() => {
                      const ms = Date.parse(customSendAt);
                      const ts = Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
                      if (ts <= Math.floor(Date.now() / 1000)) {
                        setStatus("Pick a future date and time");
                        setOpenPopover(null);
                        return;
                      }
                      void send(false, ts);
                    }}
                  >
                    Schedule
                  </button>
                </div>
                <div className="schedule-hold">
                  <div className="schedule-title">Recall delay (this message)</div>
                  <div className="schedule-hold-chips">
                    {HOLD_PRESETS.map((h) => (
                      <button
                        key={h.label}
                        type="button"
                        className={`hold-chip${perMessageHoldSecs === h.value ? " on" : ""}`}
                        onClick={() => setPerMessageHoldSecs(h.value)}
                      >
                        {h.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              );
            })()}
          </span>

          {/* 3. Text formatting options toggle */}
          <span
            className={`tb btn-fmt-toggle${richText && showTextBar ? " is-active" : ""}`}
            role="button"
            tabIndex={0}
            aria-label="Text formatting"
            aria-pressed={richText && showTextBar}
            title="Toggle text formatting bar"
            onClick={() => {
              if (!richText) {
                setRichText(true);
                setShowTextBar(true);
                setComposeUiPrefs({ showTextBar: true });
                markDirty();
              } else {
                const next = !showTextBar;
                setShowTextBar(next);
                setComposeUiPrefs({ showTextBar: next });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (!richText) {
                  setRichText(true);
                  setShowTextBar(true);
                  setComposeUiPrefs({ showTextBar: true });
                  markDirty();
                } else {
                  const next = !showTextBar;
                  setShowTextBar(next);
                  setComposeUiPrefs({ showTextBar: next });
                }
              }
            }}
          >
            Aa
          </span>

          {/* 4. Attachment */}
          <span
            className="tb"
            role="button"
            tabIndex={0}
            aria-label="Attach file"
            title="Attach file"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
          >
            <Icon name="paperclip" />
          </span>

          {/* 5. Emoji Center */}
          <span className="schedule-anchor">
            <span
              className={`tb${openPopover === "emoji" ? " is-active" : ""}`}
              role="button"
              tabIndex={0}
              aria-label="Emoji center"
              aria-expanded={openPopover === "emoji"}
              title="Emoji Center"
              onMouseDown={() => saveSelectionRange()}
              onClick={() => setOpenPopover((p) => (p === "emoji" ? null : "emoji"))}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  saveSelectionRange();
                  setOpenPopover((p) => (p === "emoji" ? null : "emoji"));
                }
              }}
            >
              <Icon name="smile" />
            </span>
            {openPopover === "emoji" && (
              <div className="emoji-popover" role="dialog" aria-label="Emoji Center">
                <input
                  type="text"
                  className="emoji-search"
                  placeholder="Browse categories or click to insert…"
                  value={emojiQuery}
                  onChange={(e) => setEmojiQuery(e.currentTarget.value)}
                />
                {!emojiQuery.trim() && recentEmojis.length > 0 && (
                  <div className="emoji-recent-row" aria-label="Recent emojis">
                    <span className="emoji-recent-lbl">Recent</span>
                    {recentEmojis.map((em, i) => (
                      <button
                        key={`rec-${em}-${i}`}
                        type="button"
                        className="emoji-btn"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => insertEmoji(em)}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
                {!emojiQuery.trim() && (
                  <div className="emoji-tabs" role="tablist">
                    {EMOJI_CATEGORIES.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        role="tab"
                        aria-selected={emojiTab === c.id}
                        className={`emoji-tab${emojiTab === c.id ? " on" : ""}`}
                        onClick={() => setEmojiTab(c.id)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}
                <div className="emoji-grid">
                  {activeEmojiList.map((em, i) => (
                    <button
                      key={`${em}-${i}`}
                      type="button"
                      className="emoji-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insertEmoji(em)}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </span>

          {/* 6. Message settings (Cc, Bcc, Reply-To, Priority, Meeting) */}
          <span className="schedule-anchor">
            <span
              className={`tb${openPopover === "options" || showReplyTo || showPriority || showMeeting ? " is-active" : ""}`}
              role="button"
              tabIndex={0}
              aria-label="Message settings"
              aria-expanded={openPopover === "options"}
              title="Message settings (Cc, Bcc, Reply-To, Priority, Meeting)"
              onClick={() => setOpenPopover((p) => (p === "options" ? null : "options"))}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setOpenPopover((p) => (p === "options" ? null : "options"));
                }
              }}
            >
              <Icon name="sliders" />
            </span>
            {openPopover === "options" && (
              <div className="msgopt-popover" role="dialog" aria-label="Message settings">
                <div className="schedule-title">Message Fields &amp; Options</div>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={showCc}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setShowCc(on);
                      setComposeUiPrefs({ showCc: on });
                    }}
                  />
                  <span>Cc field</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={showBcc}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setShowBcc(on);
                      setComposeUiPrefs({ showBcc: on });
                    }}
                  />
                  <span>Bcc field</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={showReplyTo}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setShowReplyTo(on);
                      setComposeUiPrefs({ showReplyTo: on });
                    }}
                  />
                  <span>Reply-To address</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={showPriority}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setShowPriority(on);
                      setComposeUiPrefs({ showPriority: on });
                    }}
                  />
                  <span>Priority</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={showMeeting}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setShowMeeting(on);
                      setComposeUiPrefs({ showMeeting: on });
                    }}
                  />
                  <span>Meeting invite (.ics)</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={requestReadReceipt}
                    onChange={(e) => setRequestReadReceipt(e.target.checked)}
                  />
                  <span>Request read receipt</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={pastePlain}
                    onChange={(e) => {
                      const next = e.currentTarget.checked;
                      setPastePlain(next);
                      setPastePlainPref(next);
                    }}
                  />
                  <span>Always paste as plain text ({fmtKeyCombo("Mod+Shift+V")})</span>
                </label>
                <div className="msep" />
                <button
                  type="button"
                  className="btn"
                  style={{ width: "100%", justifyContent: "center" }}
                  title="Insert free 30-min calendar slots over the next 5 weekdays"
                  onClick={() => {
                    setOpenPopover(null);
                    setStatus("Checking calendar availability…");
                    const nowMs = Date.now();
                    const startSec = Math.floor(nowMs / 1000);
                    const endSec = startSec + 10 * 86400;
                    void loadOccurrences(startSec, endSec)
                      .then((occs) => {
                        const free = computeFreeSlots(occs ?? [], nowMs, 30, 5);
                        if (free.length === 0) {
                          setStatus("No open slots found in the next 5 weekdays.");
                          return;
                        }
                        const text = formatAvailabilityText(free);
                        if (markdownMode) {
                          setMdText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${text}` : text));
                        } else if (bodyRef.current) {
                          const p = document.createElement("p");
                          p.innerHTML = text
                            .split("\n")
                            .map((line) => line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"))
                            .join("<br>");
                          bodyRef.current.appendChild(p);
                        }
                        setDirtyTick((n) => n + 1);
                        setStatus("Inserted available calendar times.");
                      })
                      .catch((e) => setStatus(String(e)));
                  }}
                >
                  Insert Availability
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
                  title="Remove quoted reply/forward history below your message"
                  onClick={() => {
                    setOpenPopover(null);
                    let changed = false;
                    if (markdownMode) {
                      const m = /^On .+ wrote:\s*$|^-{3,}\s*Original Message|^>{1,}\s?/m.exec(mdText);
                      if (m && m.index !== undefined) {
                        const trimmed = mdText.slice(0, m.index).trimEnd();
                        if (trimmed !== mdText) {
                          setMdText(trimmed);
                          changed = true;
                        }
                      }
                    } else if (bodyRef.current) {
                      const bqs = bodyRef.current.querySelectorAll("blockquote");
                      if (bqs.length > 0) {
                        bqs.forEach((bq) => bq.remove());
                        changed = true;
                      }
                      const rawTxt = bodyRef.current.innerText;
                      const trimmed = rawTxt
                        .replace(/\nOn [^\n]+ wrote:\s*[\s\S]*$/i, "")
                        .replace(/\n-{3,}\s*Original Message[\s\S]*$/i, "")
                        .replace(/\n(?:>.*(?:\n|$))+$/, "")
                        .trimEnd();
                      if (trimmed !== rawTxt.trimEnd()) {
                        bodyRef.current.innerText = trimmed;
                        changed = true;
                      }
                    }
                    if (changed) {
                      markDirty();
                      setStatus("Trimmed quoted reply text.");
                    } else {
                      setStatus("No quoted text found.");
                    }
                  }}
                >
                  Trim Quoted Reply
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
                  disabled={recipients.length + cc.length + bcc.length === 0}
                  onClick={() => {
                    setOpenPopover(null);
                    const seen = new Set<string>();
                    const list: string[] = [];
                    for (const r of [...recipients, ...cc, ...bcc]) {
                      const k = r.value.toLowerCase();
                      if (!seen.has(k)) {
                        seen.add(k);
                        list.push(r.value);
                      }
                    }
                    void navigator.clipboard?.writeText(list.join(", ")).then(
                      () => setStatus(`Copied ${list.length} recipient${list.length === 1 ? "" : "s"}.`),
                      () => setStatus("Clipboard unavailable."),
                    );
                  }}
                >
                  Copy All Recipients
                </button>
                {graphEnabled && (
                  <label className="msgopt-item">
                    <input
                      type="checkbox"
                      checked={sendViaGraph}
                      onChange={(e) => setSendViaGraph(e.target.checked)}
                    />
                    <span>Send via Microsoft Graph</span>
                  </label>
                )}
                <div className="msep" />
                <div className="schedule-title">Remind if no reply</div>
                <div className="msgopt-crypto-row">
                  <select
                    aria-label="Remind if no reply"
                    className="fmt-select"
                    value={String(followUpDays)}
                    onChange={(e) => setFollowUpDays(Number(e.target.value))}
                  >
                    <option value="0">Off</option>
                    <option value="1">1 day</option>
                    <option value="2">2 days</option>
                    <option value="3">3 days</option>
                    <option value="7">1 week</option>
                  </select>
                </div>
                <div className="msep" />
                <div className="schedule-title">Security ({cryptoMode.toUpperCase()})</div>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={cryptoSign}
                    onChange={(e) => setCryptoSign(e.target.checked)}
                  />
                  <span>Sign message</span>
                </label>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={cryptoEncrypt}
                    onChange={(e) => setCryptoEncrypt(e.target.checked)}
                  />
                  <span>Encrypt message</span>
                </label>
                <div className="msgopt-crypto-row">
                  <select
                    aria-label="Crypto protocol"
                    className="fmt-select"
                    value={cryptoMode}
                    onChange={(e) =>
                      setCryptoMode(e.currentTarget.value === "smime" ? "smime" : "pgp")
                    }
                  >
                    <option value="pgp">OpenPGP</option>
                    <option value="smime">S/MIME</option>
                  </select>
                  {cryptoKeys.length > 0 && (
                    <select
                      aria-label="Signing key"
                      className="fmt-select"
                      value={cryptoKeyId}
                      onChange={(e) => setCryptoKeyId(e.currentTarget.value)}
                    >
                      <option value="">Default key</option>
                      {cryptoKeys
                        .filter((k) => k.protocol === cryptoMode)
                        .map((k) => (
                          <option key={k.fingerprint} value={k.keyId}>
                            {k.userId}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
                {(() => {
                  const matchingKeys = cryptoKeys.filter((k) => k.protocol === cryptoMode);
                  if (cryptoSign && matchingKeys.length === 0) {
                    return (
                      <div className="msgopt-hint" role="note" style={{ fontSize: "0.72rem", opacity: 0.78, marginTop: 4 }}>
                        No {cryptoMode.toUpperCase()} signing key detected in{" "}
                        {cryptoMode === "smime" ? "gpgsm" : "gpg"}. Import one or configure it in Settings → Security.
                      </div>
                    );
                  }
                  if (cryptoEncrypt && recipients.length === 0 && cc.length === 0 && bcc.length === 0) {
                    return (
                      <div className="msgopt-hint" role="note" style={{ fontSize: "0.72rem", opacity: 0.78, marginTop: 4 }}>
                        Add a recipient with a public key before sending encrypted mail.
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>
            )}
          </span>

          {/* 6b. Reusable Email Templates */}
          <span className="schedule-anchor">
            <span
              className={`tb${openPopover === "templates" ? " is-active" : ""}`}
              role="button"
              tabIndex={0}
              aria-label="Templates"
              aria-expanded={openPopover === "templates"}
              title="Insert or save email template"
              onClick={() => {
                setTemplates(getEmailTemplatesPref());
                setOpenPopover((p) => (p === "templates" ? null : "templates"));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setTemplates(getEmailTemplatesPref());
                  setOpenPopover((p) => (p === "templates" ? null : "templates"));
                }
              }}
            >
              <Icon name="drafts" />
            </span>
            {openPopover === "templates" && (
              <div className="tpl-popover" role="dialog" aria-label="Email templates">
                <div className="schedule-title">Templates &amp; Snippets</div>
                {templates.length > 0 && (
                  <input
                    type="search"
                    className="tpl-search-input"
                    placeholder="Filter templates…"
                    aria-label="Filter templates"
                    value={tplFilter}
                    onChange={(e) => setTplFilter(e.currentTarget.value)}
                  />
                )}
                {templates.length === 0 ? (
                  <div className="tpl-empty">No saved templates yet.</div>
                ) : (
                  (() => {
                    const q = tplFilter.trim().toLowerCase();
                    const shown = q
                      ? templates.filter(
                          (tpl) =>
                            tpl.name.toLowerCase().includes(q) ||
                            tpl.subject.toLowerCase().includes(q) ||
                            (tpl.category ?? "").toLowerCase().includes(q),
                        )
                      : templates;
                    if (shown.length === 0) {
                      return <div className="tpl-empty">No templates match “{tplFilter}”.</div>;
                    }
                    return shown.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="schedule-opt"
                        onClick={() => {
                          if (!subject.trim() && tpl.subject.trim()) {
                            setSubject(tpl.subject);
                          }
                          if (bodyRef.current) {
                            const existing = bodyRef.current.innerText;
                            const next = existing.trim() ? `${existing}\n\n${tpl.body}` : tpl.body;
                            if (richText) {
                              const esc = (s: string) =>
                                s
                                  .replace(/&/g, "&amp;")
                                  .replace(/</g, "&lt;")
                                  .replace(/>/g, "&gt;");
                              bodyRef.current.innerHTML = next
                                .split(/\r?\n/)
                                .map((line) => `<div>${line ? esc(line) : "<br>"}</div>`)
                                .join("");
                            } else {
                              bodyRef.current.innerText = next;
                            }
                          }
                          setOpenPopover(null);
                          setTplFilter("");
                          setStatus(`Inserted “${tpl.name}”`);
                          markDirty();
                        }}
                      >
                        {tpl.category ? `[${tpl.category}] ${tpl.name}` : tpl.name}
                      </button>
                    ));
                  })()
                )}
                <div className="schedule-custom">
                  <input
                    type="text"
                    placeholder="Save draft as template…"
                    aria-label="Template name"
                    value={tplName}
                    onChange={(e) => setTplName(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && tplName.trim()) {
                        e.preventDefault();
                        const bodyText = bodyRef.current?.innerText ?? "";
                        const next: EmailTemplate[] = [
                          ...templates,
                          {
                            id: `tpl-${Date.now()}`,
                            name: tplName.trim(),
                            subject,
                            body: bodyText,
                          },
                        ];
                        saveEmailTemplatesPref(next);
                        setTemplates(next);
                        setTplName("");
                        setStatus("Template saved");
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn-undo"
                    disabled={!tplName.trim()}
                    onClick={() => {
                      const bodyText = bodyRef.current?.innerText ?? "";
                      const next: EmailTemplate[] = [
                        ...templates,
                        {
                          id: `tpl-${Date.now()}`,
                          name: tplName.trim(),
                          subject,
                          body: bodyText,
                        },
                      ];
                      saveEmailTemplatesPref(next);
                      setTemplates(next);
                      setTplName("");
                      setStatus("Template saved");
                    }}
                  >
                    Save
                  </button>
                </div>
              </div>
            )}
          </span>

          <span className="fmt-sep" aria-hidden="true" />
          <input
            ref={inlineImgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              if (list.length > 0) void insertInlineImages(list);
            }}
          />
          <button
            type="button"
            className="tb fmt-btn"
            aria-label="Insert inline image"
            title="Insert inline image (cid:)"
            disabled={markdownMode || !richText}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => inlineImgInputRef.current?.click()}
          >
            Img
          </button>
          <button
            type="button"
            className={`tb fmt-btn${markdownMode ? " is-active" : ""}`}
            aria-pressed={markdownMode}
            aria-label="Toggle Markdown mode"
            title="Write in Markdown"
            onClick={() => {
              if (!markdownMode) {
                setMdText(bodyRef.current?.innerText ?? "");
                setMdPreview(false);
                setMarkdownMode(true);
              } else {
                if (bodyRef.current) {
                  bodyRef.current.innerHTML = markdownToSafeHtml(mdText);
                }
                setMarkdownMode(false);
                setMdPreview(false);
              }
            }}
          >
            MD
          </button>
          {markdownMode && (
            <button
              type="button"
              className={`tb fmt-btn${mdPreview ? " is-active" : ""}`}
              aria-pressed={mdPreview}
              title="Preview Markdown"
              onClick={() => setMdPreview((v) => !v)}
            >
              {mdPreview ? "Edit" : "Preview"}
            </button>
          )}
          <button
            type="button"
            className={`tb fmt-btn${spellcheckOn ? " is-active" : ""}`}
            aria-pressed={spellcheckOn}
            aria-label="Toggle spellcheck"
            title="Toggle spellcheck"
            onClick={() => {
              const next = !spellcheckOn;
              setSpellcheckOn(next);
              setSpellcheckPref(next);
            }}
          >
            ABC&#10003;
          </button>

          {/* 7. AI button */}
          {(cryptoSign || cryptoEncrypt) && (
            <span className="compose-crypto-chip" title="Outgoing message security">
              {cryptoSign && cryptoEncrypt
                ? `${cryptoMode.toUpperCase()} Sign+Enc`
                : cryptoEncrypt
                  ? `${cryptoMode.toUpperCase()} Encrypt`
                  : `${cryptoMode.toUpperCase()} Signed`}
            </span>
          )}
          {aiEnabled && (
            <span className="schedule-anchor">
              <span
                className={`tb${openPopover === "ai" ? " is-active" : ""}`}
                role="button"
                tabIndex={0}
                aria-label="AI Assistant"
                aria-expanded={openPopover === "ai"}
                title="AI writing assistant"
                onClick={() => {
                  setAiNote(null);
                  setOpenPopover((p) => (p === "ai" ? null : "ai"));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setAiNote(null);
                    setOpenPopover((p) => (p === "ai" ? null : "ai"));
                  }
                }}
              >
                <Icon name="sparkles" />
              </span>
              {openPopover === "ai" && (
                <div className="ai-compose-popover" role="dialog" aria-label="AI writing assistant">
                  <div className="schedule-title">AI Draft Assistant</div>
                  <button
                    type="button"
                    className="schedule-opt"
                    disabled={aiBusy}
                    onClick={() => void runAiDraft("Write a clear, polished reply")}
                  >
                    Polish &amp; clarify reply
                  </button>
                  <button
                    type="button"
                    className="schedule-opt"
                    disabled={aiBusy}
                    onClick={() => void runAiDraft("Write a brief, concise reply")}
                  >
                    Make it concise
                  </button>
                  <button
                    type="button"
                    className="schedule-opt"
                    disabled={aiBusy}
                    onClick={() => void runAiDraft("Write a warm, friendly reply")}
                  >
                    Friendly tone
                  </button>
                  <button
                    type="button"
                    className="schedule-opt"
                    disabled={aiBusy}
                    onClick={() => void runAiDraft("Write a professional, formal reply")}
                  >
                    Formal tone
                  </button>
                  <div className="schedule-custom">
                    <input
                      type="text"
                      placeholder="Custom instruction…"
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && aiPrompt.trim()) {
                          e.preventDefault();
                          void runAiDraft(aiPrompt.trim());
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-undo"
                      disabled={aiBusy || !aiPrompt.trim()}
                      onClick={() => void runAiDraft(aiPrompt.trim())}
                    >
                      {aiBusy ? "Drafting…" : "Draft"}
                    </button>
                  </div>
                  {aiNote && <div className="ai-compose-note">{aiNote}</div>}
                </div>
              )}
            </span>
          )}
        </span>
        {wm.side !== "left" && (
          <span className="cbar-win">
            <WindowControls side={wm.side} order={wm.order} onAction={onWindowAction} />
          </span>
        )}
      </div>

      <div id="compose-fields">
        <div className="cfield">
          <label htmlFor="c-from">From</label>
          {(() => {
            const acctCol = account ? acctColours[String(account.id)]?.trim() || undefined : undefined;
            const dot = acctCol ? (
              <span
                className="cfrom-acct-dot"
                style={{ background: acctCol }}
                aria-hidden="true"
              />
            ) : null;
            const options = accounts.flatMap((a) => {
              const key = String(a.id);
              const base = [
                {
                  key: `primary:${key}`,
                  accountId: key,
                  label: `${a.displayName} <${a.email}>`,
                  sigId: "",
                  replyTo: "",
                  sigText: "",
                },
              ];
              const dbRows = dbIdentities
                .filter((r) => String(r.accountId) === key)
                .map((r) => ({
                  key: `db:${r.id}`,
                  accountId: key,
                  label: `${r.displayName || a.displayName} <${r.email}>`,
                  sigId: "",
                  replyTo: r.replyTo ?? "",
                  sigText: r.signatureText ?? "",
                }));
              const aliases = getAccountAliases(key).map((al) => ({
                key: `alias:${key}:${al.id}`,
                accountId: key,
                label: `${al.name || a.displayName} <${al.email}>`,
                sigId: al.signatureId ?? "",
                replyTo: "",
                sigText: "",
              }));
              return [...base, ...dbRows, ...aliases];
            });
            if (options.length > 1) {
              const curVal =
                selectedIdentityKey && options.some((o) => o.key === selectedIdentityKey)
                  ? selectedIdentityKey
                  : account
                    ? `primary:${String(account.id)}`
                    : "";
              return (
                <div className="cfrom-wrap">
                  {dot}
                  <select
                    id="c-from"
                    className="cfrom-select"
                    aria-label="From"
                    value={curVal}
                    onChange={(e) => {
                      const nextKey = e.target.value;
                      setSelectedIdentityKey(nextKey);
                      const picked = options.find((o) => o.key === nextKey);
                      if (picked) {
                        setSelectedAccountId(picked.accountId);
                        if (picked.replyTo) {
                          setReplyTo(picked.replyTo);
                          setShowReplyTo(true);
                        }
                        if (picked.sigText && bodyRef.current && !bodyRef.current.innerText.includes(picked.sigText)) {
                          bodyRef.current.innerText = `${bodyRef.current.innerText.trimEnd()}\n\n${picked.sigText}`;
                        } else {
                          const sigs = getNamedSignatures(picked.accountId);
                          const match = picked.sigId
                            ? sigs.find((s) => s.id === picked.sigId)
                            : sigs.find((s) => s.isDefault);
                          applySignatureChoice(match ? match.id : "");
                        }
                      }
                    }}
                  >
                    {options.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }
            return (
              <span className="cfrom-wrap cfrom" id="c-from">
                {dot}
                <span>{account ? `${account.displayName} <${account.email}>` : "No account"}</span>
              </span>
            );
          })()}
        </div>
        <RecipientField
          id="c-to"
          label="To"
          recipients={recipients}
          raw={raw}
          onRawChange={(v) => {
            setRaw(v);
            markDirty();
          }}
          onChange={(next) => {
            setRecipients(next);
            markDirty();
          }}
          trailing={
            <span className="compose-to-trailing">
              {recipients.length >= 2 && (
                <button
                  type="button"
                  className="cc-toggle"
                  title="Move all To recipients into Bcc"
                  onClick={() => {
                    const seen = new Set(bcc.map((x) => x.value.toLowerCase()));
                    const merged = [...bcc];
                    for (const addr of recipients) {
                      if (!seen.has(addr.value.toLowerCase())) {
                        seen.add(addr.value.toLowerCase());
                        merged.push(addr);
                      }
                    }
                    setBcc(merged);
                    setRecipients([]);
                    setShowBcc(true);
                    setComposeUiPrefs({ showBcc: true });
                    setStatus("Moved To recipients to Bcc");
                    markDirty();
                  }}
                >
                  → Bcc
                </button>
              )}
              <span
                className="cc-toggle"
                role="button"
                tabIndex={0}
                aria-expanded={showCc || showBcc}
                onClick={() => {
                  const next = !(showCc || showBcc);
                  setShowCc(next);
                  setShowBcc(next);
                  setComposeUiPrefs({ showCc: next, showBcc: next });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    const next = !(showCc || showBcc);
                    setShowCc(next);
                    setShowBcc(next);
                    setComposeUiPrefs({ showCc: next, showBcc: next });
                  }
                }}
              >
                Cc/Bcc
              </span>
            </span>
          }
        />
        {showCc && (
          <RecipientField
            id="c-cc"
            label="Cc"
            recipients={cc}
            raw={rawCc}
            onRawChange={(v) => {
              setRawCc(v);
              markDirty();
            }}
            onChange={(next) => {
              setCc(next);
              markDirty();
            }}
            {...(recipients.length > 0 && cc.length > 0
              ? {
                  trailing: (
                    <button
                      type="button"
                      className="cc-toggle"
                      title="Swap To and Cc recipients"
                      onClick={() => {
                        const prevTo = recipients;
                        setRecipients(cc);
                        setCc(prevTo);
                        setStatus("Swapped To and Cc recipients");
                        markDirty();
                      }}
                    >
                      Swap To↔Cc
                    </button>
                  ),
                }
              : {})}
          />
        )}
        {showBcc && (
          <RecipientField
            id="c-bcc"
            label="Bcc"
            recipients={bcc}
            raw={rawBcc}
            onRawChange={(v) => {
              setRawBcc(v);
              markDirty();
            }}
            onChange={(next) => {
              setBcc(next);
              markDirty();
            }}
          />
        )}
        {showReplyTo && (
          <div className="cfield">
            <label htmlFor="c-reply-to">Reply-To</label>
            <input
              id="c-reply-to"
              type="email"
              aria-label="Reply-To address"
              placeholder="replies@example.com"
              value={replyTo}
              onChange={(e) => {
                setReplyTo(e.target.value);
                markDirty();
              }}
            />
          </div>
        )}
        {showPriority && (
          <div className="cfield">
            <label htmlFor="c-priority">Priority</label>
            <select
              id="c-priority"
              className="cfrom-select"
              aria-label="Message priority"
              value={priority}
              onChange={(e) => {
                setPriority(e.target.value as "normal" | "high" | "low");
                markDirty();
              }}
            >
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="low">Low</option>
            </select>
          </div>
        )}
        <div className="cfield">
          <label htmlFor="c-subject">Subject</label>
          <input
            id="c-subject"
            aria-label="Subject"
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
              markDirty();
            }}
          />
        </div>
      </div>

      {/* Slim text formatting bar right below Subject (essential tools + More toggle) */}
      <div
        className={`fmt fmt-bar${!showTextBar ? " is-collapsed" : ""}`}
        id="c-fmt"
        role="toolbar"
        aria-label="Text formatting"
      >
        {(
          [
            { cmd: "bold", label: "Bold", text: "B", style: { fontWeight: 700 } },
            { cmd: "italic", label: "Italic", text: "I", style: { fontStyle: "italic" } },
            { cmd: "underline", label: "Underline", text: "U", style: { textDecoration: "underline" } },
          ] as const
        ).map((b) => (
          <button
            key={b.cmd}
            type="button"
            className="tb fmt-btn"
            aria-label={b.label}
            title={b.label}
            style={b.style}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => runExec(b.cmd)}
          >
            {b.text}
          </button>
        ))}
        <span className="fmt-sep" aria-hidden="true" />
        <button
          type="button"
          className="tb fmt-btn"
          aria-label="Bulleted list"
          title="Bulleted list"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => runExec("insertUnorderedList")}
        >
          <Icon name="listBulleted" size={14} />
        </button>
        <button
          type="button"
          className="tb fmt-btn"
          aria-label="Numbered list"
          title="Numbered list"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => runExec("insertOrderedList")}
        >
          <Icon name="listNumbered" size={14} />
        </button>
        <span className="fmt-sep" aria-hidden="true" />
        <button
          type="button"
          className={`tb fmt-btn${linkOpen ? " is-active" : ""}`}
          aria-label="Insert link"
          title="Insert link"
          onMouseDown={(e) => {
            e.preventDefault();
            saveSelectionRange();
          }}
          onClick={() => setLinkOpen((v) => !v)}
        >
          <Icon name="link" size={14} />
        </button>
        <button
          type="button"
          className="tb fmt-btn"
          aria-label="Insert video call link"
          title="Insert instant video call link"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const url = buildVideoCallUrl(getVideoProviderPref(), { title: subject });
            const safeUrl = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
            if (!richText) setRichText(true);
            bodyRef.current?.focus();
            document.execCommand(
              "insertHTML",
              false,
              `<p>Join video call: <a href="${safeUrl}">${safeUrl}</a></p>`,
            );
            markDirty();
            setStatus("Inserted video call link");
          }}
        >
          <Icon name="video" size={14} />
        </button>
        <button
          type="button"
          className="tb fmt-btn"
          aria-label="Clear formatting"
          title="Clear formatting"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => runExec("removeFormat")}
        >
          T&#215;
        </button>
        <button
          type="button"
          className={`tb fmt-more-btn${fmtMoreOpen ? " is-active" : ""}`}
          aria-expanded={fmtMoreOpen}
          title={fmtMoreOpen ? "Hide extra formatting tools" : "Show font, color, alignment & code tools"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setFmtMoreOpen((v) => !v)}
        >
          {fmtMoreOpen ? "Less ▴" : "More ▾"}
        </button>
        {fmtMoreOpen && (
          <>
            <span className="fmt-sep" aria-hidden="true" />
            <select
              className="fmt-select"
              aria-label="Font family"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) runExec("fontName", e.target.value);
              }}
            >
              <option value="">Font</option>
              <option value="sans-serif">Sans-serif</option>
              <option value="serif">Serif</option>
              <option value="monospace">Monospace</option>
              <option value="Georgia">Georgia</option>
              <option value="DejaVu Sans">DejaVu Sans</option>
            </select>
            <select
              className="fmt-select"
              aria-label="Font size"
              defaultValue="3"
              onChange={(e) => runExec("fontSize", e.target.value)}
            >
              <option value="2">Small</option>
              <option value="3">Normal</option>
              <option value="4">Medium</option>
              <option value="5">Large</option>
              <option value="6">Huge</option>
            </select>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Strikethrough"
              title="Strikethrough"
              style={{ textDecoration: "line-through" }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("strikeThrough")}
            >
              S
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Inline code"
              title="Inline code"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const sel = window.getSelection();
                const txt = sel && sel.rangeCount > 0 ? sel.toString() : "";
                runExec("insertHTML", txt ? `<code>${txt.replace(/</g, "&lt;")}</code>` : "<code>code</code>");
              }}
            >
              &lt;/&gt;
            </button>
            <label className="fmt-color-btn" title="Text color" aria-label="Text color">
              <span>A</span>
              <input
                type="color"
                defaultValue="#111111"
                onChange={(e) => runExec("foreColor", e.target.value)}
              />
            </label>
            <label className="fmt-color-btn" title="Highlight color" aria-label="Highlight color">
              <span className="fmt-hl">A</span>
              <input
                type="color"
                defaultValue="#FFF176"
                onChange={(e) => runExec("hiliteColor", e.target.value)}
              />
            </label>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Blockquote"
              title="Blockquote"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("formatBlock", "BLOCKQUOTE")}
            >
              &ldquo;
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Outdent"
              title="Decrease indent"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("outdent")}
            >
              &#8676;
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Indent"
              title="Increase indent"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("indent")}
            >
              &#8677;
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Align left"
              title="Align left"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("justifyLeft")}
            >
              &#8678;
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Align center"
              title="Align center"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("justifyCenter")}
            >
              &#8596;
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Align right"
              title="Align right"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("justifyRight")}
            >
              &#8680;
            </button>
            <button
              type="button"
              className="tb fmt-btn"
              aria-label="Insert horizontal line"
              title="Horizontal rule"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runExec("insertHorizontalRule")}
            >
              &mdash;
            </button>
          </>
        )}
        {linkOpen && (
          <div className="fmt-link-inline">
            <input
              type="url"
              placeholder="https://example.com"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && linkUrl.trim()) {
                  e.preventDefault();
                  restoreSelectionRange();
                  runExec("createLink", linkUrl.trim());
                  setLinkUrl("");
                  setLinkOpen(false);
                }
              }}
            />
            <button
              type="button"
              className="btn-undo"
              onClick={() => {
                if (!linkUrl.trim()) return;
                restoreSelectionRange();
                runExec("createLink", linkUrl.trim());
                setLinkUrl("");
                setLinkOpen(false);
              }}
            >
              Add
            </button>
            <button type="button" className="btn-draft" onClick={() => setLinkOpen(false)}>
              Cancel
            </button>
          </div>
        )}
      </div>

      {showMeeting && (
        <div className="compose-meeting-bar" aria-label="Meeting invite">
          <span className="schedule-title">Meeting Invite (.ics attached on send)</span>
          <div className="compose-meeting-grid">
            <input
              type="text"
              placeholder="Meeting title (defaults to Subject)"
              value={meetingTitle}
              onChange={(e) => setMeetingTitle(e.currentTarget.value)}
            />
            <input
              type="text"
              placeholder="Location or link"
              value={meetingLocation}
              onChange={(e) => setMeetingLocation(e.currentTarget.value)}
            />
            <input
              type="datetime-local"
              aria-label="Meeting start"
              value={meetingStart}
              onChange={(e) => setMeetingStart(e.currentTarget.value)}
            />
            <input
              type="datetime-local"
              aria-label="Meeting end"
              value={meetingEnd}
              onChange={(e) => setMeetingEnd(e.currentTarget.value)}
            />
          </div>
        </div>
      )}

      {findOpen && (() => {
        const needle = findQuery;
        const flags = findCaseSensitive ? "g" : "gi";
        const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const getPlainText = () => (markdownMode ? mdText : (bodyRef.current?.innerText ?? ""));
        const matches: number[] = [];
        if (needle) {
          const re = new RegExp(escRe(needle), flags);
          const src = getPlainText();
          let m: RegExpExecArray | null;
          while ((m = re.exec(src)) !== null) {
            matches.push(m.index);
            if (matches.length >= 500) break;
          }
        }
        const safeIdx = matches.length > 0 ? ((findMatchIdx % matches.length) + matches.length) % matches.length : 0;
        const selectMatchAt = (idx: number) => {
          if (!needle || matches.length === 0) return;
          const wrapped = ((idx % matches.length) + matches.length) % matches.length;
          setFindMatchIdx(wrapped);
          const pos = matches[wrapped]!;
          if (markdownMode && mdAreaRef.current) {
            mdAreaRef.current.focus();
            mdAreaRef.current.setSelectionRange(pos, pos + needle.length);
            return;
          }
          if (bodyRef.current) {
            const walker = document.createTreeWalker(bodyRef.current, NodeFilter.SHOW_TEXT);
            let seen = 0;
            let node: Node | null;
            while ((node = walker.nextNode())) {
              const len = node.textContent?.length ?? 0;
              if (seen + len >= pos + needle.length) {
                const startOff = Math.max(0, pos - seen);
                const endOff = Math.min(len, pos - seen + needle.length);
                const range = document.createRange();
                range.setStart(node, startOff);
                range.setEnd(node, endOff);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
                const el = node.parentElement;
                el?.scrollIntoView({ block: "nearest" });
                break;
              }
              seen += len;
            }
          }
        };
        const replaceOne = () => {
          if (!needle || matches.length === 0) return;
          if (markdownMode) {
            const pos = matches[safeIdx]!;
            const next = mdText.slice(0, pos) + replaceQuery + mdText.slice(pos + needle.length);
            setMdText(next);
            markDirty();
            setStatus("Replaced 1 occurrence");
            return;
          }
          if (bodyRef.current) {
            const walker = document.createTreeWalker(bodyRef.current, NodeFilter.SHOW_TEXT);
            const target = findCaseSensitive ? needle : needle.toLowerCase();
            let node: Node | null;
            let count = 0;
            while ((node = walker.nextNode())) {
              const txt = node.textContent ?? "";
              const hay = findCaseSensitive ? txt : txt.toLowerCase();
              let from = 0;
              let hit: number;
              while ((hit = hay.indexOf(target, from)) >= 0) {
                if (count === safeIdx) {
                  node.textContent = txt.slice(0, hit) + replaceQuery + txt.slice(hit + needle.length);
                  markDirty();
                  setStatus("Replaced 1 occurrence");
                  return;
                }
                count += 1;
                from = hit + needle.length;
              }
            }
          }
        };
        const replaceAll = () => {
          if (!needle || matches.length === 0) return;
          const re = new RegExp(escRe(needle), flags);
          if (markdownMode) {
            const next = mdText.replace(re, () => replaceQuery);
            setMdText(next);
            markDirty();
            setStatus(`Replaced ${matches.length} occurrence(s)`);
            setFindMatchIdx(0);
            return;
          }
          if (bodyRef.current) {
            const walker = document.createTreeWalker(bodyRef.current, NodeFilter.SHOW_TEXT);
            let replaced = 0;
            let node: Node | null;
            while ((node = walker.nextNode())) {
              const txt = node.textContent ?? "";
              const next = txt.replace(re, () => {
                replaced += 1;
                return replaceQuery;
              });
              if (next !== txt) node.textContent = next;
            }
            if (replaced > 0) {
              markDirty();
              setStatus(`Replaced ${replaced} occurrence(s)`);
              setFindMatchIdx(0);
            }
          }
        };
        return (
          <div className="compose-find-bar" role="region" aria-label="Find and replace">
            <input
              ref={findInputRef}
              type="text"
              className="compose-find-input"
              placeholder="Find…"
              aria-label="Find in draft"
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.currentTarget.value);
                setFindMatchIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  selectMatchAt(e.shiftKey ? safeIdx - 1 : safeIdx + 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setFindOpen(false);
                }
              }}
            />
            <span className="compose-find-count">
              {findQuery ? (matches.length > 0 ? `${safeIdx + 1}/${matches.length}` : "0 matches") : ""}
            </span>
            <button
              type="button"
              className={`qf-pill${findCaseSensitive ? " active" : ""}`}
              title="Match case"
              aria-pressed={findCaseSensitive}
              onClick={() => setFindCaseSensitive((v) => !v)}
            >
              Aa
            </button>
            <button
              type="button"
              className="btn"
              disabled={matches.length === 0}
              title="Previous match (Shift+Enter)"
              onClick={() => selectMatchAt(safeIdx - 1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="btn"
              disabled={matches.length === 0}
              title="Next match (Enter)"
              onClick={() => selectMatchAt(safeIdx + 1)}
            >
              ↓
            </button>
            <input
              type="text"
              className="compose-find-input"
              placeholder="Replace with…"
              aria-label="Replace with"
              value={replaceQuery}
              onChange={(e) => setReplaceQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  replaceOne();
                }
              }}
            />
            <button type="button" className="btn" disabled={matches.length === 0} onClick={replaceOne}>
              Replace
            </button>
            <button type="button" className="btn" disabled={matches.length === 0} onClick={replaceAll}>
              All
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Close find and replace"
              onClick={() => setFindOpen(false)}
            >
              ×
            </button>
          </div>
        );
      })()}

      {markdownMode ? (
        mdPreview ? (
          <div
            id="compose-body"
            className="compose-md-preview"
            aria-label="Markdown preview"
            dangerouslySetInnerHTML={{ __html: markdownToSafeHtml(mdText) }}
          />
        ) : (
          <textarea
            id="compose-body"
            ref={mdAreaRef}
            className="compose-md-input"
            aria-label="Markdown message body"
            placeholder="Write in Markdown… (type / for snippets, **bold**, *italic*, `code`)"
            spellCheck={spellcheckOn}
            value={mdText}
            onChange={(e) => {
              setMdText(e.currentTarget.value);
              markDirty();
              requestAnimationFrame(detectSlash);
            }}
            onKeyDown={(e) => {
              if (slashQuery !== null && slashItems.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIdx((i) => (i + 1) % slashItems.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIdx((i) => (i - 1 + slashItems.length) % slashItems.length);
                } else if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  applySlashItem(slashItems[slashIdx] ?? slashItems[0]!);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setSlashQuery(null);
                }
              }
            }}
          />
        )
      ) : (
      <div id="compose-body" ref={bodyRef} contentEditable role="textbox"
           aria-multiline="true" aria-label="Message body"
           spellCheck={spellcheckOn}
           style={{
             ...(composeDefaults.fontFamily ? { fontFamily: composeDefaults.fontFamily } : {}),
             fontSize: `${String(composeDefaults.fontSizePx)}px`,
           }}
           onInput={() => {
             markDirty();
             detectSlash();
           }}
           onKeyDown={(e) => {
             if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v") {
               forcePlainPasteRef.current = true;
               window.setTimeout(() => {
                 forcePlainPasteRef.current = false;
               }, 250);
               return;
             }
             if (slashQuery !== null && slashItems.length > 0) {
               if (e.key === "ArrowDown") {
                 e.preventDefault();
                 setSlashIdx((i) => (i + 1) % slashItems.length);
               } else if (e.key === "ArrowUp") {
                 e.preventDefault();
                 setSlashIdx((i) => (i - 1 + slashItems.length) % slashItems.length);
               } else if (e.key === "Enter" || e.key === "Tab") {
                 e.preventDefault();
                 applySlashItem(slashItems[slashIdx] ?? slashItems[0]!);
               } else if (e.key === "Escape") {
                 e.preventDefault();
                 setSlashQuery(null);
               }
             }
           }}
           onPaste={(e) => {
             const items = e.clipboardData?.items;
             const imageFiles: File[] = [];
             const filesToAdd: File[] = [];
             if (items) {
               const now = new Date();
               const pad = (n: number) => String(n).padStart(2, "0");
               const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
               for (let i = 0; i < items.length; i++) {
                 const it = items[i]!;
                 if (it.kind === "file") {
                   const f = it.getAsFile();
                   if (!f) continue;
                   const named =
                     !f.name || f.name === "image.png"
                       ? new File(
                           [f],
                           `screenshot-${stamp}-${i + 1}.${f.type.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png"}`,
                           { type: f.type || "image/png" },
                         )
                       : f;
                   if (named.type.startsWith("image/") && !named.type.includes("svg")) {
                     imageFiles.push(named);
                   } else {
                     filesToAdd.push(named);
                   }
                 }
               }
             }
             if (imageFiles.length > 0 || filesToAdd.length > 0) {
               forcePlainPasteRef.current = false;
               e.preventDefault();
               if (imageFiles.length > 0) void insertInlineImages(imageFiles);
               if (filesToAdd.length > 0) void addFiles(filesToAdd);
               return;
             }
             const usePlain = forcePlainPasteRef.current || pastePlain;
             forcePlainPasteRef.current = false;
             if (usePlain) {
               const plain = e.clipboardData?.getData("text/plain");
               if (plain !== undefined) {
                 e.preventDefault();
                 document.execCommand("insertText", false, plain);
                 markDirty();
               }
             }
           }}
           suppressContentEditableWarning />
      )}
      {inlineImages.length > 0 && !markdownMode && (
        <div className="compose-inline-chips">
          {inlineImages.map((img) => (
            <span key={img.cid} className="cattach">
              <span>Inline: {img.filename}</span>
              <span className="cattach-size">{formatBytes(img.size)}</span>
              <button
                type="button"
                className="cattach-x"
                aria-label={`Remove inline ${img.filename}`}
                onClick={() => {
                  setInlineImages((prev) => prev.filter((x) => x.cid !== img.cid));
                  if (bodyRef.current) {
                    bodyRef.current
                      .querySelectorAll(`img[data-lm-cid="${img.cid}"]`)
                      .forEach((el) => el.remove());
                  }
                }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {slashQuery !== null && slashItems.length > 0 && (
        <div className="compose-slash-pop" role="listbox" aria-label="Insert snippet">
          {slashItems.map((it, i) => (
            <button
              key={it.id}
              type="button"
              role="option"
              aria-selected={i === slashIdx}
              className={`compose-slash-item${i === slashIdx ? " active" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                applySlashItem(it);
              }}
            >
              <strong>{it.label}</strong>
              <span>{it.hint}</span>
            </button>
          ))}
        </div>
      )}

      {attachments.length > 0 && (
        <div id="compose-attachments">
          {attachments.map((a, i) => (
            <span key={`${a.filename}-${i}`} className="cattach">
              <Icon name="paperclip" size={12} />
              <span>{a.filename}</span>
              <span className="cattach-size">{formatBytes(a.size)}</span>
          {amCfg?.connected && (
                <button
                  type="button"
                  className="cattach-offload"
                  disabled={offloadBusy}
                  title="Upload to Amalgative Server and replace with download link"
                  onClick={() => void offloadChip(i, a)}
                >
                  Offload
                </button>
              )}
              <span
                className="rcpt-x"
                role="button"
                tabIndex={0}
                aria-label={`Remove ${a.filename}`}
                onClick={() => setAttachments((xs) => xs.filter((_, n) => n !== i))}
              >
                <Icon name="close" size={9} />
              </span>
            </span>
          ))}
          {attachments.length >= 2 && (
            <button
              type="button"
              className="btn-draft"
              onClick={() => {
                setAttachments([]);
                setStatus("Cleared all attachments");
                markDirty();
              }}
            >
              Clear All ({attachments.length})
            </button>
          )}
          {amCfg?.connected && (
            <button
              type="button"
              className="btn-draft"
              disabled={offloadBusy}
              onClick={() => void offloadFromDisk()}
            >
              {offloadBusy ? "Uploading…" : "Offload Large File…"}
            </button>
          )}
          {totalAttachBytes > WARN_ATTACH_BYTES && (
            <span className="cattach-warn">
              Total {formatBytes(totalAttachBytes)} (25 MB max){amCfg?.connected ? " — click Offload to share via link" : ""}
            </span>
          )}
          {offloadNote && <span className="cattach-note">{offloadNote}</span>}
        </div>
      )}

      {!undo && safetyWarnings.length > 0 && (
        <div className="compose-safety-bar" role="alert">
          <span className="csafety-warn">{safetyWarnings.join(" · ")}</span>
          <span className="compose-safety-acts">
            {safetyWarnings.some((w) => /attachment/i.test(w)) && (
              <button
                type="button"
                className="btn-draft"
                onClick={() => fileInputRef.current?.click()}
              >
                Attach File…
              </button>
            )}
            <button
              type="button"
              className="btn-undo"
              onClick={() => void send(true)}
            >
              Send anyway
            </button>
            <button
              type="button"
              className="btn-draft"
              onClick={() => {
                setSafetyWarnings([]);
                setStatus("Send paused");
              }}
            >
              Cancel
            </button>
          </span>
        </div>
      )}

      <div id="compose-foot">
        <span
          id="c-plain"
          className="lhead-o"
          role="button"
          tabIndex={0}
          onClick={() => {
            setRichText((r) => {
              const next = !r;
              if (bodyRef.current) {
                const txt = bodyRef.current.innerText;
                if (!next) {
                  bodyRef.current.innerText = txt;
                } else {
                  const esc = (s: string) =>
                    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
                  bodyRef.current.innerHTML = txt
                    .split(/\r?\n/)
                    .map((line) => `<div>${line ? esc(line) : "<br>"}</div>`)
                    .join("");
                }
              }
              return next;
            });
            markDirty();
          }}
        >
          {richText ? "Rich text" : "Plain text"}
        </span>
        {(() => {
          void dirtyTick;
          const rawStats = markdownMode ? mdText : (bodyRef.current?.innerText ?? "");
          const trimmedStats = rawStats.trim();
          const words = trimmedStats ? trimmedStats.split(/\s+/).length : 0;
          const chars = trimmedStats.length;
          return (
            <span className="compose-word-count" aria-live="off">
              {words} {words === 1 ? "word" : "words"} · {chars} chars
            </span>
          );
        })()}
        {namedSigs.length > 0 && (
          <select
            className="compose-sig-select"
            aria-label="Signature"
            value={activeSigId}
            onChange={(e) => applySignatureChoice(e.currentTarget.value)}
          >
            <option value="">No signature</option>
            {namedSigs.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        {!undo &&
          draftId === null &&
          savedDrafts.length > 0 &&
          recipients.length === 0 &&
          !raw.trim() &&
          cc.length === 0 &&
          !rawCc.trim() &&
          bcc.length === 0 &&
          !rawBcc.trim() &&
          !subject.trim() &&
          attachments.length === 0 &&
          !(bodyRef.current?.innerText ?? "").trim() && (
            <button
              type="button"
              className="btn-draft"
              onClick={() => resumeDraft(savedDrafts[0]!)}
            >
              Resume draft
            </button>
          )}
        {!undo && draftId !== null && (
          <>
            {(draftRevs.length > 0 || draftId !== null || bodyRef.current?.innerText?.trim() || mdText.trim()) && (
              <span className="rp-pop-anchor">
                <button
                  type="button"
                  className="btn-draft"
                  onClick={() => setRevOpen((v) => !v)}
                >
                  {draftRevs.length > 0 ? `History (${draftRevs.length})` : "Snapshots"}
                </button>
                {revOpen && (
                  <div className="conn-activity-pop" style={{ left: 0, right: "auto" }} role="menu" aria-label="Draft history">
                    <div className="conn-activity-hdr">
                      <strong>Draft Snapshots</strong>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            const plainBody = markdownMode ? mdText : (bodyRef.current?.innerText ?? "");
                            const htmlBody = markdownMode ? null : (bodyRef.current?.innerHTML ?? null);
                            const snap = { ts: Date.now(), subject, bodyPlain: plainBody, bodyHtml: htmlBody, richText };
                            setDraftRevs((prev) => {
                              const next = [snap, ...prev].slice(0, 10);
                              if (draftId !== null) {
                                try {
                                  localStorage.setItem(`lm-mail:draft-revs:${String(draftId)}`, JSON.stringify(next));
                                } catch {
                                  // ignore
                                }
                              }
                              return next;
                            });
                            setStatus("Saved draft snapshot");
                          }}
                        >
                          Save Snapshot
                        </button>
                        {draftRevs.length > 0 && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setDraftRevs([]);
                              if (draftId !== null) {
                                try {
                                  localStorage.removeItem(`lm-mail:draft-revs:${String(draftId)}`);
                                } catch {
                                  // ignore
                                }
                              }
                              setStatus("Cleared draft snapshots");
                            }}
                          >
                            Clear
                          </button>
                        )}
                        <button type="button" className="btn" onClick={() => setRevOpen(false)}>Close</button>
                      </div>
                    </div>
                    {draftRevs.length === 0 ? (
                      <div className="prefs-note" style={{ padding: "8px 10px" }}>
                        No snapshots yet. Click Save Snapshot to checkpoint your draft.
                      </div>
                    ) : (
                      draftRevs.map((rv, i) => (
                        <button
                          key={rv.ts}
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            setSubject(rv.subject);
                            setRichText(rv.richText);
                            if (markdownMode) {
                              setMdText(rv.bodyPlain);
                            } else if (bodyRef.current) {
                              if (rv.richText && rv.bodyHtml) bodyRef.current.innerHTML = rv.bodyHtml;
                              else bodyRef.current.innerText = rv.bodyPlain;
                            }
                            setRevOpen(false);
                            setStatus(`Restored snapshot #${i + 1}`);
                            markDirty();
                          }}
                        >
                          {new Date(rv.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}
                          {" — "}
                          {(rv.bodyPlain || rv.subject || "(empty)").slice(0, 32)}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </span>
            )}
            <button
              type="button"
              className="btn-draft"
              onClick={() => void discardDraft()}
            >
              Discard
            </button>
          </>
        )}
        {!undo && draftId === null && lastDiscarded && (
          <button
            type="button"
            className="btn-draft"
            onClick={() => {
              setSubject(lastDiscarded.subject);
              setRichText(lastDiscarded.richText);
              if (bodyRef.current) {
                if (lastDiscarded.richText && lastDiscarded.bodyHtml) {
                  bodyRef.current.innerHTML = lastDiscarded.bodyHtml;
                } else {
                  bodyRef.current.innerText = lastDiscarded.bodyPlain;
                }
              }
              setLastDiscarded(null);
              try {
                localStorage.removeItem("lm-mail:last-discarded-draft:v1");
              } catch {
                // ignore
              }
              setStatus("Restored discarded draft");
              markDirty();
            }}
          >
            Restore Discarded
          </button>
        )}
        <span id="c-draft">
          {undo
            ? undo.scheduledAt
              ? `Scheduled for ${new Date(undo.scheduledAt * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
              : `Sending in ${formatHoldDuration(undo.remaining)}`
            : status}
        </span>
        {undo && (
          <>
            <button
              type="button"
              className="btn-draft"
              onClick={() => void sendNowFromUndo()}
            >
              Send Now
            </button>
            <button
              type="button"
              className="btn-undo"
              onClick={() => void cancelUndo()}
            >
              Recall
            </button>
          </>
        )}
      </div>
    </div>
  );
}
