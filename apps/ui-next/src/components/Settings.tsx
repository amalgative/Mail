import { useEffect, useRef, useState } from "react";
import { LOCALE_OPTIONS, t, type AppLocale } from "../i18n";
import { fmtKeyCombo, modLabel, type MenuState, type Theme } from "../lib/menus";
import { resolveSingleKeyMap, SINGLE_KEY_LABELS } from "../lib/shortcuts";
import { FLAG_COLOURS, getFlagLabelsPref, setFlagLabelsPref } from "../lib/flags";
import {
  getVideoCustomBasePref,
  getVideoProviderPref,
  setVideoCustomBasePref,
  setVideoProviderPref,
  VIDEO_CALL_PROVIDERS,
  type VideoCallProvider,
} from "../lib/videoCall";
import type { HeaderAddressMode } from "../lib/format";
import {
  ACCENT_SWATCHES,
  ACCOUNT_PALETTE,
  BACKDROP_OPTIONS,
  countEnabledSurfaces,
  formatHoldDuration,
  getAccentPref,
  getAccountColour,
  getAccountColoursMap,
  getBackdropPref,
  getEnabledSurfacesPref,
  setAccountColour,
  setEnabledSurfacesPref,
  type EnabledSurfacesPref,
  type SurfaceKey,
  getComposeDefaultsPref,
  getCryptoPrefs,
  getDateGroupsPref,
  getDensityPref,
  getEmailTemplatesPref,
  getInboxCategoriesPref,
  getLocalePref,
  getMarkReadDelayMs,
  getMinimizeOnClosePref,
  getNamedSignatures,
  getNotificationsPref,
  getAutoCheckUpdatesPref,
  getAutoDownloadUpdatesPref,
  getQuietHoursPref,
  getQuickReplyChipsPref,
  getSettingsSizePref,
  getShortcutPrefs,
  getShowAvatarsPref,
  getSkippedUpdateVersionPref,
  getSnoozePresetsPref,
  getWorkingHoursPref,
  setWorkingHoursPref,
  type WorkingHoursPref,
  getWeekStartDayPref,
  setWeekStartDayPref,
  type WeekStartDay,
  getUndoHoldSecs,
  MARK_READ_DELAY_OPTIONS,
  MAX_UNDO_HOLD_SECS,
  saveEmailTemplatesPref,
  saveNamedSignatures,
  setAccentPref,
  resetAppearancePrefs,
  setAutoCheckUpdatesPref,
  setAutoDownloadUpdatesPref,
  setComposeDefaultsPref,
  setCryptoPrefs,
  setDateGroupsPref,
  setInboxCategoriesPref,
  setQuietHoursPref,
  setQuickReplyChipsPref,
  setSettingsSizePref,
  setShortcutPrefs,
  setShowAvatarsPref,
  setSkippedUpdateVersionPref,
  setSnoozePresetsPref,
  type QuietHoursPref,
  type CryptoPrefs,
  type ShortcutPreset,
  type SnoozePresetsPref,
  type EmailTemplate,
  type NamedSignature,
  exportAppPrefsSnapshot,
  importAppPrefsSnapshot,
  type AppPrefsSnapshot,
  setBackdropPref,
  setDensityPref,
  setLocalePref,
  setMarkReadDelayMs,
  setMinimizeOnClosePref,
  setNotificationsPref,
  setUndoHoldSecs,
  UNDO_HOLD_OPTIONS,
  type BackdropTint,
  type ListDensity,
} from "../lib/prefs";
import { callHost } from "../lib/host";
import {
  applyAppimageUpdate,
  checkForUpdates,
  clearPreviousRecipients,
  deleteMcpServer,
  deleteProfile,
  deleteProviderProfile,
  exportContactsVcard,
  exportMailboxMbox,
  getAutostart,
  importContactsVcard,
  importMboxPath,
  importThunderbirdProfile,
  installDesktopIntegration,
  launchProfile,
  listProfiles,
  loadAiSettings,
  loadAiUsage,
  loadDesktopIntegrationStatus,
  loadMailboxes,
  loadMcpServers,
  loadPreviousRecipients,
  loadProviderProfiles,
  loadSmartMailboxes,
  notifyDesktop,
  openExternalUrl,
  pickLocalPath,
  previewRuleMatches,
  restartIntoUpdate,
  runRulesOnMailbox,
  saveAiSettings,
  saveMcpServer,
  saveProviderProfile,
  saveSmartMailbox,
  type ProfileList,
  setAutostart,
  syncCaldavSource,
  syncCarddavSource,
  deleteDavSource,
  changeLocalVaultPassphrase,
  compactStorageDb,
  getLocalVaultStatus,
  getOAuthProviderConfig,
  getStorageBreakdown,
  lockLocalVault,
  sweepOrphanBlobs,
  unlockLocalVault,
  type StorageBreakdownDto,
  type VaultStatusDto,
  listDavSources,
  loadCryptoStatus,
  saveDavSource,
  saveOAuthProviderConfig,
  discoverDavCollections,
  syncDavSourceNow,
  type DavDiscoveredCollectionDto,
  type CryptoStatusDto,
  type DavSourceDto,
  type AiSettingsDraft,
  type OAuthProviderConfigDto,
  listRemoteAllowlist,
  revokeRemoteAllowlist,
  clearRemoteAllowlist,
  type RemoteAllowEntryDto,
} from "../lib/store";
import type { DesktopIntegrationStatusDto } from "../ipc/DesktopIntegrationStatusDto";
import type { UpdateCheckResultDto } from "../ipc/UpdateCheckResultDto";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { McpServerDto } from "../ipc/McpServerDto";
import type { PreviousRecipient } from "../ipc/PreviousRecipient";
import type { ProviderProfileDto } from "../ipc/ProviderProfileDto";
import type { Rule } from "../ipc/Rule";
import type { UsageSummary } from "../ipc/UsageSummary";
import { Accounts } from "./Accounts";
import { AmalgativeSettingsTab } from "./AmalgativeSettingsTab";
import { AutoRepliesTab } from "./AutoRepliesTab";
import { Icon, type IconName } from "./Icon";

interface Props {
  readonly state: MenuState;
  readonly onClose: () => void;
  readonly setMenubar: (on: boolean) => void;
  readonly setAddresses: (on: boolean) => void;
  readonly setHeaderAddressMode: (m: HeaderAddressMode) => void;
  readonly setCompactMsgButtons: (on: boolean) => void;
  readonly setTheme: (t: Theme) => void;
  readonly setDarkMessages: (on: boolean) => void;
  readonly setModifier: (m: "ctrl" | "super") => void;
  /** Every account, enabled or not — see [`Accounts`]. */
  readonly accounts: readonly AccountStatus[] | undefined;
  /** Re-read the store after the Accounts pane changes anything. */
  readonly onAccountsChanged: () => void;
  /** 10 §2.3's re-consent, owned by the shell because it opens a browser. */
  readonly onReconsent: (a: AccountStatus) => void;
  readonly initialTab?: SettingsTab;
  readonly autoCheckUpdatesTick?: number;
  readonly ruleSeed?: { readonly name: string; readonly field: "from" | "subject"; readonly value: string } | null;
  readonly onConsumedRuleSeed?: () => void;
  readonly aiEnabled: boolean;
  readonly onSetAiEnabled: (on: boolean) => void;
  readonly onSettingsRestored?: () => void;
  readonly onShowAvatarsChange?: (on: boolean) => void;
  readonly onDateGroupsChange?: (on: boolean) => void;
  readonly onQuietHoursChange?: (pref: QuietHoursPref) => void;
  readonly onAmalgativeConnectionChanged?: (connected: boolean) => void;
  readonly appStoreBuild?: boolean;
}

export type SettingsTab =
  | "general"
  | "composing"
  | "signatures"
  | "accounts"
  | "oauth"
  | "autoreplies"
  | "dav"
  | "rules"
  | "security"
  | "ai"
  | "amalgative"
  | "data"
  | "updates";

interface NavItem {
  readonly id: SettingsTab;
  readonly label: string;
  readonly icon: IconName;
  readonly keywords: string;
}

const NAV_GROUPS: readonly { readonly title: string; readonly items: readonly NavItem[] }[] = [
  {
    title: "Mail",
    items: [
      { id: "general", label: "General", icon: "gear", keywords: "theme dark messages tint accent density language notifications quiet hours avatars shortcuts surfaces workspace tabs mail calendar contacts tasks calls chat" },
      { id: "composing", label: "Composing", icon: "compose", keywords: "font size cc bcc undo send recall delay" },
      { id: "signatures", label: "Signatures & Templates", icon: "drafts", keywords: "signature template reply previous recipients autocomplete" },
    ],
  },
  {
    title: "Accounts & Sync",
    items: [
      { id: "accounts", label: "Accounts", icon: "contacts", keywords: "imap smtp gmail icloud apple add account password" },
      { id: "oauth", label: "OAuth & Exchange", icon: "key", keywords: "google client secret entra microsoft graph office" },
      { id: "autoreplies", label: "Auto-Replies", icon: "reply", keywords: "out of office vacation auto reply exchange gmail jmap fastmail sieve icloud dreamhost amalgative server" },
      { id: "dav", label: "Calendar & Contacts", icon: "calendar", keywords: "caldav carddav ics sync icloud fastmail nextcloud" },
    ],
  },
  {
    title: "Automation & Security",
    items: [
      { id: "rules", label: "Rules", icon: "flag", keywords: "filter rule automation blocked senders junk spam" },
      { id: "security", label: "Security & Encryption", icon: "shield", keywords: "pgp gpg smime signing key vault encryption passphrase" },
      { id: "ai", label: "AI & MCP", icon: "sparkles", keywords: "assistant llm model provider mcp server egress cap budget" },
    ],
  },
  {
    title: "System",
    items: [
      { id: "amalgative", label: "Amalgative", icon: "link", keywords: "server cloud sync workspace redline draft sequence" },
      { id: "data", label: "Storage & Import", icon: "archive", keywords: "disk vacuum blob mbox thunderbird vcard backup restore export json" },
      { id: "updates", label: "Updates", icon: "download", keywords: "version check download appimage launcher desktop" },
    ],
  },
];

const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/**
 * 03 §11's Settings, styled as a compact classic desktop Preferences window.
 *
 * This exists because of 03 §3.2 rule 1: *Settings is never only in the menu
 * bar*. `View ▸ Show Menu Bar` can hide the surface it lives on, so a build
 * where Settings is reachable only from the menus has a preference that can
 * hide its own undo. The toolbar gear and the shortcut both open this, which
 * is what makes hiding the bar recoverable.
 *
 * Focus is moved into the sheet on open and returned on close. Escape closes.
 * A modal that keeps focus behind it is a keyboard trap in the other
 * direction — the user tabs into a dialog they cannot see.
 */
