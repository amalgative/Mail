import { useState } from "react";
import type { SubscriptionSenderDto } from "../lib/store";
import { Icon } from "./Icon";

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
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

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

  return (
    <div className="outbox-pane" role="region" aria-label="Subscriptions and newsletters">
      <div className="outbox-head">
        <div>
          <h2>Subscriptions</h2>
          <p className="outbox-sub">
            Recurring newsletters and mailing lists detected from List-Unsubscribe and List-Id headers.
          </p>
        </div>
      </div>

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
          {items.map((item) => {
            const key = item.listId || item.senderAddr;
            const last = new Date(Number(item.latestDate) * 1000).toLocaleDateString([], {
              month: "short",
              day: "numeric",
              year: "numeric",
            });
            const hasUnsub = Boolean(item.unsubscribeUrl || item.unsubscribeMailto);
            return (
              <div key={key} className="outbox-row">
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
