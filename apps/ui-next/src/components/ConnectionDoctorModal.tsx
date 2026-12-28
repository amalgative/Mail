import { useCallback, useEffect, useState } from "react";
import {
  getConnectionDoctor,
  reconsentAccount,
  reconnectAccount,
  retryFailedOperations,
  type ConnectionDoctorReportDto,
} from "../lib/store";

export function ConnectionDoctorModal({
  onClose,
  onAccountsChanged,
}: {
  readonly onClose: () => void;
  readonly onAccountsChanged?: () => void;
}) {
  const [report, setReport] = useState<ConnectionDoctorReportDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [reconnectingId, setReconnectingId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [issuesOnly, setIssuesOnly] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const data = await getConnectionDoctor();
      setReport(data);
      setCheckedAt(new Date());
    } finally {
      setBusy(false);
    }
  }, []);

  const copyReport = () => {
    if (!report) return;
    const lines = [
      `Amalgative Mail — Connection Doctor`,
      `Checked: ${(checkedAt ?? new Date()).toLocaleString()}`,
      `Pending ops: ${report.totalPendingOps} | Failed ops: ${report.totalFailedOps}`,
      "",
      ...report.items.map(
        (it) => `[${it.status.toUpperCase()}] ${it.kind} — ${it.label}: ${it.detail}`,
      ),
    ];
    void navigator.clipboard?.writeText(lines.join("\n")).then(
      () => setNote("Copied diagnostic report to clipboard."),
      () => setNote("Clipboard unavailable."),
    );
  };

  const downloadReport = () => {
    if (!report) return;
    const payload = JSON.stringify(
      {
        checkedAt: (checkedAt ?? new Date()).toISOString(),
        totalPendingOps: report.totalPendingOps,
        totalFailedOps: report.totalFailedOps,
        items: report.items,
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-connection-doctor.json";
    a.click();
    URL.revokeObjectURL(url);
    setNote("Downloaded diagnostic report.");
  };

  const issueCount = report ? report.items.filter((it) => it.status !== "ok").length : 0;
  const visibleItems = report
    ? issuesOnly
      ? report.items.filter((it) => it.status !== "ok")
      : report.items
    : [];

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const statusClass = (status: string) => {
    if (status === "ok") return "status-idle";
    if (status === "warn") return "status-syncing";
    if (status === "error") return "status-error";
    return "status-offline";
  };

  return (
    <div
      className="sheet-scrim"
      role="dialog"
      aria-modal="true"
      aria-label="Connection Doctor"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet doctor-sheet">
        <div className="sheet-head">
          <h2>Connection Doctor</h2>
          <span
            className="sheet-close"
            role="button"
            tabIndex={0}
            aria-label="Close Connection Doctor"
            onClick={onClose}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") onClose();
            }}
          >
            ×
          </span>
        </div>
        <div className="doctor-body">
          <p className="prefs-note">
            Live sync status across mail accounts, CalDAV/CardDAV sources, Amalgative Workspace, and credential storage.
            {report
              ? ` · ${report.totalPendingOps} pending, ${report.totalFailedOps} failed`
              : ""}
            {checkedAt ? ` · Checked ${checkedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}` : ""}
          </p>

          {note && <p className="prefs-note" role="status">{note}</p>}

          {report && report.items.length > 0 && (
            <div className="doctor-filter-row" role="tablist" aria-label="Filter diagnostics">
              <button
                type="button"
                role="tab"
                aria-selected={!issuesOnly}
                className={`qf-pill${!issuesOnly ? " active" : ""}`}
                onClick={() => setIssuesOnly(false)}
              >
                All ({report.items.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={issuesOnly}
                className={`qf-pill${issuesOnly ? " active" : ""}`}
                onClick={() => setIssuesOnly(true)}
              >
                Issues Only ({issueCount})
              </button>
            </div>
          )}

          <div className="doctor-list">
            {report && report.items.length > 0 ? (
              visibleItems.length > 0 ? (
                visibleItems.map((item, idx) => (
                  <div key={`${item.kind}-${idx}`} className="doctor-row">
                    <span className={`status ${statusClass(item.status)}`} aria-hidden="true" />
                    <div className="doctor-row-main">
                      <div className="doctor-row-title">{item.label}</div>
                      <div className="doctor-row-detail">{item.detail}</div>
                    </div>
                    <div className="doctor-row-meta doctor-row-actions">
                      {item.kind === "account" && item.accountId !== null && (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy || reconnectingId !== null}
                          onClick={() => {
                            const aid = item.accountId!;
                            setReconnectingId(aid);
                            setNote("");
                            const run = item.needsReconsent
                              ? reconsentAccount(BigInt(aid))
                              : reconnectAccount(aid);
                            void run
                              .then(async (r) => {
                                setNote(`${item.label}: ${r.detail}`);
                                onAccountsChanged?.();
                                await refresh();
                              })
                              .finally(() => setReconnectingId(null));
                          }}
                        >
                          {reconnectingId === item.accountId
                            ? "Connecting…"
                            : item.needsReconsent
                              ? "Sign in again"
                              : "Reconnect"}
                        </button>
                      )}
                      <span>
                        {item.lastSyncAt
                          ? new Date(Number(item.lastSyncAt) * 1000).toLocaleTimeString([], {
                              hour: "numeric",
                              minute: "2-digit",
                            })
                          : item.kind}
                      </span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="prefs-note">All connections look healthy!</p>
              )
            ) : (
              <p className="prefs-note">{busy ? "Checking connections…" : "No diagnostics available."}</p>
            )}
          </div>
        </div>
        <div className="doctor-foot">
          <div className="am-inline">
            <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
              Refresh
            </button>
            <button type="button" className="btn" disabled={!report} onClick={copyReport}>
              Copy Report
            </button>
            <button type="button" className="btn" disabled={!report} onClick={downloadReport}>
              Download JSON
            </button>
            {report && report.totalFailedOps > 0 && (
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void retryFailedOperations()
                    .then(async (n) => {
                      setNote(`Re-queued ${n} failed operation${n === 1 ? "" : "s"}.`);
                      await refresh();
                    })
                    .finally(() => setBusy(false));
                }}
              >
                Retry Failed Ops ({report.totalFailedOps})
              </button>
            )}
          </div>
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
