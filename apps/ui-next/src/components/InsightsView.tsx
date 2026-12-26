import { useCallback, useEffect, useState } from "react";
import { getMailInsights, previewSenderCleanup, type MailInsightsDto } from "../lib/store";

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function InsightsView({
  onSearchSender,
  onArchiveSender,
  onClose,
}: {
  readonly onSearchSender?: (senderAddr: string) => void;
  readonly onArchiveSender?: (messageIds: readonly number[], pattern: string) => Promise<void>;
  readonly onClose?: () => void;
}) {
  const [data, setData] = useState<MailInsightsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await getMailInsights());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const maxFolder = data?.folders[0]?.count || 1;
  const maxSender = data?.topSenders[0]?.count || 1;

  return (
    <div className="insights-pane" role="region" aria-label="Mail Insights and Inbox Hygiene">
      <div className="insights-hdr">
        <div>
          <h2>Mail Insights &amp; Inbox Hygiene</h2>
          <p className="outbox-sub">
            100% local analytics computed directly from your SQLite store — zero network calls.
          </p>
        </div>
        <div className="insights-hdr-acts">
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          {onClose && (
            <button type="button" className="btn" onClick={onClose}>
              Done
            </button>
          )}
        </div>
      </div>

      {note && <div className="tasks-status" role="status">{note}</div>}
      {error && <div className="tasks-error">{error}</div>}
      {loading && !data ? (
        <div className="cleanup-note" style={{ padding: 16 }}>
          Computing insights…
        </div>
      ) : data ? (
        <div className="insights-scroll">
          <div className="insights-kpi-grid">
            <div className="insights-kpi">
              <span className="insights-kpi-lbl">Total Messages</span>
              <span className="insights-kpi-val">{data.totalMessages.toLocaleString()}</span>
            </div>
            <div className="insights-kpi">
              <span className="insights-kpi-lbl">Unread</span>
              <span className="insights-kpi-val is-accent">{data.totalUnread.toLocaleString()}</span>
            </div>
            <div className="insights-kpi">
              <span className="insights-kpi-lbl">Flagged</span>
              <span className="insights-kpi-val">{data.totalFlagged.toLocaleString()}</span>
            </div>
            <div className="insights-kpi">
              <span className="insights-kpi-lbl">Attachments Stored</span>
              <span className="insights-kpi-val">
                {formatBytesShort(data.attachmentBytes)}
              </span>
              <span className="insights-kpi-sub">{data.attachmentCount.toLocaleString()} files</span>
            </div>
            <div className="insights-kpi">
              <span className="insights-kpi-lbl">Oldest Unread</span>
              <span className="insights-kpi-val" style={{ fontSize: 15 }}>
                {data.oldestUnreadTs
                  ? new Date(data.oldestUnreadTs * 1000).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })
                  : "All caught up!"}
              </span>
            </div>
          </div>

          <div className="insights-cols">
            <section className="insights-card">
              <h3>Top Senders by Volume</h3>
              {data.topSenders.length === 0 ? (
                <p className="prefs-note">No messages stored yet.</p>
              ) : (
                <div className="insights-bars">
                  {data.topSenders.map((s) => (
                    <div key={s.senderAddr} className="insights-bar-row">
                      <div className="insights-bar-top">
                        <span className="insights-bar-name" title={s.senderAddr}>
                          {s.senderName || s.senderAddr}
                        </span>
                        <span className="insights-bar-meta">
                          {s.count.toLocaleString()}
                          {s.unreadCount > 0 ? ` (${s.unreadCount} unread)` : ""}
                        </span>
                        {onSearchSender && (
                          <button
                            type="button"
                            className="task-pill task-pill-btn"
                            onClick={() => onSearchSender(s.senderAddr)}
                          >
                            View
                          </button>
                        )}
                        {onArchiveSender && (
                          <button
                            type="button"
                            className="task-pill task-pill-btn"
                            title="Archive all messages from this sender"
                            onClick={() => {
                              setError("");
                              setNote("");
                              void previewSenderCleanup(s.senderAddr, false)
                                .then(async (prev) => {
                                  if (prev.count === 0) return;
                                  await onArchiveSender(prev.messageIds, prev.pattern);
                                  setNote(`Archived ${prev.count} message(s) from ${prev.pattern}.`);
                                  await load();
                                })
                                .catch((e) => setError(String(e)));
                            }}
                          >
                            Archive All
                          </button>
                        )}
                      </div>
                      <div className="insights-bar-track">
                        <div
                          className="insights-bar-fill"
                          style={{ width: `${Math.max(4, Math.round((s.count / maxSender) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="insights-card">
              <h3>Messages by Folder</h3>
              {data.folders.length === 0 ? (
                <p className="prefs-note">No folders with messages yet.</p>
              ) : (
                <div className="insights-bars">
                  {data.folders.map((f) => (
                    <div key={f.mailboxId} className="insights-bar-row">
                      <div className="insights-bar-top">
                        <span className="insights-bar-name" title={f.accountEmail}>
                          {f.mailboxName}
                          {f.accountEmail ? ` · ${f.accountEmail}` : ""}
                        </span>
                        <span className="insights-bar-meta">
                          {f.count.toLocaleString()}
                          {f.unreadCount > 0 ? ` (${f.unreadCount} unread)` : ""}
                        </span>
                      </div>
                      <div className="insights-bar-track">
                        <div
                          className="insights-bar-fill is-secondary"
                          style={{ width: `${Math.max(4, Math.round((f.count / maxFolder) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : null}
    </div>
  );
}
