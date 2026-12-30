import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ContactInfo } from "../ipc/ContactInfo";
import { HubMoreMenu } from "./HubMoreMenu";
import {
  buildChatUrl,
  buildVideoCallUrl,
  getContactCallPref,
  getVideoProviderPref,
  launchExternalCall,
  setContactCallPref,
  VIDEO_CALL_PROVIDERS,
  videoProviderLabel,
  type VideoCallProvider,
} from "../lib/videoCall";
import {
  createMicrosoftGraphContact,
  deleteContactEntry,
  deleteContactPhoto,
  exportContactsVcard,
  getOAuthProviderConfig,
  importContactsVcard,
  loadAccountStatus,
  loadContacts,
  mergeContacts,
  openExternalUrl,
  saveContactEntry,
  saveContactPhoto,
  searchMessages,
  syncAllDavSources,
} from "../lib/store";
import type { Message } from "../lib/types";
import { findDuplicateContactGroups } from "../lib/contactDuplicates";
import {
  avatarColour,
  clearContactPhotoUrl,
  loadContactPhotoUrl,
  setContactPhotoUrl,
} from "../lib/avatar";
import {
  getContactGroups,
  getContactNotesMap,
  saveContactGroups,
  setContactNote,
  type ContactGroup,
} from "../lib/prefs";
import { Icon } from "./Icon";

interface Draft {
  id: number | null;
  displayName: string;
  givenName: string;
  familyName: string;
  organization: string;
  title: string;
  email: string;
  phone: string;
  groups: string;
  birthday: string;
  isVip: boolean;
}

function emptyDraft(): Draft {
  return {
    id: null,
    displayName: "",
    givenName: "",
    familyName: "",
    organization: "",
    title: "",
    email: "",
    phone: "",
    groups: "",
    birthday: "",
    isVip: false,
  };
}

