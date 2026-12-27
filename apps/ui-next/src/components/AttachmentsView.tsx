import { useCallback, useEffect, useMemo, useState } from "react";
import type { AttachmentBrowserItem } from "../ipc/AttachmentBrowserItem";
import {
  amalgativeGetConfig,
  amalgativeListDestinations,
  amalgativeSaveAttachment,
  downloadAttachment,
  loadAllAttachments,
  openAttachment,
  saveAttachment,
  type AmalgativeConfigDto,
  type AmalgativeDestinationsDto,
} from "../lib/store";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";

const CATS = [
  { id: "all", label: "All" },
  { id: "images", label: "Images" },
  { id: "pdf", label: "PDFs" },
  { id: "docs", label: "Docs" },
  { id: "archives", label: "Archives" },
] as const;

type AttCat = (typeof CATS)[number]["id"];

function formatBytes(raw: bigint | number): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(sec: bigint | number): string {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return "";
  return new Date(n * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function shortTypeBadge(mime: string, filename: string): string {
  const low = mime.toLowerCase();
  if (low.startsWith("image/")) return "IMG";
  if (low === "application/pdf" || filename.toLowerCase().endsWith(".pdf")) return "PDF";
  if (low.includes("zip") || low.includes("tar") || low.includes("gzip") || low.includes("7z")) {
    return "ZIP";
  }
  const dot = filename.lastIndexOf(".");
  if (dot >= 0 && dot < filename.length - 1 && filename.length - dot <= 5) {
    return filename.slice(dot + 1).toUpperCase();
  }
  return "FILE";
}

export function AttachmentsView({
  onOpenMessage,
  onPreviewAttachment,
}: {
  readonly onOpenMessage: (messageId: number) => void;
  readonly onPreviewAttachment: (messageId: number, partId: number) => void;
}) {
  const [category, setCategory] = useState<AttCat>("all");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<readonly AttachmentBrowserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [amCfg, setAmCfg] = useState<AmalgativeConfigDto | null>(null);
  const [dests, setDests] = useState<AmalgativeDestinationsDto | null>(null);
  const [amTarget, setAmTarget] = useState<{
    messageId: number;
    partId: number;
    filename: string;
  } | null>(null);
  const [destKind, setDestKind] = useState<"planroom" | "draft_space" | "sign_request">("planroom");
  const [destId, setDestId] = useState("");
  const [signEmails, setSignEmails] = useState("");
  const [amBusy, setAmBusy] = useState(false);
  const [sortBy, setSortBy] = useState<"newest" | "largest" | "name">("newest");
  const [minSizeBytes, setMinSizeBytes] = useState<number>(0);
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const sortedItems = useMemo(() => {
    const copy =
      minSizeBytes > 0
        ? items.filter((it) => Number(it.sizeBytes) >= minSizeBytes)
        : [...items];
    if (sortBy === "largest") {
      copy.sort((a, b) => Number(b.sizeBytes) - Number(a.sizeBytes));
    } else if (sortBy === "name") {
      copy.sort((a, b) => a.filename.localeCompare(b.filename));
    } else {
      copy.sort((a, b) => Number(b.dateReceived) - Number(a.dateReceived));
    }
    return copy;
  }, [items, sortBy, minSizeBytes]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [category, query]);

  const toggleSelect = (pid: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === sortedItems.length && sortedItems.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(sortedItems.map((i) => Number(i.partId))));
    }
  };

  const handleSaveSelected = async () => {
    const targets = sortedItems.filter((i) => selectedIds.has(Number(i.partId)));
    if (targets.length === 0) return;
    setBulkBusy(true);
    setStatus(null);
    let savedCount = 0;
    try {
      for (let idx = 0; idx < targets.length; idx++) {
        const item = targets[idx]!;
        setStatus(`Saving ${idx + 1} of ${targets.length}: ${item.filename}…`);
        const ok = await ensureDownloaded(item);
        if (!ok) continue;
        const saved = await saveAttachment(Number(item.messageId), Number(item.partId));
        if (saved) savedCount += 1;
      }
      setStatus(`Saved ${savedCount} of ${targets.length} attachment(s) to Downloads.`);
      setSelectedIds(new Set());
    } catch (e) {
      setStatus(`Saved ${savedCount} before error: ${String(e)}`);
    } finally {
      setBulkBusy(false);
    }
  };

  useEffect(() => {
    void amalgativeGetConfig()
      .then((cfg) => setAmCfg(cfg ?? null))
      .catch(() => setAmCfg(null));
  }, []);

  const reload = useCallback(async (cat: AttCat, q: string) => {
    setLoading(true);
    try {
      const list = await loadAllAttachments(cat === "all" ? null : cat, q.trim() || null, 200);
      setItems(list);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void reload(category, query), 120);
    return () => window.clearTimeout(t);
  }, [category, query, reload]);

  const ensureDownloaded = async (item: AttachmentBrowserItem): Promise<boolean> => {
    if (item.downloaded) return true;
    const mid = Number(item.messageId);
    const pid = Number(item.partId);
    const res = await downloadAttachment(mid, pid);
    if (!res?.downloaded) {
      setStatus(`Could not download ${item.filename}.`);
      return false;
    }
    setItems((prev) =>
      prev.map((row) =>
        Number(row.partId) === pid
          ? { ...row, downloaded: true, sizeBytes: BigInt(res.sizeBytes || Number(row.sizeBytes)) }
          : row,
      ),
    );
    return true;
  };

  const handlePreview = async (item: AttachmentBrowserItem) => {
    const mid = Number(item.messageId);
    const pid = Number(item.partId);
    const key = `p-${pid}`;
    setStatus(null);
    if (!item.downloaded) {
      setBusyKey(key);
      try {
        const ok = await ensureDownloaded(item);
        if (!ok) return;
      } catch (e) {
        setStatus(`Could not download ${item.filename}: ${String(e)}`);
        return;
      } finally {
        setBusyKey(null);
      }
    }
    onPreviewAttachment(mid, pid);
  };

  const handleSave = async (item: AttachmentBrowserItem) => {
    const mid = Number(item.messageId);
    const pid = Number(item.partId);
    const key = `s-${pid}`;
    setStatus(null);
    setBusyKey(key);
    try {
      const ok = await ensureDownloaded(item);
      if (!ok) return;
      const saved = await saveAttachment(mid, pid);
      setStatus(saved ? `Saved ${saved.filename} to ${saved.path}` : null);
    } catch (e) {
      setStatus(`Could not save ${item.filename}: ${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpen = async (item: AttachmentBrowserItem) => {
    const mid = Number(item.messageId);
    const pid = Number(item.partId);
    const key = `o-${pid}`;
    setStatus(null);
    setBusyKey(key);
    try {
      const ok = await ensureDownloaded(item);
      if (!ok) return;
      await openAttachment(mid, pid);
    } catch (e) {
      setStatus(`Could not open ${item.filename}: ${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenAmalgative = async (item: AttachmentBrowserItem) => {
    const mid = Number(item.messageId);
    const pid = Number(item.partId);
    const key = `a-${pid}`;
    setStatus(null);
    setBusyKey(key);
    try {
      const ok = await ensureDownloaded(item);
      if (!ok) return;
      const lower = item.filename.toLowerCase();
      const defaultKind: "planroom" | "draft_space" | "sign_request" =
        lower.endsWith(".dxf") || lower.endsWith(".dwg") ? "draft_space" : "planroom";
      setDestKind(defaultKind);
      setAmTarget({ messageId: mid, partId: pid, filename: item.filename });
      const loaded = dests ?? (await amalgativeListDestinations());
      setDests(loaded);
      const list = defaultKind === "draft_space" ? loaded.draftSpaces : loaded.planrooms;
      setDestId(list[0]?.id ?? "");
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="att-browser" aria-label="Attachments browser">
      <header className="att-browser-hdr">
        <div className="att-browser-title-row">
          <h2>
            Attachments ({sortedItems.length}
            {minSizeBytes > 0 ? ` / ${items.length}` : ""}
            {sortedItems.length > 0
              ? ` · ${formatBytes(sortedItems.reduce((sum, it) => sum + Number(it.sizeBytes), 0))}`
              : ""})
          </h2>
          <div className="att-browser-cats" role="tablist" aria-label="Attachment type filter">
            {CATS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={category === c.id}
                className={`qf-pill${category === c.id ? " active" : ""}`}
                onClick={() => setCategory(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>
        <div className="att-browser-search-row">
          <input
            type="search"
            className="att-browser-search"
            placeholder="Filter by filename, sender, or subject…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            aria-label="Filter attachments"
          />
          <div className="att-browser-sort" role="group" aria-label="Attachment layout">
            <button
              type="button"
              className={`qf-pill${viewMode === "list" ? " active" : ""}`}
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
            >
              List
            </button>
            <button
              type="button"
              className={`qf-pill${viewMode === "grid" ? " active" : ""}`}
              aria-pressed={viewMode === "grid"}
              onClick={() => setViewMode("grid")}
            >
              Grid
            </button>
          </div>
          {selectedIds.size > 0 && (() => {
            const selBytes = sortedItems
              .filter((it) => selectedIds.has(Number(it.partId)))
              .reduce((sum, it) => sum + Number(it.sizeBytes), 0);
            return (
              <button
                type="button"
                className="btn primary"
                disabled={bulkBusy}
                onClick={() => void handleSaveSelected()}
              >
                {bulkBusy
                  ? "Saving…"
                  : `Save Selected (${selectedIds.size} · ${formatBytes(selBytes)})`}
              </button>
            );
          })()}
          <HubMoreMenu
            label={`Filter & Sort${(sortBy !== "newest" ? 1 : 0) + (minSizeBytes > 0 ? 1 : 0) > 0 ? ` (${(sortBy !== "newest" ? 1 : 0) + (minSizeBytes > 0 ? 1 : 0)})` : ""} ▾`}
            ariaLabel="Attachment filter, sort and actions"
            active={sortBy !== "newest" || minSizeBytes > 0}
          >
            {(close) => (
              <>
                <span className="ml-pop-lbl">Sort by</span>
                <div className="tasks-pop-row" role="group" aria-label="Sort attachments">
                  {(
                    [
                      ["newest", "Newest"],
                      ["largest", "Largest"],
                      ["name", "Name"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`qf-pill${sortBy === id ? " active" : ""}`}
                      onClick={() => setSortBy(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="ml-pop-lbl">Minimum size</span>
                <div className="tasks-pop-row" role="group" aria-label="Filter by minimum size">
                  {(
                    [
                      [0, "All sizes"],
                      [1024 * 1024, "> 1 MB"],
                      [5 * 1024 * 1024, "> 5 MB"],
                    ] as const
                  ).map(([bytes, label]) => (
                    <button
                      key={bytes}
                      type="button"
                      className={`qf-pill${minSizeBytes === bytes ? " active" : ""}`}
                      onClick={() => setMinSizeBytes(bytes)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="tasks-pop-div" />
                {sortedItems.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="rp-snooze-item"
                      disabled={bulkBusy}
                      onClick={() => {
                        close();
                        toggleSelectAll();
                      }}
                    >
                      {selectedIds.size === sortedItems.length ? "Clear Selection" : "Select All"}
                    </button>
                    <button
                      type="button"
                      className="rp-snooze-item"
                      onClick={() => {
                        close();
                        const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
                        const rows = [
                          ["Filename", "MIME Type", "Size (Bytes)", "Sender Name", "Sender Email", "Subject", "Date"].join(","),
                          ...sortedItems.map((it) =>
                            [
                              esc(it.filename),
                              esc(it.mimeType),
                              String(it.sizeBytes),
                              esc(it.senderName),
                              esc(it.senderAddr),
                              esc(it.subject),
                              esc(new Date(Number(it.dateReceived) * 1000).toISOString()),
                            ].join(","),
                          ),
                        ];
                        const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "amalgative-mail-attachments.csv";
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                    >
                      Export CSV
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="rp-snooze-item"
                  disabled={loading}
                  onClick={() => {
                    close();
                    void reload(category, query);
                  }}
                >
                  Refresh
                </button>
              </>
            )}
          </HubMoreMenu>
        </div>
        {amTarget && (
          <div className="am-inline-panel" role="dialog" aria-label="Send attachment to Amalgative">
            <div className="am-inline-panel-row">
              <strong>Send “{amTarget.filename}”</strong>
              <select
                value={destKind}
                onChange={(e) => {
                  const next = e.target.value as "planroom" | "draft_space" | "sign_request";
                  setDestKind(next);
                  if (dests) {
                    const list = next === "draft_space" ? dests.draftSpaces : dests.planrooms;
                    setDestId(list[0]?.id ?? "");
                  }
                }}
              >
                <option value="planroom">Plan Room</option>
                <option value="draft_space">Draft Space</option>
                <option value="sign_request">Signing Request</option>
              </select>
              {destKind === "planroom" && (
                <select value={destId} onChange={(e) => setDestId(e.target.value)}>
                  {(dests?.planrooms ?? []).length === 0 && <option value="">No plan rooms</option>}
                  {(dests?.planrooms ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {destKind === "draft_space" && (
                <select value={destId} onChange={(e) => setDestId(e.target.value)}>
                  {(dests?.draftSpaces ?? []).length === 0 && <option value="">No draft spaces</option>}
                  {(dests?.draftSpaces ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}
              {destKind === "sign_request" && (
                <input
                  type="text"
                  placeholder="Signer emails (comma-separated)"
                  value={signEmails}
                  onChange={(e) => setSignEmails(e.target.value)}
                />
              )}
              <button
                type="button"
                className="btn primary"
                disabled={amBusy || (destKind !== "sign_request" && !destId)}
                onClick={() => {
                  setAmBusy(true);
                  const emails = signEmails
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                  void amalgativeSaveAttachment(
                    amTarget.messageId,
                    amTarget.partId,
                    destKind,
                    destId,
                    amTarget.filename,
                    emails,
                  )
                    .then((res) => {
                      setStatus(res.label);
                      setAmTarget(null);
                      setSignEmails("");
                    })
                    .catch((e) => setStatus(String(e)))
                    .finally(() => setAmBusy(false));
                }}
              >
                {amBusy ? "Sending…" : "Send"}
              </button>
              <button type="button" className="btn" onClick={() => setAmTarget(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {status && (
          <div className="att-browser-status" role="status">
            {status}
          </div>
        )}
      </header>
      <div className="att-browser-body">
        {loading && items.length === 0 ? (
          <div className="empty">
            <div className="empty-title">Loading attachments…</div>
          </div>
        ) : items.length === 0 ? (
          <div className="empty">
            <div className="empty-title">No attachments found</div>
            <div className="empty-sub">
              {query.trim() || category !== "all"
                ? "Try clearing the filter or search query."
                : "Attachments from synced messages will appear here."}
            </div>
          </div>
        ) : sortedItems.length === 0 ? (
          <div className="empty">
            <div className="empty-title">No attachments match size filter</div>
            <div className="empty-sub">Try switching back to “All sizes”.</div>
          </div>
        ) : (
          <ul className={`att-browser-list${viewMode === "grid" ? " is-grid" : ""}`}>
            {sortedItems.map((item) => {
              const pid = Number(item.partId);
              const mid = Number(item.messageId);
              const who = item.senderName.trim() || item.senderAddr.trim() || "Unknown sender";
              return (
                <li
                  key={pid}
                  className={`att-browser-row${viewMode === "grid" ? " is-grid-card" : ""}`}
                >
                  <input
                    type="checkbox"
                    className="att-browser-chk"
                    checked={selectedIds.has(pid)}
                    onChange={() => toggleSelect(pid)}
                    aria-label={`Select ${item.filename}`}
                  />
                  <span className="att-browser-badge" aria-hidden="true">
                    {shortTypeBadge(item.mimeType, item.filename)}
                  </span>
                  <div className="att-browser-meta">
                    <div className="att-browser-name" title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="att-browser-sub">
                      <span>{who}</span>
                      <span>·</span>
                      <span>{item.subject}</span>
                      <span>·</span>
                      <span>{formatBytes(item.sizeBytes)}</span>
                      <span>·</span>
                      <span>{formatDate(item.dateReceived)}</span>
                      {!item.downloaded && <span className="att-browser-cloud">On server</span>}
                    </div>
                  </div>
                  <div className="att-browser-acts">
                    <button
                      type="button"
                      className="btn"
                      disabled={busyKey === `p-${pid}`}
                      onClick={() => void handlePreview(item)}
                    >
                      {busyKey === `p-${pid}` ? "Downloading…" : "Preview"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busyKey === `s-${pid}`}
                      onClick={() => void handleSave(item)}
                    >
                      {busyKey === `s-${pid}` ? "Saving…" : "Save"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busyKey === `o-${pid}`}
                      onClick={() => void handleOpen(item)}
                    >
                      {busyKey === `o-${pid}` ? "Opening…" : "Open"}
                    </button>
                    {amCfg?.connected && (
                      <button
                        type="button"
                        className="btn"
                        disabled={busyKey === `a-${pid}`}
                        title="Send to Amalgative Plan Room, Draft Space, or Signing Request"
                        onClick={() => void handleOpenAmalgative(item)}
                      >
                        {busyKey === `a-${pid}` ? "Loading…" : "Amalgative"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      title="Open containing message"
                      onClick={() => onOpenMessage(mid)}
                    >
                      <Icon name="envelope" size={13} />
                      <span>Message</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
