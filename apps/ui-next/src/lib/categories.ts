import type { Message } from "./types";

export type InboxCategory = "all" | "primary" | "updates" | "promotions" | "social";
export type ConcreteInboxCategory = Exclude<InboxCategory, "all">;

export const INBOX_CATEGORIES: readonly { readonly id: InboxCategory; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "primary", label: "Primary" },
  { id: "updates", label: "Updates" },
  { id: "promotions", label: "Promotions" },
  { id: "social", label: "Social" },
];

const OVERRIDES_KEY = "lm.inboxCategoryOverrides.v1";

export function getCategoryOverrides(): Record<string, ConcreteInboxCategory> {
  try {
    const raw = window.localStorage.getItem(OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, ConcreteInboxCategory> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === "primary" || v === "updates" || v === "promotions" || v === "social") {
        out[k.trim().toLowerCase()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function setSenderCategoryOverride(
  addr: string,
  cat: ConcreteInboxCategory | null,
): void {
  const norm = addr.trim().toLowerCase();
  if (!norm) return;
  const cur = getCategoryOverrides();
  if (cat === null) {
    delete cur[norm];
  } else {
    cur[norm] = cat;
  }
  try {
    window.localStorage.setItem(OVERRIDES_KEY, JSON.stringify(cur));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new Event("lm-cat-overrides-changed"));
}

const SOCIAL_DOMAINS = [
  "facebookmail.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "instagram.com",
  "redditmail.com",
  "discord.com",
  "tiktok.com",
  "pinterest.com",
  "youtube.com",
  "mastodon",
  "bsky.app",
];

const PROMO_SUBJECT_RE =
  /\b(% off|off\b.*sale|flash sale|limited time|promo code|coupon|clearance|black friday|cyber monday|special offer|exclusive deal|last chance|save up to|free shipping|gift guide|gift list|deals?\b)\b/i;

const PROMO_LOCAL_PREFIXES = [
  "promo",
  "deals",
  "offers",
  "marketing",
  "newsletter",
  "newsletters",
  "store",
  "shop",
  "sales",
  "rewards",
];

const UPDATE_SENDER_RE =
  /\b(noreply|no-reply|donotreply|do-not-reply|notifications?|alerts?|receipts?|billing|shipping|support|updates?|automated|mailer-daemon)\b/i;

const UPDATE_DOMAIN_RE =
  /\b(github\.com|gitlab\.com|linear\.app|jira|atlassian|stripe\.com|paypal\.com|ups\.com|fedex\.com|usps\.com)\b/i;

const UPDATE_SUBJECT_RE =
  /\b(receipt|invoice|order\s*#?\d+|shipped|tracking|out for delivery|delivered|statement|verification code|security alert|password reset|sign[- ]in|run failed|workflow run|digest|calendar|invitation|reminder)\b/i;

/**
 * Deterministic, zero-AI inbox category classifier using sender overrides,
 * VIP status, and sender/domain/subject signals.
 */
export function classifyMessageCategory(
  m: Pick<Message, "from" | "subject" | "preview">,
  isVip = false,
  overrides?: Readonly<Record<string, ConcreteInboxCategory>>,
): ConcreteInboxCategory {
  const addr = (m.from.addr ?? "").trim().toLowerCase();
  if (addr && overrides && overrides[addr]) {
    return overrides[addr];
  }
  if (isVip) return "primary";
  const [local = "", domain = ""] = addr.split("@");
  const subj = (m.subject ?? "").toLowerCase();
  const prev = (m.preview ?? "").toLowerCase();

  if (SOCIAL_DOMAINS.some((d) => domain.includes(d))) {
    return "social";
  }

  if (
    PROMO_SUBJECT_RE.test(subj) ||
    PROMO_LOCAL_PREFIXES.some(
      (p) =>
        local === p ||
        local.startsWith(`${p}.`) ||
        local.startsWith(`${p}-`) ||
        local.startsWith(`${p}+`),
    ) ||
    (prev.includes("unsubscribe") &&
      (subj.includes("sale") || subj.includes("offer") || subj.includes("%") || subj.includes("save")))
  ) {
    return "promotions";
  }

  if (
    UPDATE_DOMAIN_RE.test(domain) ||
    UPDATE_SENDER_RE.test(local) ||
    UPDATE_SUBJECT_RE.test(subj)
  ) {
    return "updates";
  }

  return "primary";
}
