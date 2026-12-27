import { useState } from "react";
import type { OutboxEntry } from "../ipc/OutboxEntry";
import { formatHoldDuration } from "../lib/prefs";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";

function toLocalInputValue(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function OutboxView({
  entries,
  nowSec,
  onRecall,
  onSendNow,
  onReschedule,
  onRetry,
  onDiscard,
  onOpenCompose,
}: {
  readonly entries: readonly OutboxEntry[];
  readonly nowSec: number;
  readonly onRecall: (opId: number) => Promise<void>;
  readonly onSendNow: (opId: number) => Promise<void>;
  readonly onReschedule: (opId: number, sendAt: number) => Promise<void>;
  readonly onRetry: (opId: number) => Promise<void>;
  readonly onDiscard: (opId: number) => Promise<void>;
  readonly onOpenCompose: () => void;
}) {
  const [reschedId, setReschedId] = useState<number | null>(null);
  const [reschedVal, setReschedVal] = useState("");
  const [reschedErr, setReschedErr] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "failed" | "inflight">("all");
  const [query, setQuery] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);

  const q = query.trim().toLowerCase();
  const matchQuery = (e: OutboxEntry) =>
    !q ||
    (e.subject || "").toLowerCase().includes(q) ||
    e.to.join(" ").toLowerCase().includes(q);
  const pendingEntries = entries.filter((e) => e.state === "Pending" && matchQuery(e));
  const failedEntries = entries.filter((e) => e.state === "Failed" && matchQuery(e));
  const inflightEntries = entries.filter((e) => e.state === "InFlight" && matchQuery(e));
  const visibleEntries =
    statusFilter === "pending"
      ? pendingEntries
      : statusFilter === "failed"
        ? failedEntries
        : statusFilter === "inflight"
          ? inflightEntries
          : entries.filter(matchQuery);

  return (
    <div className="outbox-pane" role="region" aria-label="Scheduled and Outbox">
      <div className="outbox-head">
        <h2>Scheduled &amp; Outbox ({visibleEntries.length}{query.trim() || statusFilter !== "all" ? ` / ${entries.length}` : ""})</h2>
        <div className="subs-controls">
          {entries.length > 0 && (
            <input
              type="search"
              className="prefs-search-input"
              aria-label="Filter outbox"
              placeholder="Filter recipient or subject…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          )}
          {(failedEntries.length > 0 || pendingEntries.length > 0) && (
            <HubMoreMenu ariaLabel="Outbox bulk actions">
              {(close) => (
                <>
                  {failedEntries.length > 0 && (
                    <button
                      type="button"
                      className="rp-snooze-item"
                      disabled={batchBusy}
                      onClick={() => {
                        close();
                        setBatchBusy(true);
                        void Promise.all(failedEntries.map((e) => onRetry(Number(e.id)))).finally(
                          () => setBatchBusy(false),
                        );
                      }}
                    >
                      Retry All Failed ({failedEntries.length})
                    </button>
                  )}
                  {pendingEntries.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="rp-snooze-item"
                        disabled={batchBusy}
                        onClick={() => {
                          close();
                          setBatchBusy(true);
                          void Promise.all(
                            pendingEntries.map((e) => onSendNow(Number(e.id))),
                          ).finally(() => setBatchBusy(false));
                        }}
                      >
                        Send All Now ({pendingEntries.length})
                      </button>
                      <button
                        type="button"
                        className="rp-snooze-item"
                        disabled={batchBusy}
                        onClick={() => {
                          close();
                          setBatchBusy(true);
                          void Promise.all(
                            pendingEntries.map((e) => onRecall(Number(e.id))),
                          ).finally(() => setBatchBusy(false));
                        }}
                      >
                        Recall All ({pendingEntries.length})
                      </button>
                    </>
                  )}
                </>
              )}
            </HubMoreMenu>
          )}
          <button type="button" className="btn primary" onClick={onOpenCompose}>
            <Icon name="compose" size={14} />
            <span>New Message</span>
          </button>
        </div>
      </div>

      {entries.length > 0 && (
        <div className="outbox-filters" role="tablist" aria-label="Filter outbox by status">
          {(
            [
              ["all", `All (${entries.length})`],
              ["pending", `Scheduled (${pendingEntries.length})`],
              ["failed", `Failed (${failedEntries.length})`],
              ["inflight", `Sending (${inflightEntries.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={statusFilter === id}
              className={`qf-pill${statusFilter === id ? " active" : ""}`}
              onClick={() => setStatusFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {entries.length === 0 ? (
        <div className="outbox-empty">
          <Icon name="clock" size={28} />
          <p>No scheduled or queued messages</p>
          <span>Use the clock button next to Send in Compose to schedule a message for later.</span>
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="outbox-empty">
          <p>No messages in this status filter</p>
        </div>
      ) : (
        <div className="outbox-list">
          {visibleEntries.map((entry) => {
            const id = Number(entry.id);
            const created = Number(entry.createdAt);
            const notBefore = entry.notBefore !== null ? Number(entry.notBefore) : null;
            const remaining = notBefore !== null ? Math.max(0, notBefore - nowSec) : 0;
            const isRecallWindow =
              entry.state === "Pending" &&
              notBefore !== null &&
              notBefore > nowSec &&
              notBefore - created <= 3600;
            const isScheduled =
              entry.state === "Pending" && notBefore !== null && notBefore > nowSec && !isRecallWindow;

            let badgeClass = "outbox-badge";
            let badgeText = "Sending now…";
            if (entry.state === "Failed") {
              badgeClass = "outbox-badge is-error";
              badgeText = entry.lastError ? `Failed: ${entry.lastError}` : "Failed";
            } else if (entry.state === "InFlight") {
              badgeText = "Sending now…";
            } else if (isRecallWindow) {
              badgeClass = "outbox-badge is-recall";
              badgeText = `Recall window · sends in ${formatHoldDuration(remaining)}`;
            } else if (isScheduled && notBefore !== null) {
              const when = new Date(notBefore * 1000).toLocaleString([], {
                weekday: "short",
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              });
              badgeClass = "outbox-badge is-scheduled";
              badgeText = `Scheduled · sends in ${formatHoldDuration(remaining)} · ${when}`;
            }

            return (
              <div key={id} className="outbox-row">
                <div className="outbox-row-main">
                  <div className="outbox-row-title">{entry.subject || "(No subject)"}</div>
                  <div className="outbox-row-to">To: {entry.to.join(", ") || "—"}</div>
                  <div className={badgeClass}>{badgeText}</div>
                </div>
                <div className="outbox-row-actions">
                  {entry.state === "Pending" && (
                    <>
                      <button type="button" className="btn-undo" onClick={() => void onRecall(id)}>
                        Recall
                      </button>
                      <button type="button" className="btn-draft" onClick={() => void onSendNow(id)}>
                        Send Now
                      </button>
                      <button
                        type="button"
                        className="btn-draft"
                        onClick={() => {
                          setReschedId(reschedId === id ? null : id);
                          setReschedErr(null);
                          setReschedVal(
                            toLocalInputValue(
                              notBefore && notBefore > nowSec ? notBefore : nowSec + 3600,
                            ),
                          );
                        }}
                      >
                        Reschedule
                      </button>
                    </>
                  )}
                  {entry.state === "Failed" && (
                    <>
                      <button type="button" className="btn-undo" onClick={() => void onRetry(id)}>
                        Retry
                      </button>
                      <button type="button" className="btn-draft" onClick={() => void onDiscard(id)}>
                        Discard
                      </button>
                    </>
                  )}
                </div>
                {reschedId === id && (
                  <div className="outbox-resched">
                    <input
                      type="datetime-local"
                      aria-label="New scheduled send time"
                      value={reschedVal}
                      onChange={(e) => setReschedVal(e.currentTarget.value)}
                    />
                    <button
                      type="button"
                      className="btn-undo"
                      onClick={() => {
                        const ms = Date.parse(reschedVal);
                        const ts = Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
                        if (ts <= Math.floor(Date.now() / 1000)) {
                          setReschedErr("Choose a future date and time.");
                          return;
                        }
                        setReschedErr(null);
                        setReschedId(null);
                        void onReschedule(id, ts);
                      }}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className="btn-draft"
                      onClick={() => {
                        setReschedId(null);
                        setReschedErr(null);
                      }}
                    >
                      Cancel
                    </button>
                    {reschedErr && <span className="csafety-warn">{reschedErr}</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
