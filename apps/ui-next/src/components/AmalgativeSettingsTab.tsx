import { useEffect, useState } from "react";
import { exportAppPrefsSnapshot, importAppPrefsSnapshot, type AppPrefsSnapshot } from "../lib/prefs";
import {
  amalgativeAuthStartEmail,
  amalgativeAuthVerifyEmail,
  amalgativeConfigSyncPull,
  amalgativeConfigSyncPush,
  amalgativeDisconnect,
  amalgativeGetConfig,
  amalgativeSaveConfig,
  amalgativeSetSyncPassphrase,
  amalgativeTestConnection,
  type AmalgativeConfigDto,
} from "../lib/store";

interface Props {
  readonly onSettingsRestored?: () => void;
  readonly onConnectionChanged?: (connected: boolean) => void;
}

export function AmalgativeSettingsTab({ onSettingsRestored, onConnectionChanged }: Props) {
  const [cfg, setCfg] = useState<AmalgativeConfigDto | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [cloudUrl, setCloudUrl] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [otpEmail, setOtpEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);

  const [caldavEnabled, setCaldavEnabled] = useState(false);
  const [carddavEnabled, setCarddavEnabled] = useState(false);
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [mentionsSseEnabled, setMentionsSseEnabled] = useState(false);
  const [e2eeSyncEnabled, setE2eeSyncEnabled] = useState(false);
  const [autoE2eeSync, setAutoE2eeSync] = useState(false);
  const [syncPassphrase, setSyncPassphrase] = useState("");
  const [syncConflict, setSyncConflict] = useState<{ detail: string; remoteRevision: number | null } | null>(null);

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const applyDto = (dto: AmalgativeConfigDto) => {
    setCfg(dto);
    setServerUrl(dto.serverUrl);
    setCloudUrl(dto.cloudUrl);
    setCaldavEnabled(dto.caldavEnabled);
    setCarddavEnabled(dto.carddavEnabled);
    setMcpEnabled(dto.mcpEnabled);
    setMentionsSseEnabled(dto.mentionsSseEnabled);
    setE2eeSyncEnabled(dto.e2eeSyncEnabled);
    setAutoE2eeSync(Boolean(dto.autoE2eeSync));
    onConnectionChanged?.(dto.connected);
  };

  useEffect(() => {
    let live = true;
    void amalgativeGetConfig().then((dto) => {
      if (live && dto) applyDto(dto);
    });
    return () => {
      live = false;
    };
  }, []);

  const saveAll = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const saved = await amalgativeSaveConfig({
        serverUrl: serverUrl.trim(),
        cloudUrl: cloudUrl.trim(),
        sessionToken: tokenInput.trim() ? tokenInput.trim() : null,
        caldavEnabled,
        carddavEnabled,
        mcpEnabled,
        mentionsSseEnabled,
        e2eeSyncEnabled,
        autoE2eeSync,
      });
      setTokenInput("");
      applyDto(saved);
      setStatus("Saved Amalgative integration settings.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const testConn = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const res = await amalgativeTestConnection();
      setStatus(`${res.ok ? "Connected" : "Check failed"}: ${res.detail}${res.planTier ? ` (${res.planTier})` : ""}`);
      const fresh = await amalgativeGetConfig();
      if (fresh) applyDto(fresh);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const sendOtp = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const msg = await amalgativeAuthStartEmail(serverUrl.trim(), otpEmail.trim());
      setOtpSent(true);
      setStatus(msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const verifyOtp = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const saved = await amalgativeAuthVerifyEmail(serverUrl.trim(), otpEmail.trim(), otpCode.trim());
      setOtpCode("");
      setOtpSent(false);
      applyDto(saved);
      setStatus(`Signed in as ${saved.identity}. Session token stored in OS keyring.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnectNow = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const dto = await amalgativeDisconnect();
      applyDto(dto);
      setStatus("Disconnected from Amalgative Server / Cloud.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const savePassphrase = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await amalgativeSetSyncPassphrase(syncPassphrase);
      setSyncPassphrase("");
      const fresh = await amalgativeGetConfig();
      if (fresh) applyDto(fresh);
      setStatus("Encrypted sync passphrase updated in OS keyring.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const pushSync = async (force = false) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const uiPrefsJson = JSON.stringify(exportAppPrefsSnapshot());
      const res = await amalgativeConfigSyncPush(uiPrefsJson, force);
      if (res.conflict) {
        setSyncConflict({ detail: res.detail, remoteRevision: res.remoteRevision });
        return;
      }
      setSyncConflict(null);
      const fresh = await amalgativeGetConfig();
      if (fresh) applyDto(fresh);
      setStatus(res.detail);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const pullSync = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const res = await amalgativeConfigSyncPull();
      setSyncConflict(null);
      if (res.uiPrefsJson) {
        const parsed = JSON.parse(res.uiPrefsJson) as AppPrefsSnapshot;
        importAppPrefsSnapshot(parsed);
        onSettingsRestored?.();
      }
      const fresh = await amalgativeGetConfig();
      if (fresh) applyDto(fresh);
      setStatus(res.detail);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="amalgative-settings">
      <div className="amalgative-status-row">
        <span className={`status ${cfg?.connected ? "status-idle" : "status-offline"}`} aria-hidden="true" />
        <strong>
          {cfg?.connected
            ? `Connected${cfg.identity ? ` as ${cfg.identity}` : ""}`
            : "Not connected"}
        </strong>
        {cfg?.orgId && <span className="shint">Org: {cfg.orgId}</span>}
      </div>

      <h3 className="prefs-subhead">Server &amp; Cloud Connection</h3>
      <div className="prefs-form">
        <label className="prefs-label" htmlFor="am-server-url">Server URL:</label>
        <div className="prefs-control">
          <input
            id="am-server-url"
            type="url"
            placeholder="https://collab.yourfirm.com"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
          />
        </div>

        <label className="prefs-label" htmlFor="am-cloud-url">Cloud URL:</label>
        <div className="prefs-control">
          <input
            id="am-cloud-url"
            type="url"
            placeholder="Optional (defaults to Server URL)"
            value={cloudUrl}
            onChange={(e) => setCloudUrl(e.target.value)}
          />
        </div>

        <label className="prefs-label" htmlFor="am-token">Session token:</label>
        <div className="prefs-control">
          <input
            id="am-token"
            type="password"
            placeholder={cfg?.hasToken ? "Saved in OS keyring (paste to replace)" : "ams_..."}
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
          />
        </div>

        <label className="prefs-label" htmlFor="am-otp-email">Email OTP sign-in:</label>
        <div className="prefs-control am-inline">
          <input
            id="am-otp-email"
            type="email"
            placeholder="you@yourfirm.com"
            value={otpEmail}
            onChange={(e) => setOtpEmail(e.target.value)}
          />
          <button type="button" className="btn" disabled={busy || !serverUrl.trim() || !otpEmail.includes("@")} onClick={() => void sendOtp()}>
            Send Code
          </button>
        </div>

        {otpSent && (
          <>
            <label className="prefs-label" htmlFor="am-otp-code">6-digit code:</label>
            <div className="prefs-control am-inline">
              <input
                id="am-otp-code"
                type="text"
                inputMode="numeric"
                placeholder="123456"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
              />
              <button type="button" className="btn primary" disabled={busy || otpCode.trim().length < 4} onClick={() => void verifyOtp()}>
                Verify
              </button>
            </div>
          </>
        )}

        <span className="prefs-label" />
        <div className="prefs-control am-inline">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void saveAll()}>
            Save
          </button>
          <button type="button" className="btn" disabled={busy || !cfg?.hasToken} onClick={() => void testConn()}>
            Test Connection
          </button>
          <button
            type="button"
            className="btn"
            title="Copy non-secret integration status summary for troubleshooting"
            onClick={() => {
              const lines = [
                "Amalgative Integration Diagnostics (secrets omitted)",
                `Connected: ${cfg?.connected ? "Yes" : "No"}`,
                `Server URL: ${serverUrl.trim() || "(unset)"}`,
                `Cloud URL: ${cloudUrl.trim() || "(unset)"}`,
                `Has Token: ${cfg?.hasToken ? "Yes" : "No"}`,
                `CalDAV: ${caldavEnabled ? "on" : "off"} | CardDAV: ${carddavEnabled ? "on" : "off"}`,
                `Remote MCP: ${mcpEnabled ? "on" : "off"} | Mentions SSE: ${mentionsSseEnabled ? "on" : "off"}`,
                `E2EE Sync: ${e2eeSyncEnabled ? "on" : "off"} | Auto Sync: ${autoE2eeSync ? "on" : "off"}`,
              ];
              void navigator.clipboard
                ?.writeText(lines.join("\n"))
                .then(() => setStatus("Copied non-secret diagnostics summary."));
            }}
          >
            Copy Diagnostics
          </button>
          {cfg?.connected && (
            <button type="button" className="btn danger" disabled={busy} onClick={() => void disconnectNow()}>
              Disconnect
            </button>
          )}
        </div>
      </div>

      <h3 className="prefs-subhead">Team Sync &amp; Workspace AI</h3>
      <div className="prefs-checks">
        <label className="prefs-check">
          <input type="checkbox" checked={caldavEnabled} onChange={(e) => setCaldavEnabled(e.target.checked)} />
          Team Calendar Sync (CalDAV: Huddles &amp; Signing Deadlines)
        </label>
        <label className="prefs-check">
          <input type="checkbox" checked={carddavEnabled} onChange={(e) => setCarddavEnabled(e.target.checked)} />
          Firm Directory Sync (CardDAV: Workspace Members)
        </label>
        <label className="prefs-check">
          <input type="checkbox" checked={mcpEnabled} onChange={(e) => setMcpEnabled(e.target.checked)} />
          Remote MCP Bridge (connect Assistant to Server POST /mcp)
        </label>
        <label className="prefs-check">
          <input type="checkbox" checked={mentionsSseEnabled} onChange={(e) => setMentionsSseEnabled(e.target.checked)} />
          Live @mentions Feed (Cloud SSE stream under Favourites)
        </label>
        <label className="prefs-check">
          <input type="checkbox" checked={autoE2eeSync} onChange={(e) => setAutoE2eeSync(e.target.checked)} />
          Automatically sync encrypted settings across devices
        </label>
      </div>

      <h3 className="prefs-subhead">Encrypted Multi-Device Config Sync</h3>
      <p className="prefs-note">
        Zero-knowledge AES-256-GCM (PBKDF2 210k). Syncs signatures, templates, rules, smart mailboxes, and VIPs — never accounts, passwords, or emails.
      </p>
      <div className="prefs-form">
        <label className="prefs-label" htmlFor="am-sync-pass">Sync passphrase:</label>
        <div className="prefs-control am-inline">
          <input
            id="am-sync-pass"
            type="password"
            placeholder={cfg?.hasSyncPassphrase ? "Saved in keyring (enter to replace)" : "At least 8 characters"}
            value={syncPassphrase}
            onChange={(e) => setSyncPassphrase(e.target.value)}
          />
          <button type="button" className="btn" disabled={busy || syncPassphrase.length < 8} onClick={() => void savePassphrase()}>
            Set
          </button>
        </div>
        <span className="prefs-label">Actions:</span>
        <div className="prefs-control am-inline">
          <button type="button" className="btn" disabled={busy || !cfg?.hasSyncPassphrase || !cfg?.hasToken} onClick={() => void pushSync(false)}>
            Push Now
          </button>
          <button type="button" className="btn" disabled={busy || !cfg?.hasSyncPassphrase || !cfg?.hasToken} onClick={() => void pullSync()}>
            Pull Now
          </button>
          {cfg?.lastSyncRev ? (
            <span className="shint">
              Rev {cfg.lastSyncRev}
              {cfg.lastSyncAt ? ` · ${new Date(cfg.lastSyncAt * 1000).toLocaleString()}` : ""}
            </span>
          ) : null}
        </div>
      </div>

      {syncConflict && (
        <div className="sync-conflict-banner" role="alert">
          <p>{syncConflict.detail}</p>
          <div className="am-inline">
            <button type="button" className="btn" disabled={busy} onClick={() => void pullSync()}>
              Keep Cloud
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void pushSync(true)}>
              Keep Local (Overwrite Cloud)
            </button>
          </div>
        </div>
      )}
      {status && <p className="prefs-note" role="status">{status}</p>}
      {error && <p className="onboarding-error" role="alert">{error}</p>}
    </div>
  );
}