function draftFromContact(c: ContactInfo): Draft {
  return {
    id: Number(c.id),
    displayName: c.displayName,
    givenName: c.givenName ?? "",
    familyName: c.familyName ?? "",
    organization: c.organization ?? "",
    title: c.title ?? "",
    email: c.emails.join(", "),
    phone: c.phones.join(", "),
    groups: (c.groups ?? []).join(", "),
    birthday: c.birthday ?? "",
    isVip: c.isVip,
  };
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

export function ContactsView({
  onComposeTo,
  refreshTick,
  query = "",
  filter = "all",
  newContactTick = 0,
  onConsumedNewContact,
  showRail = true,
  onCountsChange,
  onViewContactMessages,
}: {
  readonly onComposeTo: (email: string) => void;
  readonly refreshTick?: number;
  readonly query?: string;
  readonly filter?: "all" | "vip";
  readonly newContactTick?: number;
  readonly onConsumedNewContact?: () => void;
  readonly showRail?: boolean;
  readonly onCountsChange?: (allCount: number, vipCount: number) => void;
  readonly onViewContactMessages?: (email: string) => void;
}) {
  const [contacts, setContacts] = useState<readonly ContactInfo[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [contactNotes, setContactNotes] = useState<Record<string, string>>(() => getContactNotesMap());
  const [noteDraft, setNoteDraft] = useState("");
  useEffect(() => {
    const sync = () => setContactNotes(getContactNotesMap());
    window.addEventListener("lm-contact-notes-changed", sync);
    return () => window.removeEventListener("lm-contact-notes-changed", sync);
  }, []);
  useEffect(() => {
    setNoteDraft(selectedId !== null ? (contactNotes[String(selectedId)] ?? "") : "");
  }, [selectedId, contactNotes]);

  const upcomingBirthdays = useMemo(() => {
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const out: { contact: ContactInfo; daysUntil: number; label: string }[] = [];
    for (const c of contacts) {
      const raw = (c.birthday ?? "").trim();
      if (!raw) continue;
      const m = /(?:^|\D)(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})(?:\D|$)/.exec(raw);
      if (!m) continue;
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (!month || !day || month > 12 || day > 31) continue;
      let next = new Date(todayStart.getFullYear(), month - 1, day);
      if (next.getTime() < todayStart.getTime()) {
        next = new Date(todayStart.getFullYear() + 1, month - 1, day);
      }
      const daysUntil = Math.round((next.getTime() - todayStart.getTime()) / 86400000);
      if (daysUntil >= 0 && daysUntil <= 30) {
        out.push({
          contact: c,
          daysUntil,
          label:
            daysUntil === 0
              ? "Today!"
              : daysUntil === 1
                ? "Tomorrow"
                : next.toLocaleDateString([], { month: "short", day: "numeric" }),
        });
      }
    }
    out.sort((a, b) => a.daysUntil - b.daysUntil);
    return out;
  }, [contacts]);
  const [sortBy, setSortBy] = useState<"name" | "last" | "org" | "vip">("name");
  const [bulkMode, setBulkMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<number>>(new Set());
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const copyText = (key: string, text: string, label: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopiedField(key);
        setStatusInfo(`Copied ${label}.`);
        window.setTimeout(() => setCopiedField((cur) => (cur === key ? null : cur)), 1600);
      },
      () => setStatusError("Clipboard unavailable."),
    );
  };
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [graphEnabled, setGraphEnabled] = useState(false);
  const [saveToGraph, setSaveToGraph] = useState(false);
  const [graphAccountId, setGraphAccountId] = useState<number | null>(null);

  useEffect(() => {
    void getOAuthProviderConfig().then((cfg) => {
      if (cfg?.microsoftGraphEnabled) {
        setGraphEnabled(true);
        void loadAccountStatus().then((accts) => {
          if (accts && accts.length > 0) setGraphAccountId(Number(accts[0]!.id));
        });
      }
    });
  }, []);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusInfo, setStatusInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [groups, setGroups] = useState<ContactGroup[]>(() => getContactGroups());
  type ContactScope =
    | { kind: "all" }
    | { kind: "vip" }
    | { kind: "account"; accountLabel: string }
    | { kind: "account-group"; accountLabel: string; groupName: string }
    | { kind: "local-group"; groupId: string };
  const [activeScope, setActiveScope] = useState<ContactScope>(() =>
    filter === "vip" ? { kind: "vip" } : { kind: "all" },
  );
  useEffect(() => {
    setActiveScope((prev) => {
      if (filter === "vip") return { kind: "vip" };
      if (prev.kind === "vip") return { kind: "all" };
      return prev;
    });
  }, [filter]);
  const [collapsedAcctGroups, setCollapsedAcctGroups] = useState<ReadonlySet<string>>(() => {
    try {
      const raw = localStorage.getItem("lm-mail:contacts-collapsed-accts");
      const arr = raw ? (JSON.parse(raw) as unknown) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  });
  const toggleAcctCollapsed = useCallback((label: string) => {
    setCollapsedAcctGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      try {
        localStorage.setItem("lm-mail:contacts-collapsed-accts", JSON.stringify([...next]));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const [newGroupName, setNewGroupName] = useState("");
  const [addingGroup, setAddingGroup] = useState(false);
  const [dupReviewOpen, setDupReviewOpen] = useState(false);
  const [photoUrls, setPhotoUrls] = useState<Record<number, string | null>>({});
  const vcardInputRef = useRef<HTMLInputElement | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  useEffect(() => {
    let alive = true;
    for (const c of contacts) {
      const id = Number(c.id);
      if (id in photoUrls) continue;
      void loadContactPhotoUrl(id).then((url) => {
        if (alive) {
          setPhotoUrls((prev) => (id in prev ? prev : { ...prev, [id]: url }));
        }
      });
    }
    return () => {
      alive = false;
    };
  }, [contacts, photoUrls]);

  const handlePhotoFile = useCallback(async (contactId: number, file: File) => {
    setStatusError(null);
    if (file.size > 512 * 1024) {
      setStatusError("Photo must be 512 KB or smaller.");
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      await saveContactPhoto(contactId, Array.from(buf));
      const url = setContactPhotoUrl(contactId, buf);
      setPhotoUrls((prev) => ({ ...prev, [contactId]: url }));
      setStatusInfo("Contact photo updated.");
    } catch (e) {
      setStatusError(String(e));
    }
  }, []);

  const handleRemovePhoto = useCallback(async (contactId: number) => {
    setStatusError(null);
    try {
      await deleteContactPhoto(contactId);
      clearContactPhotoUrl(contactId);
      setPhotoUrls((prev) => ({ ...prev, [contactId]: null }));
      setStatusInfo("Contact photo removed.");
    } catch (e) {
      setStatusError(String(e));
    }
  }, []);

  const reload = useCallback(async () => {
    const list = await loadContacts();
    if (list) {
      setContacts(list);
      onCountsChange?.(list.length, list.filter((c) => c.isVip).length);
      setSelectedId((prev) => {
        if (prev !== null && list.some((c) => Number(c.id) === prev)) return prev;
        return list[0] ? Number(list[0].id) : null;
      });
    }
  }, [onCountsChange]);

  useEffect(() => {
    void reload();
  }, [reload, refreshTick]);

  const startNew = useCallback(() => {
    setDraft(emptyDraft());
    setEditing(true);
    setStatusError(null);
  }, []);

  const lastNewContactTickRef = useRef(0);
  const startNewRef = useRef(startNew);
  startNewRef.current = startNew;

  useEffect(() => {
    if (newContactTick > 0 && newContactTick !== lastNewContactTickRef.current) {
      lastNewContactTickRef.current = newContactTick;
      startNewRef.current();
      onConsumedNewContact?.();
    } else if (newContactTick === 0) {
      lastNewContactTickRef.current = 0;
    }
  }, [newContactTick, onConsumedNewContact]);

  const duplicateClusters = useMemo(
    () => findDuplicateContactGroups(contacts).map((g) => [...g.contacts]),
    [contacts],
  );
  const duplicateContactIds = useMemo(() => {
    const s = new Set<number>();
    for (const cl of duplicateClusters) {
      for (const c of cl) s.add(Number(c.id));
    }
    return s;
  }, [duplicateClusters]);
  const contactListRef = useRef<HTMLDivElement | null>(null);

  const updateGroups = useCallback((next: ContactGroup[]) => {
    setGroups(next);
    saveContactGroups(next);
  }, []);

  const mergeCluster = useCallback(
    async (cluster: ContactInfo[]) => {
      if (cluster.length < 2) return;
      setBusy(true);
      setStatusError(null);
      try {
        const primaryId = Number(cluster[0]!.id);
        const dupIds = cluster.slice(1).map((c) => Number(c.id));
        const merged = await mergeContacts(primaryId, dupIds);
        const dupSet = new Set(dupIds);
        const nextGroups = groups.map((g) => {
          const hadDup = g.contactIds.some((id) => dupSet.has(id));
          const cleaned = g.contactIds.filter((id) => !dupSet.has(id));
          if (hadDup && !cleaned.includes(primaryId)) cleaned.push(primaryId);
          return { ...g, contactIds: cleaned };
        });
        updateGroups(nextGroups);
        setSelectedId(Number(merged.id));
        setStatusInfo(`Merged ${String(cluster.length)} contacts into ${merged.displayName}.`);
        await reload();
      } catch (e) {
        setStatusError(String(e));
      } finally {
        setBusy(false);
      }
    },
    [groups, updateGroups, reload],
  );

  const accountSections = useMemo(() => {
    const map = new Map<
      string,
      { label: string; contactIds: number[]; groups: Map<string, { name: string; contactIds: number[] }> }
    >();
    for (const c of contacts) {
      const cid = Number(c.id);
      const label = (c.accountLabel || "On My Computer").trim() || "On My Computer";
      let acct = map.get(label);
      if (!acct) {
        acct = { label, contactIds: [], groups: new Map() };
        map.set(label, acct);
      }
      acct.contactIds.push(cid);
      for (const gname of c.groups ?? []) {
        const clean = gname.trim();
        const key = clean.toLowerCase();
        if (!key) continue;
        let grp = acct.groups.get(key);
        if (!grp) {
          grp = { name: clean, contactIds: [] };
          acct.groups.set(key, grp);
        }
        if (!grp.contactIds.includes(cid)) grp.contactIds.push(cid);
      }
    }
    const rank = (label: string) => (label === "On My Computer" ? 1 : 0);
    return [...map.values()]
      .sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label))
      .map((a) => ({
        label: a.label,
        contactIds: a.contactIds,
        groups: [...a.groups.values()].sort((x, y) => x.name.localeCompare(y.name)),
      }));
  }, [contacts]);

  const activeScopeLabel = useMemo(() => {
    if (activeScope.kind === "vip") return "VIP";
    if (activeScope.kind === "account") return activeScope.accountLabel;
    if (activeScope.kind === "account-group") return activeScope.groupName;
    if (activeScope.kind === "local-group") {
      return groups.find((g) => g.id === activeScope.groupId)?.name ?? "Group";
    }
    return "All Contacts";
  }, [activeScope, groups]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = contacts.filter((c) => {
      const cid = Number(c.id);
      if (activeScope.kind === "vip" && !c.isVip) return false;
      if (activeScope.kind === "account") {
        const lbl = (c.accountLabel || "On My Computer").trim() || "On My Computer";
        if (lbl !== activeScope.accountLabel) return false;
      } else if (activeScope.kind === "account-group") {
        const lbl = (c.accountLabel || "On My Computer").trim() || "On My Computer";
        if (lbl !== activeScope.accountLabel) return false;
        const target = activeScope.groupName.toLowerCase();
        if (!(c.groups ?? []).some((g) => g.trim().toLowerCase() === target)) return false;
      } else if (activeScope.kind === "local-group") {
        const grp = groups.find((g) => g.id === activeScope.groupId);
        if (!grp || !grp.contactIds.includes(cid)) return false;
      }
      if (!q) return true;
      const hay = [
        c.displayName,
        c.organization ?? "",
        c.title ?? "",
        ...c.emails,
        ...c.phones,
        ...(c.groups ?? []),
        ...(c.addresses ?? []),
        c.notes ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
    const lastOf = (c: ContactInfo) =>
      (c.familyName || c.displayName.trim().split(/\s+/).slice(-1)[0] || c.displayName).toLowerCase();
    return [...rows].sort((a, b) => {
      if (sortBy === "last") {
        return lastOf(a).localeCompare(lastOf(b)) || a.displayName.localeCompare(b.displayName);
      }
      if (sortBy === "org") {
        return (
          (a.organization || "zzz").localeCompare(b.organization || "zzz") ||
          a.displayName.localeCompare(b.displayName)
        );
      }
      if (sortBy === "vip") {
        return (
          (a.isVip === b.isVip ? 0 : a.isVip ? -1 : 1) ||
          a.displayName.localeCompare(b.displayName)
        );
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }, [contacts, query, activeScope, groups, sortBy]);

  const jumpToLetter = useCallback(
    (letter: string) => {
      const idx = filtered.findIndex((c) => {
        const ch = (c.displayName || "").trim()[0]?.toUpperCase() ?? "#";
        return letter === "#" ? !/[A-Z]/.test(ch) : ch === letter;
      });
      if (idx >= 0) {
        const target = filtered[idx]!;
        setSelectedId(Number(target.id));
        const btn = contactListRef.current?.querySelector<HTMLElement>(
          `[data-contact-id="${String(target.id)}"]`,
        );
        btn?.scrollIntoView({ block: "nearest" });
      }
    },
    [filtered],
  );
  const exportCsvFiltered = useCallback(() => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = [
      ["Display Name", "Emails", "Phones", "Organization", "Title", "Birthday", "VIP"].join(","),
      ...filtered.map((c) =>
        [
          esc(c.displayName),
          esc(c.emails.join("; ")),
          esc(c.phones.join("; ")),
          esc(c.organization ?? ""),
          esc(c.title ?? ""),
          esc(c.birthday ?? ""),
          c.isVip ? "Yes" : "No",
        ].join(","),
      ),
    ];
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-contacts.csv";
    a.click();
    URL.revokeObjectURL(url);
    setStatusInfo(`Exported ${String(filtered.length)} contact(s) to CSV.`);
  }, [filtered]);

  const importCsvFile = useCallback(
    async (file: File) => {
      setStatusError(null);
      setStatusInfo(null);
      try {
        const text = await file.text();
        const parseCsvRows = (raw: string): string[][] => {
          const out: string[][] = [];
          let row: string[] = [];
          let cell = "";
          let inQuotes = false;
          for (let i = 0; i < raw.length; i++) {
            const ch = raw[i]!;
            if (inQuotes) {
              if (ch === '"') {
                if (raw[i + 1] === '"') {
                  cell += '"';
                  i++;
                } else {
                  inQuotes = false;
                }
              } else {
                cell += ch;
              }
            } else if (ch === '"') {
              inQuotes = true;
            } else if (ch === ",") {
              row.push(cell.trim());
              cell = "";
            } else if (ch === "\n" || ch === "\r") {
              if (ch === "\r" && raw[i + 1] === "\n") i++;
              row.push(cell.trim());
              if (row.some((v) => v.length > 0)) out.push(row);
              row = [];
              cell = "";
            } else {
              cell += ch;
            }
          }
          row.push(cell.trim());
          if (row.some((v) => v.length > 0)) out.push(row);
          return out;
        };
        const rows = parseCsvRows(text);
        if (rows.length < 2) {
          setStatusError("CSV file has no contact rows to import.");
          return;
        }
        const headers = rows[0]!.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
        const findCol = (patterns: readonly string[]) =>
          headers.findIndex((h) => patterns.some((p) => h === p || h.includes(p)));
        const idxName = findCol(["display name", "full name", "name"]);
        const idxFirst = findCol(["first name", "given name", "first"]);
        const idxLast = findCol(["last name", "family name", "surname", "last"]);
        const idxEmail = findCol(["email", "e mail", "mail"]);
        const idxPhone = findCol(["phone", "mobile", "tel", "cell"]);
        const idxOrg = findCol(["organization", "organisation", "company", "org"]);
        const idxTitle = findCol(["job title", "title", "role"]);
        const idxBday = findCol(["birthday", "birth date", "bday"]);
        const idxVip = findCol(["vip"]);

        const existingEmails = new Set<string>();
        const existingNames = new Set<string>();
        for (const c of contacts) {
          if (c.displayName.trim()) existingNames.add(c.displayName.trim().toLowerCase());
          for (const em of c.emails) {
            if (em.trim()) existingEmails.add(em.trim().toLowerCase());
          }
        }
        let imported = 0;
        let skipped = 0;
        const splitVals = (v: string) =>
          v
            .split(/[;,\n]+/)
            .map((s) => s.trim())
            .filter(Boolean);

        for (const r of rows.slice(1)) {
          const given = idxFirst >= 0 ? (r[idxFirst] ?? "").trim() : "";
          const family = idxLast >= 0 ? (r[idxLast] ?? "").trim() : "";
          const rawName = idxName >= 0 ? (r[idxName] ?? "").trim() : "";
          const emails = idxEmail >= 0 ? splitVals(r[idxEmail] ?? "") : [];
          const phones = idxPhone >= 0 ? splitVals(r[idxPhone] ?? "") : [];
          const displayName =
            rawName || [given, family].filter(Boolean).join(" ") || emails[0] || "";
          if (!displayName) continue;
          const dupEmail = emails.some((em) => existingEmails.has(em.toLowerCase()));
          const dupName = existingNames.has(displayName.toLowerCase());
          if (dupEmail || (emails.length === 0 && dupName)) {
            skipped++;
            continue;
          }
          const vipRaw = idxVip >= 0 ? (r[idxVip] ?? "").trim().toLowerCase() : "";
          await saveContactEntry({
            id: null,
            displayName,
            givenName: given || null,
            familyName: family || null,
            organization: idxOrg >= 0 ? (r[idxOrg] ?? "").trim() || null : null,
            title: idxTitle >= 0 ? (r[idxTitle] ?? "").trim() || null : null,
            birthday: idxBday >= 0 ? (r[idxBday] ?? "").trim() || null : null,
            isVip: vipRaw === "yes" || vipRaw === "true" || vipRaw === "1",
            emails,
            phones,
          });
          imported++;
          existingNames.add(displayName.toLowerCase());
          for (const em of emails) existingEmails.add(em.toLowerCase());
        }
        const refreshed = await loadContacts();
        if (refreshed) setContacts(refreshed);
        setStatusInfo(
          `Imported ${imported} contact${imported === 1 ? "" : "s"}${
            skipped > 0 ? ` (${skipped} duplicate${skipped === 1 ? "" : "s"} skipped)` : ""
          }.`,
        );
      } catch (err) {
        setStatusError(`CSV import failed: ${String(err)}`);
      }
    },
    [contacts],
  );
  const exportFilteredVcard = useCallback(() => {
    const lines: string[] = [];
    for (const c of filtered) {
      lines.push("BEGIN:VCARD", "VERSION:3.0", `FN:${c.displayName}`);
      for (const em of c.emails) lines.push(`EMAIL:${em}`);
      for (const ph of c.phones) lines.push(`TEL:${ph}`);
      if (c.organization) lines.push(`ORG:${c.organization}`);
      if (c.title) lines.push(`TITLE:${c.title}`);
      if (c.birthday) lines.push(`BDAY:${c.birthday}`);
      lines.push("END:VCARD");
    }
    const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `contacts-${activeScopeLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "export"}.vcf`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusInfo(`Exported ${String(filtered.length)} contact(s) to vCard.`);
  }, [filtered, activeScopeLabel]);

  const selected = useMemo(
    () => contacts.find((c) => Number(c.id) === selectedId) ?? null,
    [contacts, selectedId],
  );
  const [recentMsgs, setRecentMsgs] = useState<readonly Message[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);

  useEffect(() => {
    const email = selected?.emails[0]?.trim();
    if (!email) {
      setRecentMsgs([]);
      setRecentLoading(false);
      return;
    }
    let alive = true;
    setRecentLoading(true);
    void searchMessages(`from:${email}`, 0, 8)
      .then((res) => {
        if (alive) setRecentMsgs(res?.messages ?? []);
      })
      .catch(() => {
        if (alive) setRecentMsgs([]);
      })
      .finally(() => {
        if (alive) setRecentLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selected?.id, selected?.emails]);

  const startEdit = (c: ContactInfo) => {
    setDraft(draftFromContact(c));
    setEditing(true);
    setStatusError(null);
  };

  const save = async () => {
    const name = draft.displayName.trim();
    if (!name) {
      setStatusError("Display name is required.");
      return;
    }
    const splitCsv = (s: string) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    setBusy(true);
    setStatusError(null);
    try {
      const saved = await saveContactEntry({
        id: draft.id,
        displayName: name,
        givenName: draft.givenName.trim() || null,
        familyName: draft.familyName.trim() || null,
        organization: draft.organization.trim() || null,
        title: draft.title.trim() || null,
        birthday: draft.birthday.trim() || null,
        isVip: draft.isVip,
        emails: splitCsv(draft.email),
        phones: splitCsv(draft.phone),
        groups: splitCsv(draft.groups),
      });
      if (draft.id === null && saveToGraph && graphAccountId !== null) {
        await createMicrosoftGraphContact({
          accountId: graphAccountId,
          displayName: name,
          givenName: draft.givenName.trim() || null,
          familyName: draft.familyName.trim() || null,
          email: splitCsv(draft.email)[0] ?? null,
          phone: splitCsv(draft.phone)[0] ?? null,
          organization: draft.organization.trim() || null,
        });
      }
      setSaveToGraph(false);
      await reload();
      setSelectedId(Number(saved.id));
      setEditing(false);
    } catch (e) {
      setStatusError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const removeSelected = async () => {
    if (!selected) return;
    setBusy(true);
    setStatusError(null);
    try {
      await deleteContactEntry(Number(selected.id));
      setEditing(false);
      await reload();
    } catch (e) {
      setStatusError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleVipQuick = async (c: ContactInfo) => {
    try {
      await saveContactEntry({
        id: Number(c.id),
        displayName: c.displayName,
        givenName: c.givenName,
        familyName: c.familyName,
        organization: c.organization,
        title: c.title,
        birthday: c.birthday,
        isVip: !c.isVip,
        emails: c.emails,
        phones: c.phones,
      });
      await reload();
    } catch (e) {
      setStatusError(String(e));
    }
  };

  return (
    <div className="contacts-shell">
      {showRail && (
        <aside className="contacts-groups-rail" aria-label="Contact accounts and groups">
          <div className="contacts-grp-scroll">
            <button
              type="button"
              className={`contacts-scope-row${activeScope.kind === "all" ? " active" : ""}`}
              onClick={() => setActiveScope({ kind: "all" })}
            >
              <span className="lbl">All Contacts</span>
              <span className="count">{contacts.length}</span>
            </button>
            <button
              type="button"
              className={`contacts-scope-row${activeScope.kind === "vip" ? " active" : ""}`}
              onClick={() => setActiveScope({ kind: "vip" })}
            >
              <span className="lbl">VIP</span>
              <span className="count">{contacts.filter((c) => c.isVip).length}</span>
            </button>

            {accountSections.map((acct) => {
              const collapsed = collapsedAcctGroups.has(acct.label);
              const acctSelected =
                activeScope.kind === "account" && activeScope.accountLabel === acct.label;
              return (
                <div key={acct.label} className="contacts-acct-block">
                  <div className="contacts-acct-hdr">
                    <button
                      type="button"
                      className="cal-group-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => toggleAcctCollapsed(acct.label)}
                      title={collapsed ? `Expand ${acct.label}` : `Collapse ${acct.label}`}
                    >
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        style={{
                          flexShrink: 0,
                          transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)",
                          transition: "transform 120ms ease",
                        }}
                      >
                        <path d="M2.5 4.5 6 8l3.5-3.5" />
                      </svg>
                      <span className="cal-group-title">{acct.label}</span>
                    </button>
                  </div>
                  {!collapsed && (
                    <div className="contacts-acct-items">
                      <button
                        type="button"
                        className={`contacts-scope-row${acctSelected ? " active" : ""}`}
                        onClick={() =>
                          setActiveScope({ kind: "account", accountLabel: acct.label })
                        }
                      >
                        <span className="lbl">All {acct.label}</span>
                        <span className="count">{acct.contactIds.length}</span>
                      </button>
                      {acct.groups.map((g) => {
                        const isSel =
                          activeScope.kind === "account-group" &&
                          activeScope.accountLabel === acct.label &&
                          activeScope.groupName === g.name;
                        const memberEmails = contacts
                          .filter(
                            (c) => g.contactIds.includes(Number(c.id)) && c.emails[0],
                          )
                          .map((c) => c.emails[0]!);
                        return (
                          <div
                            key={`${acct.label}:${g.name}`}
                            className={`contacts-grp-row${isSel ? " active" : ""}`}
                            title={`Synced group in ${acct.label}`}
                          >
                            <button
                              type="button"
                              className="contacts-grp-btn"
                              onClick={() =>
                                setActiveScope(
                                  isSel
                                    ? { kind: "account", accountLabel: acct.label }
                                    : {
                                        kind: "account-group",
                                        accountLabel: acct.label,
                                        groupName: g.name,
                                      },
                                )
                              }
                            >
                              <span className="lbl">{g.name}</span>
                              <span className="count">{g.contactIds.length}</span>
                            </button>
                            {memberEmails.length > 0 && (
                              <button
                                type="button"
                                className="contacts-grp-act"
                                title={`Email ${g.name}`}
                                aria-label={`Email group ${g.name}`}
                                onClick={() => onComposeTo(memberEmails.join(", "))}
                              >
                                <Icon name="compose" size={12} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            <div className="contacts-acct-block">
              <div className="contacts-groups-hdr">
                <span className="s-label">Local Groups</span>
                <button
                  type="button"
                  className="btn contacts-grp-add"
                  aria-label="New group"
                  onClick={() => setAddingGroup((v) => !v)}
                >
                  +
                </button>
              </div>
              {addingGroup && (
                <div className="contacts-grp-form">
                  <input
                    type="text"
                    placeholder="Group name"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newGroupName.trim()) {
                        const id = `grp-${Date.now()}`;
                        updateGroups([...groups, { id, name: newGroupName.trim(), contactIds: [] }]);
                        setNewGroupName("");
                        setAddingGroup(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      if (!newGroupName.trim()) return;
                      const id = `grp-${Date.now()}`;
                      updateGroups([...groups, { id, name: newGroupName.trim(), contactIds: [] }]);
                      setNewGroupName("");
                      setAddingGroup(false);
                    }}
                  >
                    Add
                  </button>
                </div>
              )}
              {groups.map((g) => {
                const isSel =
                  activeScope.kind === "local-group" && activeScope.groupId === g.id;
                const memberEmails = contacts
                  .filter((c) => g.contactIds.includes(Number(c.id)) && c.emails[0])
                  .map((c) => c.emails[0]!);
                return (
                  <div
                    key={g.id}
                    className={`contacts-grp-row${isSel ? " active" : ""}`}
                    title="Local group"
                  >
                    <button
                      type="button"
                      className="contacts-grp-btn"
                      onClick={() =>
                        setActiveScope(
                          isSel
                            ? { kind: "all" }
                            : { kind: "local-group", groupId: g.id },
                        )
                      }
                    >
                      <span className="lbl">{g.name}</span>
                      <span className="count">{g.contactIds.length}</span>
                    </button>
                    {memberEmails.length > 0 && (
                      <button
                        type="button"
                        className="contacts-grp-act"
                        title={`Email ${g.name}`}
                        aria-label={`Email group ${g.name}`}
                        onClick={() => onComposeTo(memberEmails.join(", "))}
                      >
                        <Icon name="compose" size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="contacts-grp-act"
                      title="Delete group"
                      aria-label={`Delete group ${g.name}`}
                      onClick={() => {
                        updateGroups(groups.filter((x) => x.id !== g.id));
                        if (isSel) setActiveScope({ kind: "all" });
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="contacts-rail-foot">
            <input
              ref={vcardInputRef}
              type="file"
              accept=".vcf,.vcard,text/vcard"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                setStatusError(null);
                setStatusInfo(null);
                void f
                  .text()
                  .then((txt) => importContactsVcard(txt))
                  .then(async (n) => {
                    setStatusInfo(`Imported ${String(n)} contact(s).`);
                    await reload();
                  })
                  .catch((err) => setStatusError(String(err)));
              }}
            />
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void importCsvFile(file);
              }}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              title="Sync CardDAV sources now"
              onClick={() => {
                setBusy(true);
                setStatusError(null);
                setStatusInfo("Syncing contacts…");
                void syncAllDavSources("carddav")
                  .then(async (r) => {
                    if (r.errors.length > 0) {
                      setStatusError(r.errors.join(" · "));
                    }
                    setStatusInfo(
                      r.synced > 0
                        ? `Synced ${r.synced} source${r.synced === 1 ? "" : "s"}.`
                        : "No enabled CardDAV sources.",
                    );
                    await reload();
                  })
                  .catch((err) => setStatusError(String(err)))
                  .finally(() => setBusy(false));
              }}
            >
              {busy ? "Syncing…" : "Sync"}
            </button>
            <HubMoreMenu
              label="Import / Export ▾"
              ariaLabel="Import or export contacts"
              align="left"
              popClassName="contacts-io-pop"
            >
              {(close) => (
                <>
                  <button
                    type="button"
                    className="rp-snooze-item"
                    onClick={() => {
                      close();
                      vcardInputRef.current?.click();
                    }}
                  >
                    Import vCard (.vcf)
                  </button>
                  <button
                    type="button"
                    className="rp-snooze-item"
                    onClick={() => {
                      close();
                      csvInputRef.current?.click();
                    }}
                  >
                    Import CSV…
                  </button>
                  <div className="tasks-pop-div" />
                  <button
                    type="button"
                    className="rp-snooze-item"
                    disabled={contacts.length === 0}
                    onClick={() => {
                      close();
                      setStatusError(null);
                      setStatusInfo(null);
                      void exportContactsVcard()
                        .then((vc) => {
                          const blob = new Blob([vc], { type: "text/vcard;charset=utf-8" });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = "amalgative-mail-contacts.vcf";
                          a.click();
                          URL.revokeObjectURL(url);
                          setStatusInfo(`Exported ${String(contacts.length)} contact(s).`);
                        })
                        .catch((err) => setStatusError(String(err)));
                    }}
                  >
                    Export vCard (.vcf)
                  </button>
                  <button
                    type="button"
                    className="rp-snooze-item"
                    disabled={filtered.length === 0}
                    onClick={() => {
                      close();
                      exportCsvFiltered();
                    }}
                  >
                    Export CSV
                  </button>
                  {activeScope.kind !== "all" && (
                    <button
                      type="button"
                      className="rp-snooze-item"
                      disabled={filtered.length === 0}
                      onClick={() => {
                        close();
                        exportFilteredVcard();
                      }}
                    >
                      Export Group .vcf
                    </button>
                  )}
                </>
              )}
            </HubMoreMenu>
          </div>
          {statusInfo && (
            <div className="contacts-rail-note" role="status">
              {statusInfo}
            </div>
          )}
        </aside>
      )}
      <aside className="contacts-rail">
        {upcomingBirthdays.length > 0 && (
          <div className="contacts-bday-strip" role="region" aria-label="Upcoming birthdays">
            <div className="contacts-bday-hdr">Upcoming Birthdays (30d)</div>
            <div className="contacts-bday-list">
              {upcomingBirthdays.slice(0, 4).map(({ contact, label }) => (
                <div key={String(contact.id)} className="contacts-bday-row">
                  <button
                    type="button"
                    className="contacts-bday-name"
                    onClick={() => setSelectedId(Number(contact.id))}
                  >
                    <span>{contact.displayName}</span>
                    <span className="contacts-bday-when">{label}</span>
                  </button>
                  {contact.emails.length > 0 && (
                    <button
                      type="button"
                      className="contacts-grp-act"
                      title={`Send birthday wish to ${contact.displayName}`}
                      onClick={() => onComposeTo(contact.emails[0]!)}
                    >
                      Wish
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="contacts-list-hdr">
          <span className="contacts-list-hdr-title">
            {activeScopeLabel} ({filtered.length})
          </span>
          <div className="contacts-list-hdr-acts">
            {bulkMode && (
              <button
                type="button"
                className="contacts-grp-act"
                onClick={() => {
                  setBulkMode(false);
                  setCheckedIds(new Set());
                }}
              >
                Done
              </button>
            )}
            <HubMoreMenu ariaLabel="Contact list options" active={sortBy !== "name" || bulkMode}>
              {(close) => (
                <>
                  <label className="ml-pop-lbl" htmlFor="contacts-sort-select">
                    Sort by
                  </label>
                  <select
                    id="contacts-sort-select"
                    className="tasks-select"
                    aria-label="Sort contacts"
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(e.currentTarget.value as "name" | "last" | "org" | "vip");
                      close();
                    }}
                  >
                    <option value="name">Name</option>
                    <option value="last">Last Name</option>
                    <option value="org">Organization</option>
                    <option value="vip">VIP First</option>
                  </select>
                  <div className="tasks-pop-div" />
                  <button
                    type="button"
                    className="rp-snooze-item"
                    onClick={() => {
                      close();
                      setBulkMode((v) => {
                        if (v) setCheckedIds(new Set());
                        return !v;
                      });
                    }}
                  >
                    {bulkMode ? "Exit Multi-Select" : "Select Multiple…"}
                  </button>
                  {activeScope.kind !== "all" && (
                    <button
                      type="button"
                      className="rp-snooze-item"
                      onClick={() => {
                        close();
                        setActiveScope({ kind: "all" });
                      }}
                    >
                      Show All Contacts
                    </button>
                  )}
                </>
              )}
            </HubMoreMenu>
          </div>
        </div>
        {bulkMode && (
          <div className="contacts-bulk-bar">
            <button
              type="button"
              className="contacts-grp-act"
              onClick={() => {
                if (checkedIds.size === filtered.length && filtered.length > 0) {
                  setCheckedIds(new Set());
                } else {
                  setCheckedIds(new Set(filtered.map((c) => Number(c.id))));
                }
              }}
            >
              {checkedIds.size === filtered.length && filtered.length > 0 ? "Clear" : "Select All"}
            </button>
            {checkedIds.size > 0 && (
              <>
                <button
                  type="button"
                  className="contacts-grp-act"
                  onClick={() => {
                    const targets = contacts.filter((c) => checkedIds.has(Number(c.id)));
                    void Promise.all(
                      targets.map((c) =>
                        saveContactEntry({
                          id: Number(c.id),
                          displayName: c.displayName,
                          givenName: c.givenName ?? null,
                          familyName: c.familyName ?? null,
                          organization: c.organization ?? null,
                          title: c.title ?? null,
                          birthday: c.birthday ?? null,
                          isVip: true,
                          emails: c.emails,
                          phones: c.phones,
                        }),
                      ),
                    ).then(async () => {
                      await reload();
                      setStatusInfo(`Marked ${targets.length} contact(s) VIP.`);
                    });
                  }}
                >
                  VIP
                </button>
                {groups.length > 0 && (
                  <select
                    className="contacts-sort-select"
                    aria-label="Add selected contacts to group"
                    defaultValue=""
                    onChange={(e) => {
                      const gid = e.currentTarget.value;
                      e.currentTarget.value = "";
                      if (!gid) return;
                      updateGroups(
                        groups.map((g) => {
                          if (g.id !== gid) return g;
                          const merged = new Set([...g.contactIds, ...checkedIds]);
                          return { ...g, contactIds: [...merged] };
                        }),
                      );
                      setStatusInfo(`Added ${checkedIds.size} contact(s) to group.`);
                    }}
                  >
                    <option value="">+ Group…</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="contacts-grp-act"
                  onClick={() => {
                    const ids = [...checkedIds];
                    void Promise.all(ids.map((cid) => deleteContactEntry(cid))).then(async () => {
                      if (selectedId !== null && checkedIds.has(selectedId)) setSelectedId(null);
                      setCheckedIds(new Set());
                      await reload();
                      setStatusInfo(`Deleted ${ids.length} contact(s).`);
                    });
                  }}
                >
                  Delete ({checkedIds.size})
                </button>
              </>
            )}
          </div>
        )}
        {duplicateClusters.length > 0 && (
          <div className="contacts-dup-banner" role="status">
            <span>
              {duplicateClusters.length} duplicate{" "}
              {duplicateClusters.length === 1 ? "group" : "groups"}
            </span>
            <button
              type="button"
              className="btn"
              onClick={() => setDupReviewOpen((v) => !v)}
            >
              {dupReviewOpen ? "Hide" : "Review & Merge"}
            </button>
          </div>
        )}
        <div className="contacts-list-shell">
        <div
          ref={contactListRef}
          className="contacts-list"
          role="listbox"
          tabIndex={0}
          aria-label="Contacts list"
          onKeyDown={(e) => {
            if (filtered.length === 0) return;
            const curIdx = filtered.findIndex((c) => Number(c.id) === selectedId);
            let nextIdx: number | null = null;
            if (e.key === "ArrowDown") {
              nextIdx = curIdx < 0 ? 0 : Math.min(filtered.length - 1, curIdx + 1);
            } else if (e.key === "ArrowUp") {
              nextIdx = curIdx < 0 ? 0 : Math.max(0, curIdx - 1);
            } else if (e.key === "Home") {
              nextIdx = 0;
            } else if (e.key === "End") {
              nextIdx = filtered.length - 1;
            }
            if (nextIdx === null) return;
            e.preventDefault();
            const target = filtered[nextIdx];
            if (!target) return;
            const nextId = Number(target.id);
            setSelectedId(nextId);
            setEditing(false);
            setStatusError(null);
            const btn = rowRefs.current[nextId];
            if (btn) {
              btn.focus();
              btn.scrollIntoView({ block: "nearest" });
            }
          }}
        >
          {filtered.length === 0 ? (
            <div className="contacts-empty-rail">
              {contacts.length === 0 ? "No contacts yet." : "No matching contacts."}
            </div>
          ) : (
            filtered.map((c) => {
              const id = Number(c.id);
              const active = id === selectedId && !editing;
              return (
                <button
                  key={id}
                  data-contact-id={String(id)}
                  ref={(el) => {
                    rowRefs.current[id] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`contacts-row${active ? " active" : ""}`}
                  onClick={() => {
                    if (bulkMode) {
                      setCheckedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      });
                      return;
                    }
                    setSelectedId(id);
                    setEditing(false);
                    setStatusError(null);
                  }}
                >
                  {bulkMode && (
                    <input
                      type="checkbox"
                      className="contacts-row-chk"
                      checked={checkedIds.has(id)}
                      aria-label={`Select ${c.displayName}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => {
                        setCheckedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                          return next;
                        });
                      }}
                    />
                  )}
                  <span
                    className="contact-avatar-sm"
                    style={
                      photoUrls[id]
                        ? undefined
                        : { background: avatarColour(c.emails[0] || c.displayName), color: "#fff" }
                    }
                  >
                    {photoUrls[id] ? (
                      <img src={photoUrls[id]!} alt="" className="avatar-img" />
                    ) : (
                      initialsOf(c.displayName)
                    )}
                  </span>
                  <span className="contacts-row-meta">
                    <span className="contacts-row-name">
                      {c.displayName}
                      {c.isVip ? " ★" : ""}
                      {duplicateContactIds.has(id) && (
                        <span className="contacts-dup-chip" title="Possible duplicate contact">
                          dup
                        </span>
                      )}
                    </span>
                    <span className="contacts-row-sub">
                      {c.emails[0] ?? c.organization ?? c.phones[0] ?? "No email"}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
        {filtered.length > 8 && (
          <nav className="contacts-az-rail" aria-label="Jump to letter">
            {[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#"].map((ch) => (
              <button
                key={ch}
                type="button"
                className="contacts-az-btn"
                onClick={() => jumpToLetter(ch)}
              >
                {ch}
              </button>
            ))}
          </nav>
        )}
        </div>
      </aside>

      <main className="contacts-main">
        {statusError && (
          <div className="cal-err" role="alert">
            <span>{statusError}</span>
            <button type="button" onClick={() => setStatusError(null)}>
              ×
            </button>
          </div>
        )}

        {dupReviewOpen && duplicateClusters.length > 0 && (
          <div className="contact-card contacts-dup-panel">
            <div className="contact-card-hdr">
              <h2>Duplicate Contacts</h2>
              <div className="contact-card-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => {
                    void (async () => {
                      for (const cl of duplicateClusters) {
                        await mergeCluster(cl);
                      }
                      setDupReviewOpen(false);
                    })();
                  }}
                >
                  Merge All
                </button>
                <button type="button" className="btn" onClick={() => setDupReviewOpen(false)}>
                  Close
                </button>
              </div>
            </div>
            <div className="contacts-dup-clusters">
              {duplicateClusters.map((cl, idx) => (
                <div key={idx} className="contacts-dup-cluster">
                  <div className="contacts-dup-names">
                    {cl.map((c) => (
                      <div key={Number(c.id)} className="contacts-dup-entry">
                        <strong>{c.displayName}</strong>
                        <span className="contact-muted">
                          {" "}
                          — {c.emails.join(", ") || c.phones.join(", ") || "no email"}
                        </span>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void mergeCluster(cl)}
                  >
                    Merge
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {editing ? (
          <div className="contact-card">
            <div className="contact-card-hdr">
              <h2>{draft.id === null ? "New Contact" : "Edit Contact"}</h2>
              <div className="contact-card-actions">
                <button type="button" className="btn" onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void save()}
                >
                  Save
                </button>
              </div>
            </div>
            <div className="contact-form-grid">
              <label className="cal-f">
                <span>Display name</span>
                <input
                  type="text"
                  autoFocus
                  value={draft.displayName}
                  onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
                />
              </label>
              <label className="cal-f">
                <span>Organization</span>
                <input
                  type="text"
                  value={draft.organization}
                  onChange={(e) => setDraft({ ...draft, organization: e.target.value })}
                />
              </label>
              <label className="cal-f">
                <span>First name</span>
                <input
                  type="text"
                  value={draft.givenName}
                  onChange={(e) => setDraft({ ...draft, givenName: e.target.value })}
                />
              </label>
              <label className="cal-f">
                <span>Last name</span>
                <input
                  type="text"
                  value={draft.familyName}
                  onChange={(e) => setDraft({ ...draft, familyName: e.target.value })}
                />
              </label>
              <label className="cal-f">
                <span>Title</span>
                <input
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </label>
              <label className="cal-f">
                <span>Birthday</span>
                <input
                  type="date"
                  value={draft.birthday}
                  onChange={(e) => setDraft({ ...draft, birthday: e.target.value })}
                />
              </label>
              <label className="cal-f contact-span-2">
                <span>Email (comma-separated)</span>
                <input
                  type="text"
                  placeholder="name@example.com"
                  value={draft.email}
                  onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                />
              </label>
              <label className="cal-f contact-span-2">
                <span>Phone (comma-separated)</span>
                <input
                  type="text"
                  placeholder="+1 555-0100"
                  value={draft.phone}
                  onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                />
              </label>
              <label className="cal-f contact-span-2">
                <span>Groups (comma-separated)</span>
                <input
                  type="text"
                  placeholder="Family, Friends, Work"
                  value={draft.groups}
                  onChange={(e) => setDraft({ ...draft, groups: e.target.value })}
                />
              </label>
              <label className="cal-vip-chk contact-span-2">
                <input
                  type="checkbox"
                  checked={draft.isVip}
                  onChange={(e) => setDraft({ ...draft, isVip: e.target.checked })}
                />
                VIP sender
              </label>
              {draft.id === null && graphEnabled && graphAccountId !== null && (
                <label className="cal-vip-chk contact-span-2">
                  <input
                    type="checkbox"
                    checked={saveToGraph}
                    onChange={(e) => setSaveToGraph(e.target.checked)}
                  />
                  Also save to Exchange (Microsoft Graph)
                </label>
              )}
            </div>
          </div>
        ) : selected ? (
          <div className="contact-card">
            <div className="contact-card-hdr">
              <div className="contact-hero">
                <div
                  className="contact-avatar-lg"
                  style={
                    photoUrls[Number(selected.id)]
                      ? undefined
                      : { background: avatarColour(selected.emails[0] || selected.displayName), color: "#fff" }
                  }
                >
                  {photoUrls[Number(selected.id)] ? (
                    <img src={photoUrls[Number(selected.id)]!} alt="" className="avatar-img" />
                  ) : (
                    initialsOf(selected.displayName)
                  )}
                </div>
                <div>
                  <h2>
                    {selected.displayName}
                    {selected.isVip ? " ★" : ""}
                  </h2>
                  {(selected.title || selected.organization) && (
                    <p className="contact-sub">
                      {[selected.title, selected.organization].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </div>
              </div>
              <div className="contact-card-actions">
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (file) void handlePhotoFile(Number(selected.id), file);
                  }}
                />
                {selected.emails[0] && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => onComposeTo(selected.emails[0]!)}
                  >
                    <Icon name="compose" size={14} />
                    <span>Send Email</span>
                  </button>
                )}
                <button type="button" className="btn" onClick={() => startEdit(selected)}>
                  Edit
                </button>
                <HubMoreMenu
                  ariaLabel="Start video call or chat"
                  label={
                    <>
                      <Icon name="video" size={14} />
                      <span>Call</span>
                    </>
                  }
                >
                  {(close) => {
                    const primaryEmail = selected.emails[0] ?? "";
                    const contactPref = getContactCallPref(primaryEmail);
                    const defProv = contactPref ?? getVideoProviderPref();
                    const callTitle = selected.displayName || primaryEmail;
                    return (
                      <>
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void launchExternalCall(
                              buildVideoCallUrl(defProv, { title: callTitle, email: primaryEmail }),
                            );
                          }}
                        >
                          Start Video Call ({videoProviderLabel(defProv)})
                          {contactPref ? " ★" : ""}
                        </button>
                        {primaryEmail && (
                          <div className="rp-more-row" style={{ padding: "4px 8px" }}>
                            <span className="rp-more-lbl">Prefer:</span>
                            <select
                              className="tasks-select"
                              aria-label="Preferred call app for contact"
                              value={contactPref ?? ""}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const val = e.currentTarget.value as VideoCallProvider | "";
                                setContactCallPref(primaryEmail, val || null);
                                setStatusInfo(
                                  val
                                    ? `Saved ${videoProviderLabel(val)} for ${callTitle}.`
                                    : `Reset ${callTitle} to default video provider.`,
                                );
                              }}
                            >
                              <option value="">Default ({videoProviderLabel(getVideoProviderPref())})</option>
                              {VIDEO_CALL_PROVIDERS.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            const url = buildVideoCallUrl(defProv === "custom" ? "custom" : "jitsi", {
                              title: callTitle,
                            });
                            void navigator.clipboard?.writeText(url).then(() =>
                              setStatusInfo("Copied meeting link."),
                            );
                            close();
                          }}
                        >
                          Copy Meeting Link
                        </button>
                        <div className="tasks-pop-div" />
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void launchExternalCall(buildVideoCallUrl("google_meet"));
                          }}
                        >
                          Google Meet
                        </button>
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void launchExternalCall(
                              buildVideoCallUrl("teams", { email: primaryEmail }),
                            );
                          }}
                        >
                          Microsoft Teams Call
                        </button>
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void launchExternalCall(buildVideoCallUrl("zoom"));
                          }}
                        >
                          Zoom Meeting
                        </button>
                        <div className="tasks-pop-div" />
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void launchExternalCall(buildChatUrl("teams", primaryEmail));
                          }}
                        >
                          Chat in Microsoft Teams
                        </button>
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void launchExternalCall(buildChatUrl("google_chat", primaryEmail));
                          }}
                        >
                          Open Google Chat
                        </button>
                      </>
                    );
                  }}
                </HubMoreMenu>
                <HubMoreMenu ariaLabel="More contact actions">
                  {(close) => (
                    <>
                      <button
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          close();
                          void toggleVipQuick(selected);
                        }}
                      >
                        {selected.isVip ? "Remove VIP" : "Mark VIP"}
                      </button>
                      <button
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          close();
                          photoInputRef.current?.click();
                        }}
                      >
                        Change Photo…
                      </button>
                      {photoUrls[Number(selected.id)] && (
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            close();
                            void handleRemovePhoto(Number(selected.id));
                          }}
                        >
                          Remove Photo
                        </button>
                      )}
                      <button
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          const lines: string[] = [selected.displayName];
                          const role = [selected.title, selected.organization].filter(Boolean).join(" · ");
                          if (role) lines.push(role);
                          for (const em of selected.emails) lines.push(`Email: ${em}`);
                          for (const ph of selected.phones) lines.push(`Phone: ${ph}`);
                          if (selected.birthday) lines.push(`Birthday: ${selected.birthday}`);
                          for (const adr of selected.addresses ?? []) lines.push(`Address: ${adr.replace(/\s*\n\s*/g, ", ")}`);
                          if (selected.notes?.trim()) lines.push(`Notes: ${selected.notes.trim()}`);
                          copyText("card", lines.join("\n"), "contact card");
                          close();
                        }}
                      >
                        {copiedField === "card" ? "Copied ✓" : "Copy Card"}
                      </button>
                      <div className="tasks-pop-div" />
                      <button
                        type="button"
                        className="rp-snooze-item hub-menu-danger"
                        disabled={busy}
                        onClick={() => {
                          close();
                          void removeSelected();
                        }}
                      >
                        Delete Contact
                      </button>
                    </>
                  )}
                </HubMoreMenu>
              </div>
            </div>

            <dl className="contact-fields">
              <dt>Email</dt>
              <dd style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 3 }}>
                {selected.emails.length > 0 ? (
                  selected.emails.map((em) => (
                    <div key={em} className="contact-val-row">
                      <button
                        type="button"
                        className="linklike contact-email-link"
                        onClick={() => onComposeTo(em)}
                      >
                        {em}
                      </button>
                      <button
                        type="button"
                        className="contact-copy-btn"
                        aria-label={`Copy ${em}`}
                        title="Copy email"
                        onClick={() => copyText(`em:${em}`, em, em)}
                      >
                        {copiedField === `em:${em}` ? "✓" : "Copy"}
                      </button>
                    </div>
                  ))
                ) : (
                  <span className="contact-muted">None</span>
                )}
              </dd>
              <dt>Phone</dt>
              <dd style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                {selected.phones.length > 0 ? (
                  selected.phones.map((ph) => (
                    <div key={ph} className="contact-val-row">
                      <span>{ph}</span>
                      <button
                        type="button"
                        className="contact-copy-btn"
                        aria-label={`Copy ${ph}`}
                        title="Copy phone"
                        onClick={() => copyText(`ph:${ph}`, ph, ph)}
                      >
                        {copiedField === `ph:${ph}` ? "✓" : "Copy"}
                      </button>
                    </div>
                  ))
                ) : (
                  <span className="contact-muted">None</span>
                )}
              </dd>
              <dt>Birthday</dt>
              <dd>
                {selected.birthday || <span className="contact-muted">None</span>}
              </dd>
              {selected.title && (
                <>
                  <dt>Title</dt>
                  <dd>{selected.title}</dd>
                </>
              )}
              <dt>Organization</dt>
              <dd>
                {selected.organization || <span className="contact-muted">None</span>}
              </dd>
              {selected.addresses && selected.addresses.length > 0 && (
                <>
                  <dt>Address</dt>
                  <dd style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {selected.addresses.map((adr, i) => (
                      <div key={i} className="contact-val-row">
                        <span style={{ whiteSpace: "pre-line" }}>{adr}</span>
                        <button
                          type="button"
                          className="contact-copy-btn"
                          aria-label="Copy address"
                          title="Copy address"
                          onClick={() => copyText(`adr:${i}`, adr, "address")}
                        >
                          {copiedField === `adr:${i}` ? "✓" : "Copy"}
                        </button>
                      </div>
                    ))}
                  </dd>
                </>
              )}
              {selected.urls && selected.urls.length > 0 && (
                <>
                  <dt>Website</dt>
                  <dd style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2 }}>
                    {selected.urls.map((u) => (
                      <button
                        key={u}
                        type="button"
                        className="linklike contact-email-link"
                        onClick={() => void openExternalUrl(u)}
                      >
                        {u}
                      </button>
                    ))}
                  </dd>
                </>
              )}
              {selected.notes && (
                <>
                  <dt>Notes</dt>
                  <dd style={{ whiteSpace: "pre-line" }}>{selected.notes}</dd>
                </>
              )}
              {((selected.groups && selected.groups.length > 0) || groups.length > 0) && (
                <>
                  <dt>Groups</dt>
                  <dd className="contact-group-pills">
                    {(selected.groups ?? []).map((gname) => (
                      <span
                        key={`sync:${gname}`}
                        className="contact-grp-pill active"
                        title="Synced Google / server group"
                      >
                        {gname}
                      </span>
                    ))}
                    {groups.map((g) => {
                      const member = g.contactIds.includes(Number(selected.id));
                      return (
                        <button
                          key={g.id}
                          type="button"
                          className={`contact-grp-pill${member ? " active" : ""}`}
                          onClick={() => {
                            const cid = Number(selected.id);
                            updateGroups(
                              groups.map((x) =>
                                x.id !== g.id
                                  ? x
                                  : {
                                      ...x,
                                      contactIds: member
                                        ? x.contactIds.filter((id) => id !== cid)
                                        : [...x.contactIds, cid],
                                    },
                              ),
                            );
                          }}
                        >
                          {member ? "✓ " : "+ "}
                          {g.name}
                        </button>
                      );
                    })}
                  </dd>
                </>
              )}
            </dl>

            <section className="contact-notes-box" aria-label="Private contact note">
              <div className="contact-recent-hdr">
                <h3>Private Note</h3>
                {noteDraft.trim() !== (contactNotes[String(selected.id)] ?? "") && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      setContactNote(Number(selected.id), noteDraft);
                      setStatusInfo("Saved private contact note.");
                    }}
                  >
                    Save Note
                  </button>
                )}
              </div>
              <textarea
                className="contact-note-input"
                rows={2}
                placeholder="Add a local-only note for this contact…"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.currentTarget.value)}
                onBlur={() => {
                  const saved = contactNotes[String(selected.id)] ?? "";
                  if (noteDraft.trim() !== saved) {
                    setContactNote(Number(selected.id), noteDraft);
                  }
                }}
              />
            </section>

            {selected.emails.length > 0 && (
              <section className="contact-recent-msgs" aria-label="Recent messages">
                <div className="contact-recent-hdr">
                  <h3>Recent Messages</h3>
                  {onViewContactMessages && (
                    <button
                      type="button"
                      className="linklike"
                      onClick={() => onViewContactMessages(selected.emails[0]!)}
                    >
                      View all
                    </button>
                  )}
                </div>
                {recentLoading ? (
                  <p className="contact-muted">Loading recent messages…</p>
                ) : recentMsgs.length === 0 ? (
                  <p className="contact-muted">No messages from {selected.emails[0]} yet.</p>
                ) : (
                  <ul className="contact-recent-list">
                    {recentMsgs.map((m) => (
                      <li key={m.id}>
                        <button
                          type="button"
                          className="contact-recent-row"
                          onClick={() => onViewContactMessages?.(selected.emails[0]!)}
                        >
                          <span className="contact-recent-subj">{m.subject || "(No subject)"}</span>
                          <span className="contact-recent-date">{m.date}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        ) : (
          <div className="contact-empty-main">
            <Icon name="contacts" size={32} />
            <p>Select a contact or create a new one.</p>
            <button type="button" className="btn primary" onClick={startNew}>
              + New Contact
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
