import { useCallback, useEffect, useState } from "react";
import { HubMoreMenu } from "./HubMoreMenu";
import {
  compactStorageDb,
  getMailInsights,
  getStorageBreakdown,
  previewSenderCleanup,
  sweepOrphanBlobs,
  type MailInsightsDto,
  type StorageBreakdownDto,
} from "../lib/store";
import { printHtmlDocument } from "../lib/printMessages";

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
  const [storage, setStorage] = useState<StorageBreakdownDto | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState<"compact" | "sweep" | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [filterText, setFilterText] = useState("");
  const [rankBy, setRankBy] = useState<"volume" | "unread">("volume");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [ins, st] = await Promise.all([
        getMailInsights(),
        getStorageBreakdown().catch(() => null),
      ]);
      setData(ins);
      setStorage(st);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const fq = filterText.trim().toLowerCase();
  const filteredSenders = (data?.topSenders ?? [])
    .filter(
      (s) =>
        !fq ||
        s.senderAddr.toLowerCase().includes(fq) ||
        (s.senderName || "").toLowerCase().includes(fq),
    )
    .sort((a, b) =>
      rankBy === "unread" ? b.unreadCount - a.unreadCount || b.count - a.count : b.count - a.count,
    );
  const filteredFolders = (data?.folders ?? [])
    .filter(
      (f) =>
        !fq ||
        f.mailboxName.toLowerCase().includes(fq) ||
        (f.accountEmail || "").toLowerCase().includes(fq),
    )
    .sort((a, b) =>
      rankBy === "unread" ? b.unreadCount - a.unreadCount || b.count - a.count : b.count - a.count,
    );
  const maxFolder = Math.max(
    1,
    ...filteredFolders.map((f) => (rankBy === "unread" ? f.unreadCount : f.count)),
  );
  const maxSender = Math.max(
    1,
    ...filteredSenders.map((s) => (rankBy === "unread" ? s.unreadCount : s.count)),
  );

  const exportCsv = () => {
    if (!data) return;
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = [
      ["Type", "Name", "Address / Account", "Messages", "Unread"].join(","),
      ...data.topSenders.map((s) =>
        ["Sender", esc(s.senderName || ""), esc(s.senderAddr), String(s.count), String(s.unreadCount)].join(","),
      ),
      ...data.folders.map((f) =>
        ["Folder", esc(f.mailboxName), esc(f.accountEmail || ""), String(f.count), String(f.unreadCount)].join(","),
      ),
    ];
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-insights.csv";
    a.click();
    URL.revokeObjectURL(url);
    setNote("Exported mail insights to CSV.");
  };

  const printReport = () => {
    if (!data) return;
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const senderRows = data.topSenders
      .map(
        (s) =>
          `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;">${esc(s.senderName || s.senderAddr)}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${s.count.toLocaleString()}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${s.unreadCount.toLocaleString()}</td></tr>`,
      )
      .join("");
    const folderRows = data.folders
      .map(
        (f) =>
          `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;">${esc(f.mailboxName)}${f.accountEmail ? ` (${esc(f.accountEmail)})` : ""}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${f.count.toLocaleString()}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${f.unreadCount.toLocaleString()}</td></tr>`,
      )
      .join("");
    printHtmlDocument(
      `<!doctype html><html><head><meta charset="utf-8"><title>Mail Insights Report</title></head><body style="font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#111827;"><h1 style="font-size:20px;margin:0 0 4px;">Mail Insights &amp; Inbox Hygiene</h1><p style="font-size:12px;color:#6b7280;margin:0 0 16px;">Generated ${esc(new Date().toLocaleString())} · Total: ${data.totalMessages.toLocaleString()} · Unread: ${data.totalUnread.toLocaleString()} · Flagged: ${data.totalFlagged.toLocaleString()} · Attachments: ${esc(formatBytesShort(data.attachmentBytes))} (${data.attachmentCount.toLocaleString()} files)</p><h2 style="font-size:14px;margin:16px 0 6px;">Top Senders</h2><table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr><th style="text-align:left;padding:4px 8px;border-bottom:2px solid #d1d5db;">Sender</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #d1d5db;">Messages</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #d1d5db;">Unread</th></tr></thead><tbody>${senderRows}</tbody></table><h2 style="font-size:14px;margin:20px 0 6px;">Folders</h2><table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr><th style="text-align:left;padding:4px 8px;border-bottom:2px solid #d1d5db;">Folder</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #d1d5db;">Messages</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #d1d5db;">Unread</th></tr></thead><tbody>${folderRows}</tbody></table></body></html>`,
    );
  };

  return (
    <div className="insights-pane" role="region" aria-label="Mail Insights and Inbox Hygiene">
      <div className="insights-hdr">
        <h2>Mail Insights &amp; Inbox Hygiene</h2>
        <div className="insights-hdr-acts">
          <HubMoreMenu ariaLabel="More insights actions">
            {(close) => (
              <>
                <button
                  type="button"
                  className="rp-snooze-item"
                  disabled={!data}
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
                  disabled={!data}
                  onClick={() => {
                    close();
                    printReport();
                  }}
                >
                  Print Report…
                </button>
                <div className="tasks-pop-div" />
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    void load();
                  }}
                >
                  Refresh
                </button>
              </>
            )}
          </HubMoreMenu>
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

          <div className="insights-filter-row" role="region" aria-label="Filter insights">
            <input
              type="search"
              className="prefs-search-input"
              aria-label="Filter senders and folders"
              placeholder="Filter senders or folders…"
              value={filterText}
              onChange={(e) => setFilterText(e.currentTarget.value)}
            />
            <div className="att-browser-sort" role="group" aria-label="Rank by">
              <button
                type="button"
                className={`qf-pill${rankBy === "volume" ? " active" : ""}`}
                aria-pressed={rankBy === "volume"}
                onClick={() => setRankBy("volume")}
              >
                By Volume
              </button>
              <button
                type="button"
                className={`qf-pill${rankBy === "unread" ? " active" : ""}`}
                aria-pressed={rankBy === "unread"}
                onClick={() => setRankBy("unread")}
              >
                By Unread
              </button>
            </div>
          </div>

          <div className="insights-cols">
            <section className="insights-card">
              <h3>{rankBy === "unread" ? "Top Senders by Unread" : "Top Senders by Volume"}</h3>
              {filteredSenders.length === 0 ? (
                <p className="prefs-note">{fq ? `No senders match “${filterText}”.` : "No messages stored yet."}</p>
              ) : (
                <div className="insights-bars">
                  {filteredSenders.map((s) => (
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
                          style={{
                            width: `${Math.max(
                              (rankBy === "unread" ? s.unreadCount : s.count) > 0 ? 4 : 0,
                              Math.round(((rankBy === "unread" ? s.unreadCount : s.count) / maxSender) * 100),
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="insights-card">
              <h3>{rankBy === "unread" ? "Unread by Folder" : "Messages by Folder"}</h3>
              {filteredFolders.length === 0 ? (
                <p className="prefs-note">{fq ? `No folders match “${filterText}”.` : "No folders with messages yet."}</p>
              ) : (
                <div className="insights-bars">
                  {filteredFolders.map((f) => (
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
                          style={{
                            width: `${Math.max(
                              (rankBy === "unread" ? f.unreadCount : f.count) > 0 ? 4 : 0,
                              Math.round(((rankBy === "unread" ? f.unreadCount : f.count) / maxFolder) * 100),
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {storage && (
            <section className="insights-card insights-storage-card" aria-label="Local Storage and Cleanup">
              <div className="insights-storage-hdr">
                <div>
                  <h3>Local Storage &amp; Cleanup</h3>
                  <p className="prefs-note">
                    {storage.messageCount.toLocaleString()} messages · {storage.attachmentCount.toLocaleString()} attachments · {storage.blobFiles.toLocaleString()} blob files
                  </p>
                </div>
                <div className="insights-storage-acts">
                  <button
                    type="button"
                    className="btn"
                    disabled={cleanupBusy !== null}
                    onClick={() => {
                      setCleanupBusy("compact");
                      setError("");
                      setNote("");
                      void compactStorageDb()
                        .then(async (res) => {
                          const freed = Math.max(0, res.bytesFreed);
                          setNote(
                            res.detail ||
                              `Compacted database — reclaimed ${formatBytesShort(freed)}.`,
                          );
                          await load();
                        })
                        .catch((e) => setError(String(e)))
                        .finally(() => setCleanupBusy(null));
                    }}
                  >
                    {cleanupBusy === "compact" ? "Compacting…" : "Compact DB"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={cleanupBusy !== null}
                    onClick={() => {
                      setCleanupBusy("sweep");
                      setError("");
                      setNote("");
                      void sweepOrphanBlobs()
                        .then(async (res) => {
                          const freed = Math.max(0, res.bytesFreed);
                          setNote(
                            res.detail ||
                              `Swept ${res.blobsRemoved.toLocaleString()} orphan blob(s) — reclaimed ${formatBytesShort(freed)}.`,
                          );
                          await load();
                        })
                        .catch((e) => setError(String(e)))
                        .finally(() => setCleanupBusy(null));
                    }}
                  >
                    {cleanupBusy === "sweep" ? "Sweeping…" : "Sweep Orphan Blobs"}
                  </button>
                </div>
              </div>

              <div className="insights-storage-grid">
                <div className="insights-storage-stat">
                  <span className="insights-kpi-lbl">Database</span>
                  <span className="insights-storage-val">{formatBytesShort(storage.dbBytes)}</span>
                </div>
                <div className="insights-storage-stat">
                  <span className="insights-kpi-lbl">WAL Journal</span>
                  <span className="insights-storage-val">{formatBytesShort(storage.walBytes)}</span>
                </div>
                <div className="insights-storage-stat">
                  <span className="insights-kpi-lbl">Attachment Blobs</span>
                  <span className="insights-storage-val">{formatBytesShort(storage.blobBytes)}</span>
                </div>
                <div className="insights-storage-stat">
                  <span className="insights-kpi-lbl">Total on Disk</span>
                  <span className="insights-storage-val is-accent">{formatBytesShort(storage.totalBytes)}</span>
                </div>
              </div>

              {storage.accounts && storage.accounts.length > 0 && (() => {
                const maxAcctBytes = Math.max(1, ...storage.accounts.map((a) => a.attachmentBytes));
                return (
                  <div className="insights-bars" style={{ marginTop: 12 }}>
                    {storage.accounts.map((a) => (
                      <div key={a.accountId} className="insights-bar-row">
                        <div className="insights-bar-top">
                          <span className="insights-bar-name" title={a.email}>
                            {a.email}
                          </span>
                          <span className="insights-bar-meta">
                            {a.messageCount.toLocaleString()} msgs · {formatBytesShort(a.attachmentBytes)}
                          </span>
                        </div>
                        <div className="insights-bar-track">
                          <div
                            className="insights-bar-fill is-secondary"
                            style={{
                              width: `${Math.max(
                                a.attachmentBytes > 0 ? 4 : 0,
                                Math.round((a.attachmentBytes / maxAcctBytes) * 100),
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
}
