import type { FollowUpItemDto } from "../lib/store";
import { Icon } from "./Icon";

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
  return (
    <div className="outbox-pane" role="region" aria-label="Follow-up reminders">
      <div className="outbox-head">
        <div>
          <h2>Follow-Ups</h2>
          <p className="outbox-sub">
            Reminders automatically resolve when a reply arrives on the same thread.
          </p>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="outbox-empty">
          <Icon name="clock" size={28} />
          <p>No follow-up reminders</p>
          <span>Use Follow Up in the reading pane or Compose options to get reminded if no one replies.</span>
        </div>
      ) : (
        <div className="outbox-list">
          {items.map((item) => {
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
                    {item.isDue ? `Due · ${when}` : `Remind · ${when}`}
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
                    onClick={() => void onSnooze(id, Math.floor(Date.now() / 1000) + 2 * 86400)}
                  >
                    Snooze +2d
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
