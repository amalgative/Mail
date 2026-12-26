import { useEffect, useState } from "react";
import type { AccountStatus } from "../ipc/AccountStatus";
import {
  clearClientAutoReplyLog,
  deleteAmalgativeServerAutoReply,
  getAmalgativeServerAutoReply,
  getAutoReplyCapabilities,
  getClientAutoReply,
  getGmailVacation,
  getJmapVacation,
  getMicrosoftGraphAutoReplies,
  getSieveVacation,
  resetAmalgativeServerAutoReplyLog,
  setAmalgativeServerAutoReply,
  setClientAutoReply,
  setGmailVacation,
  setJmapVacation,
  setMicrosoftGraphAutoReplies,
  setSieveVacation,
  type AmalgativeServerAutoReplyDto,
  type AutoReplyCapabilitiesDto,
  type ClientAutoReplyDto,
  type GmailVacationDto,
  type GraphAutoRepliesDto,
  type JmapVacationDto,
  type SieveVacationDto,
} from "../lib/store";

type Mode = "exchange" | "gmail" | "jmap" | "sieve" | "server" | "client";

const AUTO_REPLY_PRESETS: readonly { readonly id: string; readonly label: string; readonly subject: string; readonly body: string }[] = [
  {
    id: "vacation",
    label: "Vacation / OOO",
    subject: "Out of Office",
    body: "Thanks for your email. I am currently out of the office with limited access to email and will reply when I return. For urgent matters, please contact our team.",
  },
  {
    id: "travel",
    label: "Travel / Conference",
    subject: "Traveling — Delayed Reply",
    body: "Thanks for reaching out. I am traveling for a conference this week and may be slow to respond. I will follow up as soon as I am back online.",
  },
  {
    id: "limited",
    label: "Limited Access",
    subject: "Limited Email Access",
    body: "Thank you for your message. I am checking email periodically and will get back to you within 2 business days.",
  },
  {
    id: "afterhours",
    label: "After Hours",
    subject: "Received — Out of Working Hours",
    body: "Thanks for writing. Your message was received outside normal business hours and I will respond on the next business day.",
  },
];

function epochToLocalInput(sec: number | null): string {
  if (!sec || !Number.isFinite(sec)) return "";
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 16);
}

