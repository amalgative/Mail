import { useCallback, useEffect, useState } from "react";
import {
  getConnectionDoctor,
  retryFailedOperations,
  type ConnectionDoctorReportDto,
} from "../lib/store";

export function ConnectionDoctorModal({ onClose }: { readonly onClose: () => void }) {
  const [report, setReport] = useState<ConnectionDoctorReportDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const data = await getConnectionDoctor();
      setReport(data);
    } finally {
      setBusy(false);
    }
  }, []);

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
          </p>

          {note && <p className="prefs-note" role="status">{note}</p>}

          <div className="doctor-list">
            {report && report.items.length > 0 ? (
              report.items.map((item, idx) => (
                <div key={`${item.kind}-${idx}`} className="doctor-row">
                  <span className={`status ${statusClass(item.status)}`} aria-hidden="true" />
                  <div className="doctor-row-main">
                    <div className="doctor-row-title">{item.label}</div>
                    <div className="doctor-row-detail">{item.detail}</div>
                  </div>
                  <div className="doctor-row-meta">
                    {item.lastSyncAt
                      ? new Date(Number(item.lastSyncAt) * 1000).toLocaleTimeString([], {
                          hour: "numeric",
                          minute: "2-digit",
                        })
                      : item.kind}
                  </div>
                </div>
              ))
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
