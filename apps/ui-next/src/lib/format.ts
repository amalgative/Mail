import { getActiveLocale, resolveLang } from "../i18n";

/**
 * §5's date rule has four tiers, and each boundary is a real decision:
 *   today         -> "2:14 PM"     (time, because today is about when)
 *   within 7 days -> "Mon"         (weekday, because the name is the fact)
 *   this year     -> "3 Mar"
 *   older         -> "3 Mar 2024"  (the year only earns its space here)
 *
 * `now` is injected so the boundaries are testable on any day rather than only
 * on the day someone happens to look.
 */
export function formatListDate(ts: number, now: number): string {
  const pref = getActiveLocale();
  const localeArg = pref === "system" ? undefined : resolveLang(pref);
  const d = new Date(ts);
  const n = new Date(now);
  const midnight = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();

  if (d.getTime() >= midnight) {
    return d.toLocaleTimeString(localeArg, { hour: "numeric", minute: "2-digit" });
  }
  if (d.getTime() >= midnight - 6 * 864e5) {
    return d.toLocaleDateString(localeArg, { weekday: "short" });
  }
  const sameYear = d.getFullYear() === n.getFullYear();
  return d.toLocaleDateString(
    localeArg,
    sameYear
      ? { day: "numeric", month: "short" }
      : { day: "numeric", month: "short", year: "numeric" },
  );
}

import type { Party } from "./types";

export type HeaderAddressMode = "name" | "email" | "both";

function splitSingleParty(raw: string): Party | null {
  const s = raw.trim();
  if (!s) return null;
  const angle = s.match(/^(.*)<([^<>]+)>$/);
  if (angle) {
    const addr = angle[2]!.trim();
    const name = angle[1]!.trim().replace(/^["']|["']$/g, "");
    return { name: name || addr, addr };
  }
  return { name: s, addr: s };
}

/**
 * Parse a stored `to_addrs` / `cc_addrs` value into `Party[]`.
 * Handles JSON arrays of strings or `{ name?, display?, addr?, email? }` objects,
 * as well as plain comma-separated `"Name <email>"` or bare email strings.
 */
export function parseParties(raw: string | null | undefined): Party[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .map((p): Party | null => {
          if (typeof p === "string") return splitSingleParty(p);
          if (p && typeof p === "object") {
            const o = p as { name?: string; display?: string; addr?: string; email?: string };
            const addr = (o.addr ?? o.email ?? "").trim();
            const name = (o.name ?? o.display ?? addr).trim();
            if (!addr && !name) return null;
            return { name: name || addr, addr };
          }
          return null;
        })
        .filter((x): x is Party => x !== null);
    }
  } catch {
    // plain comma-separated fallback
  }
  return trimmed
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map(splitSingleParty)
    .filter((x): x is Party => x !== null);
}

/**
 * "Alex Rivera (ar@me.com)" when addresses are shown (§6).
 *
 * The address is omitted when it merely repeats the display name, so a sender
 * called `billing@example.com` does not render as
 * `billing@example.com (billing@example.com)`.
 *
 * No escaping here, unlike the spike: React escapes by construction, which is
 * exactly the class of bug the hand-rolled version had to guard against.
 */
export function partyLabel(
  p: { name: string; addr: string },
  mode: boolean | HeaderAddressMode,
): string {
  if (mode === false || mode === "name") return p.name || p.addr;
  if (mode === "email") return p.addr || p.name;
  if (!p.addr || p.addr === p.name) return p.name;
  return `${p.name} (${p.addr})`;
}
