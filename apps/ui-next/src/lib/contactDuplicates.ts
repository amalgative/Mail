import type { ContactInfo } from "../ipc/ContactInfo";

export interface DuplicateGroup {
  readonly key: string;
  readonly reason: string;
  readonly contacts: readonly ContactInfo[];
}

function richnessScore(c: ContactInfo): number {
  return (
    c.emails.length * 4 +
    c.phones.length * 3 +
    c.addresses.length * 2 +
    c.urls.length +
    c.groups.length * 2 +
    (c.notes?.trim() ? 2 : 0) +
    (c.birthday?.trim() ? 2 : 0) +
    (c.organization?.trim() ? 1 : 0) +
    (c.isVip ? 3 : 0)
  );
}

/**
 * Group duplicate contacts by shared normalized email address or identical
 * normalized display name (length >= 3). Richest contact comes first.
 */
export function findDuplicateContactGroups(
  contacts: readonly ContactInfo[],
): DuplicateGroup[] {
  const parent = new Map<number, number>();
  const reasons = new Map<number, string>();
  const byId = new Map<number, ContactInfo>();

  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = x;
    while (parent.get(cur) !== r) {
      const next = parent.get(cur)!;
      parent.set(cur, r);
      cur = next;
    }
    return r;
  };

  const union = (a: number, b: number, reason: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    parent.set(rb, ra);
    if (!reasons.has(ra)) reasons.set(ra, reason);
  };

  for (const c of contacts) {
    const id = Number(c.id);
    parent.set(id, id);
    byId.set(id, c);
  }

  const emailOwner = new Map<string, number>();
  for (const c of contacts) {
    const id = Number(c.id);
    for (const raw of c.emails) {
      const em = raw.trim().toLowerCase();
      if (!em) continue;
      const existing = emailOwner.get(em);
      if (existing !== undefined) {
        union(existing, id, `Shared email: ${em}`);
      } else {
        emailOwner.set(em, id);
      }
    }
  }

  const nameOwner = new Map<string, number>();
  for (const c of contacts) {
    const id = Number(c.id);
    const name = c.displayName.trim().toLowerCase();
    if (name.length < 3) continue;
    const existing = nameOwner.get(name);
    if (existing !== undefined) {
      union(existing, id, `Same name: ${c.displayName.trim()}`);
    } else {
      nameOwner.set(name, id);
    }
  }

  const buckets = new Map<number, ContactInfo[]>();
  for (const c of contacts) {
    const r = find(Number(c.id));
    const arr = buckets.get(r) ?? [];
    arr.push(c);
    buckets.set(r, arr);
  }

  const groups: DuplicateGroup[] = [];
  for (const [root, list] of buckets) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => richnessScore(b) - richnessScore(a));
    groups.push({
      key: `dup-${root}`,
      reason: reasons.get(root) ?? "Duplicate contact",
      contacts: sorted,
    });
  }
  groups.sort((a, b) =>
    a.contacts[0]!.displayName.localeCompare(b.contacts[0]!.displayName),
  );
  return groups;
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function buildMergedContactInput(
  primary: ContactInfo,
  others: readonly ContactInfo[],
) {
  const all = [primary, ...others];
  const pick = (fn: (c: ContactInfo) => string | null | undefined): string | null => {
    for (const c of all) {
      const v = fn(c)?.trim();
      if (v) return v;
    }
    return null;
  };
  const notes = dedupeStrings(
    all.map((c) => c.notes ?? "").filter((n) => n.trim().length > 0),
  ).join("\n\n");

  return {
    id: Number(primary.id),
    addressBookId: primary.addressBookId !== null ? Number(primary.addressBookId) : null,
    displayName: pick((c) => c.displayName) ?? primary.displayName,
    givenName: pick((c) => c.givenName),
    familyName: pick((c) => c.familyName),
    organization: pick((c) => c.organization),
    title: pick((c) => c.title),
    birthday: pick((c) => c.birthday),
    isVip: all.some((c) => c.isVip),
    emails: dedupeStrings(all.flatMap((c) => c.emails)),
    phones: dedupeStrings(all.flatMap((c) => c.phones)),
    addresses: dedupeStrings(all.flatMap((c) => c.addresses)),
    urls: dedupeStrings(all.flatMap((c) => c.urls)),
    notes: notes || null,
    groups: dedupeStrings(all.flatMap((c) => c.groups)),
  };
}
