import { useEffect, useRef, useState } from "react";
import { callHost } from "../lib/host";
import {
  getOAuthProviderConfig,
  openExternalUrl,
  saveOAuthProviderConfig,
  type OAuthProviderConfigDto,
} from "../lib/store";
import type { Suggestion } from "../ipc/Suggestion";
import type { SetupOutcome } from "../ipc/SetupOutcome";

interface Props {
  readonly onAdded: () => void;
  readonly idPrefix?: string;
}

type ProviderPreset =
  | "auto"
  | "google"
  | "microsoft"
  | "icloud"
  | "fastmail"
  | "dreamhost"
  | "migadu"
  | "zoho"
  | "proton"
  | "custom";
type GoogleAuthMode = "app-password" | "oauth";

const defaultPort = (sec: string) => (sec === "start_tls" ? "143" : "993");
const defaultSmtpPort = (sec: string) => (sec === "start_tls" ? "587" : "465");

const PRESET_HOSTS: Record<
  Exclude<ProviderPreset, "auto" | "custom">,
  {
    imapHost: string;
    imapPort: string;
    security: string;
    smtpHost: string;
    smtpPort: string;
    smtpSecurity: string;
    label: string;
  }
> = {
  google: {
    imapHost: "imap.gmail.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.gmail.com",
    smtpPort: "465",
    smtpSecurity: "implicit_tls",
    label: "Gmail / Google Workspace",
  },
  microsoft: {
    imapHost: "outlook.office365.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.office365.com",
    smtpPort: "587",
    smtpSecurity: "start_tls",
    label: "Exchange / Microsoft 365",
  },
  icloud: {
    imapHost: "imap.mail.me.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.mail.me.com",
    smtpPort: "587",
    smtpSecurity: "start_tls",
    label: "iCloud",
  },
  fastmail: {
    imapHost: "imap.fastmail.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.fastmail.com",
    smtpPort: "465",
    smtpSecurity: "implicit_tls",
    label: "Fastmail",
  },
  dreamhost: {
    imapHost: "imap.dreamhost.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.dreamhost.com",
    smtpPort: "465",
    smtpSecurity: "implicit_tls",
    label: "DreamHost Mail",
  },
  migadu: {
    imapHost: "imap.migadu.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.migadu.com",
    smtpPort: "465",
    smtpSecurity: "implicit_tls",
    label: "Migadu",
  },
  zoho: {
    imapHost: "imap.zoho.com",
    imapPort: "993",
    security: "implicit_tls",
    smtpHost: "smtp.zoho.com",
    smtpPort: "465",
    smtpSecurity: "implicit_tls",
    label: "Zoho Mail",
  },
  proton: {
    imapHost: "127.0.0.1",
    imapPort: "1143",
    security: "start_tls",
    smtpHost: "127.0.0.1",
    smtpPort: "1025",
    smtpSecurity: "start_tls",
    label: "Proton Mail Bridge",
  },
};

