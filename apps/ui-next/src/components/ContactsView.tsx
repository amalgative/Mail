import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ContactInfo } from "../ipc/ContactInfo";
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
} from "../lib/store";
import type { Message } from "../lib/types";
import {
  avatarColour,
  clearContactPhotoUrl,
  loadContactPhotoUrl,
  setContactPhotoUrl,
} from "../lib/avatar";
import { getContactGroups, saveContactGroups, type ContactGroup } from "../lib/prefs";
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
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");
  const [addingGroup, setAddingGroup] = useState(false);
  const [dupReviewOpen, setDupReviewOpen] = useState(false);
  const [photoUrls, setPhotoUrls] = useState<Record<number, string | null>>({});
  const vcardInputRef = useRef<HTMLInputElement | null>(null);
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

  const duplicateClusters = useMemo(() => {
    if (contacts.length < 2) return [] as ContactInfo[][];
    const parent = new Map<number, number>();
    const find = (x: number): number => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r) ?? r;
      return r;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    };
    for (const c of contacts) parent.set(Number(c.id), Number(c.id));

    const byEmail = new Map<string, number>();
    const byName = new Map<string, number>();
    for (const c of contacts) {
      const id = Number(c.id);
      for (const em of c.emails) {
        const key = em.trim().toLowerCase();
        if (!key) continue;
        const prev = byEmail.get(key);
        if (prev !== undefined) union(prev, id);
        else byEmail.set(key, id);
      }
      const nkey = c.displayName.trim().toLowerCase();
      if (nkey) {
        const prev = byName.get(nkey);
        if (prev !== undefined) union(prev, id);
        else byName.set(nkey, id);
      }
    }

    const clusters = new Map<number, ContactInfo[]>();
    for (const c of contacts) {
      const r = find(Number(c.id));
      const arr = clusters.get(r) ?? [];
      arr.push(c);
      clusters.set(r, arr);
    }
    return [...clusters.values()].filter((cl) => cl.length > 1);
  }, [contacts]);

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

  const syncedGroups = useMemo(() => {
    const map = new Map<string, { name: string; contactIds: number[] }>();
    for (const c of contacts) {
      const cid = Number(c.id);
      for (const gname of c.groups ?? []) {
        const key = gname.trim().toLowerCase();
        if (!key) continue;
        const entry = map.get(key) ?? { name: gname.trim(), contactIds: [] };
        if (!entry.contactIds.includes(cid)) entry.contactIds.push(cid);
        map.set(key, entry);
      }
    }
    return [...map.entries()]
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([key, v]) => ({ id: `sync:${key}`, name: v.name, contactIds: v.contactIds, synced: true as const }));
  }, [contacts]);

  const allGroups = useMemo(
    () => [
      ...syncedGroups,
      ...groups.map((g) => ({ ...g, synced: false as const })),
    ],
    [syncedGroups, groups],
  );

  const activeGroup = useMemo(
    () => (activeGroupId ? allGroups.find((g) => g.id === activeGroupId) ?? null : null),
    [allGroups, activeGroupId],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return contacts.filter((c) => {
      if (filter === "vip" && !c.isVip) return false;
      if (activeGroup && !activeGroup.contactIds.includes(Number(c.id))) return false;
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
  }, [contacts, query, filter, activeGroup]);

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
      <aside className="contacts-rail">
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
        <div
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
                  ref={(el) => {
                    rowRefs.current[id] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`contacts-row${active ? " active" : ""}`}
                  onClick={() => {
                    setSelectedId(id);
                    setEditing(false);
                    setStatusError(null);
                  }}
                >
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

        <div className="contacts-groups-section">
          <div className="contacts-groups-hdr">
            <span className="s-label">Groups</span>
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
          {allGroups.map((g) => {
            const memberEmails = contacts
              .filter((c) => g.contactIds.includes(Number(c.id)) && c.emails[0])
              .map((c) => c.emails[0]!);
            return (
              <div
                key={g.id}
                className={`contacts-grp-row${activeGroupId === g.id ? " active" : ""}`}
                title={g.synced ? "Synced Google / server group" : "Local group"}
              >
                <button
                  type="button"
                  className="contacts-grp-btn"
                  onClick={() => setActiveGroupId((prev) => (prev === g.id ? null : g.id))}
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
                {!g.synced && (
                  <button
                    type="button"
                    className="contacts-grp-act"
                    title="Delete group"
                    aria-label={`Delete group ${g.name}`}
                    onClick={() => {
                      updateGroups(groups.filter((x) => x.id !== g.id));
                      if (activeGroupId === g.id) setActiveGroupId(null);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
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
          <button
            type="button"
            className="btn"
            onClick={() => vcardInputRef.current?.click()}
          >
            Import vCard
          </button>
          <button
            type="button"
            className="btn"
            disabled={contacts.length === 0}
            onClick={() => {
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
            Export vCard
          </button>
        </div>
        {statusInfo && (
          <div className="contacts-rail-note" role="status">
            {statusInfo}
          </div>
        )}
      </aside>
      )}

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
                <button
                  type="button"
                  className="btn"
                  onClick={() => void toggleVipQuick(selected)}
                >
                  {selected.isVip ? "Remove VIP" : "Mark VIP"}
                </button>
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
                <button
                  type="button"
                  className="btn"
                  onClick={() => photoInputRef.current?.click()}
                >
                  Photo
                </button>
                {photoUrls[Number(selected.id)] && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleRemovePhoto(Number(selected.id))}
                  >
                    Remove Photo
                  </button>
                )}
                <button type="button" className="btn" onClick={() => startEdit(selected)}>
                  Edit
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() => void removeSelected()}
                >
                  Delete
                </button>
              </div>
            </div>

            <dl className="contact-fields">
              <dt>Email</dt>
              <dd style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2 }}>
                {selected.emails.length > 0 ? (
                  selected.emails.map((em) => (
                    <button
                      key={em}
                      type="button"
                      className="linklike contact-email-link"
                      onClick={() => onComposeTo(em)}
                    >
                      {em}
                    </button>
                  ))
                ) : (
                  <span className="contact-muted">None</span>
                )}
              </dd>
              <dt>Phone</dt>
              <dd style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                {selected.phones.length > 0 ? (
                  selected.phones.map((ph) => <span key={ph}>{ph}</span>)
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
                      <span key={i} style={{ whiteSpace: "pre-line" }}>{adr}</span>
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
