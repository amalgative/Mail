import { useMemo, useState } from "react";
import type { FollowUpItemDto } from "../lib/store";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";

type FollowUpSort = "overdue" | "soonest" | "latest";

export function FollowUpsView({
  items,
  onOpenMessage,
  onNudge,
  onSnooze,
  onDismiss,
}: {
  readonly items: readonly FollowUpItemDto[];
  readonly onOpenMessage: (messageId: number) => void;
  readonly onNudge: (item: FollowUpItemDto) => void;
  readonly onSnooze: (messageId: number, remindAt: number) => Promise<void>;
  readonly onDismiss: (messageId: number) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<FollowUpSort>("overdue");
  const [note, setNote] = useState("");
  const dueItems = items.filter((it) => it.isDue);

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const copy = q
      ? items.filter(
          (it) =>
            (it.subject || "").toLowerCase().includes(q) ||
            (it.senderDisplay || "").toLowerCase().includes(q) ||
            (it.note || "").toLowerCase().includes(q),
        )
      : [...items];
    if (sortBy === "soonest") {
      copy.sort((a, b) => Number(a.remindAt) - Number(b.remindAt));
    } else if (sortBy === "latest") {
      copy.sort((a, b) => Number(b.remindAt) - Number(a.remindAt));
    } else {
      copy.sort((a, b) => {
        if (a.isDue !== b.isDue) return a.isDue ? -1 : 1;
        return Number(a.remindAt) - Number(b.remindAt);
      });
    }
    return copy;
  }, [items, query, sortBy]);

  const exportCsv = () => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = [
      ["Subject", "Sender", "Due", "Overdue", "Note"].join(","),
      ...visibleItems.map((it) =>
        [
          esc(it.subject || "(No subject)"),
          esc(it.senderDisplay || "Unknown"),
          esc(new Date(Number(it.remindAt) * 1000).toISOString()),
          it.isDue ? "Yes" : "No",
          esc(it.note || ""),
        ].join(","),
      ),
    ];
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-follow-ups.csv";
    a.click();
    URL.revokeObjectURL(url);
    setNote(`Exported ${visibleItems.length} follow-up(s) to CSV.`);
  };

  const exportMarkdown = () => {
    const lines = [
      "# Follow-Up Reminders",
      "",
      ...visibleItems.map((it) => {
        const when = new Date(Number(it.remindAt) * 1000).toLocaleString();
        return `- [${it.isDue ? "OVERDUE" : "PENDING"}] **${it.subject || "(No subject)"}** — ${it.senderDisplay || "Unknown"} (${when})${it.note ? ` — ${it.note}` : ""}`;
      }),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-follow-ups.md";
    a.click();
    URL.revokeObjectURL(url);
    setNote(`Exported ${visibleItems.length} follow-up(s) to Markdown.`);
  };
  const tomorrowUnix = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };
  const nextWeekUnix = () => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    d.setHours(9, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };
  return (
    <div className="outbox-pane" role="region" aria-label="Follow-up reminders">
      <div className="outbox-head">
        <div className="hub-head-title">
          <h2>
            Follow-Ups ({visibleItems.length}{query.trim() ? ` / ${items.length}` : ""})
          </h2>
          {dueItems.length > 0 && (
            <span className="outbox-badge is-failed">{dueItems.length} overdue</span>
          )}
        </div>
        <div className="subs-controls">
          {items.length > 0 && (
            <>
              <input
                type="search"
                className="prefs-search-input"
                aria-label="Filter follow-ups"
                placeholder="Filter sender or subject…"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
              <HubMoreMenu ariaLabel="More follow-up actions">
                {(close) => (
                  <>
                    <label className="ml-pop-lbl" htmlFor="followups-sort-select">
                      Sort by
                    </label>
                    <select
                      id="followups-sort-select"
                      className="tasks-select"
                      aria-label="Sort follow-ups"
                      value={sortBy}
                      onChange={(e) => {
                        setSortBy(e.currentTarget.value as FollowUpSort);
                        close();
                      }}
                    >
                      <option value="overdue">Overdue first</option>
                      <option value="soonest">Soonest first</option>
                      <option value="latest">Latest first</option>
                    </select>
                    <div className="tasks-pop-div" />
                    <span className="ml-pop-lbl">Export</span>
                    <button
                      type="button"
                      className="rp-snooze-item"
                      onClick={() => {
                        close();
                        exportCsv();
                      }}
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      className="rp-snooze-item"
                      onClick={() => {
                        close();
                        exportMarkdown();
                      }}
                    >
                      Export Markdown (.md)
                    </button>
                    {dueItems.length > 0 && (
                      <>
                        <div className="tasks-pop-div" />
                        <button
                          type="button"
                          className="rp-snooze-item hub-menu-danger"
                          onClick={() => {
                            close();
                            void Promise.all(dueItems.map((it) => onDismiss(Number(it.messageId))));
                          }}
                        >
                          Clear All Overdue ({dueItems.length})
                        </button>
                      </>
                    )}
                  </>
                )}
              </HubMoreMenu>
            </>
          )}
        </div>
      </div>
      {note && <p className="prefs-note" role="status">{note}</p>}

      {items.length === 0 ? (
        <div className="outbox-empty">
          <Icon name="clock" size={28} />
          <p>No follow-up reminders</p>
          <span>Use Follow Up in the reading pane or Compose options to get reminded if no one replies.</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="outbox-empty">
          <p>No follow-ups match “{query}”</p>
        </div>
      ) : (
        <div className="outbox-list">
          {visibleItems.map((item) => {
            const id = Number(item.messageId);
            const isPendingOutbound = id < 0;
            const remindAt = Number(item.remindAt);
            const when = new Date(remindAt * 1000).toLocaleString([], {
              weekday: "short",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            });
            return (
              <div key={id} className={`outbox-row${item.isDue ? " followup-due" : ""}`}>
                <div className="outbox-row-main">
                  <div className="outbox-row-title">{item.subject || "(No subject)"}</div>
                  <div className="outbox-row-to">
                    {item.senderDisplay || "Unknown"}
                    {item.note ? ` · ${item.note}` : ""}
                    {isPendingOutbound ? " · Awaiting Sent sync" : ""}
                  </div>
                  <div className={`outbox-badge ${item.isDue ? "is-failed" : "is-scheduled"}`}>
                    {item.isDue ? `Overdue · ${when}` : `Remind · ${when}`}
                  </div>
                </div>
                <div className="outbox-row-actions">
                  <button
                    type="button"
                    className="btn-undo"
                    disabled={isPendingOutbound}
                    title={isPendingOutbound ? "Waiting for Sent folder sync" : "Open message"}
                    onClick={() => onOpenMessage(id)}
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    className="btn-draft"
                    onClick={() => onNudge(item)}
                  >
                    Send nudge
                  </button>
                  <button
                    type="button"
                    className="btn-draft"
                    onClick={() => void onSnooze(id, tomorrowUnix())}
                  >
                    Tomorrow
                  </button>
                  <button
                    type="button"
                    className="btn-draft"
                    onClick={() => void onSnooze(id, nextWeekUnix())}
                  >
                    Next Week
                  </button>
                  <button
                    type="button"
                    className="btn-draft"
                    onClick={() => void onDismiss(id)}
                  >
                    Dismiss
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
