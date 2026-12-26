import { useMemo, useState } from "react";
import type { SubscriptionSenderDto } from "../lib/store";
import { Icon } from "./Icon";

type SubSort = "recent" | "count" | "unread";

export function SubscriptionsView({
  items,
  onUnsubscribe,
  onArchiveAll,
  onAutoArchive,
}: {
  readonly items: readonly SubscriptionSenderDto[];
  readonly onUnsubscribe: (item: SubscriptionSenderDto) => Promise<void>;
  readonly onArchiveAll: (senderAddr: string) => Promise<void>;
  readonly onAutoArchive: (senderAddr: string, senderName: string) => Promise<void>;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SubSort>("recent");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const keyOf = (item: SubscriptionSenderDto) => item.listId || item.senderAddr;

  const sortedItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const copy = q
      ? items.filter(
          (it) =>
            it.senderAddr.toLowerCase().includes(q) ||
            (it.senderName ?? "").toLowerCase().includes(q) ||
            (it.listId ?? "").toLowerCase().includes(q),
        )
      : [...items];
    if (sortBy === "count") {
      copy.sort((a, b) => b.messageCount - a.messageCount || Number(b.latestDate) - Number(a.latestDate));
    } else if (sortBy === "unread") {
      copy.sort((a, b) => b.unreadCount - a.unreadCount || b.messageCount - a.messageCount);
    } else {
      copy.sort((a, b) => Number(b.latestDate) - Number(a.latestDate));
    }
    return copy;
  }, [items, sortBy, query]);

  const exportCsv = () => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = [
      ["Sender Name", "Email", "List-Id", "Messages", "Unread", "One-Click Unsubscribe", "Unsubscribe URL"].join(","),
      ...sortedItems.map((it) =>
        [
          esc(it.senderName ?? ""),
          esc(it.senderAddr),
          esc(it.listId ?? ""),
          String(it.messageCount),
          String(it.unreadCount),
          it.oneClick ? "Yes" : "No",
          esc(it.unsubscribeUrl ?? it.unsubscribeMailto ?? ""),
        ].join(","),
      ),
    ];
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-subscriptions.csv";
    a.click();
    URL.revokeObjectURL(url);
    setNote(`Exported ${sortedItems.length} subscription(s) to CSV.`);
  };

  const toggleOne = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAll = () => {
    if (selected.size === sortedItems.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(sortedItems.map(keyOf)));
    }
  };

  const run = async (key: string, fn: () => Promise<void>, okMsg: string) => {
    setBusyKey(key);
    setNote("");
    setError("");
    try {
      await fn();
      setNote(okMsg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyKey(null);
    }
  };

  const selectedItems = sortedItems.filter((it) => selected.has(keyOf(it)));
  const selectedOneClick = selectedItems.filter((it) => it.oneClick && it.unsubscribeUrl);

  return (
    <div className="outbox-pane" role="region" aria-label="Subscriptions and newsletters">
      <div className="outbox-head">
        <div>
          <h2>Subscriptions</h2>
          <p className="outbox-sub">
            Recurring newsletters and mailing lists detected from List-Unsubscribe and List-Id headers.
          </p>
        </div>
        {items.length > 0 && (
          <div className="subs-controls">
            <input
              type="search"
              className="prefs-search-input"
              aria-label="Filter subscriptions"
              placeholder="Filter sender or domain…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            <select
              className="tasks-select"
              aria-label="Sort subscriptions"
              value={sortBy}
              onChange={(e) => setSortBy(e.currentTarget.value as SubSort)}
            >
              <option value="recent">Most recent</option>
              <option value="count">Most emails</option>
              <option value="unread">Most unread</option>
            </select>
            <button type="button" className="btn" onClick={exportCsv}>
              Export CSV
            </button>
          </div>
        )}
      </div>

      {items.length > 0 && (
        <div className="subs-bulk-bar">
          <label className="subs-select-all">
            <input
              type="checkbox"
              checked={sortedItems.length > 0 && selected.size === sortedItems.length}
              onChange={toggleAll}
            />
            <span>
              {selected.size > 0 ? `${selected.size} selected` : `Select all (${sortedItems.length})`}
            </span>
          </label>
          {selected.size > 0 && (
            <div className="subs-bulk-actions">
              {selectedOneClick.length > 0 && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void run(
                      "bulk-unsub",
                      async () => {
                        for (const it of selectedOneClick) {
                          await onUnsubscribe(it);
                        }
                        setSelected(new Set());
                      },
                      `Sent one-click unsubscribe to ${selectedOneClick.length} sender(s).`,
                    )
                  }
                >
                  Unsubscribe Selected ({selectedOneClick.length})
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={busyKey !== null}
                onClick={() =>
                  void run(
                    "bulk-archive",
                    async () => {
                      for (const it of selectedItems) {
                        await onArchiveAll(it.senderAddr);
                      }
                      setSelected(new Set());
                    },
                    `Archived inbox messages from ${selectedItems.length} sender(s).`,
                  )
                }
              >
                Archive All from Selected
              </button>
            </div>
          )}
        </div>
      )}

      {note && <p className="prefs-note" role="status">{note}</p>}
      {error && <p className="onboarding-error" role="alert">{error}</p>}

      {items.length === 0 ? (
        <div className="outbox-empty">
          <Icon name="envelope" size={28} />
          <p>No subscriptions found</p>
          <span>Mailing lists and newsletters with List-Unsubscribe or List-Id headers appear here automatically.</span>
        </div>
      ) : (
        <div className="outbox-list">
          {sortedItems.map((item) => {
            const key = keyOf(item);
            const isSel = selected.has(key);
            const last = new Date(Number(item.latestDate) * 1000).toLocaleDateString([], {
              month: "short",
              day: "numeric",
              year: "numeric",
            });
            const hasUnsub = Boolean(item.unsubscribeUrl || item.unsubscribeMailto);
            return (
              <div key={key} className={`outbox-row${isSel ? " is-selected" : ""}`}>
                <input
                  type="checkbox"
                  className="subs-row-chk"
                  checked={isSel}
                  aria-label={`Select ${item.senderName || item.senderAddr}`}
                  onChange={() => toggleOne(key)}
                />
                <div className="outbox-row-main">
                  <div className="outbox-row-title">{item.senderName || item.senderAddr}</div>
                  <div className="outbox-row-to">
                    {item.senderAddr}
                    {item.listId ? ` · ${item.listId}` : ""}
                  </div>
                  <div className="outbox-badge is-scheduled">
                    {item.messageCount} msg{item.messageCount === 1 ? "" : "s"}
                    {item.unreadCount > 0 ? ` (${item.unreadCount} unread)` : ""}
                    {` · Last ${last}`}
                    {item.oneClick ? " · One-click" : ""}
                  </div>
                </div>
                <div className="outbox-row-actions">
                  {hasUnsub && (
                    <button
                      type="button"
                      className="btn-undo"
                      disabled={busyKey === key}
                      onClick={() =>
                        void run(
                          key,
                          () => onUnsubscribe(item),
                          item.oneClick
                            ? `Sent one-click unsubscribe to ${item.senderName || item.senderAddr}.`
                            : `Opened unsubscribe for ${item.senderName || item.senderAddr}.`,
                        )
                      }
                    >
                      Unsubscribe
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-draft"
                    disabled={busyKey === key}
                    onClick={() =>
                      void run(
                        key,
                        () => onArchiveAll(item.senderAddr),
                        `Archived inbox messages from ${item.senderName || item.senderAddr}.`,
                      )
                    }
                  >
                    Archive all
                  </button>
                  <button
                    type="button"
                    className="btn-draft"
                    disabled={busyKey === key}
                    onClick={() =>
                      void run(
                        key,
                        () => onAutoArchive(item.senderAddr, item.senderName),
                        `Created auto-archive rule for ${item.senderName || item.senderAddr}.`,
                      )
                    }
                  >
                    Auto-archive future
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
