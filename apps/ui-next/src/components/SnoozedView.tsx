import { useState } from "react";
import type { SnoozedItem } from "../ipc/SnoozedItem";
import { getSnoozePresetsPref } from "../lib/prefs";
import { Icon } from "./Icon";

export function snoozePresets(now = new Date()): readonly { readonly label: string; readonly unix: number }[] {
  const pref = getSnoozePresetsPref();
  const later = Math.floor((now.getTime() + pref.laterHours * 3600 * 1000) / 1000);
  const eve = new Date(now);
  eve.setHours(pref.eveningHour, 0, 0, 0);
  if (eve.getTime() <= now.getTime() + 15 * 60 * 1000) {
    eve.setDate(eve.getDate() + 1);
  }
  const tom = new Date(now);
  tom.setDate(tom.getDate() + 1);
  tom.setHours(pref.morningHour, 0, 0, 0);
  const nextWeek = new Date(now);
  const dow = nextWeek.getDay();
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  nextWeek.setDate(nextWeek.getDate() + daysToMon);
  nextWeek.setHours(pref.morningHour, 0, 0, 0);
  const fmtHour = (h: number) =>
    new Date(2000, 0, 1, h, 0).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return [
    { label: `Later today (+${pref.laterHours}h)`, unix: later },
    { label: `Evening (${fmtHour(pref.eveningHour)})`, unix: Math.floor(eve.getTime() / 1000) },
    { label: `Tomorrow (${fmtHour(pref.morningHour)})`, unix: Math.floor(tom.getTime() / 1000) },
    { label: `Next week (Mon ${fmtHour(pref.morningHour)})`, unix: Math.floor(nextWeek.getTime() / 1000) },
  ];
}

function toLocalInputValue(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SnoozedView({
  items,
  onUnsnooze,
  onReschedule,
}: {
  readonly items: readonly SnoozedItem[];
  readonly onUnsnooze: (messageId: number) => Promise<void>;
  readonly onReschedule: (messageId: number, untilUtc: number) => Promise<void>;
}) {
  const [reschedId, setReschedId] = useState<number | null>(null);
  const [reschedVal, setReschedVal] = useState("");
  const [reschedErr, setReschedErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const presets = snoozePresets();
  const tomorrowPreset = presets[2];
  const nextWeekPreset = presets[3];
  const visibleItems = query.trim()
    ? items.filter((item) => {
        const q = query.trim().toLowerCase();
        return (
          (item.subject || "").toLowerCase().includes(q) ||
          (item.senderDisplay || "").toLowerCase().includes(q) ||
          (item.senderAddr || "").toLowerCase().includes(q)
        );
      })
    : items;

  return (
    <div className="outbox-pane" role="region" aria-label="Snoozed messages">
      <div className="outbox-head">
        <div>
          <h2>Snoozed ({visibleItems.length}{query.trim() ? ` / ${items.length}` : ""})</h2>
          <p className="outbox-sub">
            Snoozed emails stay hidden from Inbox and resurface unread when their wake-up time arrives.
          </p>
        </div>
        {items.length > 0 && (
          <div className="subs-controls">
            <input
              type="search"
              className="prefs-search-input"
              aria-label="Filter snoozed messages"
              placeholder="Filter sender or subject…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={bulkBusy || visibleItems.length === 0}
              onClick={() => {
                setBulkBusy(true);
                void Promise.all(visibleItems.map((it) => onUnsnooze(Number(it.messageId)))).finally(
                  () => setBulkBusy(false),
                );
              }}
            >
              Unsnooze All ({visibleItems.length})
            </button>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div className="outbox-empty">
          <Icon name="clock" size={28} />
          <p>No snoozed messages</p>
          <span>Use the Snooze button in the reading pane to tuck an email away until later.</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="outbox-empty">
          <p>No snoozed messages match “{query}”</p>
        </div>
      ) : (
        <div className="outbox-list">
          {visibleItems.map((item) => {
            const id = Number(item.messageId);
            const untilUtc = Number(item.untilUtc);
            const when = new Date(untilUtc * 1000).toLocaleString([], {
              weekday: "short",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            });
            return (
              <div key={id} className="outbox-row">
                <div className="outbox-row-main">
                  <div className="outbox-row-title">{item.subject || "(No subject)"}</div>
                  <div className="outbox-row-to">
                    From: {item.senderDisplay || item.senderAddr || "Unknown"}
                  </div>
                  <div className="outbox-badge is-scheduled">Returns · {when}</div>
                </div>
                <div className="outbox-row-actions">
                  <button
                    type="button"
                    className="btn-undo"
                    onClick={() => void onUnsnooze(id)}
                  >
                    Unsnooze now
                  </button>
                  {tomorrowPreset && (
                    <button
                      type="button"
                      className="btn-draft"
                      title={tomorrowPreset.label}
                      onClick={() => void onReschedule(id, tomorrowPreset.unix)}
                    >
                      Tomorrow
                    </button>
                  )}
                  {nextWeekPreset && (
                    <button
                      type="button"
                      className="btn-draft"
                      title={nextWeekPreset.label}
                      onClick={() => void onReschedule(id, nextWeekPreset.unix)}
                    >
                      Next Week
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-draft"
                    onClick={() => {
                      setReschedId(reschedId === id ? null : id);
                      setReschedErr(null);
                      setReschedVal(toLocalInputValue(untilUtc));
                    }}
                  >
                    Reschedule
                  </button>
                </div>
                {reschedId === id && (
                  <div className="outbox-resched">
                    {presets.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className="btn-draft"
                        onClick={() => {
                          setReschedId(null);
                          setReschedErr(null);
                          void onReschedule(id, p.unix);
                        }}
                      >
                        {p.label}
                      </button>
                    ))}
                    <input
                      type="datetime-local"
                      aria-label="New snooze wake-up time"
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
                    {reschedErr && <span className="outbox-badge is-error">{reschedErr}</span>}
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
