/**
 * 03 §12's keyboard map, for the commands this shell actually has.
 *
 * The modifier is `Ctrl` on KDE and `Super` elsewhere, decided by the host
 * (`modifier_default`). `Super` maps to `event.metaKey` in the browser, which
 * is the same physical key macOS calls Command — so the muscle memory §12 is
 * built around survives.
 *
 * ⚠️ **On Plasma, many `Super` combinations never arrive at all.** KWin grabs
 * them at the compositor and on Wayland the app cannot observe, override, or
 * even detect the loss — the handler simply never fires. That is measured, not
 * assumed (spike real-desktop §8), and it is why the default differs by
 * desktop rather than being one value with a preference bolted on.
 *
 * `Ctrl+,` is bound **in addition**, always, per §3.2: it is the cross-desktop
 * convention for preferences, and Settings is the one thing that must never
 * become unreachable.
 */
export type Command =
  | "settings"
  | "compose"
  | "toggleSidebar"
  | "closeWindow"
  | "find"
  | "commandPalette"
  | "saveSearch"
  | "archive"
  | "delete"
  | "toggleRead"
  | "toggleFlag"
  | "togglePin"
  | "toggleJunk"
  | "quickFollowUp"
  | "reply"
  | "replyAll"
  | "forward"
  | "send"
  | "syncNow"
  | "modeMail"
  | "modeCalendar"
  | "modeContacts"
  | "modeTasks"
  | "modeCalls"
  | "toggleCallChat";

export interface Shortcut {
  readonly command: Command;
  /** For display and for tests; not parsed at runtime. */
  readonly label: string;
}

const isModifier = (e: KeyboardEvent, mod: "ctrl" | "super"): boolean =>
  mod === "ctrl" ? e.ctrlKey && !e.metaKey : e.metaKey && !e.ctrlKey;

/**
 * Returns the command a keystroke maps to, or `null`.
 *
 * Kept as a pure function of (event, modifier) so it can be tested without a
 * DOM and without synthesising trusted key events — the self-test asserts the
 * *mapping*, and separately asserts that the wired handler fires.
 */
export function matchShortcut(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  mod: "ctrl" | "super",
): Command | null {
  const ev = e as KeyboardEvent;
  const primary = isModifier(ev, mod);

  // Always available, whatever the modifier preference says. A Settings
  // shortcut that moves when the preference moves is a Settings shortcut the
  // user cannot rely on to get back.
  if (e.key === "," && (primary || ev.ctrlKey)) return "settings";
  if ((e.key === "k" || e.key === "K") && !e.shiftKey && !e.altKey && (primary || ev.ctrlKey)) {
    return "commandPalette";
  }
  if (!e.shiftKey && !e.altKey && (primary || ev.ctrlKey)) {
    if (e.key === "1") return "modeMail";
    if (e.key === "2") return "modeCalendar";
    if (e.key === "3") return "modeContacts";
    if (e.key === "4") return "modeTasks";
    if (e.key === "5") return "modeCalls";
  }

  // 03 §12: `⌃⌘A` for Archive when `⌘` is Super (`Ctrl+Meta+A`).
  if (
    mod === "super" &&
    ev.ctrlKey &&
    ev.metaKey &&
    !e.altKey &&
    !e.shiftKey &&
    (e.key === "a" || e.key === "A")
  ) {
    return "archive";
  }

  if (!primary) return null;
  if (e.altKey && (e.key === "s" || e.key === "S")) return "toggleSidebar";
  if (mod === "ctrl" && e.altKey && !e.shiftKey && (e.key === "a" || e.key === "A")) {
    return "archive";
  }
  if (e.altKey) return null;

  switch (e.key) {
    case "n":
    case "N":
      return e.shiftKey ? "syncNow" : "compose";
    case "w":
    case "W":
      return "closeWindow";
    case "f":
    case "F":
      return e.shiftKey ? "forward" : "find";
    case "r":
    case "R":
      return e.shiftKey ? "replyAll" : "reply";
    case "d":
    case "D":
      return e.shiftKey ? "send" : null;
    case "Backspace":
      return e.shiftKey ? null : "delete";
    case "u":
    case "U":
      return e.shiftKey ? "toggleRead" : null;
    case "l":
    case "L":
      return e.shiftKey ? "toggleFlag" : null;
    case "p":
    case "P":
      return e.shiftKey ? "togglePin" : null;
    case "j":
    case "J":
      return e.shiftKey ? "toggleJunk" : null;
    case "t":
    case "T":
      return e.shiftKey ? "quickFollowUp" : null;
    case "m":
    case "M":
      return e.shiftKey ? "toggleCallChat" : null;
    // 03 §12's `⌘⇧S` — save the current search as a smart mailbox (§9 point 5).
    //
    // ⚠⚠ SHIFT IS REQUIRED, and the `⌥` branch above has already returned, so
    // this cannot swallow `⌥⌘S`. The two are one keycap apart and mean opposite
    // things — one hides the sidebar, the other writes a row into it — so a
    // mapping that confused them would be found by the user, not by a test.
    // ⚠ Both cases, because a shifted `s` arrives as `"S"`. Matching only the
    // lowercase form is a shortcut that never fires, and `matchShortcut` is
    // pure precisely so the self-test can assert this rather than assume it.
    case "s":
    case "S":
      return e.shiftKey ? "saveSearch" : null;
    default:
      return null;
  }
}