export function AddAccount({ onAdded, idPrefix = "ob" }: Props) {
  const [preset, setPreset] = useState<ProviderPreset>("auto");
  const [googleAuthMode, setGoogleAuthMode] = useState<GoogleAuthMode>("app-password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [suggestion, setSuggestion] = useState<Suggestion | undefined>();
  const [manual, setManual] = useState(false);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("993");
  const [username, setUsername] = useState("");
  const [security, setSecurity] = useState("implicit_tls");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpSecurity, setSmtpSecurity] = useState("implicit_tls");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const edit = (k: string, set: (v: string) => void) => (v: string) => {
    setTouched((t) => ({ ...t, [k]: true }));
    set(v);
  };
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<SetupOutcome | undefined>();

  // Inline OAuth / Entra ID config drawer
  const [oauthCfg, setOauthCfg] = useState<OAuthProviderConfigDto | null>(null);
  const [oauthDrawerOpen, setOauthDrawerOpen] = useState(false);
  const [gClientId, setGClientId] = useState("");
  const [gClientSecret, setGClientSecret] = useState("");
  const [mClientId, setMClientId] = useState("");
  const [mTenantId, setMTenantId] = useState("common");
  const [mGraphEnabled, setMGraphEnabled] = useState(true);
  const [oauthSaveNote, setOauthSaveNote] = useState("");
  const [itLinkCopied, setItLinkCopied] = useState(false);
  const gJsonInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let live = true;
    void getOAuthProviderConfig().then((cfg) => {
      if (!live || !cfg) return;
      setOauthCfg(cfg);
      setGClientId(cfg.googleConfiguredVia === "saved" ? cfg.googleClientId : "");
      setMClientId(cfg.microsoftConfiguredVia === "saved" ? cfg.microsoftClientId : "");
      setMTenantId(cfg.microsoftTenantId || "common");
      setMGraphEnabled(cfg.microsoftGraphEnabled);
      if (cfg.googleConfiguredVia !== "none") {
        setGoogleAuthMode("oauth");
      }
    });
    return () => {
      live = false;
    };
  }, []);

  const importGoogleClientSecretJson = async (file: File) => {
    setOauthSaveNote("");
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        installed?: { client_id?: unknown; client_secret?: unknown };
        web?: { client_id?: unknown; client_secret?: unknown };
      };
      const block = parsed.installed ?? parsed.web;
      const cid = typeof block?.client_id === "string" ? block.client_id.trim() : "";
      const csec = typeof block?.client_secret === "string" ? block.client_secret.trim() : "";
      if (!cid) {
        setOauthSaveNote("Invalid JSON: missing installed.client_id or web.client_id.");
        return;
      }
      setGClientId(cid);
      const saved = await saveOAuthProviderConfig({
        googleClientId: cid,
        googleClientSecret: csec || null,
        microsoftClientId: mClientId.trim(),
        microsoftTenantId: mTenantId.trim() || "common",
        microsoftGraphEnabled: mGraphEnabled,
      });
      setOauthCfg(saved);
      setGClientSecret("");
      setGoogleAuthMode("oauth");
      setOauthDrawerOpen(false);
      setOauthSaveNote("Imported Google OAuth credentials — ready to sign in.");
    } catch (e) {
      setOauthSaveNote(`Failed to import JSON: ${String(e)}`);
    }
  };

  const isGoogle =
    preset === "google" || (preset === "auto" && suggestion?.provider === "Google");
  const isMicrosoft =
    preset === "microsoft" || (preset === "auto" && suggestion?.provider === "Outlook.com");
  const isICloud =
    preset === "icloud" || (preset === "auto" && suggestion?.provider === "iCloud");

  const activeOauthProvider = isGoogle ? "Google" : isMicrosoft ? "Microsoft" : null;
  const oauth =
    !manual &&
    preset !== "custom" &&
    (isMicrosoft || (isGoogle && googleAuthMode === "oauth"));

  const applyPreset = (next: ProviderPreset) => {
    setPreset(next);
    setOutcome(undefined);
    if (next === "custom") {
      setManual(true);
      return;
    }
    setManual(false);
    if (next === "auto") {
      setTouched({});
      return;
    }
    const p = PRESET_HOSTS[next];
    setHost(p.imapHost);
    setPort(p.imapPort);
    setSecurity(p.security);
    setSmtpHost(p.smtpHost);
    setSmtpPort(p.smtpPort);
    setSmtpSecurity(p.smtpSecurity);
    setTouched({
      host: true,
      port: true,
      security: true,
      smtpHost: true,
      smtpPort: true,
      smtpSecurity: true,
    });
  };

  useEffect(() => {
    let live = true;
    if (!email.includes("@")) {
      setSuggestion(undefined);
      return;
    }
    void callHost<Suggestion>("suggest_account", { email }).then((s) => {
      if (!live || !s) return;
      setSuggestion(s);
      if (preset === "auto") {
        if (!touched.host) setHost(s.host);
        if (!touched.username) setUsername(s.username);
        if (!touched.security) setSecurity(s.security);
        if (!touched.port) {
          setPort(touched.security ? defaultPort(security) : String(s.port));
        }
        if (!touched.smtpHost) setSmtpHost(s.smtpHost);
        if (!touched.smtpUsername) setSmtpUsername(s.smtpUsername);
        if (!touched.smtpSecurity) setSmtpSecurity(s.smtpSecurity);
        if (!touched.smtpPort) {
          setSmtpPort(touched.smtpSecurity ? defaultSmtpPort(smtpSecurity) : String(s.smtpPort));
        }
      } else if (preset === "google" || preset === "microsoft") {
        if (!touched.username) setUsername(email);
        if (!touched.smtpUsername) setSmtpUsername(email);
      } else if (preset === "icloud") {
        if (!touched.username) setUsername(email.split("@")[0] || email);
        if (!touched.smtpUsername) setSmtpUsername(email);
      }
    });
    return () => {
      live = false;
    };
  }, [
    email,
    preset,
    touched.host,
    touched.username,
    touched.port,
    touched.security,
    security,
    touched.smtpHost,
    touched.smtpUsername,
    touched.smtpPort,
    touched.smtpSecurity,
    smtpSecurity,
  ]);

  const chooseSecurity = (v: string) => {
    setTouched((t) => ({ ...t, security: true }));
    setSecurity(v);
    if (!touched.port) setPort(defaultPort(v));
  };

  const chooseSmtpSecurity = (v: string) => {
    setTouched((t) => ({ ...t, smtpSecurity: true }));
    setSmtpSecurity(v);
    if (!touched.smtpPort) setSmtpPort(defaultSmtpPort(v));
  };

  const saveInlineOauth = async () => {
    setOauthSaveNote("");
    try {
      const saved = await saveOAuthProviderConfig({
        googleClientId: gClientId.trim(),
        googleClientSecret: gClientSecret.trim() ? gClientSecret.trim() : null,
        microsoftClientId: mClientId.trim(),
        microsoftTenantId: mTenantId.trim() || "common",
        microsoftGraphEnabled: mGraphEnabled,
      });
      setOauthCfg(saved);
      setGClientSecret("");
      setOauthSaveNote("OAuth settings saved.");
    } catch (e) {
      setOauthSaveNote(`Failed: ${String(e)}`);
    }
  };

  const effectiveHost = () => {
    if (preset !== "auto" && preset !== "custom") return PRESET_HOSTS[preset].imapHost;
    return manual ? host : (suggestion?.host ?? host);
  };

  const effectivePort = () => {
    if (preset !== "auto" && preset !== "custom") return Number(PRESET_HOSTS[preset].imapPort);
    return Number(manual ? port : (suggestion?.port ?? port));
  };

  const effectiveSecurity = () => {
    if (preset !== "auto" && preset !== "custom") return PRESET_HOSTS[preset].security;
    return manual ? security : (suggestion?.security ?? security);
  };

  const effectiveSmtp = () => {
    if (preset !== "auto" && preset !== "custom") {
      const p = PRESET_HOSTS[preset];
      return {
        smtpHost: p.smtpHost,
        smtpPort: Number(p.smtpPort),
        smtpSecurity: p.smtpSecurity,
        smtpUsername: email,
      };
    }
    const sh = (manual ? smtpHost : (suggestion?.smtpHost ?? smtpHost)).trim();
    const sp = manual ? smtpPort : String(suggestion?.smtpPort ?? smtpPort);
    const su = (manual ? smtpUsername : (suggestion?.smtpUsername ?? smtpUsername)).trim();
    const ss = manual ? smtpSecurity : (suggestion?.smtpSecurity ?? smtpSecurity);
    return {
      smtpHost: sh || null,
      smtpPort: sh && sp.trim() ? Number(sp) : null,
      smtpUsername: sh && su ? su : null,
      smtpSecurity: sh ? ss : null,
    };
  };

  const signInWithProvider = async () => {
    setBusy(true);
    setOutcome(undefined);
    const smtp = effectiveSmtp();
    const res = await callHost<SetupOutcome>("start_oauth", {
      request: {
        email,
        host: effectiveHost(),
        port: effectivePort(),
        username: email,
        displayName: null,
        mailbox: null,
        security: "implicit_tls",
        ...smtp,
      },
    });
    setBusy(false);
    if (!res) {
      setOutcome({ kind: "failed", detail: "the host is not available" } as SetupOutcome);
      return;
    }
    setOutcome(res);
    if (res.kind === "created") onAdded();
  };

  const submit = async () => {
    setBusy(true);
    setOutcome(undefined);
    const smtp = effectiveSmtp();
    const effectiveUser =
      preset === "icloud"
        ? email.split("@")[0] || email
        : preset === "google" || preset === "microsoft"
          ? email
          : manual
            ? username
            : (suggestion?.username ?? username);
    const effectivePassword = isGoogle ? password.replace(/\s+/g, "") : password;
    const res = await callHost<SetupOutcome>("create_account", {
      request: {
        email,
        host: effectiveHost(),
        port: effectivePort(),
        username: effectiveUser,
        displayName: null,
        mailbox: null,
        security: effectiveSecurity(),
        ...smtp,
      },
      password: effectivePassword,
    });
    setBusy(false);
    setPassword("");
    if (!res) {
      setOutcome({ kind: "failed", detail: "the host is not available" } as SetupOutcome);
      return;
    }
    setOutcome(res);
    if (res.kind === "created") onAdded();
  };

  const providerConfigured = isGoogle
    ? (oauthCfg?.googleConfiguredVia ?? "none") !== "none"
    : isMicrosoft
      ? (oauthCfg?.microsoftConfiguredVia ?? "none") !== "none"
      : true;

  return (
    <section className="onboarding-screen">
      <h2>Add your mail account</h2>

      <div className="ob-providers" role="group" aria-label="Account provider presets">
        {(
          [
            { id: "auto", label: "Auto" },
            { id: "google", label: "Gmail / Workspace" },
            { id: "microsoft", label: "Exchange / M365" },
            { id: "icloud", label: "iCloud" },
            { id: "fastmail", label: "Fastmail" },
            { id: "dreamhost", label: "DreamHost" },
            { id: "migadu", label: "Migadu" },
            { id: "zoho", label: "Zoho" },
            { id: "proton", label: "Proton Bridge" },
            { id: "custom", label: "Custom IMAP" },
          ] as const
        ).map((p) => (
          <button
            key={p.id}
            type="button"
            className={`btn ob-provider-pill${preset === p.id ? " active" : ""}`}
            onClick={() => applyPreset(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <label htmlFor={`${idPrefix}-email`}>Email address</label>
      <input
        id={`${idPrefix}-email`}
        type="email"
        value={email}
        autoComplete="username"
        placeholder={
          preset === "microsoft"
            ? "you@yourcompany.com"
            : preset === "google"
              ? "you@gmail.com"
              : "you@example.com"
        }
        onChange={(e) => setEmail(e.target.value)}
      />

      {/* Gmail / Google Workspace auth selector: instant App Password OR OAuth 2.0 */}
      {isGoogle && !manual && (
        <div className="ob-auth-toggle" role="group" aria-label="Google sign-in method">
          <button
            type="button"
            className={`btn ob-auth-pill${googleAuthMode === "app-password" ? " active" : ""}`}
            onClick={() => setGoogleAuthMode("app-password")}
          >
            App Password (Instant)
          </button>
          <button
            type="button"
            className={`btn ob-auth-pill${googleAuthMode === "oauth" ? " active" : ""}`}
            onClick={() => setGoogleAuthMode("oauth")}
          >
            Sign in with Google (OAuth 2.0)
          </button>
        </div>
      )}

      {!manual && (suggestion || preset !== "auto") && (
        <p className="onboarding-note" data-method={preset === "auto" ? suggestion?.method : "preset"}>
          {preset !== "auto" && preset !== "custom"
            ? `${PRESET_HOSTS[preset].label} — IMAP ${PRESET_HOSTS[preset].imapHost}:${PRESET_HOSTS[preset].imapPort} (${PRESET_HOSTS[preset].security === "start_tls" ? "STARTTLS" : "TLS"}), SMTP ${PRESET_HOSTS[preset].smtpHost}:${PRESET_HOSTS[preset].smtpPort} (${PRESET_HOSTS[preset].smtpSecurity === "start_tls" ? "STARTTLS" : "TLS"}).`
            : suggestion?.method === "provider"
                  ? `Settings for ${suggestion.provider} — IMAP ${suggestion.host}:${suggestion.port} (${suggestion.username}), SMTP ${suggestion.smtpHost}:${suggestion.smtpPort}.`
                  : suggestion?.method === "well-known"
                    ? suggestion.provider
                      ? `${suggestion.provider} — ${suggestion.host}:${suggestion.port}, SMTP ${suggestion.smtpHost}:${suggestion.smtpPort}.`
                      : `Trying IMAP ${suggestion.host}:${suggestion.port} and SMTP ${suggestion.smtpHost}:${suggestion.smtpPort} — edit manually if needed.`
                    : "Enter your server settings below."}
        </p>
      )}

      {oauth && (
        <>
          <p className="onboarding-note" data-oauth="true">
            {activeOauthProvider === "Microsoft"
              ? "Uses Microsoft Entra ID Modern Auth (OAuth 2.0 PKCE) in your system browser. Compatible with Exchange Online after Microsoft's Oct 2026 EWS retirement."
              : "Opens Google's sign-in page in your system browser using PKCE."}
          </p>
          {!providerConfigured && (
            <p className="onboarding-note">
              No {activeOauthProvider} OAuth client ID is configured yet.{" "}
              <button
                type="button"
                className="linklike"
                onClick={() => setOauthDrawerOpen((o) => !o)}
              >
                {oauthDrawerOpen ? "Hide OAuth setup" : `Configure ${activeOauthProvider} OAuth…`}
              </button>
            </p>
          )}
          <div className="ob-oauth-actions">
            <button
              type="button"
              id={`${idPrefix}-oauth`}
              className="btn primary"
              disabled={busy || !email.includes("@")}
              onClick={() => void signInWithProvider()}
            >
              {busy
                ? "Waiting for your browser…"
                : `Sign in with ${activeOauthProvider ?? "your provider"}`}
            </button>
            <button
              type="button"
              className="linklike"
              onClick={() => setOauthDrawerOpen((o) => !o)}
            >
              {oauthDrawerOpen ? "Hide OAuth settings" : "OAuth settings"}
            </button>
          </div>
          {oauthDrawerOpen && (
            <div className="ob-oauth-drawer">
              {isGoogle ? (
                <>
                  <div className="ob-oauth-actions">
                    <input
                      ref={gJsonInputRef}
                      type="file"
                      accept=".json,application/json"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void importGoogleClientSecretJson(f);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => gJsonInputRef.current?.click()}
                    >
                      Import client_secret.json…
                    </button>
                  </div>
                  <label htmlFor={`${idPrefix}-g-cid`}>Google Desktop OAuth Client ID</label>
                  <input
                    id={`${idPrefix}-g-cid`}
                    type="text"
                    value={gClientId}
                    placeholder="123456-abc.apps.googleusercontent.com"
                    onChange={(e) => setGClientId(e.target.value)}
                  />
                  {/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gClientId.trim()) && (
                    <p className="onboarding-error" role="alert">
                      This looks like a Microsoft Entra GUID — Google Client IDs end in .apps.googleusercontent.com.
                    </p>
                  )}
                  <label htmlFor={`${idPrefix}-g-sec`}>
                    Google Client Secret{" "}
                    {oauthCfg?.hasGoogleClientSecret ? "(saved in keyring)" : "(required for Desktop apps)"}
                  </label>
                  <input
                    id={`${idPrefix}-g-sec`}
                    type="password"
                    value={gClientSecret}
                    placeholder={oauthCfg?.hasGoogleClientSecret ? "Leave blank to keep saved" : "GOCSPX-…"}
                    onChange={(e) => setGClientSecret(e.target.value)}
                  />
                </>
              ) : (
                <>
                  <label htmlFor={`${idPrefix}-m-cid`}>Microsoft Entra ID Public Client ID</label>
                  <input
                    id={`${idPrefix}-m-cid`}
                    type="text"
                    value={mClientId}
                    placeholder={
                      oauthCfg?.microsoftConfiguredVia === "build"
                        ? "Built-in verified app (0386c7d0-…) — leave blank unless overriding"
                        : "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    }
                    onChange={(e) => setMClientId(e.target.value)}
                  />
                  {oauthCfg?.microsoftConfiguredVia === "build" && (
                    <div className="oauth-status-row">
                      <span className="oauth-status-pill is-verified">
                        Using built-in verified app (Amalgative LLC)
                      </span>
                    </div>
                  )}
                  {oauthCfg?.microsoftConfiguredVia === "saved" && (
                    <div className="oauth-status-row">
                      <span className="oauth-status-pill is-custom">Custom override active</span>
                      <button
                        type="button"
                        className="btn oauth-reset-btn"
                        onClick={() => {
                          setOauthSaveNote("");
                          void saveOAuthProviderConfig({
                            googleClientId: gClientId.trim(),
                            googleClientSecret: null,
                            microsoftClientId: "",
                            microsoftTenantId: mTenantId.trim() || "common",
                            microsoftGraphEnabled: mGraphEnabled,
                          })
                            .then((saved) => {
                              setOauthCfg(saved);
                              setMClientId("");
                              setOauthSaveNote("Reset to built-in verified Microsoft app.");
                            })
                            .catch((e) => setOauthSaveNote(`Failed: ${String(e)}`));
                        }}
                      >
                        Reset to built-in
                      </button>
                    </div>
                  )}
                  {(() => {
                    const m = mClientId.trim();
                    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                    if (m.toLowerCase().endsWith(".apps.googleusercontent.com")) {
                      return (
                        <p className="onboarding-error" role="alert">
                          This looks like a Google Client ID — Microsoft Entra requires a GUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).
                        </p>
                      );
                    }
                    if (m && !uuidRe.test(m)) {
                      return (
                        <p className="onboarding-error" role="alert">
                          Microsoft Entra Client ID must be a GUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).
                        </p>
                      );
                    }
                    return null;
                  })()}
                  <label htmlFor={`${idPrefix}-m-tid`}>Tenant ID (optional — default common)</label>
                  <input
                    id={`${idPrefix}-m-tid`}
                    type="text"
                    value={mTenantId}
                    placeholder="common or your org tenant GUID"
                    onChange={(e) => setMTenantId(e.target.value)}
                  />
                  <label className="ob-check">
                    <input
                      type="checkbox"
                      checked={mGraphEnabled}
                      onChange={(e) => setMGraphEnabled(e.target.checked)}
                    />
                    Include Microsoft Graph scopes (Calendar, Contacts &amp; post-EWS mail fallback)
                  </label>
                  <div className="oauth-status-row">
                    <span className="onboarding-note" style={{ margin: 0 }}>
                      Org showing &ldquo;Need admin approval&rdquo;?
                    </span>
                    <button
                      type="button"
                      className="btn oauth-reset-btn"
                      onClick={() => {
                        const url =
                          "https://login.microsoftonline.com/common/adminconsent?client_id=0386c7d0-a1f3-438f-b16a-e3ac9e9f964d";
                        void navigator.clipboard?.writeText(url).then(() => {
                          setItLinkCopied(true);
                          window.setTimeout(() => setItLinkCopied(false), 2200);
                        });
                      }}
                    >
                      {itLinkCopied ? "Copied!" : "Copy IT approval link"}
                    </button>
                  </div>
                </>
              )}
              <div className="ob-oauth-actions">
                <button type="button" className="btn" onClick={() => void saveInlineOauth()}>
                  Save OAuth Config
                </button>
                {oauthSaveNote && <span className="shint">{oauthSaveNote}</span>}
              </div>
            </div>
          )}
        </>
      )}

      {!oauth && (
        <>
          <label htmlFor={`${idPrefix}-password`}>
            {isGoogle ? "Google App Password (16 characters)" : "Password"}
          </label>
          <input
            id={`${idPrefix}-password`}
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </>
      )}

      {!oauth && isGoogle && (
        <p className="onboarding-note">
          Enable <strong>2-Step Verification</strong> on your Google Account, then create a 16-character{" "}
          <strong>App Password</strong> (spaces are removed automatically).{" "}
          <button
            type="button"
            className="linklike"
            onClick={() => void openExternalUrl("https://myaccount.google.com/apppasswords")}
          >
            Open Google App Passwords ↗
          </button>
          {" · "}No OAuth app registration required.
        </p>
      )}

      {!oauth && isICloud && (
        <p className="onboarding-note">
          iCloud needs an <strong>app-specific password</strong>, not your Apple
          Account password. It requires two-factor authentication to be on.{" "}
          <button
            type="button"
            className="linklike"
            onClick={() => void openExternalUrl("https://account.apple.com")}
          >
            Open Apple Account ↗
          </button>
        </p>
      )}

      <button type="button" className="linklike" onClick={() => setManual(!manual)}>
        {manual ? "Use suggested settings" : "Set up manually"}
      </button>

      {manual && (
        <div className="onboarding-manual">
          <p className="onboarding-note">
            For on-premises Exchange Server, enter your org IMAP/SMTP hostname below.
          </p>
          <label htmlFor={`${idPrefix}-host`}>IMAP server</label>
          <input
            id={`${idPrefix}-host`}
            value={host}
            onChange={(e) => edit("host", setHost)(e.target.value)}
          />
          <label htmlFor={`${idPrefix}-security`}>Connection security</label>
          <select
            id={`${idPrefix}-security`}
            value={security}
            onChange={(e) => chooseSecurity(e.target.value)}
          >
            <option value="implicit_tls">TLS — encrypted from the first byte</option>
            <option value="start_tls">STARTTLS — upgrade before signing in</option>
          </select>
          <label htmlFor={`${idPrefix}-port`}>Port</label>
          <input
            id={`${idPrefix}-port`}
            value={port}
            inputMode="numeric"
            onChange={(e) => edit("port", setPort)(e.target.value)}
          />
          <label htmlFor={`${idPrefix}-username`}>Username</label>
          <input
            id={`${idPrefix}-username`}
            value={username}
            onChange={(e) => edit("username", setUsername)(e.target.value)}
          />
          <label htmlFor={`${idPrefix}-smtp-host`}>SMTP server</label>
          <input
            id={`${idPrefix}-smtp-host`}
            value={smtpHost}
            onChange={(e) => edit("smtpHost", setSmtpHost)(e.target.value)}
          />
          <label htmlFor={`${idPrefix}-smtp-security`}>SMTP security</label>
          <select
            id={`${idPrefix}-smtp-security`}
            value={smtpSecurity}
            onChange={(e) => chooseSmtpSecurity(e.target.value)}
          >
            <option value="implicit_tls">TLS — encrypted from the first byte</option>
            <option value="start_tls">STARTTLS — upgrade before signing in</option>
          </select>
          <label htmlFor={`${idPrefix}-smtp-port`}>SMTP port</label>
          <input
            id={`${idPrefix}-smtp-port`}
            value={smtpPort}
            inputMode="numeric"
            onChange={(e) => edit("smtpPort", setSmtpPort)(e.target.value)}
          />
          <label htmlFor={`${idPrefix}-smtp-username`}>SMTP username</label>
          <input
            id={`${idPrefix}-smtp-username`}
            value={smtpUsername}
            onChange={(e) => edit("smtpUsername", setSmtpUsername)(e.target.value)}
          />
          <p className="onboarding-note">
            Both options require TLS with certificate validation on. There is no cleartext option.
          </p>
        </div>
      )}

      {!oauth && (
        <button
          type="button"
          className="btn primary"
          disabled={busy || !email || !password}
          onClick={() => void submit()}
        >
          {busy ? "Signing in…" : "Add account"}
        </button>
      )}

      {outcome && outcome.kind === "signInRejected" && (
        <p className="onboarding-error" role="alert">
          {outcome.detail}
        </p>
      )}
      {outcome && outcome.kind === "failed" && (
        <p className="onboarding-error" role="alert">
          {outcome.detail}
        </p>
      )}
    </section>
  );
}