export function Settings({
  state,
  onClose,
  setMenubar,
  setAddresses,
  setHeaderAddressMode,
  setCompactMsgButtons,
  setTheme,
  setDarkMessages,
  setModifier,
  accounts,
  onAccountsChanged,
  onReconsent,
  initialTab = "general",
  autoCheckUpdatesTick = 0,
  ruleSeed = null,
  onConsumedRuleSeed,
  aiEnabled,
  onSetAiEnabled,
  onSettingsRestored,
  onShowAvatarsChange,
  onDateGroupsChange,
  onQuietHoursChange,
  onAmalgativeConnectionChanged,
  appStoreBuild = false,
}: Props) {
  const [oauthCfg, setOauthCfg] = useState<OAuthProviderConfigDto | null>(null);
  const [oauthGId, setOauthGId] = useState("");
  const [oauthGSecret, setOauthGSecret] = useState("");
  const [oauthMId, setOauthMId] = useState("");
  const [oauthMTenant, setOauthMTenant] = useState("common");
  const [oauthMGraph, setOauthMGraph] = useState(false);
  const [oauthStatus, setOauthStatus] = useState("");
  const [itConsentCopied, setItConsentCopied] = useState(false);
  const [googleItCopied, setGoogleItCopied] = useState(false);
  const [videoProvider, setVideoProvider] = useState<VideoCallProvider>(() => getVideoProviderPref());
  const [videoCustomBase, setVideoCustomBase] = useState<string>(() => getVideoCustomBasePref());
  const [vaultStatus, setVaultStatus] = useState<VaultStatusDto | null>(null);
  const [vaultPass, setVaultPass] = useState("");
  const [vaultRekeyOpen, setVaultRekeyOpen] = useState(false);
  const [vaultOldPass, setVaultOldPass] = useState("");
  const [vaultNewPass, setVaultNewPass] = useState("");
  const [vaultMsg, setVaultMsg] = useState("");
  const [vaultErr, setVaultErr] = useState("");
  const [remoteAllow, setRemoteAllow] = useState<RemoteAllowEntryDto[]>([]);
  const [remoteAllowQuery, setRemoteAllowQuery] = useState("");
  const [remoteAllowMsg, setRemoteAllowMsg] = useState("");

  useEffect(() => {
    let live = true;
    void getLocalVaultStatus().then((st) => {
      if (live && st) setVaultStatus(st);
    });
    void getOAuthProviderConfig().then((cfg) => {
      if (!live || !cfg) return;
      setOauthCfg(cfg);
      setOauthGId(cfg.googleConfiguredVia === "saved" ? cfg.googleClientId : "");
      setOauthMId(cfg.microsoftConfiguredVia === "saved" ? cfg.microsoftClientId : "");
      setOauthMTenant(cfg.microsoftTenantId || "common");
      setOauthMGraph(cfg.microsoftGraphEnabled);
    });
    return () => {
      live = false;
    };
  }, []);
  const sheet = useRef<HTMLDivElement | null>(null);
  const returnTo = useRef<Element | null>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [acctColours, setAcctColours] = useState<Record<string, string>>(() => getAccountColoursMap());
  useEffect(() => {
    const sync = () => setAcctColours(getAccountColoursMap());
    window.addEventListener("lm-account-colours-changed", sync);
    return () => window.removeEventListener("lm-account-colours-changed", sync);
  }, []);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  useEffect(() => {
    if (tab !== "security") return;
    let live = true;
    void listRemoteAllowlist()
      .then((rows) => {
        if (live) setRemoteAllow(rows);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [tab]);
  const lastAutoCheckTickRef = useRef(0);
  useEffect(() => {
    if (!autoCheckUpdatesTick || autoCheckUpdatesTick === lastAutoCheckTickRef.current) return;
    lastAutoCheckTickRef.current = autoCheckUpdatesTick;
    setTab("updates");
    setUpdateErr("");
    setUpdateChecking(true);
    void checkForUpdates()
      .then((r) => setUpdateResult(r))
      .catch((e) => setUpdateErr(String(e)))
      .finally(() => setUpdateChecking(false));
  }, [autoCheckUpdatesTick]);
  const [settingsSearch, setSettingsSearch] = useState("");
  const [settingsSize, setSettingsSize] = useState<{ width: number; height: number } | null>(() =>
    getSettingsSizePref(),
  );
  const [shortcutPrefs, setShortcutPrefsState] = useState(() => getShortcutPrefs());
  const [flagLabels, setFlagLabelsState] = useState<Record<number, string>>(() => getFlagLabelsPref());
  const [quickChipsText, setQuickChipsText] = useState<string>(() => getQuickReplyChipsPref().join("\n"));
  const [snoozePref, setSnoozePrefState] = useState<SnoozePresetsPref>(() => getSnoozePresetsPref());
  const [workHours, setWorkHoursState] = useState<WorkingHoursPref>(() => getWorkingHoursPref());
  const [weekStartDay, setWeekStartDayState] = useState<WeekStartDay>(() => getWeekStartDayPref());
  const rulesImportRef = useRef<HTMLInputElement | null>(null);
  const startResize = (edge: "e" | "s" | "se", e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = sheet.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = rect.width;
    const startH = rect.height;
    let latest: { width: number; height: number } = { width: startW, height: startH };
    const onMove = (ev: PointerEvent) => {
      const maxW = Math.round(window.innerWidth * 0.96);
      const maxH = Math.round(window.innerHeight * 0.92);
      const minW = Math.min(580, Math.round(window.innerWidth * 0.92));
      const minH = Math.min(440, Math.round(window.innerHeight * 0.86));
      const width =
        edge === "s" ? startW : Math.max(minW, Math.min(maxW, startW + (ev.clientX - startX)));
      const height =
        edge === "e" ? startH : Math.max(minH, Math.min(maxH, startH + (ev.clientY - startY)));
      latest = { width: Math.round(width), height: Math.round(height) };
      setSettingsSize(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setSettingsSizePref(latest);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const [undoSecs, setUndoSecs] = useState<number>(() => getUndoHoldSecs());
  const [recallUnit, setRecallUnit] = useState<"sec" | "min">(() => {
    const initial = getUndoHoldSecs();
    return initial >= 60 && initial % 60 === 0 ? "min" : "sec";
  });
  const [sigAccountId, setSigAccountId] = useState<string>("");
  const [sigList, setSigList] = useState<readonly NamedSignature[]>([]);
  const [selectedSigId, setSelectedSigId] = useState<string>("");
  const [sigName, setSigName] = useState<string>("Default");
  const [sigText, setSigText] = useState<string>("");
  const [sigStatus, setSigStatus] = useState<string>("");
  const [rules, setRules] = useState<readonly Rule[]>([]);
  const [ruleName, setRuleName] = useState("");
  const [ruleField, setRuleField] = useState<"from" | "subject">("from");
  const [ruleMatch, setRuleMatch] = useState("");
  const [ruleAction, setRuleAction] = useState<"delete" | "markRead" | "flag" | "markJunk">("markRead");
  const [ruleStatus, setRuleStatus] = useState("");
  const [rulePreview, setRulePreview] = useState<{
    name: string;
    scanned: number;
    matched: number;
    sampleSubjects: readonly string[];
  } | null>(null);
  const [prevRecipients, setPrevRecipients] = useState<readonly PreviousRecipient[]>([]);
  const [aiSettings, setAiSettings] = useState<AiSettingsDraft>({
    enabled: false,
    egressMode: "configured",
    monthlyCapMicros: null,
    features: {
      summarise: false,
      draftReply: false,
      extract: false,
      semanticFind: false,
      nlFallback: false,
      triage: false,
      schedule: false,
    },
  });
  const [aiCapUsd, setAiCapUsd] = useState("");
  const [aiStatus, setAiStatus] = useState("");
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [profiles, setProfiles] = useState<readonly ProviderProfileDto[]>([]);
  const [profName, setProfName] = useState("");
  const [profKind, setProfKind] = useState<"local" | "anthropic" | "openai-compatible">("local");
  const [profModel, setProfModel] = useState("qwen3-8b-instruct");
  const [profUrl, setProfUrl] = useState("");
  const [mcpServers, setMcpServers] = useState<readonly McpServerDto[]>([]);
  const [mcpName, setMcpName] = useState("");
  const [mcpCmd, setMcpCmd] = useState("");
  const [mcpStatus, setMcpStatus] = useState("");
  const [locale, setLocale] = useState<AppLocale>(() => getLocalePref());
  const [accent, setAccent] = useState<string>(() => getAccentPref());
  const [backdrop, setBackdrop] = useState<BackdropTint>(() => getBackdropPref());
  const [density, setDensity] = useState<ListDensity>(() => getDensityPref());
  const [desktopNotifs, setDesktopNotifs] = useState<boolean>(() => getNotificationsPref());
  const [notifStatus, setNotifStatus] = useState("");
  const [markReadDelay, setMarkReadDelay] = useState<number>(() => getMarkReadDelayMs());
  const [minimizeOnClose, setMinimizeOnClose] = useState<boolean>(() => getMinimizeOnClosePref());
  const [autostartOn, setAutostartOn] = useState<boolean>(false);
  const [mboxInput, setMboxInput] = useState("");
  const [tbInput, setTbInput] = useState("");
  const [exportMbList, setExportMbList] = useState<readonly { id: number; name: string }[]>([]);
  const [exportMbId, setExportMbId] = useState<string>("");
  const [backupStatus, setBackupStatus] = useState("");
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const [vcardInput, setVcardInput] = useState("");
  const [importStatus, setImportStatus] = useState("");
  const [davUrl, setDavUrl] = useState("");
  const [davUser, setDavUser] = useState("");
  const [davPass, setDavPass] = useState("");
  const [davStatus, setDavStatus] = useState("");
  const [davBusy, setDavBusy] = useState(false);
  const [davDiscovered, setDavDiscovered] = useState<readonly DavDiscoveredCollectionDto[]>([]);
  const [updateApplyStatus, setUpdateApplyStatus] = useState("");
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(() => getAutoCheckUpdatesPref());
  const [autoDownloadUpdates, setAutoDownloadUpdates] = useState<boolean>(() =>
    getAutoDownloadUpdatesPref(),
  );
  const [skippedVersion, setSkippedVersion] = useState<string>(() => getSkippedUpdateVersionPref());
  const [showAvatars, setShowAvatars] = useState<boolean>(() => getShowAvatarsPref());
  const [confirmResetApp, setConfirmResetApp] = useState(false);
  const [openAppSec, setOpenAppSec] = useState<{
    surfaces: boolean;
    theme: boolean;
    layout: boolean;
    behavior: boolean;
  }>({ surfaces: true, theme: true, layout: false, behavior: false });
  const toggleAppSec = (k: "surfaces" | "theme" | "layout" | "behavior") =>
    setOpenAppSec((prev) => ({ ...prev, [k]: !prev[k] }));
  const [enabledSurfaces, setEnabledSurfaces] = useState<EnabledSurfacesPref>(() =>
    getEnabledSurfacesPref(),
  );
  useEffect(() => {
    const sync = () => setEnabledSurfaces(getEnabledSurfacesPref());
    window.addEventListener("lm-surfaces-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("lm-surfaces-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const [showDateGroups, setShowDateGroups] = useState<boolean>(() => getDateGroupsPref());
  const [quietHours, setQuietHours] = useState<QuietHoursPref>(() => getQuietHoursPref());
  const [storageInfo, setStorageInfo] = useState<StorageBreakdownDto | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageNote, setStorageNote] = useState("");
  const [composeDef, setComposeDef] = useState(() => getComposeDefaultsPref());
  const [blockInput, setBlockInput] = useState("");
  const [templates, setTemplates] = useState<readonly EmailTemplate[]>(() =>
    getEmailTemplatesPref(),
  );
  const [tplName, setTplName] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplCategory, setTplCategory] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [tplSearch, setTplSearch] = useState("");
  const [tplStatus, setTplStatus] = useState("");
  const [editingTplId, setEditingTplId] = useState<string | null>(null);
  const [blockedFilter, setBlockedFilter] = useState("");
  const [blockedMsg, setBlockedMsg] = useState("");
  const [ruleSearch, setRuleSearch] = useState("");
  const [ruleStatusFilter, setRuleStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [davSources, setDavSources] = useState<readonly DavSourceDto[]>([]);
  const [davKind, setDavKind] = useState<"caldav" | "carddav">("caldav");
  const [davName, setDavName] = useState("");
  const [davInterval, setDavInterval] = useState(900);
  const [davEnabled, setDavEnabled] = useState(true);
  const [cryptoStatusInfo, setCryptoStatusInfo] = useState<CryptoStatusDto | null>(null);
  const [cryptoPrefsState, setCryptoPrefsState] = useState<CryptoPrefs>(() => getCryptoPrefs());
  const [inboxCatsOn, setInboxCatsOn] = useState<boolean>(() => getInboxCategoriesPref());
  const [profileList, setProfileList] = useState<ProfileList | null>(null);
  const [newProfileName, setNewProfileName] = useState("");
  const [profileNote, setProfileNote] = useState("");

  useEffect(() => {
    void listDavSources().then(setDavSources);
    void loadCryptoStatus().then(setCryptoStatusInfo);
    void listProfiles().then(setProfileList);
  }, []);

  useEffect(() => {
    if (!ruleSeed) return;
    setTab("rules");
    setRuleName(ruleSeed.name);
    setRuleField(ruleSeed.field);
    setRuleMatch(ruleSeed.value);
    onConsumedRuleSeed?.();
  }, [ruleSeed, onConsumedRuleSeed]);
  const [desktopStatus, setDesktopStatus] = useState<DesktopIntegrationStatusDto | null>(null);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResultDto | null>(null);
  const [updateErr, setUpdateErr] = useState("");

  useEffect(() => {
    if (tab !== "data") return;
    let alive = true;
    void getStorageBreakdown()
      .then((info) => {
        if (alive) setStorageInfo(info);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [tab]);

  useEffect(() => {
    const first = accounts?.[0];
    if (first && !sigAccountId) {
      setSigAccountId(String(first.id));
    }
  }, [accounts, sigAccountId]);

  useEffect(() => {
    if (!sigAccountId) return;
    let active = true;
    const saved = getNamedSignatures(sigAccountId);
    if (saved.length > 0) {
      setSigList(saved);
      const def = saved.find((x) => x.isDefault) ?? saved[0]!;
      setSelectedSigId(def.id);
      setSigName(def.name);
      setSigText(def.text);
      return;
    }
    void callHost<string | null>("get_signature", {
      accountId: Number(sigAccountId),
    }).then((s) => {
      if (!active) return;
      const seed: NamedSignature = {
        id: `sig-${sigAccountId}-default`,
        name: "Default",
        text: s ?? "",
        isDefault: true,
      };
      setSigList([seed]);
      setSelectedSigId(seed.id);
      setSigName(seed.name);
      setSigText(seed.text);
    });
    return () => {
      active = false;
    };
  }, [sigAccountId]);

  useEffect(() => {
    let active = true;
    void callHost<Rule[]>("list_rules").then((r) => {
      if (active && r) setRules(r);
    });
    void loadPreviousRecipients().then((p) => {
      if (active) setPrevRecipients(p);
    });
    void loadAiSettings().then((s) => {
      if (!active || !s) return;
      const cap = s.monthlyCapMicros === null ? null : Number(s.monthlyCapMicros);
      setAiSettings({
        enabled: s.enabled,
        egressMode: s.egressMode,
        monthlyCapMicros: cap,
        features: s.features,
      });
      setAiCapUsd(cap !== null ? String((cap / 1_000_000).toFixed(2)) : "");
    });
    void loadAiUsage().then((u) => {
      if (active) setUsage(u);
    });
    void loadProviderProfiles().then((ps) => {
      if (active) setProfiles(ps);
    });
    void loadMcpServers().then((ms) => {
      if (active) setMcpServers(ms);
    });
    void loadDesktopIntegrationStatus().then((ds) => {
      if (active) setDesktopStatus(ds);
    });
    void getAutostart().then((on) => {
      if (active) setAutostartOn(on);
    });
    return () => {
      active = false;
    };
  }, []);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    returnTo.current = document.activeElement;
    (
      sheet.current?.querySelector<HTMLElement>(".settings-nav-item.active") ??
      sheet.current?.querySelector<HTMLElement>("button, input, select")
    )?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      (returnTo.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  const activeNav = NAV_ITEMS.find((item) => item.id === tab) ?? NAV_ITEMS[0]!;

  useEffect(() => {
    if (tab !== "data" && tab !== "rules") return;
    void loadMailboxes().then((list) => {
      if (!list) return;
      const mapped = list.map((m) => ({ id: Number(m.id), name: m.name }));
      setExportMbList(mapped);
      setExportMbId((prev) => prev || (mapped[0] ? String(mapped[0].id) : ""));
    });
  }, [tab]);

  const handleExportSettingsJson = async () => {
    try {
      const [allRules, allSmart] = await Promise.all([
        callHost<Rule[]>("list_rules").catch(() => [] as Rule[]),
        loadSmartMailboxes().catch(() => []),
      ]);
      const payload = {
        schemaVersion: 1,
        appVersion: __APP_VERSION__,
        exportedAt: new Date().toISOString(),
        prefs: exportAppPrefsSnapshot(),
        rules: allRules ?? [],
        smartMailboxes: allSmart ?? [],
      };
      const jsonText = JSON.stringify(
        payload,
        (_k, v: unknown) => (typeof v === "bigint" ? Number(v) : v),
        2,
      );
      const blob = new Blob([jsonText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "amalgative-mail-settings.json";
      a.click();
      URL.revokeObjectURL(url);
      setBackupStatus(
        `Exported settings, ${String((allRules ?? []).length)} rule(s), and ${String((allSmart ?? []).length)} smart mailbox(es).`,
      );
    } catch (e) {
      setBackupStatus(String(e));
    }
  };

  const handleImportSettingsFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        prefs?: Partial<AppPrefsSnapshot>;
        rules?: Rule[];
        smartMailboxes?: { name?: string; predicate?: string }[];
      };
      if (parsed.prefs && typeof parsed.prefs === "object") {
        importAppPrefsSnapshot(parsed.prefs);
      }
      let addedRules = 0;
      if (Array.isArray(parsed.rules) && parsed.rules.length > 0) {
        const existing = (await callHost<Rule[]>("list_rules").catch(() => [] as Rule[])) ?? [];
        const existingNames = new Set(existing.map((r) => r.name.trim().toLowerCase()));
        for (const r of parsed.rules) {
          if (!r || typeof r.name !== "string" || existingNames.has(r.name.trim().toLowerCase())) {
            continue;
          }
          await callHost<number>("save_rule", {
            rule: {
              id: null,
              name: r.name,
              enabled: Boolean(r.enabled),
              sortOrder: typeof r.sortOrder === "number" ? r.sortOrder : 0,
              matchMode: r.matchMode || "all",
              conditions: r.conditions ?? [],
              actions: r.actions ?? [],
            },
          }).catch(() => 0);
          addedRules += 1;
        }
      }
      let addedSmart = 0;
      if (Array.isArray(parsed.smartMailboxes) && parsed.smartMailboxes.length > 0) {
        const existing = (await loadSmartMailboxes().catch(() => [])) ?? [];
        const existingNames = new Set(existing.map((s) => s.name.trim().toLowerCase()));
        for (const sm of parsed.smartMailboxes) {
          if (!sm || typeof sm.name !== "string" || typeof sm.predicate !== "string") continue;
          if (existingNames.has(sm.name.trim().toLowerCase())) continue;
          await saveSmartMailbox(sm.name, sm.predicate).catch(() => null);
          addedSmart += 1;
        }
      }
      setAccent(getAccentPref());
      setBackdrop(getBackdropPref());
      setDensity(getDensityPref());
      setLocale(getLocalePref());
      setUndoSecs(getUndoHoldSecs());
      setDesktopNotifs(getNotificationsPref());
      setMarkReadDelay(getMarkReadDelayMs());
      setMinimizeOnClose(getMinimizeOnClosePref());
      onSettingsRestored?.();
      const restoredGroups = parsed.prefs ? Object.keys(parsed.prefs).length : 0;
      const details: string[] = [];
      if (Array.isArray(parsed.prefs?.templates) && parsed.prefs.templates.length > 0) {
        details.push(`${parsed.prefs.templates.length} template(s)`);
      }
      if (Array.isArray(parsed.prefs?.tags) && parsed.prefs.tags.length > 0) {
        details.push(`${parsed.prefs.tags.length} tag(s)`);
      }
      if (Array.isArray(parsed.prefs?.savedSearches) && parsed.prefs.savedSearches.length > 0) {
        details.push(`${parsed.prefs.savedSearches.length} saved search(es)`);
      }
      if (Array.isArray(parsed.prefs?.pinnedMessages) && parsed.prefs.pinnedMessages.length > 0) {
        details.push(`${parsed.prefs.pinnedMessages.length} pinned msg(s)`);
      }
      const detailStr = details.length > 0 ? ` (${details.join(", ")})` : "";
      setBackupStatus(
        `Restored ${String(restoredGroups)} preference group(s)${detailStr}, ${String(addedRules)} new rule(s), and ${String(addedSmart)} new smart mailbox(es).`,
      );
    } catch (e) {
      setBackupStatus(`Failed to import settings: ${String(e)}`);
    }
  };

  const searchNeedle = settingsSearch.trim().toLowerCase();
  const filteredGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: searchNeedle
      ? g.items.filter(
          (item) =>
            item.label.toLowerCase().includes(searchNeedle) ||
            item.keywords.includes(searchNeedle) ||
            g.title.toLowerCase().includes(searchNeedle),
        )
      : g.items,
  })).filter((g) => g.items.length > 0);

  return (
    <div className="sheet-scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="sheet settings-dialog"
        id="settings"
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        style={
          settingsSize
            ? { width: `${settingsSize.width}px`, height: `${settingsSize.height}px` }
            : undefined
        }
      >
        <div className="settings-body">
          <aside className="settings-sidebar" aria-label="Settings categories">
            <div className="settings-search-wrap">
              <span className="settings-search-icon" aria-hidden="true">
                <Icon name="search" size={12} />
              </span>
              <input
                type="search"
                className="settings-search"
                aria-label="Search settings"
                placeholder="Search settings…"
                value={settingsSearch}
                onChange={(e) => setSettingsSearch(e.target.value)}
              />
            </div>
            <div className="settings-nav-list" role="tablist" aria-label="Settings sections">
              {filteredGroups.map((group) => (
                <div key={group.title} className="settings-nav-group">
                  <div className="settings-nav-group-hdr">{group.title}</div>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === item.id}
                      className={`settings-nav-item${tab === item.id ? " active" : ""}`}
                      onClick={() => setTab(item.id)}
                    >
                      <Icon name={item.icon} size={15} />
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              ))}
              {filteredGroups.length === 0 && (
                <p className="prefs-note" style={{ padding: "8px" }}>
                  No matching categories.
                </p>
              )}
            </div>
          </aside>

          <div className="settings-main">
            <header className="settings-header">
              <h2 className="settings-heading">{activeNav.label}</h2>
              <button
                type="button"
                className="settings-close"
                aria-label="Close Settings"
                title="Close Settings (Esc)"
                onClick={onClose}
              >
                <Icon name="close" size={12} />
              </button>
            </header>

            <div className="settings-scroll" role="tabpanel" aria-label={activeNav.label}>
          {tab === "general" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <div className="ar-header-row" style={{ marginBottom: 10 }}>
                  <h3 className="prefs-card-title" style={{ margin: 0 }}>Appearance</h3>
                  {confirmResetApp ? (
                    <div style={{ display: "inline-flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() => {
                          resetAppearancePrefs();
                          setAccent("#28CD41");
                          setBackdrop("neutral");
                          setDensity("comfortable");
                          setShowDateGroups(true);
                          setShowAvatars(true);
                          setConfirmResetApp(false);
                        }}
                      >
                        Confirm Reset
                      </button>
                      <button type="button" className="btn" onClick={() => setConfirmResetApp(false)}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setConfirmResetApp(true)}
                    >
                      Reset Appearance
                    </button>
                  )}
                </div>
                <div className="settings-appearance-preview" aria-label="Live appearance preview">
                  <div className={`sap-row${density === "compact" ? " is-compact" : ""}`}>
                    <span className="sap-dot" style={{ background: accent }} aria-hidden="true" />
                    {showAvatars && (
                      <span className="sap-av" style={{ background: accent }} aria-hidden="true">
                        AL
                      </span>
                    )}
                    <div className="sap-body">
                      <div className="sap-top">
                        <strong>Alex Rivera</strong>
                        <span className="sap-time">10:42 AM</span>
                      </div>
                      <div className="sap-subj">Live Appearance Preview</div>
                      {density !== "compact" && (
                        <div className="sap-prev">
                          Accent, theme, density, and avatar choices update right here instantly.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <div className="prefs-accordions">
                  <div className="prefs-accordion">
                    <button
                      type="button"
                      className="prefs-acc-hdr"
                      aria-expanded={openAppSec.surfaces}
                      onClick={() => toggleAppSec("surfaces")}
                    >
                      <span className="prefs-acc-title">Workspace Surfaces</span>
                      <span className="prefs-acc-summary">
                        {countEnabledSurfaces(enabledSurfaces)} of 5 enabled
                      </span>
                      <span className="prefs-acc-chev" aria-hidden="true">
                        {openAppSec.surfaces ? "▾" : "▸"}
                      </span>
                    </button>
                    {openAppSec.surfaces && (
                      <div className="prefs-acc-body">
                        <div className="prefs-form">
                          <span className="prefs-label top">Active surfaces:</span>
                          <div className="prefs-control">
                            {(
                              [
                                {
                                  key: "mail",
                                  label: "Mail",
                                  shortcut: "Mod+1",
                                  desc: "Inbox, folders, compose, and reading pane",
                                },
                                {
                                  key: "calendar",
                                  label: "Calendar",
                                  shortcut: "Mod+2",
                                  desc: "Events, schedules, and invitations",
                                },
                                {
                                  key: "contacts",
                                  label: "Contacts",
                                  shortcut: "Mod+3",
                                  desc: "Address book and contact groups",
                                },
                                {
                                  key: "tasks",
                                  label: "Tasks",
                                  shortcut: "Mod+4",
                                  desc: "Tasks, reminders, and Mail tasks drawer",
                                },
                                {
                                  key: "calls",
                                  label: "Calls & Chat",
                                  shortcut: "Mod+5",
                                  desc: "Video calls, pass-through chat, and Share to Chat",
                                },
                              ] as const satisfies readonly {
                                key: SurfaceKey;
                                label: string;
                                shortcut: string;
                                desc: string;
                              }[]
                            ).map((item) => {
                              const isLastEnabled =
                                enabledSurfaces[item.key] &&
                                countEnabledSurfaces(enabledSurfaces) <= 1;
                              return (
                                <label
                                  key={item.key}
                                  className="prefs-check"
                                  title={
                                    isLastEnabled
                                      ? "At least one workspace surface must remain enabled."
                                      : undefined
                                  }
                                >
                                  <input
                                    type="checkbox"
                                    checked={enabledSurfaces[item.key]}
                                    disabled={isLastEnabled}
                                    onChange={(e) => {
                                      const next = setEnabledSurfacesPref({
                                        [item.key]: e.target.checked,
                                      });
                                      setEnabledSurfaces(next);
                                    }}
                                  />
                                  <span>
                                    <strong>{item.label}</strong>{" "}
                                    <span style={{ opacity: 0.65 }}>
                                      ({fmtKeyCombo(item.shortcut, state.modifier)})
                                    </span>{" "}
                                    — {item.desc}
                                  </span>
                                </label>
                              );
                            })}
                            <p className="prefs-note">
                              Turn off any surface you don&apos;t use to hide its tab, menus,
                              shortcuts, and quick drawers. At least one surface must stay enabled.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="prefs-accordion">
                    <button
                      type="button"
                      className="prefs-acc-hdr"
                      aria-expanded={openAppSec.theme}
                      onClick={() => toggleAppSec("theme")}
                    >
                      <span className="prefs-acc-title">Theme &amp; Colors</span>
                      <span className="prefs-acc-summary">
                        {state.theme} · {backdrop} ·{" "}
                        {ACCENT_SWATCHES.find((s) => s.value === accent)?.name ?? "Custom"} ·{" "}
                        {locale.toUpperCase()}
                      </span>
                      <span className="prefs-acc-chev" aria-hidden="true">
                        {openAppSec.theme ? "▾" : "▸"}
                      </span>
                    </button>
                    {openAppSec.theme && (
                      <div className="prefs-acc-body">
                        <div className="prefs-form">
                          <label className="prefs-label" htmlFor="pref-theme">
                            Theme:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-theme"
                              value={state.theme}
                              onChange={(e) => setTheme(e.target.value as Theme)}
                            >
                              <option value="light">Light</option>
                              <option value="dark">Dark</option>
                              <option value="oled">OLED</option>
                            </select>
                          </div>

                          <label className="prefs-label" htmlFor="pref-backdrop">
                            Window tint:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-backdrop"
                              value={backdrop}
                              onChange={(e) => {
                                const v = e.target.value as BackdropTint;
                                setBackdrop(v);
                                setBackdropPref(v);
                              }}
                            >
                              {BACKDROP_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <span className="prefs-label">{t("settings-accent")}:</span>
                          <div className="prefs-control">
                            <div className="ob-swatches" role="radiogroup" aria-label={t("settings-accent")}>
                              {ACCENT_SWATCHES.map((sw) => (
                                <button
                                  key={sw.value}
                                  type="button"
                                  className={`ob-swatch${accent === sw.value ? " active" : ""}`}
                                  style={{ background: sw.value }}
                                  aria-label={sw.name}
                                  aria-pressed={accent === sw.value}
                                  onClick={() => {
                                    setAccent(sw.value);
                                    setAccentPref(sw.value);
                                  }}
                                />
                              ))}
                            </div>
                          </div>

                          <label className="prefs-label" htmlFor="pref-lang">
                            {t("settings-language")}:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-lang"
                              value={locale}
                              onChange={(e) => {
                                const v = e.target.value as AppLocale;
                                setLocale(v);
                                setLocalePref(v);
                              }}
                            >
                              {LOCALE_OPTIONS.map((opt) => (
                                <option key={opt.code} value={opt.code}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <span className="prefs-label">Email content:</span>
                          <div className="prefs-control">
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={state.darkMessages}
                                onChange={(e) => setDarkMessages(e.target.checked)}
                              />
                              <span>Dark mode for email content (independent of app theme)</span>
                            </label>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="prefs-accordion">
                    <button
                      type="button"
                      className="prefs-acc-hdr"
                      aria-expanded={openAppSec.layout}
                      onClick={() => toggleAppSec("layout")}
                    >
                      <span className="prefs-acc-title">List &amp; Reading Layout</span>
                      <span className="prefs-acc-summary">
                        {density} · Avatars {showAvatars ? "on" : "off"} · Date groups{" "}
                        {showDateGroups ? "on" : "off"}
                      </span>
                      <span className="prefs-acc-chev" aria-hidden="true">
                        {openAppSec.layout ? "▾" : "▸"}
                      </span>
                    </button>
                    {openAppSec.layout && (
                      <div className="prefs-acc-body">
                        <div className="prefs-form">
                          <label className="prefs-label" htmlFor="pref-density">
                            {t("settings-density")}:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-density"
                              value={density}
                              onChange={(e) => {
                                const v = e.target.value as ListDensity;
                                setDensity(v);
                                setDensityPref(v);
                              }}
                            >
                              <option value="comfortable">{t("settings-density-comfortable")}</option>
                              <option value="compact">{t("settings-density-compact")}</option>
                            </select>
                          </div>

                          <label className="prefs-label" htmlFor="pref-addr-mode">
                            Header addresses:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-addr-mode"
                              value={state.headerAddressMode}
                              onChange={(e) => setHeaderAddressMode(e.target.value as HeaderAddressMode)}
                            >
                              <option value="both">Name &amp; Email</option>
                              <option value="name">Name only</option>
                              <option value="email">Email only</option>
                            </select>
                          </div>

                          <span className="prefs-label">Messages:</span>
                          <div className="prefs-control">
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={state.compactMsgButtons}
                                onChange={(e) => setCompactMsgButtons(e.target.checked)}
                              />
                              <span>Use icon-only message action buttons (show labels on hover)</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={inboxCatsOn}
                                onChange={(e) => {
                                  const on = e.target.checked;
                                  setInboxCatsOn(on);
                                  setInboxCategoriesPref(on);
                                }}
                              />
                              <span>Group Inbox into categories (Primary, Updates, Promotions, Social)</span>
                            </label>
                          </div>

                          <span className="prefs-label top">Interface:</span>
                          <div className="prefs-control">
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={state.menubar}
                                onChange={(e) => setMenubar(e.target.checked)}
                              />
                              <span>Show menu bar in window</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={state.addresses}
                                onChange={(e) => setAddresses(e.target.checked)}
                              />
                              <span>Show email addresses in the reading pane</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={showAvatars}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setShowAvatars(next);
                                  setShowAvatarsPref(next);
                                  onShowAvatarsChange?.(next);
                                }}
                              />
                              <span>Show sender avatars in message list</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={showDateGroups}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setShowDateGroups(next);
                                  setDateGroupsPref(next);
                                  onDateGroupsChange?.(next);
                                }}
                              />
                              <span>Group message list by date (Today, Yesterday, This Week…)</span>
                            </label>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="prefs-accordion">
                    <button
                      type="button"
                      className="prefs-acc-hdr"
                      aria-expanded={openAppSec.behavior}
                      onClick={() => toggleAppSec("behavior")}
                    >
                      <span className="prefs-acc-title">Notifications &amp; Behavior</span>
                      <span className="prefs-acc-summary">
                        Alerts {desktopNotifs ? "on" : "off"} · Recall{" "}
                        {undoSecs === 0 ? "off" : formatHoldDuration(undoSecs)} ·{" "}
                        {modLabel(state.modifier)}
                      </span>
                      <span className="prefs-acc-chev" aria-hidden="true">
                        {openAppSec.behavior ? "▾" : "▸"}
                      </span>
                    </button>
                    {openAppSec.behavior && (
                      <div className="prefs-acc-body">
                        <div className="prefs-form">
                          <span className="prefs-label top">Behavior:</span>
                          <div className="prefs-control">
                            <div className="prefs-inline-check">
                              <label className="prefs-check">
                                <input
                                  type="checkbox"
                                  checked={desktopNotifs}
                                  onChange={(e) => {
                                    setDesktopNotifs(e.target.checked);
                                    setNotificationsPref(e.target.checked);
                                  }}
                                />
                                <span>Desktop notifications for new mail</span>
                              </label>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => {
                                  setNotifStatus("");
                                  void notifyDesktop("Amalgative Mail", "Desktop notifications are active.")
                                    .then((ok) =>
                                      setNotifStatus(
                                        ok
                                          ? "Sent test notification."
                                          : "No D-Bus notification daemon responded.",
                                      ),
                                    )
                                    .catch((err) => setNotifStatus(String(err)));
                                }}
                              >
                                Test notification
                              </button>
                            </div>
                            {notifStatus && <p className="prefs-note">{notifStatus}</p>}
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={autostartOn}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setAutostartOn(next);
                                  void setAutostart(next).catch(() => setAutostartOn(!next));
                                }}
                              />
                              <span>Start Amalgative Mail automatically on login</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={minimizeOnClose}
                                onChange={(e) => {
                                  setMinimizeOnClose(e.target.checked);
                                  setMinimizeOnClosePref(e.target.checked);
                                }}
                              />
                              <span>Minimize window instead of quitting on close</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                id="pref-ai-toggle"
                                checked={aiEnabled}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  onSetAiEnabled(next);
                                  const updated = { ...aiSettings, enabled: next };
                                  setAiSettings(updated);
                                  void saveAiSettings(updated).catch(() => undefined);
                                }}
                              />
                              <span>Enable AI Assistant</span>
                            </label>
                            <label className="prefs-check">
                              <input
                                type="checkbox"
                                checked={quietHours.enabled}
                                onChange={(e) => {
                                  const next = { ...quietHours, enabled: e.target.checked };
                                  setQuietHours(next);
                                  setQuietHoursPref(next);
                                  onQuietHoursChange?.(next);
                                }}
                              />
                              <span>Enable Quiet Hours (Do Not Disturb)</span>
                            </label>
                            {quietHours.enabled && (
                              <div className="prefs-quiet-row">
                                <label>
                                  From{" "}
                                  <select
                                    value={quietHours.startHour}
                                    onChange={(e) => {
                                      const next = { ...quietHours, startHour: Number(e.target.value) };
                                      setQuietHours(next);
                                      setQuietHoursPref(next);
                                      onQuietHoursChange?.(next);
                                    }}
                                  >
                                    {Array.from({ length: 24 }, (_, h) => (
                                      <option key={h} value={h}>
                                        {String(h).padStart(2, "0")}:00
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label>
                                  to{" "}
                                  <select
                                    value={quietHours.endHour}
                                    onChange={(e) => {
                                      const next = { ...quietHours, endHour: Number(e.target.value) };
                                      setQuietHours(next);
                                      setQuietHoursPref(next);
                                      onQuietHoursChange?.(next);
                                    }}
                                  >
                                    {Array.from({ length: 24 }, (_, h) => (
                                      <option key={h} value={h}>
                                        {String(h).padStart(2, "0")}:00
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="prefs-check">
                                  <input
                                    type="checkbox"
                                    checked={quietHours.allowVip}
                                    onChange={(e) => {
                                      const next = { ...quietHours, allowVip: e.target.checked };
                                      setQuietHours(next);
                                      setQuietHoursPref(next);
                                      onQuietHoursChange?.(next);
                                    }}
                                  />
                                  <span>Allow VIP senders</span>
                                </label>
                              </div>
                            )}
                          </div>

                          <label className="prefs-label" htmlFor="pref-mark-read">
                            Mark read:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-mark-read"
                              value={String(markReadDelay)}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                setMarkReadDelay(v);
                                setMarkReadDelayMs(v);
                              }}
                            >
                              {MARK_READ_DELAY_OPTIONS.map((opt) => (
                                <option key={opt.ms} value={String(opt.ms)}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <label className="prefs-label top" htmlFor="pref-mod">
                            Shortcut key:
                          </label>
                          <div className="prefs-control">
                            <select
                              id="pref-mod"
                              value={state.modifier}
                              onChange={(e) => setModifier(e.target.value as "ctrl" | "super")}
                            >
                              <option value="ctrl">Ctrl</option>
                              <option value="super">Super</option>
                            </select>
                            {/* Not decoration. On a default Plasma session 11 of §12's 30 bindings
                                are KWin grabs the app never sees, so the default is Ctrl there and
                                Super elsewhere — and a user who switches this on KDE needs to know
                                why some of it will not work rather than filing it as broken. */}
                            <p className="prefs-note">
                              Currently <strong>{modLabel(state.modifier)}</strong> (KDE Plasma reserves many{" "}
                              <code>Super</code> shortcuts).
                            </p>
                          </div>

                          <label className="prefs-label top" htmlFor="pref-undo">
                            Message recall:
                          </label>
                          <div className="prefs-control">
                            <div className="prefs-recall-row">
                              <select
                                id="pref-undo"
                                value={
                                  (UNDO_HOLD_OPTIONS as readonly number[]).includes(undoSecs)
                                    ? String(undoSecs)
                                    : "custom"
                                }
                                onChange={(e) => {
                                  if (e.target.value === "custom") return;
                                  const v = Number(e.target.value);
                                  setUndoSecs(v);
                                  setUndoHoldSecs(v);
                                  setRecallUnit(v >= 60 && v % 60 === 0 ? "min" : "sec");
                                }}
                              >
                                {UNDO_HOLD_OPTIONS.map((sec) => (
                                  <option key={sec} value={String(sec)}>
                                    {sec === 0
                                      ? "Off (0 s)"
                                      : sec < 60
                                        ? `${sec} seconds`
                                        : `${sec / 60} ${sec === 60 ? "minute" : "minutes"}`}
                                  </option>
                                ))}
                                {!(UNDO_HOLD_OPTIONS as readonly number[]).includes(undoSecs) && (
                                  <option value="custom">Custom ({formatHoldDuration(undoSecs)})</option>
                                )}
                              </select>
                              <input
                                type="number"
                                className="prefs-recall-num"
                                aria-label="Custom recall duration"
                                min={0}
                                max={recallUnit === "min" ? Math.floor(MAX_UNDO_HOLD_SECS / 60) : MAX_UNDO_HOLD_SECS}
                                value={recallUnit === "min" ? Math.round(undoSecs / 60) : undoSecs}
                                onChange={(e) => {
                                  const raw = Number(e.target.value);
                                  if (!Number.isFinite(raw)) return;
                                  const secs = Math.max(
                                    0,
                                    Math.min(MAX_UNDO_HOLD_SECS, Math.round(recallUnit === "min" ? raw * 60 : raw)),
                                  );
                                  setUndoSecs(secs);
                                  setUndoHoldSecs(secs);
                                }}
                              />
                              <select
                                className="prefs-recall-unit"
                                aria-label="Recall duration unit"
                                value={recallUnit}
                                onChange={(e) => {
                                  const next = e.target.value as "sec" | "min";
                                  setRecallUnit(next);
                                  if (next === "min" && undoSecs > 0 && undoSecs < 60) {
                                    setUndoSecs(60);
                                    setUndoHoldSecs(60);
                                  }
                                }}
                              >
                                <option value="sec">sec</option>
                                <option value="min">min</option>
                              </select>
                            </div>
                            <p className="prefs-note">
                              Holds outgoing mail locally before SMTP delivery so you can recall it (up to 60 min).
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Profiles</h3>
                <p className="prefs-note" style={{ marginBottom: 10 }}>
                  Each profile has its own isolated mailbox store, accounts, and window. Active:{" "}
                  <strong>{profileList?.active ?? "default"}</strong>
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
                  {(profileList?.profiles ?? []).map((pr) => (
                    <div
                      key={pr.name}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: "0.82rem" }}>
                        <strong>{pr.name}</strong>
                        {pr.isActive ? " (active)" : ""}
                      </span>
                      <div style={{ display: "inline-flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setProfileNote("");
                            void launchProfile(pr.name)
                              .then((launched) => setProfileNote(`Launched profile "${launched}".`))
                              .catch((err) => setProfileNote(String(err)));
                          }}
                        >
                          Open Window
                        </button>
                        {!pr.isDefault && !pr.isActive && (
                          <button
                            type="button"
                            className="btn danger"
                            onClick={() => {
                              setProfileNote("");
                              void deleteProfile(pr.name)
                                .then(async () => {
                                  setProfileNote(`Deleted profile "${pr.name}".`);
                                  setProfileList(await listProfiles());
                                })
                                .catch((err) => setProfileNote(String(err)));
                            }}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="text"
                    placeholder="New profile name (e.g. work)"
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.currentTarget.value)}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!newProfileName.trim()}
                    onClick={() => {
                      const target = newProfileName.trim();
                      setProfileNote("");
                      void launchProfile(target)
                        .then(async (launched) => {
                          setNewProfileName("");
                          setProfileNote(`Created and launched profile "${launched}".`);
                          setProfileList(await listProfiles());
                        })
                        .catch((err) => setProfileNote(String(err)));
                    }}
                  >
                    Create &amp; Open
                  </button>
                </div>
                {profileNote && <p className="prefs-note" style={{ marginTop: 6 }}>{profileNote}</p>}
              </div>

              <div className="prefs-card">
                <div className="ar-header-row" style={{ marginBottom: 8 }}>
                  <h3 className="prefs-card-title" style={{ margin: 0 }}>Keyboard Shortcuts</h3>
                  <select
                    className="tasks-select"
                    aria-label="Keyboard shortcut preset"
                    value={shortcutPrefs.preset}
                    onChange={(e) => {
                      const preset = e.currentTarget.value as ShortcutPreset;
                      const next = {
                        preset,
                        overrides:
                          preset === "custom"
                            ? resolveSingleKeyMap(shortcutPrefs.preset, shortcutPrefs.overrides)
                            : shortcutPrefs.overrides,
                      };
                      setShortcutPrefsState(next);
                      setShortcutPrefs(next);
                    }}
                  >
                    <option value="default">Default (desktop)</option>
                    <option value="gmail">Gmail (j/k, e, #, r, a, f, c, s, u, /)</option>
                    <option value="custom">Custom single-key</option>
                  </select>
                </div>
                {shortcutPrefs.preset === "default" ? (
                  <p className="prefs-note">
                    Using standard {modLabel(state.modifier)}+key shortcuts. Choose <strong>Gmail</strong> or <strong>Custom</strong> to enable single-key Mail navigation and actions.
                  </p>
                ) : (() => {
                  const activeMap = resolveSingleKeyMap(shortcutPrefs.preset, shortcutPrefs.overrides);
                  const counts = new Map<string, number>();
                  for (const item of SINGLE_KEY_LABELS) {
                    const k = (activeMap[item.action] ?? "").trim().toLowerCase();
                    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
                  }
                  return (
                    <>
                      <div className="shortcut-grid">
                        {SINGLE_KEY_LABELS.map((item) => {
                          const val = activeMap[item.action] ?? "";
                          const conflict = Boolean(val.trim()) && (counts.get(val.trim().toLowerCase()) ?? 0) > 1;
                          return (
                            <label key={item.action} className="shortcut-edit-row">
                              <span>{item.desc}</span>
                              <input
                                type="text"
                                className={`shortcut-key-input${conflict ? " is-conflict" : ""}`}
                                readOnly={shortcutPrefs.preset !== "custom"}
                                value={val}
                                placeholder="Unbound"
                                title={conflict ? "Duplicate key binding" : shortcutPrefs.preset === "custom" ? "Press a key to bind (Backspace clears)" : "Switch to Custom to edit"}
                                onKeyDown={(e) => {
                                  if (shortcutPrefs.preset !== "custom") return;
                                  e.preventDefault();
                                  const keyVal =
                                    e.key === "Backspace" || e.key === "Escape"
                                      ? ""
                                      : e.key.length === 1
                                        ? e.key
                                        : e.key === "Delete"
                                          ? "Delete"
                                          : val;
                                  const next = {
                                    preset: "custom" as const,
                                    overrides: { ...activeMap, [item.action]: keyVal },
                                  };
                                  setShortcutPrefsState(next);
                                  setShortcutPrefs(next);
                                }}
                                onChange={() => undefined}
                              />
                            </label>
                          );
                        })}
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            const next = { preset: "default" as const, overrides: {} };
                            setShortcutPrefsState(next);
                            setShortcutPrefs(next);
                          }}
                        >
                          Reset to Default
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Flag Color Labels</h3>
                <div className="shortcut-grid">
                  {FLAG_COLOURS.map((fc) => (
                    <label key={fc.mask} className="shortcut-edit-row">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span className="tasks-dot" style={{ background: fc.hex }} />
                        {fc.name}
                      </span>
                      <input
                        type="text"
                        className="shortcut-key-input"
                        style={{ width: 112, textAlign: "left" }}
                        placeholder={fc.name}
                        value={flagLabels[fc.mask] ?? ""}
                        onChange={(e) => {
                          const next = { ...flagLabels, [fc.mask]: e.currentTarget.value };
                          setFlagLabelsState(next);
                          setFlagLabelsPref(next);
                        }}
                      />
                    </label>
                  ))}
                </div>
                <h3 className="prefs-card-title" style={{ margin: "14px 0 6px" }}>Quick-Reply Chips (one per line)</h3>
                <textarea
                  rows={3}
                  style={{ width: "100%", boxSizing: "border-box" }}
                  value={quickChipsText}
                  onChange={(e) => {
                    const val = e.currentTarget.value;
                    setQuickChipsText(val);
                    setQuickReplyChipsPref(val.split(/\r?\n/));
                  }}
                />
                <h3 className="prefs-card-title" style={{ margin: "14px 0 8px" }}>Snooze &amp; Follow-Up Presets</h3>
                <div className="shortcut-grid">
                  <label className="shortcut-edit-row">
                    <span>Later today (+hours)</span>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      className="shortcut-key-input"
                      value={snoozePref.laterHours}
                      onChange={(e) => {
                        const next = { ...snoozePref, laterHours: Number(e.currentTarget.value) || 3 };
                        setSnoozePrefState(next);
                        setSnoozePresetsPref(next);
                      }}
                    />
                  </label>
                  <label className="shortcut-edit-row">
                    <span>Evening hour (12–23)</span>
                    <input
                      type="number"
                      min={12}
                      max={23}
                      className="shortcut-key-input"
                      value={snoozePref.eveningHour}
                      onChange={(e) => {
                        const next = { ...snoozePref, eveningHour: Number(e.currentTarget.value) || 18 };
                        setSnoozePrefState(next);
                        setSnoozePresetsPref(next);
                      }}
                    />
                  </label>
                  <label className="shortcut-edit-row">
                    <span>Morning hour (5–12)</span>
                    <input
                      type="number"
                      min={5}
                      max={12}
                      className="shortcut-key-input"
                      value={snoozePref.morningHour}
                      onChange={(e) => {
                        const next = { ...snoozePref, morningHour: Number(e.currentTarget.value) || 9 };
                        setSnoozePrefState(next);
                        setSnoozePresetsPref(next);
                      }}
                    />
                  </label>
                  <label className="shortcut-edit-row">
                    <span>Follow-up default (days)</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      className="shortcut-key-input"
                      value={snoozePref.followUpDays}
                      onChange={(e) => {
                        const next = { ...snoozePref, followUpDays: Number(e.currentTarget.value) || 3 };
                        setSnoozePrefState(next);
                        setSnoozePresetsPref(next);
                      }}
                    />
                  </label>
                </div>
                <h3 className="prefs-card-title" style={{ margin: "14px 0 8px" }}>Calendar Working Hours</h3>
                <div className="shortcut-grid">
                  <label className="shortcut-edit-row">
                    <span>Shade off-hours</span>
                    <input
                      type="checkbox"
                      checked={workHours.enabled}
                      onChange={(e) => {
                        const next = { ...workHours, enabled: e.currentTarget.checked };
                        setWorkHoursState(next);
                        setWorkingHoursPref(next);
                      }}
                    />
                  </label>
                  <label className="shortcut-edit-row">
                    <span>Start hour (0–22)</span>
                    <input
                      type="number"
                      min={0}
                      max={22}
                      className="shortcut-key-input"
                      value={workHours.startHour}
                      onChange={(e) => {
                        const s = Math.max(0, Math.min(22, Number(e.currentTarget.value) || 0));
                        const next = {
                          ...workHours,
                          startHour: s,
                          endHour: Math.max(s + 1, workHours.endHour),
                        };
                        setWorkHoursState(next);
                        setWorkingHoursPref(next);
                      }}
                    />
                  </label>
                  <label className="shortcut-edit-row">
                    <span>End hour (1–24)</span>
                    <input
                      type="number"
                      min={1}
                      max={24}
                      className="shortcut-key-input"
                      value={workHours.endHour}
                      onChange={(e) => {
                        const end = Math.max(workHours.startHour + 1, Math.min(24, Number(e.currentTarget.value) || 17));
                        const next = { ...workHours, endHour: end };
                        setWorkHoursState(next);
                        setWorkingHoursPref(next);
                      }}
                    />
                  </label>
                  <label className="shortcut-edit-row">
                    <span>Week starts on</span>
                    <select
                      className="tasks-select"
                      aria-label="First day of week"
                      value={weekStartDay}
                      onChange={(e) => {
                        const next: WeekStartDay = e.currentTarget.value === "1" ? 1 : 0;
                        setWeekStartDayState(next);
                        setWeekStartDayPref(next);
                      }}
                    >
                      <option value={0}>Sunday</option>
                      <option value={1}>Monday</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>
          )}

          {tab === "accounts" && (
            <div className="prefs-section-stack">
              <div className="prefs-card settings-accounts-wrap">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Mail Accounts</h3>
                <Accounts
                  accounts={accounts}
                  onChanged={onAccountsChanged}
                  onReconsent={onReconsent}
                  microsoftGraphEnabled={oauthMGraph}
                />
              </div>
              {accounts && accounts.length > 0 && (
                <div className="prefs-card">
                  <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>Account Colors</h3>
                  <p className="prefs-card-desc">
                    Assign an optional color to an account (styles only that account&apos;s sidebar folders, active highlight, and All Inboxes dots without changing the app&apos;s global theme).
                  </p>
                  <div className="acct-color-list">
                    {accounts.map((a) => {
                      const acctNumId = Number(a.id);
                      const current = getAccountColour(acctNumId);
                      const hasOverride = Boolean(acctColours[String(acctNumId)]);
                      return (
                        <div key={String(a.id)} className="acct-color-row">
                          <div className="acct-color-info">
                            <span
                              className="acct-msg-dot"
                              style={{ background: current, width: 10, height: 10 }}
                              aria-hidden="true"
                            />
                            <span className="acct-color-name">{a.displayName || a.email}</span>
                            {a.displayName && a.displayName !== a.email && (
                              <span className="acct-color-email">{a.email}</span>
                            )}
                          </div>
                          <div className="acct-color-swatches">
                            {ACCOUNT_PALETTE.map((hex) => {
                              const active = hasOverride && current.toLowerCase() === hex.toLowerCase();
                              return (
                                <button
                                  key={hex}
                                  type="button"
                                  className={`acct-color-swatch${active ? " is-active" : ""}`}
                                  style={{ background: hex }}
                                  aria-label={`Set color ${hex} for ${a.email}`}
                                  aria-pressed={active}
                                  title={hex}
                                  onClick={() => setAccountColour(acctNumId, hex)}
                                />
                              );
                            })}
                            <button
                              type="button"
                              className="btn"
                              disabled={!hasOverride}
                              onClick={() => setAccountColour(acctNumId, null)}
                            >
                              Reset
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "security" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>PGP &amp; S/MIME Encryption</h3>
                <p className="prefs-card-desc">
                  System tools: gpg{" "}
                  <strong>{cryptoStatusInfo?.gpgAvailable ? "detected" : "missing"}</strong> · gpgsm{" "}
                  <strong>{cryptoStatusInfo?.gpgsmAvailable ? "detected" : "missing"}</strong> · openssl{" "}
                  <strong>{cryptoStatusInfo?.opensslAvailable ? "detected" : "missing"}</strong>
                </p>
                <div className="prefs-form">
                  <label className="prefs-label" htmlFor="sec-proto">Protocol:</label>
                  <div className="prefs-control">
                    <select
                      id="sec-proto"
                      aria-label="Default security protocol"
                      value={cryptoPrefsState.protocol}
                      onChange={(e) => {
                        const next: CryptoPrefs = {
                          ...cryptoPrefsState,
                          protocol: e.currentTarget.value === "smime" ? "smime" : "pgp",
                        };
                        setCryptoPrefsState(next);
                        setCryptoPrefs(next);
                      }}
                    >
                      <option value="pgp">OpenPGP (gpg)</option>
                      <option value="smime">S/MIME (gpgsm / openssl)</option>
                    </select>
                  </div>
                  <label className="prefs-label" htmlFor="sec-key">Default key:</label>
                  <div className="prefs-control">
                    <select
                      id="sec-key"
                      aria-label="Default signing key"
                      value={cryptoPrefsState.defaultKeyId}
                      onChange={(e) => {
                        const next: CryptoPrefs = {
                          ...cryptoPrefsState,
                          defaultKeyId: e.currentTarget.value,
                        };
                        setCryptoPrefsState(next);
                        setCryptoPrefs(next);
                      }}
                    >
                      <option value="">System default key</option>
                      {(cryptoStatusInfo?.keys ?? [])
                        .filter((k) => k.protocol === cryptoPrefsState.protocol)
                        .map((k) => (
                          <option key={k.fingerprint} value={k.keyId}>
                            {k.userId} ({k.keyId.slice(-8)})
                          </option>
                        ))}
                    </select>
                  </div>
                  <span className="prefs-label">Signing:</span>
                  <div className="prefs-control">
                    <label className="prefs-check">
                      <input
                        type="checkbox"
                        checked={cryptoPrefsState.signByDefault}
                        onChange={(e) => {
                          const next: CryptoPrefs = {
                            ...cryptoPrefsState,
                            signByDefault: e.currentTarget.checked,
                          };
                          setCryptoPrefsState(next);
                          setCryptoPrefs(next);
                        }}
                      />
                      <span>Sign outgoing mail by default</span>
                    </label>
                  </div>
                </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>Credential Storage &amp; Local Vault</h3>
                {vaultStatus && !vaultStatus.nativeKeyringAvailable ? (
                  <div className="settings-stack">
                    <p className="prefs-note">
                      No OS Secret Service was detected. Credentials are stored in a local AES-256-GCM encrypted vault (PBKDF2 210k, mode 0600) at <code>{vaultStatus.vaultPath}</code>.
                    </p>
                    <div className="settings-inline-form">
                      <input
                        type="password"
                        placeholder={vaultStatus.vaultExists ? "Enter vault passphrase" : "Create vault passphrase (min 6 chars)"}
                        value={vaultPass}
                        onChange={(e) => setVaultPass(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn primary"
                        disabled={vaultPass.length < 6}
                        onClick={() => {
                          setVaultErr("");
                          setVaultMsg("");
                          void unlockLocalVault(vaultPass, !vaultStatus.vaultExists)
                            .then((st) => {
                              setVaultStatus(st);
                              setVaultPass("");
                              setVaultMsg(st.vaultUnlocked ? "Local vault unlocked." : "Vault locked.");
                            })
                            .catch((e) => setVaultErr(String(e)));
                        }}
                      >
                        {vaultStatus.vaultUnlocked ? "Re-verify" : vaultStatus.vaultExists ? "Unlock Vault" : "Create Vault"}
                      </button>
                    </div>
                    <p className="prefs-note">
                      Status: <strong>{vaultStatus.vaultUnlocked ? "Unlocked" : "Locked"}</strong>
                      {vaultMsg ? ` · ${vaultMsg}` : ""}
                    </p>
                    {vaultStatus.vaultUnlocked && vaultStatus.vaultExists && (
                      <div className="am-inline">
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setVaultErr("");
                            setVaultMsg("");
                            void lockLocalVault().then((st) => {
                              if (st) setVaultStatus(st);
                              setVaultMsg("Vault locked.");
                            });
                          }}
                        >
                          Lock Now
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setVaultRekeyOpen((v) => !v)}
                        >
                          Change Passphrase
                        </button>
                      </div>
                    )}
                    {vaultRekeyOpen && (
                      <div className="settings-inline-form">
                        <input
                          type="password"
                          placeholder="Current passphrase"
                          value={vaultOldPass}
                          onChange={(e) => setVaultOldPass(e.target.value)}
                        />
                        <input
                          type="password"
                          placeholder="New passphrase (min 6 chars)"
                          value={vaultNewPass}
                          onChange={(e) => setVaultNewPass(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn primary"
                          disabled={vaultOldPass.length < 6 || vaultNewPass.length < 6}
                          onClick={() => {
                            setVaultErr("");
                            setVaultMsg("");
                            void changeLocalVaultPassphrase(vaultOldPass, vaultNewPass)
                              .then((st) => {
                                setVaultStatus(st);
                                setVaultOldPass("");
                                setVaultNewPass("");
                                setVaultRekeyOpen(false);
                                setVaultMsg("Vault passphrase updated.");
                              })
                              .catch((e) => setVaultErr(String(e)));
                          }}
                        >
                          Save New Passphrase
                        </button>
                      </div>
                    )}
                    {vaultErr && <p className="onboarding-error" role="alert">{vaultErr}</p>}
                  </div>
                ) : (
                  <p className="prefs-note">
                    Using your operating system’s native keyring / Secret Service to store account passwords and OAuth tokens securely.
                  </p>
                )}
              </div>

              <div className="prefs-card">
                <div className="prefs-card-hdr" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                  <h3 className="prefs-card-title" style={{ margin: 0 }}>Remote Image Allowlist</h3>
                  {remoteAllow.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setRemoteAllowMsg("");
                        void clearRemoteAllowlist()
                          .then((n) => {
                            setRemoteAllow([]);
                            setRemoteAllowMsg(`Cleared ${n} allowlisted sender${n === 1 ? "" : "s"}.`);
                          })
                          .catch((e) => setRemoteAllowMsg(String(e)));
                      }}
                    >
                      Clear All
                    </button>
                  )}
                </div>
                <p className="prefs-card-desc">
                  Senders allowed to load remote images automatically. Revoke any sender to block remote images from them again.
                </p>
                {remoteAllow.length > 0 && (
                  <input
                    type="search"
                    className="prefs-search-input"
                    aria-label="Filter allowlisted senders"
                    placeholder="Filter by sender or email…"
                    value={remoteAllowQuery}
                    onChange={(e) => setRemoteAllowQuery(e.currentTarget.value)}
                    style={{ width: "100%", marginBottom: 8 }}
                  />
                )}
                {remoteAllowMsg && <p className="prefs-note" style={{ marginBottom: 6 }}>{remoteAllowMsg}</p>}
                {(() => {
                  const q = remoteAllowQuery.trim().toLowerCase();
                  const filtered = q
                    ? remoteAllow.filter(
                        (r) =>
                          r.address.toLowerCase().includes(q) ||
                          (r.displayName ?? "").toLowerCase().includes(q),
                      )
                    : remoteAllow;
                  if (remoteAllow.length === 0) {
                    return <p className="prefs-note">No senders are currently allowlisted.</p>;
                  }
                  if (filtered.length === 0) {
                    return <p className="prefs-note">No allowlisted senders match “{remoteAllowQuery}”.</p>;
                  }
                  return (
                    <div className="remote-allow-list" role="list" aria-label="Allowlisted senders">
                      {filtered.map((entry) => (
                        <div key={entry.address} className="remote-allow-row" role="listitem">
                          <div className="remote-allow-meta">
                            <span className="remote-allow-addr">
                              {entry.displayName ? `${entry.displayName} ` : ""}
                              <code>{entry.address}</code>
                            </span>
                            {entry.grantedAt > 0 && (
                              <span className="remote-allow-date">
                                Added {new Date(entry.grantedAt * 1000).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setRemoteAllowMsg("");
                              void revokeRemoteAllowlist(entry.address)
                                .then(() => {
                                  setRemoteAllow((prev) =>
                                    prev.filter((r) => r.address.toLowerCase() !== entry.address.toLowerCase()),
                                  );
                                  setRemoteAllowMsg(`Revoked ${entry.address}.`);
                                })
                                .catch((e) => setRemoteAllowMsg(String(e)));
                            }}
                          >
                            Revoke
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>Blocked Senders</h3>
                <p className="prefs-card-desc">
                  Senders automatically moved to Junk by your block rules. Unblock any sender to remove its rule.
                </p>
                {(() => {
                  const blockedRules = rules.filter(
                    (r) =>
                      r.actions.some((a) => a.kind === "markJunk") &&
                      r.conditions.some((c) => c.kind === "from" && c.value.trim().length > 0),
                  );
                  const q = blockedFilter.trim().toLowerCase();
                  const shown = q
                    ? blockedRules.filter((r) => {
                        const fromVal = r.conditions.find((c) => c.kind === "from")?.value ?? "";
                        return (
                          fromVal.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)
                        );
                      })
                    : blockedRules;
                  return (
                    <>
                      {blockedRules.length > 0 && (
                        <input
                          type="search"
                          className="prefs-search-input"
                          aria-label="Filter blocked senders"
                          placeholder="Filter blocked senders…"
                          value={blockedFilter}
                          onChange={(e) => setBlockedFilter(e.currentTarget.value)}
                          style={{ width: "100%", marginBottom: 8 }}
                        />
                      )}
                      {blockedMsg && <p className="prefs-note" style={{ marginBottom: 6 }}>{blockedMsg}</p>}
                      {blockedRules.length === 0 ? (
                        <p className="prefs-note">No blocked senders right now.</p>
                      ) : shown.length === 0 ? (
                        <p className="prefs-note">No blocked senders match “{blockedFilter}”.</p>
                      ) : (
                        <div className="remote-allow-list" role="list" aria-label="Blocked senders">
                          {shown.map((r) => {
                            const addr =
                              r.conditions.find((c) => c.kind === "from")?.value ?? r.name;
                            return (
                              <div key={String(r.id)} className="remote-allow-row" role="listitem">
                                <div className="remote-allow-meta">
                                  <span className="remote-allow-addr">
                                    <code>{addr}</code>
                                  </span>
                                  <span className="remote-allow-date">{r.name}</span>
                                </div>
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => {
                                    setBlockedMsg("");
                                    void callHost<boolean>("delete_rule", {
                                      ruleId: Number(r.id),
                                    })
                                      .then((ok) => {
                                        if (ok) {
                                          setRules((prev) => prev.filter((x) => x.id !== r.id));
                                          setBlockedMsg(`Unblocked ${addr}.`);
                                        }
                                      })
                                      .catch((e) => setBlockedMsg(String(e)));
                                  }}
                                >
                                  Unblock
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          )}

          {tab === "oauth" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>OAuth &amp; Exchange (Modern Auth)</h3>
                <p className="prefs-card-desc">
                  Configure Google Desktop OAuth (or use an instant Google App Password when adding an account)
                  and Microsoft Entra ID for Exchange Online / Microsoft 365 (post-EWS replacement).
                  Client secrets are stored exclusively in your OS keyring.
                </p>
              <div className="prefs-form oauth-prefs-form">
                <label className="prefs-label" htmlFor="set-g-cid">Google Client ID:</label>
                <div className="prefs-control am-inline">
                  <input
                    id="set-g-cid"
                    type="text"
                    value={oauthGId}
                    placeholder={
                      oauthCfg?.googleConfiguredVia === "build"
                        ? "Using built-in Google app — leave blank unless overriding"
                        : "123456-abc.apps.googleusercontent.com"
                    }
                    onChange={(e) => setOauthGId(e.target.value)}
                  />
                  {(() => {
                    const g = oauthGId.trim();
                    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                    if (g && uuidRe.test(g)) {
                      return (
                        <p className="onboarding-error" role="alert" style={{ gridColumn: "1 / -1", marginTop: 4 }}>
                          This looks like a Microsoft Entra GUID — Google Client IDs end in .apps.googleusercontent.com.
                        </p>
                      );
                    }
                    return null;
                  })()}
                  <input
                    id="set-g-json"
                    type="file"
                    accept=".json,application/json"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      setOauthStatus("");
                      void f.text().then((text) => {
                        const parsed = JSON.parse(text) as {
                          installed?: { client_id?: unknown; client_secret?: unknown };
                          web?: { client_id?: unknown; client_secret?: unknown };
                        };
                        const block = parsed.installed ?? parsed.web;
                        const cid = typeof block?.client_id === "string" ? block.client_id.trim() : "";
                        const csec = typeof block?.client_secret === "string" ? block.client_secret.trim() : "";
                        if (!cid) {
                          setOauthStatus("Invalid JSON: missing installed.client_id or web.client_id.");
                          return;
                        }
                        setOauthGId(cid);
                        return saveOAuthProviderConfig({
                          googleClientId: cid,
                          googleClientSecret: csec || null,
                          microsoftClientId: oauthMId.trim(),
                          microsoftTenantId: oauthMTenant.trim() || "common",
                          microsoftGraphEnabled: oauthMGraph,
                        }).then((saved) => {
                          setOauthCfg(saved);
                          setOauthGSecret("");
                          setOauthStatus("Imported client_secret.json and saved.");
                        });
                      }).catch((err) => setOauthStatus(`Import failed: ${String(err)}`));
                    }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => document.getElementById("set-g-json")?.click()}
                  >
                    Import client_secret.json…
                  </button>
                  {oauthCfg?.googleConfiguredVia === "build" && (
                    <span className="oauth-status-pill is-verified" style={{ gridColumn: "1 / -1" }}>
                      Using built-in Google OAuth app
                    </span>
                  )}
                  {oauthCfg?.googleConfiguredVia === "saved" && (
                    <div className="oauth-status-row" style={{ gridColumn: "1 / -1" }}>
                      <span className="oauth-status-pill is-custom">Custom override active</span>
                      <button
                        type="button"
                        className="btn oauth-reset-btn"
                        onClick={() => {
                          setOauthStatus("");
                          void saveOAuthProviderConfig({
                            googleClientId: "",
                            googleClientSecret: "",
                            microsoftClientId: oauthMId.trim(),
                            microsoftTenantId: oauthMTenant.trim() || "common",
                            microsoftGraphEnabled: oauthMGraph,
                          })
                            .then((saved) => {
                              setOauthCfg(saved);
                              setOauthGId("");
                              setOauthGSecret("");
                              setOauthStatus("Cleared custom Google OAuth override.");
                            })
                            .catch((e) => setOauthStatus(`Error: ${String(e)}`));
                        }}
                      >
                        Reset to built-in
                      </button>
                    </div>
                  )}
                </div>
                <label className="prefs-label" htmlFor="set-g-sec">Google Client Secret:</label>
                <div className="prefs-control">
                  <input
                    id="set-g-sec"
                    type="password"
                    value={oauthGSecret}
                    placeholder={oauthCfg?.hasGoogleClientSecret ? "Saved in keyring (enter to replace)" : "GOCSPX-…"}
                    onChange={(e) => setOauthGSecret(e.target.value)}
                  />
                </div>
                <label className="prefs-label" htmlFor="set-m-cid">Entra Client ID:</label>
                <div className="prefs-control">
                  <input
                    id="set-m-cid"
                    type="text"
                    value={oauthMId}
                    placeholder={
                      oauthCfg?.microsoftConfiguredVia === "build"
                        ? "Built-in verified app (0386c7d0-…) — leave blank unless overriding"
                        : "Microsoft Entra public client GUID"
                    }
                    onChange={(e) => setOauthMId(e.target.value)}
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
                      <span className="oauth-status-pill is-custom">
                        Custom override active
                      </span>
                      <button
                        type="button"
                        className="btn oauth-reset-btn"
                        onClick={() => {
                          setOauthStatus("");
                          void saveOAuthProviderConfig({
                            googleClientId: oauthGId.trim(),
                            googleClientSecret: null,
                            microsoftClientId: "",
                            microsoftTenantId: oauthMTenant.trim() || "common",
                            microsoftGraphEnabled: oauthMGraph,
                          })
                            .then((saved) => {
                              setOauthCfg(saved);
                              setOauthMId("");
                              setOauthStatus("Reset to built-in verified Microsoft app.");
                            })
                            .catch((e) => setOauthStatus(`Error: ${String(e)}`));
                        }}
                      >
                        Reset to built-in
                      </button>
                    </div>
                  )}
                  {(() => {
                    const m = oauthMId.trim();
                    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                    if (m.toLowerCase().endsWith(".apps.googleusercontent.com")) {
                      return (
                        <p className="onboarding-error" role="alert" style={{ marginTop: 4 }}>
                          This looks like a Google Client ID — Microsoft Entra requires a GUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).
                        </p>
                      );
                    }
                    if (m && !uuidRe.test(m)) {
                      return (
                        <p className="onboarding-error" role="alert" style={{ marginTop: 4 }}>
                          Microsoft Entra Client ID must be a GUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).
                        </p>
                      );
                    }
                    return null;
                  })()}
                </div>
                <label className="prefs-label" htmlFor="set-m-tid">Entra Tenant ID:</label>
                <div className="prefs-control">
                  <input
                    id="set-m-tid"
                    type="text"
                    value={oauthMTenant}
                    placeholder="common or org tenant GUID"
                    onChange={(e) => setOauthMTenant(e.target.value)}
                  />
                </div>
                <span className="prefs-label">Microsoft Graph:</span>
                <div className="prefs-control">
                  <label className="prefs-check">
                    <input
                      type="checkbox"
                      checked={oauthMGraph}
                      onChange={(e) => setOauthMGraph(e.target.checked)}
                    />
                    Enable Graph Calendar, Contacts &amp; Mail fallback (replaces retired EWS)
                  </label>
                </div>
                <span className="prefs-label" />
                <div className="prefs-control am-inline">
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      setOauthStatus("");
                      void saveOAuthProviderConfig({
                        googleClientId: oauthGId.trim(),
                        googleClientSecret: oauthGSecret.trim() ? oauthGSecret.trim() : null,
                        microsoftClientId: oauthMId.trim(),
                        microsoftTenantId: oauthMTenant.trim() || "common",
                        microsoftGraphEnabled: oauthMGraph,
                      })
                        .then((saved) => {
                          setOauthCfg(saved);
                          setOauthGSecret("");
                          setOauthStatus("OAuth settings saved.");
                        })
                        .catch((e) => setOauthStatus(`Error: ${String(e)}`));
                    }}
                  >
                    Save OAuth Config
                  </button>
                  {oauthStatus && <span className="shint">{oauthStatus}</span>}
                </div>
              </div>

              <div className="oauth-it-box">
                <div className="oauth-it-hdr" style={{ flexWrap: "wrap", gap: 6 }}>
                  <strong>University / Org IT Admin Consent</strong>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    <button
                      type="button"
                      className="btn oauth-reset-btn"
                      onClick={() => {
                        const snippet = [
                          "Subject: Microsoft 365 App Approval Request — Amalgative Mail",
                          "",
                          "Please grant tenant admin consent for Amalgative Mail (desktop email client):",
                          "- Verified Publisher: Amalgative LLC (Microsoft Partner MPN ID: 7228383)",
                          "- Application (client) ID: 0386c7d0-a1f3-438f-b16a-e3ac9e9f964d",
                          "- Admin Consent URL: https://login.microsoftonline.com/common/adminconsent?client_id=0386c7d0-a1f3-438f-b16a-e3ac9e9f964d",
                          "- Delegated Scopes: IMAP.AccessAsUser.All, SMTP.Send, Mail.ReadWrite, Mail.Send, Calendars.ReadWrite, Contacts.ReadWrite, Tasks.ReadWrite, offline_access, openid, email",
                          "- Redirect URI: http://127.0.0.1/ (public desktop client with PKCE; tokens stay local in OS keyring)",
                        ].join("\n");
                        void navigator.clipboard?.writeText(snippet).then(() => {
                          setItConsentCopied(true);
                          window.setTimeout(() => setItConsentCopied(false), 2200);
                        });
                      }}
                    >
                      {itConsentCopied ? "Copied!" : "Copy Microsoft 365 IT Request"}
                    </button>
                    <button
                      type="button"
                      className="btn oauth-reset-btn"
                      onClick={() => {
                        const snippet = [
                          "Subject: Google Workspace OAuth Allowlist Request — Amalgative Mail",
                          "",
                          "Please trust Amalgative Mail (local-first desktop email client) in Google Admin → Security → API controls → App access control → Configure new app:",
                          "- Publisher: Amalgative LLC (https://amalgative.com/software/mail/)",
                          "- OAuth Client ID: 853974914099-vc66i1hnf7rkpclgk051oopmvj9vslfr.apps.googleusercontent.com",
                          "- Scopes: https://mail.google.com/, gmail.settings.basic, calendar, contacts, tasks",
                          "- Privacy Policy: https://amalgative.com/legal/privacy/ (zero Amalgative servers; tokens stay local in OS keyring)",
                        ].join("\n");
                        void navigator.clipboard?.writeText(snippet).then(() => {
                          setGoogleItCopied(true);
                          window.setTimeout(() => setGoogleItCopied(false), 2200);
                        });
                      }}
                    >
                      {googleItCopied ? "Copied!" : "Copy Google Workspace IT Request"}
                    </button>
                  </div>
                </div>
                <p className="prefs-note" style={{ margin: "4px 0 6px" }}>
                  Some university and corporate tenants block user consent for Mail/IMAP/SMTP scopes even for verified publishers. Send these details to your IT administrator if you see &ldquo;Need admin approval&rdquo; (Microsoft) or &ldquo;Access blocked&rdquo; (Google Workspace):
                </p>
                <dl className="oauth-it-meta">
                  <dt>Verified Publisher</dt>
                  <dd>Amalgative LLC (MPN ID 7228383)</dd>
                  <dt>Microsoft App ID</dt>
                  <dd><code>0386c7d0-a1f3-438f-b16a-e3ac9e9f964d</code></dd>
                  <dt>Admin Consent URL</dt>
                  <dd><code>https://login.microsoftonline.com/common/adminconsent?client_id=0386c7d0-a1f3-438f-b16a-e3ac9e9f964d</code></dd>
                  <dt>Google Client ID</dt>
                  <dd><code style={{ wordBreak: "break-all" }}>853974914099-vc66i1hnf7rkpclgk051oopmvj9vslfr.apps.googleusercontent.com</code></dd>
                </dl>
                <p className="prefs-note" style={{ margin: "6px 0 0" }}>
                  Admins and reviewers: see <code>docs/google-oauth-verification-checklist.md</code> for scope justifications and CASA Tier 2 local-desktop details.
                </p>
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 6 }}>Out of Office / Automatic Replies</h3>
                <p className="prefs-note" style={{ marginBottom: 10 }}>
                  Configure automatic replies for Exchange, Gmail OAuth, JMAP (Fastmail), ManageSieve, self-hosted Amalgative Server (24/7 for DreamHost/iCloud/IMAP), or local Client-Side auto-replies in the dedicated <strong>Auto-Replies</strong> tab.
                </p>
                <button type="button" className="btn primary" onClick={() => setTab("autoreplies")}>
                  Open Auto-Replies
                </button>
              </div>
            </div>
          )}

          {tab === "autoreplies" && (
            <AutoRepliesTab
              accounts={accounts}
              onOpenAmalgativeTab={() => setTab("amalgative")}
              onOpenAccountsTab={() => setTab("accounts")}
            />
          )}

          {tab === "amalgative" && (
            <AmalgativeSettingsTab
              onSettingsRestored={onSettingsRestored}
              onConnectionChanged={onAmalgativeConnectionChanged}
            />
          )}

          {tab === "composing" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 10 }}>Default Font &amp; Auto-Cc / Auto-Bcc</h3>
                <div className="prefs-form">
                  <label className="prefs-label" htmlFor="pref-comp-font">Default font:</label>
                  <div className="prefs-control">
                    <select
                      id="pref-comp-font"
                      value={composeDef.fontFamily}
                      onChange={(e) => {
                        const next = { ...composeDef, fontFamily: e.target.value };
                        setComposeDef(next);
                        setComposeDefaultsPref(next);
                      }}
                    >
                      <option value="">System Sans-Serif (Default)</option>
                      <option value="Georgia, serif">Georgia (Serif)</option>
                      <option value="'Helvetica Neue', Arial, sans-serif">Helvetica / Arial</option>
                      <option value="ui-monospace, SFMono-Regular, Menlo, monospace">Monospace</option>
                    </select>
                  </div>

                  <label className="prefs-label" htmlFor="pref-comp-size">Font size:</label>
                  <div className="prefs-control">
                    <select
                      id="pref-comp-size"
                      value={composeDef.fontSizePx}
                      onChange={(e) => {
                        const next = { ...composeDef, fontSizePx: Number(e.target.value) };
                        setComposeDef(next);
                        setComposeDefaultsPref(next);
                      }}
                    >
                      {[12, 13, 14, 15, 16, 18].map((px) => (
                        <option key={px} value={px}>
                          {px}px{px === 14 ? " (Default)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="prefs-label" htmlFor="pref-auto-cc">Always Cc:</label>
                  <div className="prefs-control">
                    <input
                      id="pref-auto-cc"
                      type="text"
                      placeholder="colleague@company.com, team@company.com"
                      value={composeDef.autoCc}
                      onChange={(e) => {
                        const next = { ...composeDef, autoCc: e.target.value };
                        setComposeDef(next);
                        setComposeDefaultsPref(next);
                      }}
                    />
                  </div>

                  <label className="prefs-label" htmlFor="pref-auto-bcc">Always Bcc:</label>
                  <div className="prefs-control">
                    <input
                      id="pref-auto-bcc"
                      type="text"
                      placeholder="archive@company.com"
                      value={composeDef.autoBcc}
                      onChange={(e) => {
                        const next = { ...composeDef, autoBcc: e.target.value };
                        setComposeDef(next);
                        setComposeDefaultsPref(next);
                      }}
                    />
                  </div>

                  <label className="prefs-label" htmlFor="pref-sig-place">Reply signature:</label>
                  <div className="prefs-control">
                    <select
                      id="pref-sig-place"
                      aria-label="Signature placement on replies"
                      value={composeDef.signaturePlacement ?? "above"}
                      onChange={(e) => {
                        const next = {
                          ...composeDef,
                          signaturePlacement: (e.currentTarget.value === "below" ? "below" : "above") as "above" | "below",
                        };
                        setComposeDef(next);
                        setComposeDefaultsPref(next);
                      }}
                    >
                      <option value="above">Above quoted text</option>
                      <option value="below">Below quoted text</option>
                    </select>
                  </div>

                  <span className="prefs-label">Replies:</span>
                  <div className="prefs-control">
                    <label className="prefs-check">
                      <input
                        type="checkbox"
                        checked={Boolean(composeDef.omitSignatureOnReply)}
                        onChange={(e) => {
                          const next = {
                            ...composeDef,
                            omitSignatureOnReply: e.currentTarget.checked,
                          };
                          setComposeDef(next);
                          setComposeDefaultsPref(next);
                        }}
                      />
                      <span>Omit signature on replies and forwards</span>
                    </label>
                  </div>
                </div>
              </div>
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>Signatures &amp; Templates</h3>
                <p className="prefs-card-desc">
                  Manage per-account email signatures, reusable templates, and autocomplete recipients in the Signatures &amp; Templates section.
                </p>
                <button type="button" className="btn" onClick={() => setTab("signatures")}>
                  Open Signatures &amp; Templates
                </button>
              </div>
            </div>
          )}

          {tab === "signatures" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 10 }}>Signature</h3>
              {accounts && accounts.length > 0 ? (
                <div className="prefs-form">
                  <label className="prefs-label" htmlFor="sig-acct">
                    Account:
                  </label>
                  <div className="prefs-control">
                    <select
                      id="sig-acct"
                      value={sigAccountId}
                      onChange={(e) => {
                        setSigAccountId(e.target.value);
                        setSigStatus("");
                      }}
                    >
                      {accounts.map((a) => (
                        <option key={String(a.id)} value={String(a.id)}>
                          {a.displayName} &lt;{a.email}&gt;
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="prefs-label" htmlFor="sig-pick">
                    Signatures:
                  </label>
                  <div className="prefs-control full sig-row-bar">
                    <select
                      id="sig-pick"
                      className="prefs-select"
                      value={selectedSigId}
                      onChange={(e) => {
                        const found = sigList.find((x) => x.id === e.target.value);
                        if (!found) return;
                        setSelectedSigId(found.id);
                        setSigName(found.name);
                        setSigText(found.text);
                        setSigStatus("");
                      }}
                    >
                      {sigList.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}{s.isDefault ? " (default)" : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        const newSig: NamedSignature = {
                          id: `sig-${Date.now()}`,
                          name: `Signature ${sigList.length + 1}`,
                          text: "",
                          isDefault: sigList.length === 0,
                        };
                        const next = [...sigList, newSig];
                        setSigList(next);
                        setSelectedSigId(newSig.id);
                        setSigName(newSig.name);
                        setSigText("");
                        setSigStatus("");
                      }}
                    >
                      + New
                    </button>
                  </div>

                  <label className="prefs-label" htmlFor="sig-name">
                    Name:
                  </label>
                  <div className="prefs-control full">
                    <input
                      id="sig-name"
                      type="text"
                      className="s-field"
                      value={sigName}
                      onChange={(e) => {
                        setSigName(e.target.value);
                        setSigStatus("");
                      }}
                    />
                  </div>

                  <label className="prefs-label top" htmlFor="sig-text">
                    Signature:
                  </label>
                  <div className="prefs-control full">
                    <textarea
                      id="sig-text"
                      className="s-sig"
                      rows={3}
                      placeholder="Signature appended to new messages"
                      value={sigText}
                      onChange={(e) => {
                        setSigText(e.target.value);
                        setSigStatus("");
                      }}
                    />
                    <div className="settings-form-actions">
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => {
                          if (!sigAccountId) return;
                          const cleanName = sigName.trim() || "Signature";
                          const next = sigList.map((s) =>
                            s.id === selectedSigId
                              ? { ...s, name: cleanName, text: sigText }
                              : s,
                          );
                          setSigList(next);
                          saveNamedSignatures(sigAccountId, next);
                          const def = next.find((s) => s.isDefault) ?? next[0];
                          if (def) {
                            void callHost("save_signature", {
                              accountId: Number(sigAccountId),
                              signatureText: def.text,
                            });
                          }
                          setSigStatus("Saved");
                        }}
                      >
                        Save signature
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          if (!sigAccountId || !selectedSigId) return;
                          const next = sigList.map((s) => ({
                            ...s,
                            isDefault: s.id === selectedSigId,
                          }));
                          setSigList(next);
                          saveNamedSignatures(sigAccountId, next);
                          const chosen = next.find((s) => s.id === selectedSigId);
                          if (chosen) {
                            void callHost("save_signature", {
                              accountId: Number(sigAccountId),
                              signatureText: chosen.text,
                            });
                          }
                          setSigStatus("Default updated");
                        }}
                      >
                        Set default
                      </button>
                      {sigList.length > 1 && (
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() => {
                            if (!sigAccountId) return;
                            const filtered = sigList.filter((s) => s.id !== selectedSigId);
                            if (filtered.length === 0) return;
                            const next = filtered.some((s) => s.isDefault)
                              ? filtered
                              : [{ ...filtered[0]!, isDefault: true }, ...filtered.slice(1)];
                            setSigList(next);
                            saveNamedSignatures(sigAccountId, next);
                            const def = next.find((s) => s.isDefault) ?? next[0]!;
                            setSelectedSigId(def.id);
                            setSigName(def.name);
                            setSigText(def.text);
                            void callHost("save_signature", {
                              accountId: Number(sigAccountId),
                              signatureText: def.text,
                            });
                            setSigStatus("Deleted");
                          }}
                        >
                          Delete
                        </button>
                      )}
                      {sigStatus && <span className="settings-status">{sigStatus}</span>}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="prefs-note">Add a mail account first to edit signatures.</p>
              )}
              </div>

              <div className="prefs-card">
                <div className="prefs-card-head">
                  <h3 className="prefs-card-title">Email Templates ({templates.length})</h3>
                  <div className="tpl-io-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={templates.length === 0}
                      onClick={() => {
                        const blob = new Blob([JSON.stringify(templates, null, 2)], {
                          type: "application/json;charset=utf-8",
                        });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "amalgative-mail-templates.json";
                        a.click();
                        URL.revokeObjectURL(url);
                        setTplStatus(`Exported ${templates.length} template(s).`);
                      }}
                    >
                      Export .json
                    </button>
                    <label className="btn" style={{ cursor: "pointer" }}>
                      Import .json
                      <input
                        type="file"
                        accept=".json,application/json"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const file = e.currentTarget.files?.[0];
                          e.currentTarget.value = "";
                          if (!file) return;
                          void file.text().then((txt) => {
                            try {
                              const parsed = JSON.parse(txt) as unknown;
                              if (!Array.isArray(parsed)) {
                                setTplStatus("Invalid template file (expected JSON array).");
                                return;
                              }
                              const existingNames = new Set(
                                templates.map((t) => t.name.toLowerCase()),
                              );
                              const added: EmailTemplate[] = [];
                              for (const item of parsed) {
                                if (
                                  !item ||
                                  typeof item !== "object" ||
                                  typeof (item as EmailTemplate).name !== "string" ||
                                  typeof (item as EmailTemplate).body !== "string"
                                ) {
                                  continue;
                                }
                                const nm = (item as EmailTemplate).name.trim();
                                if (!nm || existingNames.has(nm.toLowerCase())) continue;
                                existingNames.add(nm.toLowerCase());
                                const cat =
                                  typeof (item as EmailTemplate).category === "string"
                                    ? (item as EmailTemplate).category?.trim()
                                    : "";
                                added.push({
                                  id: `tpl-${Date.now()}-${added.length}`,
                                  name: nm,
                                  subject:
                                    typeof (item as EmailTemplate).subject === "string"
                                      ? (item as EmailTemplate).subject
                                      : "",
                                  body: (item as EmailTemplate).body,
                                  ...(cat ? { category: cat } : {}),
                                });
                              }
                              if (added.length > 0) {
                                const next = [...templates, ...added];
                                saveEmailTemplatesPref(next);
                                setTemplates(next);
                              }
                              setTplStatus(
                                added.length > 0
                                  ? `Imported ${added.length} template(s).`
                                  : "No new templates found to import.",
                              );
                            } catch (err) {
                              setTplStatus(`Import failed: ${String(err)}`);
                            }
                          });
                        }}
                      />
                    </label>
                  </div>
                </div>
                {tplStatus && <p className="prefs-note" style={{ marginBottom: 6 }}>{tplStatus}</p>}
              <div className="sig-editor">
                {templates.length > 0 && (
                  <>
                    <input
                      type="search"
                      className="prefs-search-input"
                      aria-label="Filter email templates"
                      placeholder="Filter templates by name, category, or subject…"
                      value={tplSearch}
                      onChange={(e) => setTplSearch(e.currentTarget.value)}
                      style={{ width: "100%", marginBottom: 6 }}
                    />
                    <div className="sig-tabs" role="tablist">
                      {templates
                        .filter((tpl) => {
                          const q = tplSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            tpl.name.toLowerCase().includes(q) ||
                            tpl.subject.toLowerCase().includes(q) ||
                            (tpl.category ?? "").toLowerCase().includes(q)
                          );
                        })
                        .map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            role="tab"
                            aria-selected={editingTplId === tpl.id}
                            className={`sig-tab${editingTplId === tpl.id ? " on" : ""}`}
                            onClick={() => {
                              setEditingTplId(tpl.id);
                              setTplName(tpl.name);
                              setTplSubject(tpl.subject);
                              setTplCategory(tpl.category ?? "");
                              setTplBody(tpl.body);
                            }}
                          >
                            {tpl.category ? `[${tpl.category}] ${tpl.name}` : tpl.name}
                          </button>
                        ))}
                    </div>
                  </>
                )}
                <div className="sig-fields">
                  <div className="tpl-meta-row">
                    <input
                      type="text"
                      placeholder="Template name"
                      value={tplName}
                      onChange={(e) => setTplName(e.currentTarget.value)}
                    />
                    <input
                      type="text"
                      placeholder="Category (optional)"
                      value={tplCategory}
                      onChange={(e) => setTplCategory(e.currentTarget.value)}
                    />
                  </div>
                  <input
                    type="text"
                    placeholder="Default subject (optional)"
                    value={tplSubject}
                    onChange={(e) => setTplSubject(e.currentTarget.value)}
                  />
                  <textarea
                    rows={3}
                    placeholder="Template body…"
                    value={tplBody}
                    onChange={(e) => setTplBody(e.currentTarget.value)}
                  />
                  <div className="sig-actions">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!tplName.trim()}
                      onClick={() => {
                        const cleanName = tplName.trim();
                        const cleanCat = tplCategory.trim();
                        if (!cleanName) return;
                        const next = editingTplId
                          ? templates.map((t) =>
                              t.id === editingTplId
                                ? {
                                    ...t,
                                    name: cleanName,
                                    subject: tplSubject,
                                    body: tplBody,
                                    ...(cleanCat ? { category: cleanCat } : { category: undefined }),
                                  }
                                : t,
                            )
                          : [
                              ...templates,
                              {
                                id: `tpl-${Date.now()}`,
                                name: cleanName,
                                subject: tplSubject,
                                body: tplBody,
                                ...(cleanCat ? { category: cleanCat } : {}),
                              },
                            ];
                        saveEmailTemplatesPref(next);
                        setTemplates(next);
                        setEditingTplId(null);
                        setTplName("");
                        setTplSubject("");
                        setTplCategory("");
                        setTplBody("");
                      }}
                    >
                      {editingTplId ? "Update template" : "Add template"}
                    </button>
                    {editingTplId && (
                      <>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setEditingTplId(null);
                            setTplName("");
                            setTplSubject("");
                            setTplCategory("");
                            setTplBody("");
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() => {
                            const next = templates.filter((t) => t.id !== editingTplId);
                            saveEmailTemplatesPref(next);
                            setTemplates(next);
                            setEditingTplId(null);
                            setTplName("");
                            setTplSubject("");
                            setTplCategory("");
                            setTplBody("");
                          }}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
              </div>

              <div className="prefs-card">
                <div className="prefs-card-head">
                  <h3 className="prefs-card-title">Previous Recipients ({prevRecipients.length})</h3>
                  {prevRecipients.length > 0 && (
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => {
                        void clearPreviousRecipients(null).then(() => setPrevRecipients([]));
                      }}
                    >
                      Clear All
                    </button>
                  )}
                </div>
                {prevRecipients.length === 0 ? (
                  <p className="prefs-note">No saved recipients yet.</p>
                ) : (
                  prevRecipients.slice(0, 20).map((pr) => (
                    <div key={pr.addr} className="prefs-list-row">
                      <span>{pr.name ? `${pr.name} <${pr.addr}>` : pr.addr}</span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void clearPreviousRecipients(pr.addr).then(() =>
                            setPrevRecipients((prev) => prev.filter((x) => x.addr !== pr.addr)),
                          );
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "rules" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <div className="ar-header-row" style={{ marginBottom: 8 }}>
                  <h3 className="prefs-card-title" style={{ margin: 0 }}>Active Rules</h3>
                  <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                    <input
                      ref={rulesImportRef}
                      type="file"
                      accept=".json,application/json"
                      hidden
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0];
                        e.currentTarget.value = "";
                        if (!file) return;
                        void file.text().then(async (txt) => {
                          try {
                            const parsed = JSON.parse(txt) as unknown;
                            if (!Array.isArray(parsed)) throw new Error("Expected a JSON array of rules.");
                            let count = 0;
                            for (const raw of parsed) {
                              const r = raw as Record<string, unknown>;
                              if (!r.name || !Array.isArray(r.conditions) || !Array.isArray(r.actions)) continue;
                              await callHost("save_rule", {
                                rule: {
                                  id: null,
                                  name: String(r.name),
                                  enabled: r.enabled !== false,
                                  sortOrder: Number(r.sortOrder ?? count),
                                  matchMode: r.matchMode === "any" ? "any" : "all",
                                  conditions: r.conditions,
                                  actions: r.actions,
                                },
                              });
                              count += 1;
                            }
                            const refreshed = await callHost<Rule[]>("list_rules");
                            if (refreshed) setRules(refreshed);
                            setRuleStatus(`Imported ${count} rule(s).`);
                          } catch (err) {
                            setRuleStatus(`Import failed: ${String(err)}`);
                          }
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => rulesImportRef.current?.click()}
                    >
                      Import .json
                    </button>
                    {rules.length > 0 && (
                      <>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            const blob = new Blob([JSON.stringify(rules, null, 2)], { type: "application/json" });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = "amalgative-mail-rules.json";
                            a.click();
                            URL.revokeObjectURL(url);
                            setRuleStatus(`Exported ${rules.length} rule(s).`);
                          }}
                        >
                          Export .json
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            const allOn = rules.every((r) => r.enabled);
                            void Promise.all(
                              rules.map((r) =>
                                callHost("save_rule", {
                                  rule: { ...r, id: Number(r.id), enabled: !allOn },
                                }),
                              ),
                            ).then(async () => {
                              const refreshed = await callHost<Rule[]>("list_rules");
                              if (refreshed) setRules(refreshed);
                              setRuleStatus(allOn ? "Disabled all rules." : "Enabled all rules.");
                            });
                          }}
                        >
                          {rules.every((r) => r.enabled) ? "Disable All" : "Enable All"}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              {rules.length === 0 ? (
                <p className="prefs-note">No mail rules yet.</p>
              ) : (() => {
                const rq = ruleSearch.trim().toLowerCase();
                const filteredRules = rules.filter((r) => {
                  if (ruleStatusFilter === "enabled" && !r.enabled) return false;
                  if (ruleStatusFilter === "disabled" && r.enabled) return false;
                  if (!rq) return true;
                  const hay = [
                    r.name,
                    ...r.conditions.map((c) => `${c.kind} ${"value" in c ? c.value : ""}`),
                    ...r.actions.map((a) => a.kind),
                  ]
                    .join(" ")
                    .toLowerCase();
                  return hay.includes(rq);
                });
                return (
                  <>
                    <div className="rules-filter-row">
                      <input
                        type="search"
                        className="prefs-search-input"
                        aria-label="Filter rules"
                        placeholder="Filter rules by name, condition, or action…"
                        value={ruleSearch}
                        onChange={(e) => setRuleSearch(e.currentTarget.value)}
                      />
                      {(
                        [
                          ["all", "All"],
                          ["enabled", "Enabled"],
                          ["disabled", "Disabled"],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={`qf-pill${ruleStatusFilter === id ? " active" : ""}`}
                          onClick={() => setRuleStatusFilter(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {filteredRules.length === 0 ? (
                      <p className="prefs-note">No rules match this filter.</p>
                    ) : (
                      filteredRules.map((r) => {
                        const origIdx = rules.findIndex((x) => x.id === r.id);
                        return (
                          <div key={String(r.id)} className="prefs-list-row">
                            <label style={{ display: "inline-flex", alignItems: "center", gap: 7, flex: "1 1 auto", minWidth: 0 }}>
                              <input
                                type="checkbox"
                                checked={r.enabled}
                                onChange={(e) => {
                                  const on = e.currentTarget.checked;
                                  void callHost("save_rule", {
                                    rule: { ...r, id: Number(r.id), enabled: on },
                                  }).then(() => {
                                    setRules((prev) =>
                                      prev.map((x) => (x.id === r.id ? { ...x, enabled: on } : x)),
                                    );
                                  });
                                }}
                              />
                              <span style={{ opacity: r.enabled ? 1 : 0.55 }}>{r.name}</span>
                            </label>
                            <div style={{ display: "inline-flex", gap: 4 }}>
                              <button
                                type="button"
                                className="btn"
                                disabled={origIdx <= 0}
                                title="Move up"
                                onClick={() => {
                                  const prev = rules[origIdx - 1]!;
                                  void Promise.all([
                                    callHost("save_rule", { rule: { ...r, id: Number(r.id), sortOrder: prev.sortOrder } }),
                                    callHost("save_rule", { rule: { ...prev, id: Number(prev.id), sortOrder: r.sortOrder } }),
                                  ]).then(async () => {
                                    const refreshed = await callHost<Rule[]>("list_rules");
                                    if (refreshed) setRules(refreshed);
                                  });
                                }}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="btn"
                                disabled={origIdx >= rules.length - 1}
                                title="Move down"
                                onClick={() => {
                                  const next = rules[origIdx + 1]!;
                                  void Promise.all([
                                    callHost("save_rule", { rule: { ...r, id: Number(r.id), sortOrder: next.sortOrder } }),
                                    callHost("save_rule", { rule: { ...next, id: Number(next.id), sortOrder: r.sortOrder } }),
                                  ]).then(async () => {
                                    const refreshed = await callHost<Rule[]>("list_rules");
                                    if (refreshed) setRules(refreshed);
                                  });
                                }}
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                className="btn"
                                title="Dry-run this rule against recent messages"
                                onClick={() => {
                                  setRuleStatus(`Dry-running “${r.name}”…`);
                                  setRulePreview(null);
                                  void previewRuleMatches(
                                    {
                                      id: Number(r.id),
                                      name: r.name,
                                      enabled: r.enabled,
                                      sortOrder: r.sortOrder,
                                      matchMode: r.matchMode === "any" ? "any" : "all",
                                      conditions: r.conditions as unknown as Record<string, unknown>[],
                                      actions: r.actions as unknown as Record<string, unknown>[],
                                    },
                                    exportMbId ? Number(exportMbId) : null,
                                    200,
                                  )
                                    .then((res) => {
                                      setRulePreview({
                                        name: r.name,
                                        scanned: res.scanned,
                                        matched: res.matched,
                                        sampleSubjects: res.sampleSubjects,
                                      });
                                      setRuleStatus(
                                        `Dry-run “${r.name}”: ${String(res.matched)} of ${String(res.scanned)} matched.`,
                                      );
                                    })
                                    .catch((e) => setRuleStatus(String(e)));
                                }}
                              >
                                Dry-Run
                              </button>
                              <button
                                type="button"
                                className="btn"
                                title="Duplicate rule"
                                onClick={() => {
                                  void callHost("save_rule", {
                                    rule: {
                                      ...r,
                                      id: null,
                                      name: `${r.name} (Copy)`,
                                      sortOrder: rules.length,
                                    },
                                  }).then(async () => {
                                    const refreshed = await callHost<Rule[]>("list_rules");
                                    if (refreshed) setRules(refreshed);
                                    setRuleStatus(`Duplicated "${r.name}".`);
                                  });
                                }}
                              >
                                Duplicate
                              </button>
                              <button
                                type="button"
                                className="btn danger"
                                onClick={() => {
                                  void callHost<boolean>("delete_rule", {
                                    ruleId: Number(r.id),
                                  }).then((ok) => {
                                    if (ok) {
                                      setRules((prev) => prev.filter((x) => x.id !== r.id));
                                    }
                                  });
                                }}
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </>
                );
              })()}
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 10 }}>Add Rule</h3>
                <div className="prefs-form">
                  <label className="prefs-label" htmlFor="rule-name">Rule name:</label>
                  <div className="prefs-control full">
                    <input
                      id="rule-name"
                      type="text"
                      placeholder="e.g. Archive newsletters"
                      value={ruleName}
                      onChange={(e) => setRuleName(e.target.value)}
                    />
                  </div>
                  <label className="prefs-label" htmlFor="rule-field">Condition:</label>
                  <div className="prefs-control">
                    <select
                      id="rule-field"
                      value={ruleField}
                      onChange={(e) => setRuleField(e.target.value as "from" | "subject")}
                    >
                      <option value="from">From contains</option>
                      <option value="subject">Subject contains</option>
                    </select>
                  </div>
                  <label className="prefs-label" htmlFor="rule-match">Match text:</label>
                  <div className="prefs-control full">
                    <input
                      id="rule-match"
                      type="text"
                      placeholder="e.g. newsletter@example.com"
                      value={ruleMatch}
                      onChange={(e) => setRuleMatch(e.target.value)}
                    />
                  </div>
                  <label className="prefs-label" htmlFor="rule-action">Action:</label>
                  <div className="prefs-control">
                    <select
                      id="rule-action"
                      value={ruleAction}
                      onChange={(e) =>
                        setRuleAction(
                          e.target.value as "delete" | "markRead" | "flag" | "markJunk",
                        )
                      }
                    >
                      <option value="markRead">Mark Read</option>
                      <option value="flag">Flag</option>
                      <option value="markJunk">Mark Junk</option>
                      <option value="delete">Move to Trash</option>
                    </select>
                  </div>
                  <span className="prefs-label" />
                  <div className="prefs-control am-inline">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (!ruleMatch.trim()) {
                          setRuleStatus("Enter match text to test");
                          return;
                        }
                        const condition =
                          ruleField === "from"
                            ? ({ kind: "from", value: ruleMatch.trim() } as const)
                            : ({ kind: "subject", value: ruleMatch.trim() } as const);
                        const action = { kind: ruleAction } as const;
                        setRuleStatus("Testing rule…");
                        void previewRuleMatches(
                          {
                            id: null,
                            name: ruleName.trim() || "Preview",
                            enabled: true,
                            sortOrder: rules.length + 1,
                            matchMode: "all",
                            conditions: [condition],
                            actions: [action],
                          },
                          exportMbId ? Number(exportMbId) : null,
                          200,
                        )
                          .then((res) => {
                            setRulePreview({
                              name: ruleName.trim() || "New Rule Preview",
                              scanned: res.scanned,
                              matched: res.matched,
                              sampleSubjects: res.sampleSubjects,
                            });
                            if (res.matched === 0) {
                              setRuleStatus(`0 of ${String(res.scanned)} recent message(s) matched.`);
                            } else {
                              setRuleStatus(
                                `Matches ${String(res.matched)} of ${String(res.scanned)} recent message(s).`,
                              );
                            }
                          })
                          .catch((e) => setRuleStatus(String(e)));
                      }}
                    >
                      Test rule
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => {
                        if (!ruleName.trim() || !ruleMatch.trim()) {
                          setRuleStatus("Enter rule name and match text");
                          return;
                        }
                        const condition =
                          ruleField === "from"
                            ? ({ kind: "from", value: ruleMatch.trim() } as const)
                            : ({ kind: "subject", value: ruleMatch.trim() } as const);
                        const action = { kind: ruleAction } as const;
                        void callHost<number>("save_rule", {
                          rule: {
                            id: null,
                            name: ruleName.trim(),
                            enabled: true,
                            sortOrder: rules.length + 1,
                            matchMode: "all",
                            conditions: [condition],
                            actions: [action],
                          },
                        })
                          .then(() => callHost<Rule[]>("list_rules"))
                          .then((next) => {
                            if (next) setRules(next);
                            setRuleName("");
                            setRuleMatch("");
                            setRuleStatus("Rule saved");
                          })
                          .catch((e) => setRuleStatus(String(e)));
                      }}
                    >
                      Add rule
                    </button>
                    {ruleStatus && <span className="settings-status">{ruleStatus}</span>}
                    {rulePreview && (
                      <div className="rule-preview-card" role="region" aria-label="Rule dry-run preview">
                        <div className="rule-preview-hdr">
                          <strong>
                            Dry-Run: {rulePreview.name} — {rulePreview.matched} / {rulePreview.scanned} matched
                          </strong>
                          <button
                            type="button"
                            className="tasks-link-btn"
                            onClick={() => setRulePreview(null)}
                          >
                            Dismiss
                          </button>
                        </div>
                        {rulePreview.sampleSubjects.length > 0 ? (
                          <ul className="rule-preview-list">
                            {rulePreview.sampleSubjects.slice(0, 8).map((subj, idx) => (
                              <li key={idx}>{subj || "(No subject)"}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="prefs-note" style={{ margin: "4px 0 0" }}>
                            No matching messages in the scanned sample.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Run Rules on Folder</h3>
              <div className="settings-inline-form">
                <select
                  aria-label="Folder to run rules on"
                  value={exportMbId}
                  onChange={(e) => setExportMbId(e.currentTarget.value)}
                >
                  {exportMbList.length === 0 ? (
                    <option value="">No mailboxes</option>
                  ) : (
                    exportMbList.map((mb) => (
                      <option key={mb.id} value={String(mb.id)}>
                        {mb.name}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!exportMbId || rules.length === 0}
                  onClick={() => {
                    const id = Number(exportMbId);
                    if (!Number.isFinite(id)) return;
                    setRuleStatus("Running rules…");
                    void runRulesOnMailbox(id)
                      .then((rep) => {
                        setRuleStatus(
                          `Scanned ${String(rep.scanned)} message(s) in ${rep.mailboxName}: ${String(rep.matched)} matched.`,
                        );
                        onSettingsRestored?.();
                      })
                      .catch((e) => setRuleStatus(String(e)));
                  }}
                >
                  Run Now
                </button>
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Blocked Senders</h3>
              <div className="blocked-senders-add">
                <input
                  type="text"
                  placeholder="sender@example.com or domain.com"
                  value={blockInput}
                  onChange={(e) => setBlockInput(e.currentTarget.value)}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const addr = blockInput.trim();
                    if (!addr) return;
                    void callHost<number>("save_rule", {
                      rule: {
                        id: null,
                        name: `Block ${addr}`,
                        enabled: true,
                        sortOrder: 100,
                        matchMode: "all",
                        conditions: [{ kind: "from", value: addr }],
                        actions: [{ kind: "markJunk" }],
                      },
                    })
                      .then(() => {
                        setBlockInput("");
                        setRuleStatus(`Blocked ${addr}.`);
                        void callHost<Rule[]>("list_rules").then((rows) => {
                          if (Array.isArray(rows)) setRules(rows);
                        });
                      })
                      .catch((e) => setRuleStatus(String(e)));
                  }}
                >
                  Block
                </button>
              </div>
              {(() => {
                const blocked = rules.filter(
                  (r) =>
                    r.name.startsWith("Block ") &&
                    r.actions.some((a) => a.kind === "markJunk"),
                );
                return blocked.length === 0 ? (
                  <p className="prefs-note">No blocked senders.</p>
                ) : (
                  blocked.map((r) => (
                    <div key={`blk-${String(r.id)}`} className="prefs-list-row">
                      <span>{r.name.replace(/^Block\s+/, "")}</span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void callHost<boolean>("delete_rule", {
                            ruleId: Number(r.id),
                          }).then((ok) => {
                            if (ok) {
                              setRules((prev) => prev.filter((x) => x.id !== r.id));
                            }
                          });
                        }}
                      >
                        Unblock
                      </button>
                    </div>
                  ))
                );
              })()}
              </div>
            </div>
          )}

          {tab === "ai" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 10 }}>AI Assistant Policy</h3>
                <div className="prefs-form">
                <span className="prefs-label">AI Assistant:</span>
                <div className="prefs-control">
                  <label className="prefs-check">
                    <input
                      type="checkbox"
                      checked={aiSettings.enabled}
                      onChange={(e) => {
                        const next = e.target.checked;
                        onSetAiEnabled(next);
                        const updated = { ...aiSettings, enabled: next };
                        setAiSettings(updated);
                        void saveAiSettings(updated).catch(() => undefined);
                      }}
                    />
                    <span>Enable optional AI features</span>
                  </label>
                </div>

                <label className="prefs-label" htmlFor="ai-egress">
                  Egress policy:
                </label>
                <div className="prefs-control">
                  <select
                    id="ai-egress"
                    value={aiSettings.egressMode}
                    onChange={(e) => setAiSettings({ ...aiSettings, egressMode: e.target.value })}
                  >
                    <option value="local-only">local-only</option>
                    <option value="configured">configured</option>
                    <option value="open">open</option>
                  </select>
                </div>

                <label className="prefs-label" htmlFor="ai-cap">
                  Monthly cap (USD):
                </label>
                <div className="prefs-control">
                  <input
                    id="ai-cap"
                    type="text"
                    placeholder="Optional e.g. 25.00"
                    value={aiCapUsd}
                    onChange={(e) => setAiCapUsd(e.target.value)}
                  />
                </div>

                <span className="prefs-label top">Features:</span>
                <div className="prefs-control full">
                  <div className="s-feature-grid">
                    {(
                      [
                        ["summarise", "Summarise thread"],
                        ["draftReply", "Draft reply"],
                        ["extract", "Extract items"],
                        ["semanticFind", "Semantic find"],
                        ["triage", "Triage inbox"],
                        ["schedule", "Meeting schedule"],
                      ] as const
                    ).map(([k, label]) => (
                      <label key={k} className="prefs-check">
                        <input
                          type="checkbox"
                          checked={aiSettings.features[k]}
                          onChange={(e) =>
                            setAiSettings({
                              ...aiSettings,
                              features: { ...aiSettings.features, [k]: e.target.checked },
                            })
                          }
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                  <div className="settings-form-actions">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => {
                        const capMicros = aiCapUsd.trim()
                          ? Math.round(Number(aiCapUsd.trim()) * 1_000_000)
                          : null;
                        if (capMicros !== null && (!Number.isFinite(capMicros) || capMicros < 0)) {
                          setAiStatus("Invalid spend cap");
                          return;
                        }
                        const next: AiSettingsDraft = {
                          ...aiSettings,
                          monthlyCapMicros: capMicros,
                        };
                        void saveAiSettings(next)
                          .then(() => {
                            setAiSettings(next);
                            setAiStatus("AI settings saved");
                          })
                          .catch((e) => setAiStatus(String(e)));
                      }}
                    >
                      Save AI Settings
                    </button>
                    {aiStatus && <span className="settings-status">{aiStatus}</span>}
                  </div>
                  {usage && (
                    <p className="prefs-note">
                      30-day usage: {String(usage.requestCount)} requests ·{" "}
                      {String(usage.monthInputTokens)} in / {String(usage.monthOutputTokens)} out
                      tokens · ${(Number(usage.monthCostMicros) / 1_000_000).toFixed(4)}
                    </p>
                  )}
                </div>
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Provider Profiles</h3>
              {profiles.map((p) => (
                <div key={String(p.id)} className="prefs-list-row">
                  <span>
                    {p.name} ({p.kind}: {p.model}) {p.isLocal ? "[local]" : "[hosted]"}
                  </span>
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => {
                      void deleteProviderProfile(Number(p.id)).then(() =>
                        setProfiles((prev) => prev.filter((x) => x.id !== p.id)),
                      );
                    }}
                  >
                    Delete
                  </button>
                </div>
              ))}
              <div className="settings-form-grid">
                <input
                  type="text"
                  placeholder="Profile name"
                  value={profName}
                  onChange={(e) => setProfName(e.target.value)}
                />
                <select
                  value={profKind}
                  onChange={(e) =>
                    setProfKind(e.target.value as "local" | "anthropic" | "openai-compatible")
                  }
                >
                  <option value="local">local</option>
                  <option value="anthropic">anthropic</option>
                  <option value="openai-compatible">openai-compatible</option>
                </select>
                <input
                  type="text"
                  placeholder="Model"
                  value={profModel}
                  onChange={(e) => setProfModel(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Base URL (optional)"
                  value={profUrl}
                  onChange={(e) => setProfUrl(e.target.value)}
                />
                <div className="settings-form-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void saveProviderProfile({
                        id: null,
                        name: profName || "default",
                        kind: profKind,
                        model: profModel,
                        baseUrl: profUrl.trim() || null,
                        secretHandle: null,
                        isDefault: profiles.length === 0,
                      })
                        .then(() => loadProviderProfiles())
                        .then((next) => {
                          setProfiles(next);
                          setProfName("");
                          setProfUrl("");
                        })
                        .catch((e) => setAiStatus(String(e)));
                    }}
                  >
                    Add Profile
                  </button>
                </div>
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>MCP Servers</h3>
              {mcpServers.map((m) => (
                <div key={String(m.id)} className="prefs-list-row">
                  <span>
                    {m.name} ({m.transport}) — {m.state}
                  </span>
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => {
                      void deleteMcpServer(Number(m.id)).then(() =>
                        setMcpServers((prev) => prev.filter((x) => x.id !== m.id)),
                      );
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div className="settings-form-grid">
                <input
                  type="text"
                  placeholder="Server name (e.g. github)"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Command (stdio)"
                  value={mcpCmd}
                  onChange={(e) => setMcpCmd(e.target.value)}
                />
                <div className="settings-form-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void saveMcpServer({
                        id: null,
                        name: mcpName.trim(),
                        transport: "stdio",
                        configJson: JSON.stringify({
                          command: mcpCmd.trim(),
                          args: [],
                          env: {},
                        }),
                        enabled: true,
                      })
                        .then(() => loadMcpServers())
                        .then((next) => {
                          setMcpServers(next);
                          setMcpName("");
                          setMcpCmd("");
                          setMcpStatus("MCP server saved");
                        })
                        .catch((e) => setMcpStatus(String(e)));
                    }}
                  >
                    Add Server
                  </button>
                  {mcpStatus && <span className="settings-status">{mcpStatus}</span>}
                </div>
              </div>
              </div>
            </div>
          )}

          {tab === "data" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 10 }}>Local Storage &amp; Maintenance</h3>
              <div className="settings-stack storage-section">
                {storageInfo ? (
                  <>
                    <div className="storage-grid">
                      <div className="storage-card">
                        <span className="storage-lbl">Total Disk Usage</span>
                        <strong>{(storageInfo.totalBytes / (1024 * 1024)).toFixed(2)} MB</strong>
                      </div>
                      <div className="storage-card">
                        <span className="storage-lbl">SQLite DB + WAL</span>
                        <strong>
                          {((storageInfo.dbBytes + storageInfo.walBytes) / (1024 * 1024)).toFixed(2)} MB
                        </strong>
                      </div>
                      <div className="storage-card">
                        <span className="storage-lbl">Blob Store ({storageInfo.blobFiles} files)</span>
                        <strong>{(storageInfo.blobBytes / (1024 * 1024)).toFixed(2)} MB</strong>
                      </div>
                      <div className="storage-card">
                        <span className="storage-lbl">Items</span>
                        <strong>
                          {storageInfo.messageCount} mail · {storageInfo.attachmentCount} att ·{" "}
                          {storageInfo.eventCount} cal · {storageInfo.contactCount} ppl
                        </strong>
                      </div>
                    </div>
                    {storageInfo.accounts.length > 0 && (
                      <div className="storage-accts">
                        {storageInfo.accounts.map((a) => (
                          <div key={a.accountId} className="prefs-list-row">
                            <span>
                              <strong>{a.displayName}</strong> ({a.email})
                            </span>
                            <span>
                              {a.messageCount} msgs · {(a.attachmentBytes / (1024 * 1024)).toFixed(1)} MB
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="prefs-note">Calculating local storage usage…</p>
                )}
                <div className="settings-inline-form">
                  <button
                    type="button"
                    className="btn"
                    disabled={storageBusy}
                    onClick={() => {
                      setStorageBusy(true);
                      setStorageNote("");
                      void compactStorageDb()
                        .then((r) => {
                          setStorageNote(r.detail);
                          return getStorageBreakdown();
                        })
                        .then((info) => setStorageInfo(info))
                        .catch((e) => setStorageNote(`Error: ${String(e)}`))
                        .finally(() => setStorageBusy(false));
                    }}
                  >
                    Compact Database (VACUUM)
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={storageBusy}
                    onClick={() => {
                      setStorageBusy(true);
                      setStorageNote("");
                      void sweepOrphanBlobs()
                        .then((r) => {
                          setStorageNote(r.detail);
                          return getStorageBreakdown();
                        })
                        .then((info) => setStorageInfo(info))
                        .catch((e) => setStorageNote(`Error: ${String(e)}`))
                        .finally(() => setStorageBusy(false));
                    }}
                  >
                    Sweep Orphan Blobs
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={storageBusy}
                    onClick={() => {
                      void getStorageBreakdown().then((info) => setStorageInfo(info));
                    }}
                  >
                    Refresh
                  </button>
                </div>
                {storageNote && <p className="prefs-note">{storageNote}</p>}
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>{t("settings-import-export")}</h3>
              <div className="settings-stack">
                <div className="settings-inline-form">
                  <input
                    type="text"
                    placeholder="Local .mbox file or folder path"
                    value={mboxInput}
                    onChange={(e) => setMboxInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void pickLocalPath("file", "Select .mbox archive or folder").then((p) => {
                        if (p) setMboxInput(p);
                      });
                    }}
                  >
                    Browse…
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      if (!mboxInput.trim()) return;
                      void importMboxPath(mboxInput.trim(), null)
                        .then((r) =>
                          setImportStatus(
                            `Imported ${String(r.imported)} message(s) into ${r.mailboxName} (${String(r.skippedDuplicates)} duplicates skipped).`,
                          ),
                        )
                        .catch((e) => setImportStatus(String(e)));
                    }}
                  >
                    Import .mbox
                  </button>
                </div>
                <div className="settings-inline-form">
                  <input
                    type="text"
                    placeholder="Thunderbird profile directory"
                    value={tbInput}
                    onChange={(e) => setTbInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void pickLocalPath("dir", "Select Thunderbird profile folder").then((p) => {
                        if (p) setTbInput(p);
                      });
                    }}
                  >
                    Browse…
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      if (!tbInput.trim()) return;
                      void importThunderbirdProfile(tbInput.trim())
                        .then((r) =>
                          setImportStatus(
                            `Imported ${String(r.imported)} Thunderbird message(s) (${String(r.skippedDuplicates)} duplicates skipped).`,
                          ),
                        )
                        .catch((e) => setImportStatus(String(e)));
                    }}
                  >
                    Import Thunderbird
                  </button>
                </div>
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Contacts (vCard 4.0)</h3>
              <div className="settings-stack">
                <div className="settings-form-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void exportContactsVcard()
                        .then((vc) => {
                          setVcardInput(vc);
                          setImportStatus(
                            `Exported contacts as vCard 4.0 (${String(vc.length)} bytes).`,
                          );
                        })
                        .catch((e) => setImportStatus(String(e)));
                    }}
                  >
                    Export vCard 4.0
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      if (!vcardInput.trim()) return;
                      void importContactsVcard(vcardInput)
                        .then((n) => setImportStatus(`Imported ${String(n)} vCard contact(s).`))
                        .catch((e) => setImportStatus(String(e)));
                    }}
                  >
                    Import vCard text
                  </button>
                </div>
                <textarea
                  className="s-sig"
                  rows={3}
                  placeholder="Paste vCard (.vcf) content here or click Export vCard 4.0"
                  value={vcardInput}
                  onChange={(e) => setVcardInput(e.target.value)}
                />
                {importStatus && <p className="prefs-note">{importStatus}</p>}
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Export Mailbox (.mbox)</h3>
              <div className="settings-stack">
                <div className="settings-inline-form">
                  <select
                    aria-label="Mailbox to export"
                    value={exportMbId}
                    onChange={(e) => setExportMbId(e.currentTarget.value)}
                  >
                    {exportMbList.length === 0 ? (
                      <option value="">No mailboxes</option>
                    ) : (
                      exportMbList.map((mb) => (
                        <option key={mb.id} value={String(mb.id)}>
                          {mb.name}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    disabled={!exportMbId}
                    onClick={() => {
                      const id = Number(exportMbId);
                      if (!Number.isFinite(id)) return;
                      void exportMailboxMbox(id, null)
                        .then((rep) =>
                          setImportStatus(
                            `Exported ${String(rep.exported)} message(s) from ${rep.mailboxName} to ${rep.path}.`,
                          ),
                        )
                        .catch((e) => setImportStatus(String(e)));
                    }}
                  >
                    Export .mbox
                  </button>
                </div>
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>Settings Backup &amp; Restore</h3>
              <div className="settings-stack">
                <div className="settings-form-actions">
                  <input
                    ref={backupInputRef}
                    type="file"
                    accept=".json,application/json"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void handleImportSettingsFile(file);
                    }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleExportSettingsJson()}
                  >
                    Export Settings (.json)
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => backupInputRef.current?.click()}
                  >
                    Import Settings (.json)
                  </button>
                </div>
                {backupStatus && <p className="prefs-note">{backupStatus}</p>}
              </div>
              </div>
            </div>
          )}

          {tab === "dav" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 8 }}>CalDAV &amp; CardDAV Sync</h3>
              <div className="settings-stack">
                <div className="dav-presets">
                  {[
                    { label: "iCloud", url: "https://caldav.icloud.com/", kind: "caldav" as const },
                    { label: "Fastmail", url: "https://caldav.fastmail.com/", kind: "caldav" as const },
                    { label: "Google Calendar (CalDAV)", url: "https://apidata.googleusercontent.com/caldav/v2/", kind: "caldav" as const },
                    { label: "Google Contacts (CardDAV)", url: "https://www.googleapis.com/carddav/v1/principals/", kind: "carddav" as const },
                    { label: "Nextcloud", url: "https://cloud.example.com/remote.php/dav/", kind: "caldav" as const },
                    { label: ".ics Feed", url: "https://example.com/calendar.ics", kind: "caldav" as const },
                  ].map((pr) => (
                    <button
                      key={pr.label}
                      type="button"
                      className="btn ob-provider-pill"
                      onClick={() => {
                        setDavUrl(pr.url);
                        setDavKind(pr.kind);
                      }}
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
                <p className="prefs-note" style={{ margin: "2px 0 4px" }}>
                  Apple iCloud and Fastmail accounts automatically sync Calendars &amp; Contacts using
                  your app-specific password. Google blocks app passwords on CalDAV/CardDAV — for
                  Gmail accounts, paste Google Calendar&apos;s <em>Secret address in iCal format</em>{" "}
                  (<code>.ics</code>) URL below or import a <code>.vcf</code> export in Contacts.
                </p>
                <div className="settings-inline-form">
                  <input
                    type="text"
                    placeholder="CalDAV / CardDAV server or .ics URL"
                    value={davUrl}
                    onChange={(e) => setDavUrl(e.target.value)}
                  />
                </div>
                <div className="settings-inline-form">
                  <input
                    type="text"
                    placeholder="Username (email)"
                    value={davUser}
                    onChange={(e) => setDavUser(e.target.value)}
                  />
                  <input
                    type="password"
                    placeholder="App password"
                    value={davPass}
                    onChange={(e) => setDavPass(e.target.value)}
                  />
                </div>
                <div className="settings-inline-form">
                  <select
                    aria-label="DAV source type"
                    value={davKind}
                    onChange={(e) =>
                      setDavKind(e.currentTarget.value === "carddav" ? "carddav" : "caldav")
                    }
                  >
                    <option value="caldav">CalDAV / .ics</option>
                    <option value="carddav">CardDAV</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Label (e.g. Nextcloud Work)"
                    value={davName}
                    onChange={(e) => setDavName(e.target.value)}
                  />
                  <select
                    aria-label="Background sync interval"
                    value={String(davInterval)}
                    onChange={(e) => setDavInterval(Number(e.currentTarget.value))}
                  >
                    <option value="300">Every 5 min</option>
                    <option value="900">Every 15 min</option>
                    <option value="1800">Every 30 min</option>
                    <option value="3600">Every hour</option>
                  </select>
                </div>
                <label className="msgopt-item">
                  <input
                    type="checkbox"
                    checked={davEnabled}
                    onChange={(e) => setDavEnabled(e.currentTarget.checked)}
                  />
                  <span>Enable automatic two-way background sync</span>
                </label>
                {davDiscovered.length > 0 && (
                  <div className="dav-discovered-list" role="list" aria-label="Discovered collections">
                    {davDiscovered.map((col) => (
                      <div key={`${col.kind}-${col.url}`} className="dav-discovered-row" role="listitem">
                        <div>
                          <strong>{col.name}</strong>{" "}
                          <span className="shint">
                            ({col.kind === "carddav" ? "CardDAV" : "CalDAV"}
                            {col.readOnly ? ", read-only" : ""})
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn"
                          disabled={davBusy}
                          onClick={() => {
                            setDavBusy(true);
                            setDavStatus("");
                            void saveDavSource({
                              id: null,
                              kind: col.kind === "carddav" ? "carddav" : "caldav",
                              name: col.name,
                              url: col.url,
                              username: davUser.trim(),
                              password: davPass ? davPass : null,
                              intervalSecs: davInterval,
                              enabled: davEnabled,
                            })
                              .then(async (saved) => {
                                setDavStatus(`Subscribed to ${saved.name}.`);
                                setDavDiscovered((xs) => xs.filter((x) => x.url !== col.url));
                                const fresh = await listDavSources();
                                setDavSources(fresh);
                              })
                              .catch((e) => setDavStatus(String(e)))
                              .finally(() => setDavBusy(false));
                          }}
                        >
                          Subscribe
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="settings-form-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={davBusy || !davUrl.trim()}
                    onClick={() => {
                      setDavBusy(true);
                      setDavStatus("");
                      setDavDiscovered([]);
                      void discoverDavCollections(davUrl.trim(), "both", davUser.trim(), davPass)
                        .then((cols) => {
                          setDavDiscovered(cols);
                          setDavStatus(`Discovered ${cols.length} collection${cols.length === 1 ? "" : "s"}.`);
                        })
                        .catch((e) => setDavStatus(`Discovery failed: ${String(e)}`))
                        .finally(() => setDavBusy(false));
                    }}
                  >
                    Discover
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={davBusy || !davUrl.trim()}
                    onClick={() => {
                      setDavBusy(true);
                      setDavStatus("");
                      void saveDavSource({
                        id: null,
                        kind: davKind,
                        name: davName.trim(),
                        url: davUrl.trim(),
                        username: davUser.trim(),
                        password: davPass ? davPass : null,
                        intervalSecs: davInterval,
                        enabled: davEnabled,
                      })
                        .then(async (saved) => {
                          setDavName("");
                          setDavUrl("");
                          setDavUser("");
                          setDavPass("");
                          setDavSources(await listDavSources());
                          setDavStatus(`Saved auto-sync source “${saved.name}” (password stored in OS keyring).`);
                        })
                        .catch((e) => setDavStatus(String(e)))
                        .finally(() => setDavBusy(false));
                    }}
                  >
                    Save Auto-Sync Source
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={davBusy || !davUrl.trim()}
                    onClick={() => {
                      setDavBusy(true);
                      setDavStatus("");
                      void syncCaldavSource(davUrl.trim(), davUser.trim(), davPass)
                        .then((msg) => setDavStatus(msg))
                        .catch((e) => setDavStatus(String(e)))
                        .finally(() => {
                          setDavPass("");
                          setDavBusy(false);
                        });
                    }}
                  >
                    Sync CalDAV / .ics
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={davBusy || !davUrl.trim()}
                    onClick={() => {
                      setDavBusy(true);
                      setDavStatus("");
                      void syncCarddavSource(davUrl.trim(), davUser.trim(), davPass)
                        .then((msg) => setDavStatus(msg))
                        .catch((e) => setDavStatus(String(e)))
                        .finally(() => {
                          setDavPass("");
                          setDavBusy(false);
                        });
                    }}
                  >
                    Sync CardDAV
                  </button>
                </div>
                {davStatus && <p className="prefs-note">{davStatus}</p>}
                {davSources.length > 0 && (
                  <div className="dav-source-list">
                    {davSources.map((src) => (
                      <div key={src.id} className="dav-source-row">
                        <div className="dav-source-meta">
                          <strong>
                            {src.name} ({src.kind.toUpperCase()})
                          </strong>
                          <span>
                            {src.url} · every {Math.round(src.intervalSecs / 60)}m
                            {src.lastSyncAt
                              ? ` · synced ${new Date(src.lastSyncAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                              : " · not synced yet"}
                          </span>
                          {src.lastError && <span className="dav-source-err">{src.lastError}</span>}
                        </div>
                        <div className="dav-source-acts">
                          <button
                            type="button"
                            className="btn"
                            disabled={davBusy}
                            onClick={() => {
                              setDavBusy(true);
                              setDavStatus("");
                              void syncDavSourceNow(src.id)
                                .then(async (msg) => {
                                  setDavStatus(msg);
                                  setDavSources(await listDavSources());
                                })
                                .catch(async (e) => {
                                  setDavStatus(String(e));
                                  setDavSources(await listDavSources());
                                })
                                .finally(() => setDavBusy(false));
                            }}
                          >
                            Sync Now
                          </button>
                          <button
                            type="button"
                            className="btn danger"
                            disabled={davBusy}
                            onClick={() => {
                              void deleteDavSource(src.id).then(async () => {
                                setDavSources(await listDavSources());
                              });
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              </div>

              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 4 }}>Video Calls &amp; Chat</h3>
                <p className="prefs-card-desc">
                  Choose the default provider used by one-click <strong>Call</strong> buttons in Contacts, Mail, Calendar, and Compose. No extra accounts or background daemons required.
                </p>
                <div className="prefs-form">
                  <label className="prefs-label" htmlFor="set-video-prov">Default provider:</label>
                  <div className="prefs-control">
                    <select
                      id="set-video-prov"
                      value={videoProvider}
                      onChange={(e) => {
                        const next = e.target.value as VideoCallProvider;
                        setVideoProvider(next);
                        setVideoProviderPref(next);
                      }}
                    >
                      {VIDEO_CALL_PROVIDERS.map((vp) => (
                        <option key={vp.id} value={vp.id}>
                          {vp.label}
                        </option>
                      ))}
                    </select>
                    <span className="prefs-note">
                      {VIDEO_CALL_PROVIDERS.find((vp) => vp.id === videoProvider)?.hint}
                    </span>
                  </div>
                  {videoProvider === "custom" && (
                    <>
                      <label className="prefs-label" htmlFor="set-video-base">Custom base URL:</label>
                      <div className="prefs-control full">
                        <input
                          id="set-video-base"
                          type="text"
                          value={videoCustomBase}
                          placeholder="https://meet.yourdomain.com"
                          onChange={(e) => {
                            setVideoCustomBase(e.target.value);
                            setVideoCustomBasePref(e.target.value);
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === "updates" && (
            <div className="prefs-section-stack">
              <div className="prefs-card">
                <h3 className="prefs-card-title" style={{ marginBottom: 10 }}>{t("settings-updates")}</h3>
                <div className="prefs-form">
                  <span className="prefs-label">Version:</span>
              <div className="prefs-control">
                {appStoreBuild ? (
                  <p className="prefs-note">
                    Current version: <strong>v{__APP_VERSION__}</strong> · Updates are managed
                    automatically through the Mac App Store.
                  </p>
                ) : (
                  <>
                <label className="prefs-check">
                  <input
                    type="checkbox"
                    checked={autoCheckUpdates}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoCheckUpdates(next);
                      setAutoCheckUpdatesPref(next);
                    }}
                  />
                  <span>Automatically check for updates on launch</span>
                </label>
                <label className="prefs-check">
                  <input
                    type="checkbox"
                    checked={autoDownloadUpdates}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoDownloadUpdates(next);
                      setAutoDownloadUpdatesPref(next);
                    }}
                  />
                  <span>Automatically download AppImage updates in background</span>
                </label>
                {skippedVersion && (
                  <div className="prefs-inline-row">
                    <span className="prefs-note">Skipped version: v{skippedVersion}</span>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setSkippedUpdateVersionPref("");
                        setSkippedVersion("");
                      }}
                    >
                      Clear skipped
                    </button>
                  </div>
                )}
                <div className="prefs-inline-row">
                  <button
                    type="button"
                    className="btn"
                    disabled={updateChecking}
                    onClick={() => {
                      setUpdateErr("");
                      setUpdateChecking(true);
                      void checkForUpdates()
                        .then((r) => setUpdateResult(r))
                        .catch((e) => setUpdateErr(String(e)))
                        .finally(() => setUpdateChecking(false));
                    }}
                  >
                    {updateChecking ? "Checking…" : t("settings-check-updates")}
                  </button>
                  <span className="prefs-note">
                    Current version: <strong>v{__APP_VERSION__}</strong>
                    {updateResult ? (
                      <>
                        {" "}· Install: <strong>{updateResult.installMethod}</strong>
                      </>
                    ) : null}
                  </span>
                </div>
                {updateResult && (
                  <p className="prefs-note">
                    {updateResult.blockedReason
                      ? updateResult.blockedReason
                      : updateResult.updateAvailable
                        ? `Update v${updateResult.latestVersion ?? ""} available (${updateResult.mode})`
                        : `You’re up to date (v${updateResult.currentVersion}).`}
                  </p>
                )}
                {updateResult?.updateAvailable &&
                  updateResult.latestVersion &&
                  (updateResult.installMethod === "appimage" ||
                    updateResult.installMethod === "macos" ||
                    updateResult.installMethod === "windows") && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={updateBusy}
                    onClick={() => {
                      setUpdateBusy(true);
                      setUpdateApplyStatus("Downloading & verifying update…");
                      void applyAppimageUpdate(updateResult.latestVersion!)
                        .then(async (res) => {
                          setUpdateApplyStatus(
                            updateResult.installMethod === "appimage"
                              ? "Restarting into new version…"
                              : "Opening installer…",
                          );
                          await restartIntoUpdate(res.newPath);
                        })
                        .catch((e) => setUpdateApplyStatus(String(e)))
                        .finally(() => setUpdateBusy(false));
                    }}
                  >
                    {updateBusy
                      ? "Downloading…"
                      : updateResult.installMethod === "macos"
                        ? "Download & Open Installer"
                        : updateResult.installMethod === "windows"
                          ? "Download & Run Installer"
                          : "Update & Restart"}
                  </button>
                )}
                {updateResult?.updateAvailable && updateResult.upgradeHint && (
                  <div className="prefs-inline-row">
                    <code className="update-cmd-hint">{updateResult.upgradeHint}</code>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void navigator.clipboard?.writeText(updateResult.upgradeHint!).catch(() => undefined);
                        setUpdateApplyStatus("Upgrade command copied.");
                      }}
                    >
                      Copy
                    </button>
                  </div>
                )}
                {updateResult?.updateAvailable &&
                  !updateResult.upgradeHint &&
                  updateResult.installMethod !== "appimage" &&
                  updateResult.installMethod !== "macos" &&
                  updateResult.installMethod !== "windows" && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void openExternalUrl("https://github.com/amalgative/Mail/releases/latest")
                    }
                  >
                    Download from GitHub
                  </button>
                )}
                {updateResult?.releaseNotes && updateResult.updateAvailable && (
                  <pre className="update-notes-box">{updateResult.releaseNotes}</pre>
                )}
                {updateResult?.releaseNotes && !updateResult.updateAvailable && (
                  <details className="update-notes-details">
                    <summary className="prefs-note">Release notes</summary>
                    <pre className="update-notes-box">{updateResult.releaseNotes}</pre>
                  </details>
                )}
                {updateApplyStatus && <p className="prefs-note">{updateApplyStatus}</p>}
                  </>
                )}
              </div>

              {!appStoreBuild && (
                <>
              <span className="prefs-label">Desktop launcher:</span>
              <div className="prefs-control">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void installDesktopIntegration()
                      .then((ds) => setDesktopStatus(ds))
                      .catch((e) => setUpdateErr(String(e)));
                  }}
                >
                  {desktopStatus?.integrated && desktopStatus.execMatchesCurrent
                    ? "Launcher installed"
                    : t("settings-install-desktop")}
                </button>
                {updateErr && <p className="prefs-note">{updateErr}</p>}
              </div>
                </>
              )}
                </div>
              </div>
            </div>
          )}
            </div>
          </div>
        </div>

        <footer className="settings-footer">
          <span className="settings-esc-hint">Esc closes · Drag edges or corner to resize</span>
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </footer>

        <div
          className="settings-resize-e"
          aria-hidden="true"
          onPointerDown={(e) => startResize("e", e)}
        />
        <div
          className="settings-resize-s"
          aria-hidden="true"
          onPointerDown={(e) => startResize("s", e)}
        />
        <div
          className="settings-resize-se"
          title="Drag to resize · Double-click to reset size"
          aria-hidden="true"
          onPointerDown={(e) => startResize("se", e)}
          onDoubleClick={() => {
            setSettingsSize(null);
            setSettingsSizePref(null);
          }}
        />
      </div>
    </div>
  );
}