function localInputToEpoch(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  const ms = Date.parse(t.endsWith("Z") ? t : `${t}:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function msToLocalInput(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 16);
}

function localInputToMs(v: string): number | null {
  const sec = localInputToEpoch(v);
  return sec === null ? null : sec * 1000;
}

function fmtUtc(sec: number | null): string {
  if (!sec || !Number.isFinite(sec)) return "Never";
  return new Date(sec * 1000).toLocaleString();
}

export function AutoRepliesTab({
  accounts,
  onOpenAmalgativeTab,
  onOpenAccountsTab,
}: {
  readonly accounts: readonly AccountStatus[] | undefined;
  readonly onOpenAmalgativeTab: () => void;
  readonly onOpenAccountsTab: () => void;
}) {
  const [acctId, setAcctId] = useState<number>(() =>
    accounts && accounts.length > 0 ? Number(accounts[0]!.id) : 0,
  );
  const effectiveAcctId = acctId || (accounts && accounts.length > 0 ? Number(accounts[0]!.id) : 0);

  const [caps, setCaps] = useState<AutoReplyCapabilitiesDto | null>(null);
  const [mode, setMode] = useState<Mode>("client");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  // Exchange
  const [exCfg, setExCfg] = useState<GraphAutoRepliesDto>({
    status: "disabled",
    externalAudience: "all",
    scheduledStartIso: null,
    scheduledEndIso: null,
    internalReplyMessage: "",
    externalReplyMessage: "",
  });

  // Gmail OAuth
  const [gmCfg, setGmCfg] = useState<GmailVacationDto>({
    enableAutoReply: false,
    responseSubject: "",
    responseBodyPlainText: "",
    restrictToContacts: false,
    restrictToDomain: false,
    startTimeMs: null,
    endTimeMs: null,
  });

  // JMAP
  const [jmapCfg, setJmapCfg] = useState<JmapVacationDto>({
    sessionUrl: "",
    isEnabled: false,
    fromDate: null,
    toDate: null,
    subject: "",
    textBody: "",
  });

  // ManageSieve
  const [sieveCfg, setSieveCfg] = useState<SieveVacationDto>({
    host: "",
    port: 4190,
    enabled: false,
    days: 7,
    subject: "",
    body: "",
    scriptName: "amalgative-ooo",
  });

  // Amalgative Server 24/7
  const [srvDto, setSrvDto] = useState<AmalgativeServerAutoReplyDto | null>(null);
  const [srvEnabled, setSrvEnabled] = useState(false);
  const [srvStart, setSrvStart] = useState("");
  const [srvEnd, setSrvEnd] = useState("");
  const [srvSubject, setSrvSubject] = useState("");
  const [srvBody, setSrvBody] = useState("");
  const [srvCooldown, setSrvCooldown] = useState(7);
  const [srvContactsOnly, setSrvContactsOnly] = useState(false);
  const [srvSyncCreds, setSrvSyncCreds] = useState(true);

  // Client-Side RFC 3834
  const [cliCfg, setCliCfg] = useState<ClientAutoReplyDto>({
    accountId: effectiveAcctId,
    enabled: false,
    enabledAt: 0,
    startUtc: null,
    endUtc: null,
    subject: "",
    body: "",
    cooldownDays: 7,
    contactsOnly: false,
    repliedCount: 0,
  });

  useEffect(() => {
    if (!effectiveAcctId) return;
    let alive = true;
    setStatus("");
    void getAutoReplyCapabilities(effectiveAcctId)
      .then((c) => {
        if (!alive) return;
        setCaps(c);
        setJmapCfg((prev) => ({ ...prev, sessionUrl: c.defaultJmapUrl }));
        setSieveCfg((prev) => ({
          ...prev,
          host: c.defaultSieveHost,
          port: c.defaultSievePort,
        }));
        if (c.supportsExchange) setMode("exchange");
        else if (c.supportsGmailVacation) setMode("gmail");
        else if (c.providerKind === "jmap") setMode("jmap");
        else if (c.supportsAmalgativeServer) setMode("server");
        else setMode("client");
      })
      .catch((err) => {
        if (alive) setStatus(`Error loading capabilities: ${String(err)}`);
      });
    void getClientAutoReply(effectiveAcctId)
      .then((c) => {
        if (alive) setCliCfg(c);
      })
      .catch(() => {
        // ignore if store unavailable
      });
    return () => {
      alive = false;
    };
  }, [effectiveAcctId]);

  if (!accounts || accounts.length === 0) {
    return (
      <div className="prefs-section-stack">
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Auto-Replies / Out of Office</h3>
          <p className="prefs-note">Add an email account first to configure automatic replies.</p>
          <button type="button" className="btn primary" onClick={onOpenAccountsTab}>
            Open Accounts
          </button>
        </div>
      </div>
    );
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatus("");
    try {
      await fn();
    } catch (err) {
      setStatus(`Error: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const modePills: readonly { readonly id: Mode; readonly label: string }[] = [
    { id: "exchange", label: "Exchange" },
    { id: "gmail", label: "Gmail" },
    { id: "jmap", label: "JMAP" },
    { id: "sieve", label: "ManageSieve" },
    { id: "server", label: "Amalgative Server (24/7)" },
    { id: "client", label: "Client-Side (Local)" },
  ];

  const capLabel = caps
    ? caps.supportsExchange
      ? "Microsoft 365 / Exchange"
      : caps.supportsGmailVacation
        ? "Gmail (OAuth)"
        : caps.providerKind === "jmap"
          ? "JMAP / Fastmail"
          : "IMAP (App Password / Standard)"
    : "Detecting…";

  return (
    <div className="prefs-section-stack">
      <div className="prefs-card">
        <div className="ar-header-row">
          <h3 className="prefs-card-title" style={{ margin: 0 }}>Out of Office / Automatic Replies</h3>
          <span className="ar-cap-badge">{capLabel}</span>
        </div>
        <div className="prefs-form" style={{ marginTop: 10 }}>
          <label className="prefs-label" htmlFor="ar-acct">Account:</label>
          <div className="prefs-control">
            <select
              id="ar-acct"
              value={effectiveAcctId}
              onChange={(e) => setAcctId(Number(e.target.value))}
            >
              {accounts.map((a) => (
                <option key={String(a.id)} value={Number(a.id)}>
                  {a.displayName} ({a.email})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="ar-mode-bar" role="tablist" aria-label="Auto-reply backend">
          {modePills.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={mode === p.id}
              className={`ar-mode-pill${mode === p.id ? " is-active" : ""}`}
              onClick={() => {
                setMode(p.id);
                setStatus("");
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {(() => {
        const applyPreset = (subject: string, body: string) => {
          if (mode === "exchange") {
            setExCfg((prev) => ({ ...prev, internalReplyMessage: body, externalReplyMessage: body }));
          } else if (mode === "gmail") {
            setGmCfg((prev) => ({ ...prev, responseSubject: subject, responseBodyPlainText: body }));
          } else if (mode === "jmap") {
            setJmapCfg((prev) => ({ ...prev, subject, textBody: body }));
          } else if (mode === "sieve") {
            setSieveCfg((prev) => ({ ...prev, subject, body }));
          } else if (mode === "server") {
            setSrvSubject(subject);
            setSrvBody(body);
          } else {
            setCliCfg((prev) => ({ ...prev, subject, body }));
          }
          setStatus("Applied preset template — remember to save.");
        };
        const previewSubject =
          mode === "exchange"
            ? "Re: <Original Subject>"
            : mode === "gmail"
              ? gmCfg.responseSubject
              : mode === "jmap"
                ? jmapCfg.subject
                : mode === "sieve"
                  ? sieveCfg.subject
                  : mode === "server"
                    ? srvSubject
                    : cliCfg.subject;
        const previewBody =
          mode === "exchange"
            ? exCfg.externalReplyMessage || exCfg.internalReplyMessage
            : mode === "gmail"
              ? gmCfg.responseBodyPlainText
              : mode === "jmap"
                ? jmapCfg.textBody
                : mode === "sieve"
                  ? sieveCfg.body
                  : mode === "server"
                    ? srvBody
                    : cliCfg.body;
        return (
          <div className="prefs-card ar-preset-card">
            <div className="ar-preset-row">
              <span className="prefs-label" style={{ width: "auto", marginRight: 4 }}>Quick Templates:</span>
              {AUTO_REPLY_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="qf-pill"
                  onClick={() => applyPreset(p.subject, p.body)}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                className={`btn${previewOpen ? " primary" : ""}`}
                style={{ marginLeft: "auto" }}
                aria-expanded={previewOpen}
                onClick={() => setPreviewOpen((v) => !v)}
              >
                {previewOpen ? "Hide Preview" : "Preview Reply"}
              </button>
            </div>
            {previewOpen && (
              <div className="ar-preview-box" role="region" aria-label="Auto-reply preview">
                <div className="ar-preview-subj">
                  <strong>Subject:</strong> {previewSubject?.trim() || "Re: <Original Subject>"}
                </div>
                <div className="ar-preview-body">
                  {previewBody?.trim() || "No message body entered yet — pick a quick template above or write your reply below."}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {mode === "exchange" && (
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>
            Microsoft 365 / Exchange (Server-Side)
          </h3>
          <p className="prefs-note" style={{ marginBottom: 10 }}>
            Runs 24/7 on Exchange Online via Microsoft Graph mailbox settings, even when Amalgative Mail is closed.
          </p>
          <div className="prefs-form">
            <span className="prefs-label" />
            <div className="prefs-control">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const res = await getMicrosoftGraphAutoReplies(effectiveAcctId);
                    setExCfg(res);
                    setStatus(`Loaded from Exchange (${res.status}).`);
                  })
                }
              >
                {busy ? "Loading…" : "Load from Exchange"}
              </button>
            </div>
            <label className="prefs-label" htmlFor="ar-ex-status">Status:</label>
            <div className="prefs-control">
              <select
                id="ar-ex-status"
                value={exCfg.status}
                onChange={(e) => setExCfg({ ...exCfg, status: e.target.value })}
              >
                <option value="disabled">Disabled</option>
                <option value="alwaysEnabled">Always On</option>
                <option value="scheduled">Scheduled Window</option>
              </select>
            </div>
            {exCfg.status === "scheduled" && (
              <>
                <label className="prefs-label" htmlFor="ar-ex-start">Start (UTC):</label>
                <div className="prefs-control">
                  <input
                    id="ar-ex-start"
                    type="datetime-local"
                    value={(exCfg.scheduledStartIso ?? "").slice(0, 16)}
                    onChange={(e) =>
                      setExCfg({
                        ...exCfg,
                        scheduledStartIso: e.target.value ? `${e.target.value}:00` : null,
                      })
                    }
                  />
                </div>
                <label className="prefs-label" htmlFor="ar-ex-end">End (UTC):</label>
                <div className="prefs-control">
                  <input
                    id="ar-ex-end"
                    type="datetime-local"
                    value={(exCfg.scheduledEndIso ?? "").slice(0, 16)}
                    onChange={(e) =>
                      setExCfg({
                        ...exCfg,
                        scheduledEndIso: e.target.value ? `${e.target.value}:00` : null,
                      })
                    }
                  />
                </div>
              </>
            )}
            <label className="prefs-label" htmlFor="ar-ex-aud">External audience:</label>
            <div className="prefs-control">
              <select
                id="ar-ex-aud"
                value={exCfg.externalAudience}
                onChange={(e) => setExCfg({ ...exCfg, externalAudience: e.target.value })}
              >
                <option value="none">Internal only (none)</option>
                <option value="contactsOnly">Contacts only</option>
                <option value="all">Everyone</option>
              </select>
            </div>
            <label className="prefs-label" htmlFor="ar-ex-int">Internal reply:</label>
            <div className="prefs-control">
              <textarea
                id="ar-ex-int"
                rows={2}
                placeholder="I am currently out of the office…"
                value={exCfg.internalReplyMessage}
                onChange={(e) => setExCfg({ ...exCfg, internalReplyMessage: e.target.value })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-ex-ext">External reply:</label>
            <div className="prefs-control">
              <textarea
                id="ar-ex-ext"
                rows={2}
                placeholder="Thank you for your email. I will return on…"
                value={exCfg.externalReplyMessage}
                onChange={(e) => setExCfg({ ...exCfg, externalReplyMessage: e.target.value })}
              />
            </div>
            <span className="prefs-label" />
            <div className="prefs-control am-inline">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await setMicrosoftGraphAutoReplies(effectiveAcctId, exCfg);
                    setExCfg(saved);
                    setStatus("Automatic replies updated in Exchange.");
                  })
                }
              >
                Save to Exchange
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === "gmail" && (
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>
            Gmail Vacation Responder (Server-Side)
          </h3>
          <p className="prefs-note" style={{ marginBottom: 10 }}>
            Runs 24/7 on Google's servers via the Gmail Vacation API. Requires Google OAuth with the{" "}
            <code>gmail.settings.basic</code> scope (if you signed in with an App Password, use{" "}
            <strong>Amalgative Server (24/7)</strong> or <strong>Client-Side (Local)</strong> instead).
          </p>
          {caps && !caps.supportsGmailVacation && (
            <div className="prefs-note" style={{ marginBottom: 10 }}>
              This account is not signed in with Google OAuth.{" "}
              <button type="button" className="btn" onClick={onOpenAccountsTab}>
                Open Accounts
              </button>
            </div>
          )}
          <div className="prefs-form">
            <span className="prefs-label" />
            <div className="prefs-control">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const res = await getGmailVacation(effectiveAcctId);
                    setGmCfg(res);
                    setStatus(`Loaded Gmail vacation settings (${res.enableAutoReply ? "enabled" : "disabled"}).`);
                  })
                }
              >
                {busy ? "Loading…" : "Load from Gmail"}
              </button>
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={gmCfg.enableAutoReply}
                  onChange={(e) => setGmCfg({ ...gmCfg, enableAutoReply: e.target.checked })}
                />
                <span>Enable Gmail Vacation Responder</span>
              </label>
            </div>
            <label className="prefs-label" htmlFor="ar-gm-start">Start (UTC):</label>
            <div className="prefs-control">
              <input
                id="ar-gm-start"
                type="datetime-local"
                value={msToLocalInput(gmCfg.startTimeMs)}
                onChange={(e) => setGmCfg({ ...gmCfg, startTimeMs: localInputToMs(e.target.value) })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-gm-end">End (UTC):</label>
            <div className="prefs-control">
              <input
                id="ar-gm-end"
                type="datetime-local"
                value={msToLocalInput(gmCfg.endTimeMs)}
                onChange={(e) => setGmCfg({ ...gmCfg, endTimeMs: localInputToMs(e.target.value) })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-gm-subj">Subject:</label>
            <div className="prefs-control">
              <input
                id="ar-gm-subj"
                type="text"
                placeholder="Out of Office"
                value={gmCfg.responseSubject}
                onChange={(e) => setGmCfg({ ...gmCfg, responseSubject: e.target.value })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-gm-body">Message:</label>
            <div className="prefs-control">
              <textarea
                id="ar-gm-body"
                rows={3}
                placeholder="Thank you for your email. I am away and will respond when I return."
                value={gmCfg.responseBodyPlainText}
                onChange={(e) => setGmCfg({ ...gmCfg, responseBodyPlainText: e.target.value })}
              />
            </div>
            <span className="prefs-label" />
            <div className="prefs-control" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={gmCfg.restrictToContacts}
                  onChange={(e) => setGmCfg({ ...gmCfg, restrictToContacts: e.target.checked })}
                />
                <span>Only send to people in my Google Contacts</span>
              </label>
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={gmCfg.restrictToDomain}
                  onChange={(e) => setGmCfg({ ...gmCfg, restrictToDomain: e.target.checked })}
                />
                <span>Only send to people in my Google Workspace domain</span>
              </label>
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await setGmailVacation(effectiveAcctId, gmCfg);
                    setGmCfg(saved);
                    setStatus("Gmail vacation responder saved.");
                  })
                }
              >
                Save to Gmail
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === "jmap" && (
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>
            JMAP VacationResponse (Fastmail, Stalwart, Cyrus)
          </h3>
          <p className="prefs-note" style={{ marginBottom: 10 }}>
            Runs 24/7 server-side using RFC 8621 <code>VacationResponse</code>. For Fastmail, use an API token (starts with{" "}
            <code>fmu1-</code>) as the account password or an existing JMAP-capable token.
          </p>
          <div className="prefs-form">
            <label className="prefs-label" htmlFor="ar-jmap-url">Session URL:</label>
            <div className="prefs-control am-inline">
              <input
                id="ar-jmap-url"
                type="url"
                placeholder="https://api.fastmail.com/jmap/session"
                value={jmapCfg.sessionUrl}
                onChange={(e) => setJmapCfg({ ...jmapCfg, sessionUrl: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const res = await getJmapVacation(effectiveAcctId, jmapCfg.sessionUrl);
                    setJmapCfg(res);
                    setStatus(`Loaded JMAP vacation (${res.isEnabled ? "enabled" : "disabled"}).`);
                  })
                }
              >
                {busy ? "Loading…" : "Load"}
              </button>
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={jmapCfg.isEnabled}
                  onChange={(e) => setJmapCfg({ ...jmapCfg, isEnabled: e.target.checked })}
                />
                <span>Enable JMAP Vacation Response</span>
              </label>
            </div>
            <label className="prefs-label" htmlFor="ar-jmap-from">From (UTC):</label>
            <div className="prefs-control">
              <input
                id="ar-jmap-from"
                type="datetime-local"
                value={(jmapCfg.fromDate ?? "").slice(0, 16)}
                onChange={(e) =>
                  setJmapCfg({
                    ...jmapCfg,
                    fromDate: e.target.value ? `${e.target.value}:00Z` : null,
                  })
                }
              />
            </div>
            <label className="prefs-label" htmlFor="ar-jmap-to">Until (UTC):</label>
            <div className="prefs-control">
              <input
                id="ar-jmap-to"
                type="datetime-local"
                value={(jmapCfg.toDate ?? "").slice(0, 16)}
                onChange={(e) =>
                  setJmapCfg({
                    ...jmapCfg,
                    toDate: e.target.value ? `${e.target.value}:00Z` : null,
                  })
                }
              />
            </div>
            <label className="prefs-label" htmlFor="ar-jmap-subj">Subject:</label>
            <div className="prefs-control">
              <input
                id="ar-jmap-subj"
                type="text"
                value={jmapCfg.subject}
                onChange={(e) => setJmapCfg({ ...jmapCfg, subject: e.target.value })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-jmap-body">Message:</label>
            <div className="prefs-control">
              <textarea
                id="ar-jmap-body"
                rows={3}
                value={jmapCfg.textBody}
                onChange={(e) => setJmapCfg({ ...jmapCfg, textBody: e.target.value })}
              />
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await setJmapVacation(effectiveAcctId, jmapCfg);
                    setJmapCfg(saved);
                    setStatus("JMAP vacation response saved.");
                  })
                }
              >
                Save via JMAP
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === "sieve" && (
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>
            ManageSieve (Dovecot, Migadu, Mailbox.org, Self-Hosted)
          </h3>
          <p className="prefs-note" style={{ marginBottom: 10 }}>
            Runs 24/7 server-side using RFC 5804 ManageSieve (port 4190) with mandatory STARTTLS. Gmail, iCloud, and DreamHost do not expose ManageSieve.
          </p>
          <div className="prefs-form">
            <label className="prefs-label" htmlFor="ar-sv-host">Server host:</label>
            <div className="prefs-control am-inline">
              <input
                id="ar-sv-host"
                type="text"
                value={sieveCfg.host}
                onChange={(e) => setSieveCfg({ ...sieveCfg, host: e.target.value })}
              />
              <input
                type="number"
                min={1}
                max={65535}
                style={{ width: 88 }}
                value={sieveCfg.port}
                onChange={(e) => setSieveCfg({ ...sieveCfg, port: Number(e.target.value) || 4190 })}
              />
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const res = await getSieveVacation(
                      effectiveAcctId,
                      sieveCfg.host,
                      sieveCfg.port,
                      sieveCfg.scriptName,
                    );
                    setSieveCfg(res);
                    setStatus(`Loaded Sieve script "${res.scriptName}" (${res.enabled ? "active" : "inactive"}).`);
                  })
                }
              >
                {busy ? "Loading…" : "Load"}
              </button>
            </div>
            <label className="prefs-label" htmlFor="ar-sv-name">Script name:</label>
            <div className="prefs-control">
              <input
                id="ar-sv-name"
                type="text"
                value={sieveCfg.scriptName}
                onChange={(e) => setSieveCfg({ ...sieveCfg, scriptName: e.target.value })}
              />
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={sieveCfg.enabled}
                  onChange={(e) => setSieveCfg({ ...sieveCfg, enabled: e.target.checked })}
                />
                <span>Activate vacation Sieve script</span>
              </label>
            </div>
            <label className="prefs-label" htmlFor="ar-sv-days">Cooldown (days):</label>
            <div className="prefs-control">
              <input
                id="ar-sv-days"
                type="number"
                min={1}
                max={90}
                style={{ width: 88 }}
                value={sieveCfg.days}
                onChange={(e) => setSieveCfg({ ...sieveCfg, days: Number(e.target.value) || 7 })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-sv-subj">Subject:</label>
            <div className="prefs-control">
              <input
                id="ar-sv-subj"
                type="text"
                value={sieveCfg.subject}
                onChange={(e) => setSieveCfg({ ...sieveCfg, subject: e.target.value })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-sv-body">Message:</label>
            <div className="prefs-control">
              <textarea
                id="ar-sv-body"
                rows={3}
                value={sieveCfg.body}
                onChange={(e) => setSieveCfg({ ...sieveCfg, body: e.target.value })}
              />
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await setSieveVacation(effectiveAcctId, sieveCfg);
                    setSieveCfg(saved);
                    setStatus(`ManageSieve script "${saved.scriptName}" updated.`);
                  })
                }
              >
                Save via ManageSieve
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === "server" && (
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>
            Amalgative Server 24/7 Relay (DreamHost, iCloud, Any IMAP)
          </h3>
          <p className="prefs-note" style={{ marginBottom: 10 }}>
            Pushes your auto-reply schedule to your <strong>self-hosted Amalgative Server</strong> (<code>/mail/auto-reply</code>) so replies send 24/7 even when this computer is asleep or off. Never sent to Amalgative Cloud.
          </p>
          {!caps?.supportsAmalgativeServer ? (
            <div className="prefs-note">
              No self-hosted Amalgative Server is connected yet.{" "}
              <button type="button" className="btn primary" onClick={onOpenAmalgativeTab}>
                Connect Amalgative Server
              </button>
            </div>
          ) : (
            <div className="prefs-form">
              <label className="prefs-label">Server:</label>
              <div className="prefs-control am-inline">
                <code>{caps.amalgativeServerUrl}</code>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const res = await getAmalgativeServerAutoReply(effectiveAcctId);
                      setSrvDto(res);
                      setSrvEnabled(res.enabled);
                      setSrvStart(epochToLocalInput(res.startUtc));
                      setSrvEnd(epochToLocalInput(res.endUtc));
                      setSrvSubject(res.subject);
                      setSrvBody(res.body);
                      setSrvCooldown(res.cooldownDays || 7);
                      setSrvContactsOnly(res.contactsOnly);
                      setSrvSyncCreds(!res.hasCredentials);
                      setStatus(
                        res.configured
                          ? `Loaded from server (${res.enabled ? "enabled" : "disabled"}, ${res.repliedCount} replied).`
                          : "Not configured on server yet.",
                      );
                    })
                  }
                >
                  {busy ? "Loading…" : "Load from Server"}
                </button>
              </div>
              {srvDto && (
                <>
                  <label className="prefs-label">Status:</label>
                  <div className="prefs-control">
                    <span className="shint">
                      Credentials stored: {srvDto.hasCredentials ? "Yes" : "No"} · Replied: {srvDto.repliedCount} · Last poll: {fmtUtc(srvDto.lastPollAt)}
                      {srvDto.lastError ? ` · Error: ${srvDto.lastError}` : ""}
                    </span>
                  </div>
                </>
              )}
              <span className="prefs-label" />
              <div className="prefs-control">
                <label className="prefs-check">
                  <input
                    type="checkbox"
                    checked={srvEnabled}
                    onChange={(e) => setSrvEnabled(e.target.checked)}
                  />
                  <span>Enable 24/7 server auto-reply for this account</span>
                </label>
              </div>
              <label className="prefs-label" htmlFor="ar-srv-start">Start (UTC):</label>
              <div className="prefs-control">
                <input
                  id="ar-srv-start"
                  type="datetime-local"
                  value={srvStart}
                  onChange={(e) => setSrvStart(e.target.value)}
                />
              </div>
              <label className="prefs-label" htmlFor="ar-srv-end">End (UTC):</label>
              <div className="prefs-control">
                <input
                  id="ar-srv-end"
                  type="datetime-local"
                  value={srvEnd}
                  onChange={(e) => setSrvEnd(e.target.value)}
                />
              </div>
              <label className="prefs-label" htmlFor="ar-srv-subj">Subject:</label>
              <div className="prefs-control">
                <input
                  id="ar-srv-subj"
                  type="text"
                  placeholder="Leave blank to reply with Re: <original subject>"
                  value={srvSubject}
                  onChange={(e) => setSrvSubject(e.target.value)}
                />
              </div>
              <label className="prefs-label" htmlFor="ar-srv-body">Message:</label>
              <div className="prefs-control">
                <textarea
                  id="ar-srv-body"
                  rows={3}
                  placeholder="I am away from email and will respond when I return."
                  value={srvBody}
                  onChange={(e) => setSrvBody(e.target.value)}
                />
              </div>
              <label className="prefs-label" htmlFor="ar-srv-cd">Cooldown (days):</label>
              <div className="prefs-control">
                <input
                  id="ar-srv-cd"
                  type="number"
                  min={1}
                  max={90}
                  style={{ width: 88 }}
                  value={srvCooldown}
                  onChange={(e) => setSrvCooldown(Number(e.target.value) || 7)}
                />
              </div>
              <span className="prefs-label" />
              <div className="prefs-control" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label className="prefs-check">
                  <input
                    type="checkbox"
                    checked={srvContactsOnly}
                    onChange={(e) => setSrvContactsOnly(e.target.checked)}
                  />
                  <span>Only reply to senders in my local Contacts</span>
                </label>
                <label className="prefs-check">
                  <input
                    type="checkbox"
                    checked={srvSyncCreds}
                    onChange={(e) => setSrvSyncCreds(e.target.checked)}
                  />
                  <span>Sync IMAP/SMTP password from OS keyring to my self-hosted server (encrypted at rest on server)</span>
                </label>
              </div>
              <span className="prefs-label" />
              <div className="prefs-control am-inline" style={{ flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const saved = await setAmalgativeServerAutoReply({
                        accountId: effectiveAcctId,
                        enabled: srvEnabled,
                        startUtc: localInputToEpoch(srvStart),
                        endUtc: localInputToEpoch(srvEnd),
                        subject: srvSubject,
                        body: srvBody,
                        cooldownDays: Math.max(1, Math.min(90, srvCooldown)),
                        contactsOnly: srvContactsOnly,
                        syncCredentials: srvSyncCreds,
                      });
                      setSrvDto(saved);
                      setSrvSyncCreds(false);
                      setStatus("Saved 24/7 auto-reply on Amalgative Server.");
                    })
                  }
                >
                  Save to Server
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const cleared = await resetAmalgativeServerAutoReplyLog(effectiveAcctId);
                      setSrvDto((prev) => (prev ? { ...prev, repliedCount: 0 } : prev));
                      setStatus(`Cleared ${cleared} server reply history record(s).`);
                    })
                  }
                >
                  Reset Sent History
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await deleteAmalgativeServerAutoReply(effectiveAcctId);
                      setSrvDto(null);
                      setSrvEnabled(false);
                      setStatus("Removed auto-reply rule and purged stored credentials from server.");
                    })
                  }
                >
                  Remove &amp; Purge Credentials
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === "client" && (
        <div className="prefs-card">
          <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>
            Client-Side Auto-Reply (Universal Fallback — RFC 3834)
          </h3>
          <p className="prefs-note" style={{ marginBottom: 10 }}>
            Works with <strong>any account</strong> (iCloud, DreamHost, Gmail App Password, Yahoo, IMAP) while Amalgative Mail is running. Includes strict RFC 3834 loop protection: skips mailing lists, <code>Auto-Submitted</code>, <code>Precedence: bulk</code>, <code>noreply</code>/<code>mailer-daemon</code>, Junk/Trash, and mail received before you turned this on.
          </p>
          <div className="prefs-form">
            <span className="prefs-label" />
            <div className="prefs-control">
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={cliCfg.enabled}
                  onChange={(e) => setCliCfg({ ...cliCfg, enabled: e.target.checked })}
                />
                <span>Enable local auto-reply while Amalgative Mail is running</span>
              </label>
            </div>
            <label className="prefs-label" htmlFor="ar-cli-start">Start (UTC):</label>
            <div className="prefs-control">
              <input
                id="ar-cli-start"
                type="datetime-local"
                value={epochToLocalInput(cliCfg.startUtc)}
                onChange={(e) => setCliCfg({ ...cliCfg, startUtc: localInputToEpoch(e.target.value) })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-cli-end">End (UTC):</label>
            <div className="prefs-control">
              <input
                id="ar-cli-end"
                type="datetime-local"
                value={epochToLocalInput(cliCfg.endUtc)}
                onChange={(e) => setCliCfg({ ...cliCfg, endUtc: localInputToEpoch(e.target.value) })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-cli-subj">Subject:</label>
            <div className="prefs-control">
              <input
                id="ar-cli-subj"
                type="text"
                placeholder="Leave blank to reply with Re: <original subject>"
                value={cliCfg.subject}
                onChange={(e) => setCliCfg({ ...cliCfg, subject: e.target.value })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-cli-body">Message:</label>
            <div className="prefs-control">
              <textarea
                id="ar-cli-body"
                rows={3}
                placeholder="Thanks for reaching out — I am currently away and will reply when I return."
                value={cliCfg.body}
                onChange={(e) => setCliCfg({ ...cliCfg, body: e.target.value })}
              />
            </div>
            <label className="prefs-label" htmlFor="ar-cli-cd">Cooldown (days):</label>
            <div className="prefs-control">
              <input
                id="ar-cli-cd"
                type="number"
                min={1}
                max={90}
                style={{ width: 88 }}
                value={cliCfg.cooldownDays}
                onChange={(e) =>
                  setCliCfg({ ...cliCfg, cooldownDays: Number(e.target.value) || 7 })
                }
              />
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <label className="prefs-check">
                <input
                  type="checkbox"
                  checked={cliCfg.contactsOnly}
                  onChange={(e) => setCliCfg({ ...cliCfg, contactsOnly: e.target.checked })}
                />
                <span>Only reply to senders in my Contacts</span>
              </label>
            </div>
            <label className="prefs-label">Sent history:</label>
            <div className="prefs-control am-inline">
              <span className="shint">
                {cliCfg.repliedCount} sender{cliCfg.repliedCount === 1 ? "" : "s"} replied in current log
              </span>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const cleared = await clearClientAutoReplyLog(effectiveAcctId);
                    setCliCfg((prev) => ({ ...prev, repliedCount: 0 }));
                    setStatus(`Cleared ${cleared} local reply history record(s).`);
                  })
                }
              >
                Reset Sent History
              </button>
            </div>
            <span className="prefs-label" />
            <div className="prefs-control">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await setClientAutoReply({
                      ...cliCfg,
                      accountId: effectiveAcctId,
                    });
                    setCliCfg(saved);
                    setStatus(
                      saved.enabled
                        ? "Client-side auto-reply enabled for new incoming messages."
                        : "Client-side auto-reply saved (disabled).",
                    );
                  })
                }
              >
                Save Client Auto-Reply
              </button>
            </div>
          </div>
        </div>
      )}

      {status && (
        <div className="prefs-card">
          <div className="shint" role="status">{status}</div>
        </div>
      )}
    </div>
  );
}