export type SingleKeyAction =
  | "next"
  | "prev"
  | "archive"
  | "delete"
  | "reply"
  | "replyAll"
  | "forward"
  | "compose"
  | "toggleFlag"
  | "toggleRead"
  | "find";

export const GMAIL_SINGLE_KEY_MAP: Readonly<Record<SingleKeyAction, string>> = {
  next: "j",
  prev: "k",
  archive: "e",
  delete: "#",
  reply: "r",
  replyAll: "a",
  forward: "f",
  compose: "c",
  toggleFlag: "s",
  toggleRead: "u",
  find: "/",
};

export const DEFAULT_SINGLE_KEY_MAP: Readonly<Record<SingleKeyAction, string>> = {
  next: "j",
  prev: "k",
  archive: "",
  delete: "Delete",
  reply: "",
  replyAll: "",
  forward: "",
  compose: "",
  toggleFlag: "",
  toggleRead: "",
  find: "",
};

export const SINGLE_KEY_LABELS: readonly { readonly action: SingleKeyAction; readonly desc: string }[] = [
  { action: "next", desc: "Next message" },
  { action: "prev", desc: "Previous message" },
  { action: "archive", desc: "Archive selected" },
  { action: "delete", desc: "Delete selected" },
  { action: "reply", desc: "Reply" },
  { action: "replyAll", desc: "Reply All" },
  { action: "forward", desc: "Forward" },
  { action: "compose", desc: "New message" },
  { action: "toggleFlag", desc: "Star / Flag" },
  { action: "toggleRead", desc: "Toggle read / unread" },
  { action: "find", desc: "Focus search" },
];

export function resolveSingleKeyMap(
  preset: "default" | "gmail" | "custom",
  overrides: Readonly<Record<string, string>>,
): Record<SingleKeyAction, string> {
  const base = preset === "gmail" ? GMAIL_SINGLE_KEY_MAP : DEFAULT_SINGLE_KEY_MAP;
  const out = { ...base };
  if (preset === "custom") {
    for (const item of SINGLE_KEY_LABELS) {
      if (typeof overrides[item.action] === "string") {
        out[item.action] = overrides[item.action]!;
      }
    }
  }
  return out;
}

export function matchSingleKeyShortcut(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
  preset: "default" | "gmail" | "custom",
  overrides: Readonly<Record<string, string>>,
): SingleKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (preset === "default") return null;
  const map = resolveSingleKeyMap(preset, overrides);
  for (const item of SINGLE_KEY_LABELS) {
    const bound = map[item.action]?.trim();
    if (!bound) continue;
    if (bound.length === 1 ? e.key === bound || e.key.toLowerCase() === bound.toLowerCase() : e.key === bound) {
      return item.action;
    }
  }
  return null;
}
