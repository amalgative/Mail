import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { MESSAGES } from "./lib/messages";
import type { MessageBody } from "./ipc/MessageBody";
import type { ImipInvite } from "./ipc/ImipInvite";
import type { LinkClick } from "./ipc/LinkClick";
import { allowRemoteFrom, amalgativeConfigSyncPull, amalgativeConfigSyncPush, amalgativeGetConfig, amalgativeListMentions, applyAppimageUpdate, archiveMessages, archiveSubscriptionSender, autoArchiveSubscriptionSender, buildPrintableMessagesHtml, cancelSubmission, checkForUpdates, composeAndQueue, createMailbox, deleteMailbox, deleteMessages, discardSubmission, dismissFollowUp, downloadAttachment, emptyMailbox, exportMailboxMbox, exportMessageEml, fetchMessageRawSource, getLocalVaultStatus, getMessageEmlAttachment, isAppStoreBuild, launchProfile, listFollowUps, listProfiles, listSavedDrafts, listSnoozed, listSubscriptions, listTasks, loadAccountStatus, loadAiSettings, loadBody, loadContacts, loadMailboxes, loadMessageImip, loadMessages, loadOccurrences, loadOutbox, loadSmartMailboxes, loadThreadMessages, loadUnifiedMessages, markAllRead, markMessagesJunk, moveMessages, notifyDesktop, oneClickUnsubscribe, openAttachment, openExternalUrl, openMessageWindow, parseNaturalEventText, previewAttachment, readEmlFilePreview, reconsentAccount, reconnectAccount, removeSavedDraft, removeSmartMailbox, renameMailbox, reportReady, rescheduleSubmission, resolveAmalgativeMailLink, respondToImip, restartIntoUpdate, retrySubmission, runRulesOnMailbox, runRulesOnMessages, saveAttachment, saveContactEntry, saveSmartMailbox, saveTask, searchCalendarEvents, searchImapServer, searchMessages, sendSubmissionNow, setBadgeCount, setFollowUp, setMessageFlagColour, setMessagesFlags, setWindowTheme, setWindowTitle, snoozeFollowUp, snoozeMessages, syncAllDavSources, syncMailboxNow, syncNow, takeLaunchAction, unlockLocalVault, unsnoozeMessages, type AttachmentPreviewDto, type CalendarSearchHit, type FollowUpItemDto, type Loaded, type SubscriptionSenderDto, type UnifiedKind, type UpdateInstallResultDto } from "./lib/store";
import { printHtmlDocument } from "./lib/printMessages";
import type { UpdateCheckResultDto } from "./ipc/UpdateCheckResultDto";
import { countEnabledSurfaces, exportAppPrefsSnapshot, firstEnabledSurface, formatHoldDuration, getAiEnabledPref, getAutoCheckUpdatesPref, getAutoDownloadUpdatesPref, getCollapsedSectionsPref, getCompactMsgButtonsPref, getDarkMessagesPref, getDateGroupsPref, getEnabledSurfacesPref, getHeaderAddressModePref, getInboxCategoriesPref, getLastMailViewPref, getMailTags, getMarkReadDelayMs, getMessageTagsMap, getMinimizeOnClosePref, getMutedThreads, getNotificationsPref, getPinnedFoldersPref, getQuietHoursPref, getShortcutPrefs, getShowAvatarsPref, getSkippedUpdateVersionPref, getUndoHoldSecs, getWorkOfflinePref, hasAiEnabledPref, importAppPrefsSnapshot, isNotificationsQuietNow, removeTagFromAllMessages, saveMailTags, setAiEnabledPref, setCollapsedSectionsPref, setCompactMsgButtonsPref, setDarkMessagesPref, setHeaderAddressModePref, setInboxCategoriesPref, setLastMailViewPref, setQuietHoursPref, setSkippedUpdateVersionPref, setWorkOfflinePref, toggleMessageTag, togglePinnedFolderPref, togglePinnedMessage, toggleThreadMuted, type AppPrefsSnapshot, type EnabledSurfacesPref, type MailTag, type QuietHoursPref } from "./lib/prefs";
import {
  getCategoryOverrides,
  setSenderCategoryOverride,
  type ConcreteInboxCategory,
  type InboxCategory,
} from "./lib/categories";
import type { HeaderAddressMode } from "./lib/format";
import { parseRawHeaders } from "./lib/headers";
import type { ComposeSeed } from "./ipc/ComposeSeed";
import type { OutboxEntry } from "./ipc/OutboxEntry";
import type { SnoozedItem } from "./ipc/SnoozedItem";
import type { ThreadMember } from "./ipc/ThreadMember";
import type { CalendarEventSeed, CalendarSpan } from "./components/CalendarView";
import type { SettingsTab } from "./components/Settings";
import type { PaletteItem } from "./components/CommandPalette";
const AssistantPanel = lazy(() => import("./components/AssistantPanel").then((m) => ({ default: m.AssistantPanel })));
const CalendarView = lazy(() => import("./components/CalendarView").then((m) => ({ default: m.CalendarView })));
const ContactsView = lazy(() => import("./components/ContactsView").then((m) => ({ default: m.ContactsView })));
const OutboxView = lazy(() => import("./components/OutboxView").then((m) => ({ default: m.OutboxView })));
import { SnoozedView } from "./components/SnoozedView";
const FollowUpsView = lazy(() => import("./components/FollowUpsView").then((m) => ({ default: m.FollowUpsView })));
const SubscriptionsView = lazy(() => import("./components/SubscriptionsView").then((m) => ({ default: m.SubscriptionsView })));
const DraftsView = lazy(() => import("./components/DraftsView").then((m) => ({ default: m.DraftsView })));
const MentionsView = lazy(() => import("./components/MentionsView").then((m) => ({ default: m.MentionsView })));
const TasksView = lazy(() => import("./components/TasksView"));
const TasksDrawer = lazy(() => import("./components/TasksDrawer").then((m) => ({ default: m.TasksDrawer })));
const CallChatDrawer = lazy(() => import("./components/CallChatDrawer").then((m) => ({ default: m.CallChatDrawer })));
import type { InboxMeetingLink, UpcomingMeeting } from "./components/CallChatDrawer";
import {
  buildVideoCallUrl,
  extractMeetingUrl,
  getVideoProviderPref,
  launchExternalCall,
  videoProviderLabel,
} from "./lib/videoCall";
const AttachmentsView = lazy(() => import("./components/AttachmentsView").then((m) => ({ default: m.AttachmentsView })));
const InsightsView = lazy(() => import("./components/InsightsView").then((m) => ({ default: m.InsightsView })));
import type { SavedDraft } from "./ipc/SavedDraft";
import { pageSize, useMessageWindow } from "./lib/window";
import type { Sort } from "./ipc/Sort";
import type { AccountStatus } from "./ipc/AccountStatus";
import { startFrameProbe } from "./lib/frames";
import type { SyncProgress } from "./ipc/SyncProgress";
import type { StoreBox } from "./components/Sidebar";
import { buildAccountFolderTree, flattenFolderTree } from "./lib/folderTree";
import type { LayoutMode, Message, SortKey } from "./lib/types";
import { Icon } from "./components/Icon";
import { AccountError } from "./components/AccountError";
import { Sidebar } from "./components/Sidebar";
import { MessageList, type ContextMessageAction, type ListQuickFilter } from "./components/MessageList";
import { ReadingPane } from "./components/ReadingPane";
import { SearchField } from "./components/SearchField";
import { describe as describeQuery, EMPTY_QUERY, isEmpty as queryIsEmpty, scopeTerm, toQueryString, type Query, type Scope } from "./lib/query";
import { Menus } from "./components/Menus";
const Settings = lazy(() => import("./components/Settings").then((m) => ({ default: m.Settings })));
import { Onboarding } from "./components/Onboarding";
const CommandPalette = lazy(() => import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ShortcutsModal = lazy(() => import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })));
const ConnectionDoctorModal = lazy(() => import("./components/ConnectionDoctorModal").then((m) => ({ default: m.ConnectionDoctorModal })));
import type { SetupState } from "./ipc/SetupState";
import { callHost } from "./lib/host";
import type { SearchSuggestionGroup } from "./ipc/SearchSuggestionGroup";
import type { SmartMailbox } from "./ipc/SmartMailbox";

/** 03 §9 point 2's suggestions, from the store.
 *
 * ⚠⚠ MODULE LEVEL, NOT AN INLINE ARROW. `SearchField` fetches inside a
 * `useEffect` keyed on this function, so a new closure every render would
 * re-run the effect every render — a request per keystroke per render, and a
 * list that never settles. The bug shows up as flicker, not as an error.
 * ⚠ Absent host (browser preview) yields an empty list rather than throwing:
 * `callHost` returns undefined off-Tauri, and the fixture path has no store to
 * suggest from anyway. */
async function fetchSuggestions(prefix: string): Promise<SearchSuggestionGroup[]> {
  return (await callHost<SearchSuggestionGroup[]>("search_suggestions", { prefix })) ?? [];
}
import { buildMenus, fmtKeyCombo, isMacPlatform, type AppMode, type MenuActions, type MenuState, type Theme } from "./lib/menus";
import { buttonLayout, modifierDefault, selftestRequested, windowCommand } from "./lib/host";
import { matchShortcut, matchSingleKeyShortcut } from "./lib/shortcuts";
import { runSelfTest, reportSelfTest } from "./selftest/run";
import { WindowControls } from "./components/WindowControls";
import type { AppSnapshot, Controls } from "./selftest/types";

type WinAction = "minimise" | "maximise" | "close";


export function App() {
  const [selection, setSelection] = useState<ReadonlySet<number>>(new Set([0]));
  const [anchor, setAnchor] = useState(0);
  const [openThreads, setOpenThreads] = useState<ReadonlySet<string | number>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(
    new Set(["Personal", "Work"]),
  );
  const [storeCollapsedSections, setStoreCollapsedSections] = useState<ReadonlySet<string>>(
    () => new Set(getCollapsedSectionsPref()),
  );
  const [layout, setLayout] = useState<LayoutMode>("classic");
  const [sidebar, setSidebar] = useState(true);
  const [sort, setSort] = useState<SortKey>("date");
  const [grouped, setGrouped] = useState(true);
  // NFR-2's instrument. ⚠ Off unless `LM_MAIL_FRAME_PROBE` turned it on — see
  // `lib/frames.ts` on why a permanent rAF loop would degrade what it measures.
  const [frameProbe, setFrameProbe] = useState(false);
  const [query, setQuery] = useState<Query>(EMPTY_QUERY);
  const [headerAddressMode, setHeaderAddressModeState] = useState<HeaderAddressMode>(() =>
    getHeaderAddressModePref(),
  );
  const setHeaderAddressMode = useCallback((m: HeaderAddressMode) => {
    setHeaderAddressModeState(m);
    setHeaderAddressModePref(m);
  }, []);
  const addresses = headerAddressMode !== "name";
  const setAddresses = useCallback(
    (on: boolean) => setHeaderAddressMode(on ? "both" : "name"),
    [setHeaderAddressMode],
  );
  const [compactMsgButtons, setCompactMsgButtonsState] = useState<boolean>(() =>
    getCompactMsgButtonsPref(),
  );
  const setCompactMsgButtons = useCallback((on: boolean) => {
    setCompactMsgButtonsState(on);
    setCompactMsgButtonsPref(on);
  }, []);
  const [menubar, setMenubar] = useState(true);
  /** §5's sort/group bar. Off by default: a list is for reading, and this
   *  used to reveal itself on hover and shift every row while doing it. */
  const [sortbar, setSortbar] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark" | "oled">("dark");
  const [darkMessages, setDarkMessagesState] = useState<boolean>(() => getDarkMessagesPref());
  const setDarkMessages = useCallback((on: boolean) => {
    setDarkMessagesState(on);
    setDarkMessagesPref(on);
  }, []);
  const [headerOpen, setHeaderOpen] = useState(false);
  const [selfTest, setSelfTest] = useState<{ total: number; failed: number } | null>(null);
  /** Distinct from `selfTest === null`, which now also means "nobody asked". */
  const [selfTestRunning, setSelfTestRunning] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const prevSettingsOpenRef = useRef(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const [settingsAutoCheckTick, setSettingsAutoCheckTick] = useState(0);
  const [unifiedView, setUnifiedView] = useState<UnifiedKind | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteProfiles, setPaletteProfiles] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!paletteOpen) return;
    let live = true;
    void listProfiles()
      .then((res) => {
        if (!live || !res) return;
        setPaletteProfiles(res.profiles.map((p) => p.name));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [paletteOpen]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [pendingImportIcsPath, setPendingImportIcsPath] = useState<string | null>(null);
  const [rawSourceOpen, setRawSourceOpen] = useState<{
    messageId: number;
    text: string;
    loading: boolean;
    error: string | null;
    copied: boolean;
    viewTab?: "headers" | "raw";
  } | null>(null);
  const [syncingNow, setSyncingNow] = useState(false);
  const [modifier, setModifier] = useState<"ctrl" | "super">("ctrl");
  const [wm, setWm] = useState<{ side: string; order: readonly string[] }>({
    side: "right",
    order: ["minimise", "maximise", "close"],
  });

  // ⚠⚠ THE STORE IS THE SOURCE; THE FIXTURE IS ONLY FOR THE SELF-TEST.
  //
  // The self-test asserts on the fixture's exact contents — attachment
  // presence, thread parent/child shape, row counts — and two of those the
  // store cannot yet produce: 06 §3.2 stores a flat `thread_id` so there is no
  // parent-child shape, and nothing maps `message_parts` into a list row.
  // Pointing the self-test at real data would mean weakening 74 matrix checks
  // to accommodate data that does not exist, which is paying in evidence for a
  // cosmetic win.
  //
  // ⚠ Consequence, stated rather than left implicit: the render path for REAL
  // rows is not matrix-covered. The query behind it is — `IngestHealth
  // .list_order` and `.list_slot` are asserted on all nine images — but this
  // mapping is not.
  // ⚠ Three states, not two. "We have not decided yet" is distinct from "the
  // fixture" — resolving the self-test flag needs an `invoke`, and rendering
  // the fixture while that is in flight would flash INVENTED MAIL on every
  // normal launch before swapping it for the real thing.
  const [source, setSource] = useState<"deciding" | "fixture" | "store">("deciding");

  // Quiet startup E2EE config pull when autoE2eeSync is enabled.
  useEffect(() => {
    if (source !== "store") return;
    let alive = true;
    void amalgativeGetConfig().then(async (cfg) => {
      if (!alive || !cfg?.connected || !cfg.autoE2eeSync || !cfg.hasSyncPassphrase) return;
      try {
        const res = await amalgativeConfigSyncPull();
        if (alive && res.uiPrefsJson && res.revision > cfg.lastSyncRev) {
          importAppPrefsSnapshot(JSON.parse(res.uiPrefsJson) as AppPrefsSnapshot);
        }
      } catch {
        // quiet background pull
      }
    });
    return () => {
      alive = false;
    };
  }, [source]);

  // Debounced quiet E2EE config push when Settings closes.
  useEffect(() => {
    const wasOpen = prevSettingsOpenRef.current;
    prevSettingsOpenRef.current = settingsOpen;
    if (source !== "store" || !wasOpen || settingsOpen) return;
    const t = setTimeout(() => {
      void amalgativeGetConfig().then(async (cfg) => {
        if (!cfg?.connected || !cfg.autoE2eeSync || !cfg.hasSyncPassphrase) return;
        try {
          const res = await amalgativeConfigSyncPush(JSON.stringify(exportAppPrefsSnapshot()), false);
          if (res.conflict) {
            setActionError(res.detail);
          }
        } catch {
          // quiet background push
        }
      });
    }, 2000);
    return () => clearTimeout(t);
  }, [source, settingsOpen]);
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  const [boxes, setBoxes] = useState<readonly StoreBox[] | undefined>(undefined);
  const boxesRef = useRef<readonly StoreBox[] | undefined>(undefined);
  boxesRef.current = boxes;
  const findMessageRef = useRef<((id: number) => Message | undefined) | null>(null);
  const winRefreshRef = useRef<(() => void) | null>(null);
  // 03 §223's status dot, and the error detail it opens.
  const [statuses, setStatuses] = useState<readonly AccountStatus[] | undefined>(undefined);
  // 03 §9 point 5. ⚠ `undefined` until asked, like `boxes`: an empty array
  // would render the section's absence as a fact before anything has looked.
  const [smart, setSmart] = useState<readonly SmartMailbox[] | undefined>(undefined);
  /** The id of the smart mailbox currently open, if the list is showing one.
   *  ⚠ Cleared whenever the query changes by any other route — otherwise a row
   *  stays highlighted while the list shows something else. */
  const [openSmart, setOpenSmart] = useState<number | undefined>(undefined);
  /** `⌘⇧S`'s inline naming row: `undefined` means no save in progress. */
  const [naming, setNaming] = useState<{ value: string; error?: string } | undefined>(undefined);
  const [errorFor, setErrorFor] = useState<AccountStatus | undefined>(undefined);
  const [reconsentBusy, setReconsentBusy] = useState(false);
  const [reconsentResult, setReconsentResult] = useState<string | undefined>(undefined);
  const [reconnectNeedsPw, setReconnectNeedsPw] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mailUndoToast, setMailUndoToast] = useState<{
    label: string;
    kind: "move" | "junk" | "notJunk";
    restoreGroups: readonly { readonly mailboxId: number; readonly messageIds: readonly number[] }[];
    allMessageIds: readonly number[];
    stackCount: number;
  } | null>(null);
  const mailUndoStackRef = useRef<
    {
      label: string;
      kind: "move" | "junk" | "notJunk";
      restoreGroups: readonly { readonly mailboxId: number; readonly messageIds: readonly number[] }[];
      allMessageIds: readonly number[];
    }[]
  >([]);
  const mailUndoTimerRef = useRef<number | null>(null);

  const showMailUndo = useCallback(
    (
      label: string,
      messageIds: readonly number[],
      sourceMailboxId: number | null,
      kind: "move" | "junk" | "notJunk" = "move",
    ) => {
      if (messageIds.length === 0) return;
      const restoreGroups: { mailboxId: number; messageIds: number[] }[] = [];
      if (sourceMailboxId !== null) {
        restoreGroups.push({ mailboxId: sourceMailboxId, messageIds: [...messageIds] });
      } else if (kind === "move") {
        const byMailbox = new Map<number, number[]>();
        const allBoxes = boxesRef.current ?? [];
        const fallbackInbox = allBoxes.find((b) => (b.role ?? "").toLowerCase() === "inbox")?.id;
        for (const id of messageIds) {
          const msg = findMessageRef.current?.(id);
          const acctId = msg?.accountId;
          const targetId =
            (acctId !== undefined
              ? allBoxes.find(
                  (b) => b.accountId === acctId && (b.role ?? "").toLowerCase() === "inbox",
                )?.id
              : undefined) ?? fallbackInbox;
          if (targetId !== undefined) {
            const arr = byMailbox.get(targetId) ?? [];
            arr.push(id);
            byMailbox.set(targetId, arr);
          }
        }
        for (const [mailboxId, ids] of byMailbox) {
          restoreGroups.push({ mailboxId, messageIds: ids });
        }
        if (restoreGroups.length === 0) return;
      }
      const entry = {
        label,
        kind,
        restoreGroups,
        allMessageIds: [...messageIds],
      };
      mailUndoStackRef.current = [...mailUndoStackRef.current.slice(-4), entry];
      if (mailUndoTimerRef.current !== null) {
        window.clearTimeout(mailUndoTimerRef.current);
      }
      setMailUndoToast({ ...entry, stackCount: mailUndoStackRef.current.length });
      mailUndoTimerRef.current = window.setTimeout(() => {
        mailUndoStackRef.current = [];
        setMailUndoToast(null);
        mailUndoTimerRef.current = null;
      }, 8000);
    },
    [],
  );
  const [savedAttachment, setSavedAttachment] = useState<{
    messageId: number;
    partId: number;
    filename: string;
    path: string;
  } | null>(null);
  const [outboxEntries, setOutboxEntries] = useState<readonly OutboxEntry[]>([]);
  const [outboxNotice, setOutboxNotice] = useState<string | null>(null);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [mentionsOpen, setMentionsOpen] = useState(false);
  const [amalgativeConnected, setAmalgativeConnected] = useState(false);
  const [unreadMentionsCount, setUnreadMentionsCount] = useState(0);

  const refreshAmalgativeState = useCallback(async () => {
    const cfg = await amalgativeGetConfig();
    const connected = Boolean(cfg?.connected);
    setAmalgativeConnected(connected);
    if (connected) {
      const unread = await amalgativeListMentions(true);
      setUnreadMentionsCount(unread.length);
    } else {
      setUnreadMentionsCount(0);
      setMentionsOpen(false);
    }
  }, []);

  useEffect(() => {
    if (source !== "store") return;
    void refreshAmalgativeState();
    const ev = (window as unknown as { __TAURI__?: { event?: { listen?: (name: string, cb: () => void) => Promise<() => void> } } }).__TAURI__?.event?.listen;
    if (!ev) return;
    let unlisten: (() => void) | undefined;
    void ev("amalgative://mention", () => {
      void refreshAmalgativeState();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [source, refreshAmalgativeState]);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [followUpsOpen, setFollowUpsOpen] = useState(false);
  const [followUpItems, setFollowUpItems] = useState<readonly FollowUpItemDto[]>([]);
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false);
  const [subscriptionItems, setSubscriptionItems] = useState<readonly SubscriptionSenderDto[]>([]);
  const [vaultBannerNeeded, setVaultBannerNeeded] = useState(false);
  const [vaultBannerPass, setVaultBannerPass] = useState("");
  const [vaultBannerErr, setVaultBannerErr] = useState("");
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [inboxCategory, setInboxCategory] = useState<InboxCategory>("all");
  const [categoryOverrides, setCategoryOverrides] = useState<Record<string, ConcreteInboxCategory>>(
    () => getCategoryOverrides(),
  );
  useEffect(() => {
    const sync = () => setCategoryOverrides(getCategoryOverrides());
    window.addEventListener("lm-cat-overrides-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("lm-cat-overrides-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const [inboxCatsEnabled, setInboxCatsEnabled] = useState<boolean>(() => getInboxCategoriesPref());
  useEffect(() => {
    const sync = () => setInboxCatsEnabled(getInboxCategoriesPref());
    window.addEventListener("lm-inbox-categories-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("lm-inbox-categories-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const pendingVirtualSelectRef = useRef<number | null>(null);
  const [tasksCount, setTasksCount] = useState(0);
  const [savedDrafts, setSavedDrafts] = useState<readonly SavedDraft[]>([]);
  const [ruleSeed, setRuleSeed] = useState<{
    readonly name: string;
    readonly field: "from" | "subject";
    readonly value: string;
  } | null>(null);
  const [quickLook, setQuickLook] = useState<{
    messageId: number;
    partId: number;
    parts: readonly number[];
    zoom: number;
    copied?: boolean;
    loading: boolean;
    error: string | null;
    data: AttachmentPreviewDto | null;
  } | null>(null);
  const [contactLookup, setContactLookup] = useState<
    ReadonlyMap<string, { id: number; displayName: string; isVip: boolean }>
  >(() => new Map());
  const [snoozedItems, setSnoozedItems] = useState<readonly SnoozedItem[]>([]);
  const prevSnoozedCountRef = useRef(0);
  const [dismissedRecallIds, setDismissedRecallIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const failedOutbox = useMemo(
    () => outboxEntries.filter((o) => o.state === "Failed"),
    [outboxEntries],
  );
  const pendingOutbox = useMemo(
    () => outboxEntries.filter((o) => o.state === "Pending" || o.state === "InFlight"),
    [outboxEntries],
  );
  const activeRecall = useMemo(() => {
    for (const o of outboxEntries) {
      if (o.state !== "Pending" || o.notBefore === null) continue;
      const nb = Number(o.notBefore);
      const created = Number(o.createdAt);
      const id = Number(o.id);
      if (nb > nowSec && nb - created <= 3600 && !dismissedRecallIds.has(id)) {
        return o;
      }
    }
    return undefined;
  }, [outboxEntries, nowSec, dismissedRecallIds]);
  // ⚠ The mailbox the list queries. It was a hardcoded `1` until the sidebar
  // could select one, which meant the `mailbox_id` parameter existed and could
  // not be exercised.
  const [mailbox, setMailbox] = useState<{ id: number; label: string }>({
    id: 1,
    label: "INBOX",
  });
  const mailboxRef = useRef(mailbox);
  mailboxRef.current = mailbox;
  const unifiedViewRef = useRef<UnifiedKind | null>(unifiedView);
  unifiedViewRef.current = unifiedView;
  const lastMbSyncRef = useRef<Map<number, number>>(new Map());
  const loadedRef = useRef<Loaded | null>(null);
  const [syncRefreshTick, setSyncRefreshTick] = useState(0);

  // ⚠ The self-test effect below OWNS the decision for a self-test run and
  // sets `source` itself, before it touches anything. Two effects racing to
  // answer the same question would leave the suite inspecting whichever list
  // happened to render first.
  const reloadStore = useCallback(async (isInitial = false) => {
    if (isInitial && (await selftestRequested())) return;
    const st = await loadAccountStatus();
    if (st) setStatuses(st);
    const ob = await loadOutbox();
    if (ob) setOutboxEntries(ob);
    // 03 §9 point 5's saved searches, for §215's own sidebar section.
    const sm = await loadSmartMailboxes();
    if (sm) setSmart(sm);
    const mbs = await loadMailboxes();
    let targetMailboxId = mailboxRef.current.id;
    let activeUnified: UnifiedKind | null = !isInitial ? unifiedViewRef.current : null;
    if (mbs && mbs.length > 0) {
      setBoxes(
        mbs.map((m) => ({
          id: Number(m.id),
          accountId: Number(m.accountId),
          parentId: m.parentId !== null ? Number(m.parentId) : null,
          name: m.name,
          path: m.path,
          delimiter: m.delimiter,
          role: m.role,
          total: Number(m.total),
          unread: Number(m.unread),
          accountName: m.accountName,
        })),
      );
      const accountCount = st
        ? st.length
        : new Set(mbs.map((m) => Number(m.accountId))).size;
      const savedView = isInitial ? getLastMailViewPref() : null;
      const defaultTarget = mbs.find((m) => m.role === "inbox") ?? mbs[0]!;
      let keepExisting = false;
      let target = defaultTarget;
      if (!isInitial) {
        const existing = mbs.find((m) => Number(m.id) === mailboxRef.current.id);
        if (existing) {
          target = existing;
          keepExisting = true;
        }
      } else if (savedView?.kind === "unified") {
        activeUnified = savedView.unified;
      } else if (savedView?.kind === "mailbox") {
        const savedMb = mbs.find((m) => Number(m.id) === savedView.mailboxId);
        if (savedMb) {
          activeUnified = null;
          target = savedMb;
        } else {
          activeUnified = accountCount > 1 ? "all_inboxes" : null;
        }
      } else {
        activeUnified = accountCount > 1 ? "all_inboxes" : null;
      }
      targetMailboxId = Number(target.id);
      if (!keepExisting) {
        setMailbox({ id: targetMailboxId, label: target.name });
      }
    } else if (mbs) {
      setBoxes([]);
    }
    // ⚠ Timed on the document's own clock so NFR-1's interval can be split.
    // The core cannot see this: it hands the webview a request and gets one
    // back, with JS load, parse, mount and render invisible in between.
    const t0 = performance.now();
    const page = activeUnified
      ? await loadUnifiedMessages(activeUnified, "dateReceived", 0, 200)
      : await loadMessages(
          mbs && mbs.length > 0 ? targetMailboxId : 1,
          "dateReceived",
          0,
          200,
        );
    const queryMs = performance.now() - t0;
    if (!page) {
      // No Tauri: the browser preview has no store to read, so the fixture
      // is what there is to show. Not a fallback for a FAILED read — see
      // `Loaded.error` for that.
      setSource("fixture");
      return;
    }
    if (isInitial && activeUnified !== unifiedViewRef.current) {
      unifiedViewRef.current = activeUnified;
      setUnifiedView(activeUnified);
    }
    setLoaded(page);
    loadedRef.current = page;
    setSource("store");
    if (!isInitial) {
      winRefreshRef.current?.();
    }
    if (isInitial) {
      // ⚠⚠ NFR-1'S STOPWATCH IS STOPPED HERE, and this is the only place that
      // can stop it. "Cold start to interactive" is not process start, not the
      // window appearing, and not the first paint of the shell — it is the
      // first page of the list being on screen, which is the state this line
      // has just produced.
      // ⚠ `.catch()` on the invoke, ALWAYS: a rejected promise in a webview is
      // reported by nothing — not by tsc, not by a test, not by the matrix —
      // and that is exactly how `lm://link-clicked` sat dead for weeks.
      void reportReady(page.messages.length, performance.now(), queryMs);
    }
  }, []);

  useEffect(() => {
    void reloadStore(true);
  }, [reloadStore]);

  const onUndoMailAction = useCallback(async () => {
    const stack = mailUndoStackRef.current;
    const entry = stack.pop() ?? (mailUndoToast ? {
      label: mailUndoToast.label,
      kind: mailUndoToast.kind,
      restoreGroups: mailUndoToast.restoreGroups,
      allMessageIds: mailUndoToast.allMessageIds,
    } : null);
    if (!entry) return;
    if (mailUndoTimerRef.current !== null) {
      window.clearTimeout(mailUndoTimerRef.current);
      mailUndoTimerRef.current = null;
    }
    if (stack.length > 0) {
      const next = stack[stack.length - 1]!;
      setMailUndoToast({ ...next, stackCount: stack.length });
      mailUndoTimerRef.current = window.setTimeout(() => {
        mailUndoStackRef.current = [];
        setMailUndoToast(null);
        mailUndoTimerRef.current = null;
      }, 8000);
    } else {
      setMailUndoToast(null);
    }
    setActionError(null);
    if (entry.kind === "junk") {
      const res = await markMessagesJunk(entry.allMessageIds, null, false);
      if (!res.ok && res.error) {
        setActionError(res.error);
        return;
      }
    } else if (entry.kind === "notJunk") {
      const res = await markMessagesJunk(entry.allMessageIds, null, true);
      if (!res.ok && res.error) {
        setActionError(res.error);
        return;
      }
    } else {
      const results = await Promise.all(
        entry.restoreGroups.map((g) => moveMessages(g.messageIds, null, g.mailboxId)),
      );
      const err = results.find((r) => !r.ok && r.error)?.error;
      if (err) {
        setActionError(err);
        return;
      }
    }
    await reloadStore(false);
  }, [mailUndoToast, reloadStore]);

  const onCloseSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsInitialTab("general");
    setSyncRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseSettings();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [settingsOpen, onCloseSettings]);

  useEffect(() => {
    if (!mailUndoToast) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        const el = e.target as HTMLElement | null;
        if (
          el &&
          (el.tagName === "INPUT" ||
            el.tagName === "TEXTAREA" ||
            el.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        void onUndoMailAction();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mailUndoToast, onUndoMailAction]);

  useEffect(() => {
    if (source !== "store" || hasAiEnabledPref()) return;
    let live = true;
    void loadAiSettings()
      .then((s) => {
        if (live && s?.enabled) setAiEnabled(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [source]);

  // The other half of the `LM_MAIL_THEME` fix — see main.tsx. ⚠ It applies any
  // mode requested before mount AND replaces the stub, so a request arriving
  // either side of the mount lands.
  useEffect(() => {
    const pending = window.__pendingTheme;
    if (pending) {
      setTheme(pending);
      window.__pendingTheme = undefined;
    }
    window.__setTheme = (m) => setTheme(m);
    // ⚠⚠ THE OTHER THREE HOOKS `main.rs` EVALUATES, AND TWO OF THEM HAD NEVER
    // EXISTED. `main.rs` has evaluated `window.__setAddresses(true)` and
    // `window.__openSettings()` since the screenshot harness was written — each
    // with a comment explaining that the harness "has to be able to reach this
    // state without driving the Settings sheet" — and neither function was ever
    // defined here. `let _ = window.eval(..)` discards the error, so every
    // `LM_MAIL_SHOW_ADDRESSES=1` and `LM_MAIL_OPEN_SETTINGS=1` run photographed
    // the default state and said nothing. Found 2026-08-31 while looking for a
    // way to drive `grouped` for NFR-2.
    // ❗ Same shape as 10 §4 layer 6's `void ev.listen(...)` with no `.catch()`:
    // a driving hook that fails silently is a feature that never runs and a
    // harness that never says so.
    // ⚠ Apply anything the stubs recorded BEFORE replacing them — the request
    // usually arrives first, because `on_page_load` beats React's mount.
    if (window.__pendingAddresses !== undefined) {
      setAddresses(window.__pendingAddresses);
      window.__pendingAddresses = undefined;
    }
    if (window.__pendingSettings) {
      setSettingsOpen(true);
      window.__pendingSettings = undefined;
    }
    if (window.__pendingGrouped !== undefined) {
      setGrouped(window.__pendingGrouped);
      window.__pendingGrouped = undefined;
    }
    if (window.__pendingFrameProbe !== undefined) {
      setFrameProbe(window.__pendingFrameProbe);
      window.__pendingFrameProbe = undefined;
    }
    window.__setAddresses = (v) => setAddresses(v);
    window.__openSettings = () => setSettingsOpen(true);
    // ⚠ NEW, and the reason the two above were found: 03 §5's virtualised list
    // engages only when the list is flat, and Group by Thread is ON by default,
    // so NFR-2 cannot be driven without a way to turn it off that does not
    // depend on clicking a menu at coordinates.
    window.__setGrouped = (v) => setGrouped(v);
    window.__frameProbe = (v) => setFrameProbe(v);
  }, []);

  // ⚠⚠ THE BODY IS FETCHED, NOT CARRIED ON THE ROW. 03 §5 virtualises the
  // list to ~30 DOM rows over a 200k-row mailbox, so a body per row would move
  // megabytes per scroll for content nothing is displaying — which is why
  // `ListRow` has a preview and not a body. One message is open at a time and
  // its body is requested when it opens.
  //
  // ⚠ Three states. `undefined` = not loaded yet, `null` = there is no store
  // (the browser preview), an object = loaded, possibly carrying `error`.
  // Collapsing the first two would make a pane that is permanently loading
  // look exactly like one that is working.
  const [body, setBody] = useState<MessageBody | null | undefined>(undefined);
  const [imip, setImip] = useState<ImipInvite | null>(null);
  const [threadMembers, setThreadMembers] = useState<readonly ThreadMember[]>([]);
  const [activeThreadMsgId, setActiveThreadMsgId] = useState<number | undefined>(undefined);
  const firedRemindersRef = useRef<Set<string>>(
    (() => {
      try {
        const raw = localStorage.getItem("lm-mail:fired-reminders");
        const arr = raw ? (JSON.parse(raw) as string[]) : [];
        return new Set(Array.isArray(arr) ? arr.slice(-200) : []);
      } catch {
        return new Set<string>();
      }
    })(),
  );
  const [enabledSurfaces, setEnabledSurfaces] = useState<EnabledSurfacesPref>(() =>
    getEnabledSurfacesPref(),
  );
  const enabledSurfacesRef = useRef(enabledSurfaces);
  enabledSurfacesRef.current = enabledSurfaces;
  useEffect(() => {
    const sync = () => setEnabledSurfaces(getEnabledSurfacesPref());
    window.addEventListener("lm-surfaces-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("lm-surfaces-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const [mode, setModeRaw] = useState<AppMode>(() => firstEnabledSurface(getEnabledSurfacesPref()));
  const setMode = useCallback((next: AppMode) => {
    if (!enabledSurfacesRef.current[next]) return;
    setModeRaw(next);
  }, []);
  useEffect(() => {
    if (!enabledSurfaces[mode]) {
      setModeRaw(firstEnabledSurface(enabledSurfaces));
    }
    if (!enabledSurfaces.calls) setCallDrawerOpen(false);
    if (!enabledSurfaces.tasks) setTasksDrawerOpen(false);
  }, [enabledSurfaces, mode]);
  const [calSpan, setCalSpan] = useState<CalendarSpan>("month");
  const [calAnchor, setCalAnchor] = useState<Date>(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  });
  const [calSearch, setCalSearch] = useState("");
  const [calSearchHits, setCalSearchHits] = useState<readonly CalendarSearchHit[]>([]);
  const [calSearchOpen, setCalSearchOpen] = useState(false);
  const [calEventSeed, setCalEventSeed] = useState<CalendarEventSeed | null>(null);
  const [calFocusEventId, setCalFocusEventId] = useState<number | null>(null);
  const [rpFindTick, setRpFindTick] = useState(0);
  const [calNewEventTick, setCalNewEventTick] = useState(0);
  const [calJumpOpen, setCalJumpOpen] = useState(false);
  const [quickFilter, setQuickFilter] = useState<ListQuickFilter>("all");
  const [contactsQuery, setContactsQuery] = useState("");
  const [contactsFilter, setContactsFilter] = useState<"all" | "vip">("all");
  const [contactsNewTick, setContactsNewTick] = useState(0);
  const [tasksQuery, setTasksQuery] = useState("");
  const [tasksNewTick, setTasksNewTick] = useState(0);
  const [contactsCounts, setContactsCounts] = useState<{ all: number; vip: number }>({
    all: 0,
    vip: 0,
  });
  const onContactsCountsChange = useCallback((all: number, vip: number) => {
    setContactsCounts((prev) => (prev.all === all && prev.vip === vip ? prev : { all, vip }));
  }, []);
  const calHeadingLabel = useMemo(
    () => calAnchor.toLocaleDateString([], { month: "long", year: "numeric" }),
    [calAnchor],
  );
  const stepCalPeriod = useCallback(
    (dir: -1 | 1) => {
      setCalAnchor((d) => {
        if (calSpan === "day") {
          const next = new Date(d.getTime());
          next.setDate(next.getDate() + dir);
          return next;
        }
        if (calSpan === "week") {
          const next = new Date(d.getTime());
          next.setDate(next.getDate() + dir * 7);
          return next;
        }
        if (calSpan === "month") {
          return new Date(d.getFullYear(), d.getMonth() + dir, 1);
        }
        return new Date(d.getFullYear() + dir, d.getMonth(), 1);
      });
    },
    [calSpan],
  );
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [tasksDrawerOpen, setTasksDrawerOpen] = useState(false);
  const [callDrawerOpen, setCallDrawerOpen] = useState(false);
  const callDrawerOpenRef = useRef(false);
  callDrawerOpenRef.current = callDrawerOpen;
  const [callsQuery, setCallsQuery] = useState("");
  const [callsNewTick, setCallsNewTick] = useState(0);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [upcomingMeetings, setUpcomingMeetings] = useState<UpcomingMeeting[]>([]);
  const [dismissedAcctBannerSig, setDismissedAcctBannerSig] = useState<string>("");
  const [inAppToasts, setInAppToasts] = useState<
    Array<{
      readonly id: string;
      readonly title: string;
      readonly body: string;
      readonly actionUrl?: string;
      readonly onOpen: () => void;
    }>
  >([]);
  const pushInAppToast = useCallback(
    (toast: {
      title: string;
      body: string;
      actionUrl?: string;
      onOpen: () => void;
    }) => {
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setInAppToasts((prev) => [{ id, ...toast }, ...prev].slice(0, 3));
      window.setTimeout(() => {
        setInAppToasts((prev) => prev.filter((item) => item.id !== id));
      }, 9000);
    },
    [],
  );
  const [tasksTick, setTasksTick] = useState(0);
  const [focusMode, setFocusMode] = useState(false);
  const [aiEnabled, setAiEnabled] = useState<boolean>(() => getAiEnabledPref());
  const [mutedThreads, setMutedThreads] = useState<Set<number>>(() => getMutedThreads());
  const [mailTags, setMailTags] = useState<MailTag[]>(() => getMailTags());
  const [msgTagsMap, setMsgTagsMap] = useState<Record<string, string[]>>(() => getMessageTagsMap());
  const [activeTagId, setActiveTagId] = useState<string | null>(null);
  const [showAvatars, setShowAvatars] = useState<boolean>(() => getShowAvatarsPref());
  const [showDateGroups, setShowDateGroups] = useState<boolean>(() => getDateGroupsPref());
  const [quietHours, setQuietHours] = useState<QuietHoursPref>(() => getQuietHoursPref());
  const [dndPopOpen, setDndPopOpen] = useState(false);
  const [workOffline, setWorkOffline] = useState<boolean>(() => getWorkOfflinePref());
  const [connPopOpen, setConnPopOpen] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [shortcutPrefs, setShortcutPrefsState] = useState(() => getShortcutPrefs());
  useEffect(() => {
    const onOffline = () => setWorkOffline(getWorkOfflinePref());
    const onShortcuts = () => setShortcutPrefsState(getShortcutPrefs());
    window.addEventListener("lm-offline-changed", onOffline);
    window.addEventListener("lm-shortcuts-changed", onShortcuts);
    window.addEventListener("storage", onOffline);
    window.addEventListener("storage", onShortcuts);
    return () => {
      window.removeEventListener("lm-offline-changed", onOffline);
      window.removeEventListener("lm-shortcuts-changed", onShortcuts);
      window.removeEventListener("storage", onOffline);
      window.removeEventListener("storage", onShortcuts);
    };
  }, []);
  const toggleWorkOffline = useCallback(() => {
    const next = !getWorkOfflinePref();
    setWorkOfflinePref(next);
    setWorkOffline(next);
    setOutboxNotice(
      next ? "Working offline — background sync paused." : "Back online — sync resumed.",
    );
  }, []);
  const [pinnedFolderIds, setPinnedFolderIds] = useState<number[]>(() => getPinnedFoldersPref());
  const quietHoursRef = useRef(quietHours);
  quietHoursRef.current = quietHours;
  const shouldNotifyDesktop = useCallback((isVipSender = false) => {
    return getNotificationsPref() && !isNotificationsQuietNow(quietHoursRef.current, isVipSender);
  }, []);
  const onTogglePinFolder = useCallback((mailboxId: number) => {
    setPinnedFolderIds(togglePinnedFolderPref(mailboxId));
  }, []);
  const [updateBanner, setUpdateBanner] = useState<UpdateCheckResultDto | null>(null);
  const [appStoreBuild, setAppStoreBuild] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  useEffect(() => {
    void isAppStoreBuild().then((v) => setAppStoreBuild(v));
  }, []);
  const [updateStaged, setUpdateStaged] = useState<UpdateInstallResultDto | null>(null);
  const [updateBannerBusy, setUpdateBannerBusy] = useState(false);
  const [updateBannerNotesOpen, setUpdateBannerNotesOpen] = useState(false);
  const [updateBannerErr, setUpdateBannerErr] = useState("");
  const [quickFiler, setQuickFiler] = useState<"move" | "tag" | null>(null);
  const [quickFilerQuery, setQuickFilerQuery] = useState("");
  const [quickFilerIdx, setQuickFilerIdx] = useState(0);
  const autoCheckRanRef = useRef(false);
  const processedMutedIdsRef = useRef<Set<number>>(new Set());
  const onToggleMuteThread = useCallback((threadKey: number) => {
    setMutedThreads(toggleThreadMuted(threadKey));
  }, []);
  const onCreateTag = useCallback((name: string, colour: string) => {
    const id = `tag-${Date.now()}`;
    setMailTags((prev) => {
      const next = [...prev, { id, name, colour }];
      saveMailTags(next);
      return next;
    });
  }, []);
  const onDeleteTag = useCallback((tagId: string) => {
    setMailTags((prev) => {
      const next = prev.filter((t) => t.id !== tagId);
      saveMailTags(next);
      return next;
    });
    setMsgTagsMap(removeTagFromAllMessages(tagId));
    setActiveTagId((prev) => (prev === tagId ? null : prev));
  }, []);
  const onToggleTag = useCallback((messageId: number, tagId: string) => {
    setMsgTagsMap(toggleMessageTag(messageId, tagId));
  }, []);
  const onDropMessagesOnTag = useCallback((ids: readonly number[], tagId: string) => {
    let latest = getMessageTagsMap();
    for (const id of ids) {
      if (!(latest[String(id)] ?? []).includes(tagId)) {
        latest = toggleMessageTag(id, tagId);
      }
    }
    setMsgTagsMap(latest);
  }, []);
  const onRunRulesMailbox = useCallback(
    async (mailboxId: number) => {
      try {
        const rep = await runRulesOnMailbox(mailboxId);
        await reloadStore(false);
        setActionError(
          `Scanned ${String(rep.scanned)} message(s) in ${rep.mailboxName}: ${String(rep.matched)} matched.`,
        );
      } catch (e) {
        setActionError(String(e));
      }
    },
    [reloadStore],
  );
  const onExportMailbox = useCallback(async (mailboxId: number) => {
    try {
      const rep = await exportMailboxMbox(mailboxId, null);
      setActionError(
        `Exported ${String(rep.exported)} message(s) from ${rep.mailboxName} to ${rep.path}.`,
      );
    } catch (e) {
      setActionError(String(e));
    }
  }, []);
  const onSetAiEnabled = useCallback((on: boolean) => {
    setAiEnabled(on);
    setAiEnabledPref(on);
    if (!on) setAssistantOpen(false);
  }, []);

  const selectedId = useMemo(() => {
    const only = selection.size === 1 ? [...selection][0] : undefined;
    return only;
  }, [selection]);

  // ⚠ `theme` is a dependency. The frame is a separate document on a separate
  // origin and cannot see this one's CSS variables, so its colours are baked in
  // when it is rendered — a theme change has to re-render it or the message
  // stays in the old theme's text colour against the new theme's background.
  const bodyDark = darkMessages;
  const viewingId = activeThreadMsgId ?? selectedId;

  useEffect(() => {
    setActiveThreadMsgId(selectedId);
    if (source !== "store" || selectedId === undefined) {
      setThreadMembers([]);
      return;
    }
    let live = true;
    void loadThreadMessages(selectedId).then((members) => {
      if (live) setThreadMembers(members ?? []);
    });
    return () => {
      live = false;
    };
  }, [selectedId, source]);

  useEffect(() => {
    if (source !== "store" || viewingId === undefined) {
      setBody(source === "fixture" ? null : undefined);
      setImip(null);
      return;
    }
    let live = true;
    setBody(undefined);
    setImip(null);
    void loadBody(viewingId, bodyDark).then((b) => {
      if (live) setBody(b === undefined ? null : b);
    });
    void loadMessageImip(viewingId).then((inv) => {
      if (live) setImip(inv);
    });
    return () => {
      live = false;
    };
  }, [viewingId, source, bodyDark]);

  // Calendar event reminders (30s poll) — always refresh upcomingMeetings & tasksCount
  // even when notifications are turned off so Calls & Chat and the toolbar pill stay live.
  useEffect(() => {
    if (source !== "store") return;
    const check = () => {
      const notifyEnabled = getNotificationsPref();
      const now = Math.floor(Date.now() / 1000);
      void loadOccurrences(now - 3600, now + 86400).then((occs) => {
        if (!occs) return;
        const found: UpcomingMeeting[] = [];
        for (const o of occs) {
          const start = Number(o.startUtc);
          const end = Number(o.endUtc);
          const mtg = !o.isAllDay ? extractMeetingUrl(o.location, o.description) : null;
          if (mtg && end >= now - 300) {
            found.push({
              eventId: Number(o.eventId),
              summary: o.summary || "Meeting",
              startUtc: start,
              endUtc: end,
              location: o.location,
              url: mtg.url,
              label: mtg.label,
              attendees: o.attendees ?? [],
            });
          }
          if (!notifyEnabled) continue;
          const hasExplicitAlarm =
            o.alarmOffsetSecs !== null && o.alarmOffsetSecs !== undefined;
          const effectiveOffsetSecs = hasExplicitAlarm
            ? Number(o.alarmOffsetSecs)
            : mtg
              ? 300
              : null;
          if (effectiveOffsetSecs === null) continue;
          const key = `${o.eventId}:${o.startUtc}`;
          if (firedRemindersRef.current.has(key)) continue;
          if (now >= start - effectiveOffsetSecs && now <= start + 300) {
            firedRemindersRef.current.add(key);
            try {
              localStorage.setItem(
                "lm-mail:fired-reminders",
                JSON.stringify([...firedRemindersRef.current].slice(-200)),
              );
            } catch {
              // ignore
            }
            const when = o.isAllDay
              ? "All day"
              : new Date(start * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
            const bodyText = o.location ? `${when} · ${o.location}` : when;
            const title =
              mtg && !hasExplicitAlarm
                ? `Starting soon (${mtg.label}): ${o.summary}`
                : `Reminder: ${o.summary}`;
            pushInAppToast({
              title,
              body: bodyText,
              ...(mtg ? { actionUrl: mtg.url } : {}),
              onOpen: () => {
                setMode("calendar");
                setCalAnchor(new Date(start * 1000));
                setCalFocusEventId(Number(o.eventId));
              },
            });
            if (shouldNotifyDesktop(false)) {
              void notifyDesktop(
                title,
                bodyText,
                JSON.stringify({
                  kind: "calendar",
                  eventId: Number(o.eventId),
                  startUtc: start,
                  ...(mtg ? { meetingUrl: mtg.url, summary: o.summary } : {}),
                }),
              );
            }
          }
        }
        found.sort((a, b) => a.startUtc - b.startUtc);
        setUpcomingMeetings(found);
      });
      void listTasks(false).then((rows) => {
        setTasksCount(rows.length);
        if (!notifyEnabled) return;
        for (const t of rows) {
          if (!t.dueUtc) continue;
          const key = `task:${t.id}:${t.dueUtc}`;
          if (firedRemindersRef.current.has(key)) continue;
          const dueSec = Number(t.dueUtc);
          const triggerSec = t.isAllDay
            ? (() => {
                const d = new Date(dueSec * 1000);
                const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 9, 0, 0);
                return Math.floor(local.getTime() / 1000);
              })()
            : dueSec;
          if (now >= triggerSec && now <= triggerSec + 86400) {
            firedRemindersRef.current.add(key);
            try {
              localStorage.setItem(
                "lm-mail:fired-reminders",
                JSON.stringify([...firedRemindersRef.current].slice(-200)),
              );
            } catch {
              // ignore
            }
            const cleanDesc = t.description.replace(/\n?\[msg:\d+\]/g, "").trim();
            pushInAppToast({
              title: `Task due: ${t.summary}`,
              body: cleanDesc || "Due today — open Tasks to complete",
              onOpen: () => setMode("tasks"),
            });
            if (shouldNotifyDesktop(false)) {
              void notifyDesktop(
                `Task due: ${t.summary}`,
                cleanDesc || "Due today — open Tasks to complete",
                JSON.stringify({ kind: "tasks" }),
              );
            }
          }
        }
      });
    };
    check();
    const t = setInterval(check, 30000);
    return () => clearInterval(t);
  }, [source, pushInAppToast, syncRefreshTick]);

  const onRespondImip = useCallback(
    (messageId: number, partstat: "ACCEPTED" | "TENTATIVE" | "DECLINED") => {
      void respondToImip(messageId, partstat).then(() => {
        setSyncRefreshTick((t) => t + 1);
        return loadMessageImip(messageId).then((inv) => setImip(inv));
      });
    },
    [],
  );

  // 04 §8's `SetFlags`, from the reading pane. ⚠⚠ THE MESSAGE IS MARKED READ
  // WHERE IT IS OPENED, not where the list is clicked: the two differ on a
  // keyboard-driven selection, and a list that greys a row the user never
  // looked at is the complaint this ordering avoids.
  //
  // ⚠ SEPARATE from the body effect above rather than folded into it. That one
  // re-runs when the THEME changes — it has `dark` in its dependencies because
  // the frame's colours are baked in — and marking a message read again every
  // time someone toggles dark mode would be a queue row per toggle.
  //
  // ❗ Fire-and-forget on purpose. The Rust side is idempotent on the `\Seen`
  // bit, so a repeat is a no-op rather than a second operation, and a failure
  // here must not stop the message being displayed.
  useEffect(() => {
    if (source !== "store" || selectedId === undefined) return;
    void callHost("mark_message_read", {
      messageId: selectedId,
      mailboxId: mailbox.id,
    }).catch(() => undefined);
  }, [selectedId, source, mailbox.id]);

  const allowRemote = useCallback(
    (address: string, displayName: string | null) => {
      if (selectedId === undefined) return;
      void allowRemoteFrom(address, displayName, selectedId).then((ok) => {
        // Re-render the body so the notice reflects the decision. ⚠ A local
        // state flip would claim consent was recorded whether or not the write
        // succeeded; this asks the core what it now believes.
        if (ok) void loadBody(selectedId, bodyDark).then((b) => setBody(b ?? null));
      });
    },
    [selectedId, bodyDark],
  );

  // 10 §4 layer 6 — a click inside the frame arrives here instead of
  // navigating anywhere. ⚠ Nothing is opened: the core emits where the link
  // goes, and this shows it. `xdg-open` after a policy check is the piece that
  // is not built (see `body::serve_link`), so this deliberately stops at
  // telling the user rather than offering a button that would not work.
  const [linkClick, setLinkClick] = useState<LinkClick | null>(null);
  useEffect(() => {
    const ev = (window as unknown as {
      __TAURI__?: { event?: { listen: (e: string, h: (p: { payload: LinkClick }) => void) => Promise<() => void> } };
    }).__TAURI__?.event;
    if (!ev) return;
    let off: (() => void) | undefined;
    void ev
      .listen("lm://link-clicked", (e) => {
        const raw = e.payload.url.trim();
        if (/^mailto:/i.test(raw)) {
          const withoutScheme = raw.slice(7);
          const qIdx = withoutScheme.indexOf("?");
          const pathPart = qIdx >= 0 ? withoutScheme.slice(0, qIdx) : withoutScheme;
          const queryPart = qIdx >= 0 ? withoutScheme.slice(qIdx + 1) : "";
          const params = new URLSearchParams(queryPart);
          const splitAddr = (s: string) =>
            s
              .split(",")
              .map((x) => decodeURIComponent(x.trim()))
              .filter(Boolean);
          const to = splitAddr(pathPart);
          const cc = splitAddr(params.get("cc") ?? "");
          const bcc = splitAddr(params.get("bcc") ?? "");
          const subject = params.get("subject") ?? "";
          const bodyText = params.get("body") ?? "";
          try {
            localStorage.setItem(
              "lm-mail:compose-mailto",
              JSON.stringify({ to, cc, bcc, subject, body: bodyText }),
            );
          } catch {
            // ignore
          }
          openCompose();
          return;
        }
        setLinkClick(e.payload);
      })
      .then((u) => {
        off = u;
      })
      // ⚠⚠ NOT OPTIONAL, AND ITS ABSENCE HID A DEAD SUBSCRIPTION FOR SESSIONS.
      // Tauri v2 denies any command a capability does not grant, and `listen`
      // is a command. Without `core:event:allow-listen` this promise REJECTS —
      // and a `void`-ed promise with no `.catch()` turns that into an unhandled
      // rejection nothing reports. `tsc`, 792 tests and a 74/74 matrix all
      // passed while this listener received nothing at all.
      .catch((err: unknown) => {
        console.error("lm://link-clicked: subscription failed", err);
      });
    return () => off?.();
  }, []);

  // 02 §5's `sync:progress` — the core pushes, this never polls.
  //
  // ⚠⚠ The payload type is the GENERATED one. Session 14 shipped a sentence
  // that was never true past a clean `tsc` by hand-writing an inline type in
  // serde's externally tagged shape while the Rust enum was internally tagged:
  // an inline type cannot be "wrong", so nothing anywhere reported it. The
  // import at the top of this file is what makes `phase.kind` checkable.
  //
  // ⚠ Keyed by account id as a string. `SyncProgress.accountId` is a `bigint`
  // and two equal bigints are not the same Map key by identity — `1n === 1n` is
  // true, but the value arrives freshly deserialised each time and keying on it
  // invites exactly the sort of near-miss that renders nothing and explains
  // nothing.
  const [progress, setProgress] = useState<ReadonlyMap<string, SyncProgress>>(new Map());
  useEffect(() => {
    const ev = (window as unknown as {
      __TAURI__?: { event?: { listen: (e: string, h: (p: { payload: SyncProgress }) => void) => Promise<() => void> } };
    }).__TAURI__?.event;
    if (!ev) return;
    let off: (() => void) | undefined;
    void ev
      .listen("sync:progress", (e) => {
        // ⚠ LAST EVENT WINS, per account, rather than accumulating. The sidebar
        // renders a state and not a history, and an unbounded list keyed by a
        // loop that runs for the lifetime of the application is a leak with a
        // slow fuse.
        setProgress((prev) => {
          const next = new Map(prev);
          next.set(String(e.payload.accountId), e.payload);
          return next;
        });
        if (e.payload.phase.kind === "finished") {
          if (e.payload.phase.stored > 0) {
            void reloadStore(false);
            if (shouldNotifyDesktop(false)) {
              const n = e.payload.phase.stored;
              const bodyMsg =
                n === 1 ? "You have 1 new message." : `You have ${String(n)} new messages.`;
              pushInAppToast({
                title: "Amalgative Mail",
                body: bodyMsg,
                onOpen: () => setMode("mail"),
              });
              void notifyDesktop(
                "Amalgative Mail",
                bodyMsg,
                JSON.stringify({ kind: "mail" }),
              );
            }
          } else if (!boxesRef.current || boxesRef.current.length === 0) {
            void reloadStore(false);
          }
        }
      })
      .then((u) => {
        off = u;
      })
      // ⚠ See the `lm://link-clicked` subscription above: a denied `listen`
      // rejects, and a rejection nobody catches is a feature that silently does
      // not exist.
      .catch((err: unknown) => {
        console.error("sync:progress: subscription failed", err);
      });
    return () => off?.();
  }, [reloadStore]);

  // `accounts:changed` — the ping that makes 04 §2.5's push indicator reachable.
  //
  // ⚠⚠ **THE FEATURE THIS EXISTS FOR WAS COMPLETE, TESTED AND UNREACHABLE.**
  // `push_broken` becomes true on a watcher's SECOND failure, ~5 s after
  // launch; `loadAccountStatus()` ran once at mount and again only after a
  // re-consent. So the field was always `false` at the only moment anything
  // asked. 9 Rust tests and the 76th self-test check passed throughout, because
  // they render the field rather than fetch it.
  //
  // ⚠ Re-READS rather than carrying the new state on the event. `store.ts`'s
  // rule that status is a command and not a subscription still holds — this is
  // an invalidation, not a second source of truth, so there is no path by which
  // the sidebar and `account_status` can disagree.
  //
  // ⚠ Same `.catch()` as the two subscriptions above, and for the same reason:
  // a denied `listen` rejects, and an uncaught rejection in a webview is
  // invisible to `tsc`, to the tests and to the matrix.
  useEffect(() => {
    const ev = (window as unknown as {
      __TAURI__?: { event?: { listen: (e: string, h: () => void) => Promise<() => void> } };
    }).__TAURI__?.event;
    if (!ev) return;
    let off: (() => void) | undefined;
    let live = true;
    void ev
      .listen("accounts:changed", () => {
        void (async () => {
          const st = await loadAccountStatus();
          // ⚠ The unmount guard is not ceremony: the fetch is a round trip to
          // the core, and a watcher can ping during teardown.
          if (st && live) {
            const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? Number(v) : v);
            const nextJson = JSON.stringify(st, replacer);
            setStatuses((prev) =>
              prev && JSON.stringify(prev, replacer) === nextJson ? prev : st,
            );
          }
        })();
      })
      .then((u) => {
        off = u;
      })
      .catch((err: unknown) => {
        console.error("accounts:changed: subscription failed", err);
      });
    let offDav: (() => void) | undefined;
    void ev
      .listen("dav:changed", () => {
        if (live) setSyncRefreshTick((t) => t + 1);
      })
      .then((u) => {
        offDav = u;
      })
      .catch(() => {
        // optional event
      });
    return () => {
      live = false;
      off?.();
      offDav?.();
    };
  }, []);

  useEffect(() => {
    const ev = (window as unknown as {
      __TAURI__?: { event?: { listen: (e: string, h: () => void) => Promise<() => void> } };
    }).__TAURI__?.event;
    if (!ev) return;
    let off: (() => void) | undefined;
    let live = true;
    void ev
      .listen("outbox:changed", () => {
        void (async () => {
          const ob = await loadOutbox();
          if (ob && live) {
            setOutboxEntries(ob);
            setNowSec(Math.floor(Date.now() / 1000));
          }
        })();
      })
      .then((u) => {
        off = u;
      })
      .catch((err: unknown) => {
        console.error("outbox:changed: subscription failed", err);
      });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  useEffect(() => {
    if (pendingOutbox.length === 0) return;
    let ticks = 0;
    const t = setInterval(() => {
      const nextNow = Math.floor(Date.now() / 1000);
      setNowSec(nextNow);
      ticks += 1;
      const crossed = pendingOutbox.some(
        (o) => o.notBefore !== null && Number(o.notBefore) <= nextNow,
      );
      if (crossed || ticks % 3 === 0) {
        void loadOutbox().then((ob) => {
          if (ob) setOutboxEntries(ob);
        });
      }
    }, 1000);
    return () => clearInterval(t);
  }, [pendingOutbox]);

  useEffect(() => {
    if (!outboxNotice) return;
    const t = setTimeout(() => setOutboxNotice(null), 5000);
    return () => clearTimeout(t);
  }, [outboxNotice]);

  const refreshOutbox = useCallback(async () => {
    const ob = await loadOutbox();
    if (ob) setOutboxEntries(ob);
    setNowSec(Math.floor(Date.now() / 1000));
  }, []);

  const onRecallSubmission = useCallback(
    async (opId: number) => {
      const ok = await cancelSubmission(opId, true);
      await refreshOutbox();
      setOutboxNotice(
        ok ? "Message recalled and saved to Drafts." : "Too late to recall — already sending.",
      );
    },
    [refreshOutbox],
  );

  const onSendSubmissionNow = useCallback(
    async (opId: number) => {
      await sendSubmissionNow(opId);
      await refreshOutbox();
    },
    [refreshOutbox],
  );

  const onRescheduleSubmission = useCallback(
    async (opId: number, sendAt: number) => {
      await rescheduleSubmission(opId, sendAt);
      await refreshOutbox();
    },
    [refreshOutbox],
  );

  const onRetrySubmission = useCallback(
    async (opId: number) => {
      const ok = await retrySubmission(opId);
      if (ok) await refreshOutbox();
    },
    [refreshOutbox],
  );

  const onDiscardSubmission = useCallback(
    async (opId: number) => {
      const ok = await discardSubmission(opId);
      if (ok) await refreshOutbox();
    },
    [refreshOutbox],
  );

  // 04 §6 / 03 §9 — a store-backed search replaces the list.
  //
  // ⚠⚠ Only on the STORE-BACKED path. The fixture list is filtered in the
  // browser by `query.matches`, and running both would show a filtered fixture
  // and a searched store fighting over the same rows.
  //
  // ⚠ `usedIndex` is kept so §5's empty state can name the third situation:
  // not "this mailbox is empty" and not "nothing matched", but "this store's
  // index is empty" — which every store created before 2026-08-21 is, because
  // migrations 0005 and 0006 could not rebuild `messages_fts` without emptying
  // it, and 0006 is why "before 2026-08-21" has now been true of two of them.
  // 03 §9 point 1's scope. Defaults to All Mailboxes, which is what a search
  // field with no scope chosen has always meant here.
  const [scope, setScope] = useState<Scope>("all");
  const [searchUsedIndex, setSearchUsedIndex] = useState<boolean | undefined>(undefined);
  // ⚠⚠ LIFTED OUT OF THE EFFECT so `⌘⇧S` can save THE STRING THAT PRODUCED THE
  // RESULTS ON SCREEN, not a second reconstruction of it. §9 point 5 says the
  // smart mailbox is "pre-filled with the same predicate"; if the scope term
  // were dropped here, a search scoped to Current Mailbox would save as an
  // unscoped one and open, later, showing mail the user had just filtered out.
  // `lib/query.ts` takes the same position on an unevaluable token: widening
  // past what was asked is the direction that leaks mail into a view nobody
  // requested.
  const scopedQuery = useMemo(() => {
    if (!boxes) return "";
    // ⚠ The scope is prepended as a term, so it goes through the same compiler
    // path as a typed `mailbox:` — see `scopeTerm`.
    const account = boxes.find((b) => b.name === mailbox.label)?.accountName;
    return [
      scopeTerm(scope, {
        ...(mailbox.label ? { mailbox: mailbox.label } : {}),
        ...(account ? { account } : {}),
      }),
      toQueryString(query),
    ]
      .filter(Boolean)
      .join(" ");
  }, [boxes, scope, mailbox, query]);

  /** Whether the list is currently showing search results rather than a
   *  mailbox. ⚠ A REF, not state: it exists to tell "the query just became
   *  empty" apart from "the query has been empty all along", and a re-render
   *  per keystroke to track that would be a re-render for nothing. */
  const showingSearch = useRef(false);

  useEffect(() => {
    if (!boxes) return;
    if (queryIsEmpty(query)) {
      setSearchUsedIndex(undefined);
      // ⚠⚠ CLEARING A SEARCH PUTS THE MAILBOX BACK. Until now this returned
      // here, so the list went on showing the last search results while the
      // sidebar highlighted the mailbox — the sidebar and the list disagreeing
      // about what was open. 03 §9 point 5's transient item made it obvious
      // (the item vanished and its results stayed), but the early return
      // predates it.
      //
      // ⚠ Only on the TRANSITION out of a search. Reloading on every empty
      // query would fetch the same page again on mount and again on every
      // mailbox click, where `onSelectMailbox` has already loaded it.
      if (!showingSearch.current) return;
      showingSearch.current = false;
      // ⚠⚠ A SMART MAILBOX OWNS THE LIST AND CLEARS THE QUERY ON PURPOSE.
      // `onSelectSmart` sets the query empty precisely so this effect does not
      // race it; restoring the mailbox here would overwrite the saved search's
      // results with the inbox, one frame after opening it.
      if (openSmart !== undefined || unifiedView !== null) return;
      let restore = true;
      void loadMessages(mailbox.id, "dateReceived", 0, 200).then((p) => {
        if (restore && p) setLoaded(p);
      });
      return () => {
        restore = false;
      };
    }
    let live = true;
    showingSearch.current = true;
    // ⚠ Typing leaves whatever smart mailbox was open. The row must stop
    // looking selected the moment the list stops showing it, or the sidebar
    // asserts something about the list that is no longer true.
    setOpenSmart(undefined);
    setUnifiedView(null);
    setScheduledOpen(false);
    setMentionsOpen(false);
    const scoped = scopedQuery;
    void searchMessages(scoped, 0, 200).then((r) => {
      // ⚠ A stale response must not overwrite a newer one: typing produces a
      // request per keystroke and they can finish out of order.
      if (!live || !r) return;
      setSearchUsedIndex(r.usedIndex);
      setLoaded({ messages: r.messages, total: r.total, ...(r.error ? { error: r.error } : {}) });
    });
    return () => {
      live = false;
    };
    // ⚠ `openSmart` IS a dependency, so the branch above never reads a stale
    // one. That is safe only because `showingSearch` gates the reload: this
    // effect re-fires whenever a smart mailbox is deselected, and on that path
    // the query has been empty all along, so it returns before touching the
    // list that has just replaced it.
  }, [query, boxes, scope, mailbox, scopedQuery, openSmart, unifiedView]);

  // Selecting a mailbox re-queries. ⚠ Skipped while deciding and in the
  // fixture path, where `mailbox.id` names nothing the store knows about.
  const refreshSnoozed = useCallback(async () => {
    const items = await listSnoozed();
    if (!items) return;
    const prevCount = prevSnoozedCountRef.current;
    prevSnoozedCountRef.current = items.length;
    setSnoozedItems(items);
    if (items.length < prevCount) {
      setSyncRefreshTick((t) => t + 1);
      if (source === "store") {
        void reloadStore(false);
      }
    }
  }, [source, reloadStore]);

  useEffect(() => {
    if (source !== "store") return;
    void refreshSnoozed();
    const t = setInterval(() => void refreshSnoozed(), 30000);
    return () => clearInterval(t);
  }, [source, refreshSnoozed]);

  const onSelectMailbox = useCallback((id: number, label: string) => {
    setMailbox({ id, label });
    setUnifiedView(null);
    setLastMailViewPref({ kind: "mailbox", mailboxId: id });
    setScheduledOpen(false);
    setMentionsOpen(false);
    setSnoozedOpen(false);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setInsightsOpen(false);
    setQuickFilter("all");
    setInboxCategory("all");
    // ⚠ Leaving the smart mailbox too. Selecting a real mailbox is leaving the
    // saved search, and a row left highlighted would claim otherwise.
    setOpenSmart(undefined);
    void loadMessages(id, "dateReceived", 0, 200).then((p) => {
      if (p) {
        setLoaded(p);
        loadedRef.current = p;
        if (p.total === 0) {
          lastMbSyncRef.current.set(id, Date.now());
          void syncMailboxNow(id);
        }
      }
    });
    const nowMs = Date.now();
    const lastSync = lastMbSyncRef.current.get(id) ?? 0;
    if (nowMs - lastSync >= 30_000) {
      lastMbSyncRef.current.set(id, nowMs);
      void syncMailboxNow(id);
    }
  }, []);

  const onSelectUnified = useCallback((kind: UnifiedKind) => {
    setUnifiedView(kind);
    setLastMailViewPref({ kind: "unified", unified: kind });
    setScheduledOpen(false);
    setMentionsOpen(false);
    setSnoozedOpen(false);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setInsightsOpen(false);
    setQuickFilter("all");
    setInboxCategory("all");
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    void loadUnifiedMessages(kind, "dateReceived", 0, 200).then((p) => {
      if (p) setLoaded(p);
    });
  }, []);

  const refreshDrafts = useCallback(async () => {
    const list = await listSavedDrafts(null);
    setSavedDrafts(list);
  }, []);

  const refreshContactLookup = useCallback(async () => {
    const list = await loadContacts();
    if (!list) return;
    const map = new Map<string, { id: number; displayName: string; isVip: boolean }>();
    for (const c of list) {
      for (const em of c.emails) {
        map.set(em.trim().toLowerCase(), {
          id: Number(c.id),
          displayName: c.displayName,
          isVip: c.isVip,
        });
      }
    }
    setContactLookup(map);
  }, []);

  useEffect(() => {
    if (source !== "store") return;
    void refreshDrafts();
    void refreshContactLookup();
  }, [source, syncRefreshTick, refreshDrafts, refreshContactLookup]);

  const onSelectScheduled = useCallback(() => {
    setScheduledOpen(true);
    setSnoozedOpen(false);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setUnifiedView(null);
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    void refreshOutbox();
  }, [refreshOutbox]);

  const notifiedFollowUpsRef = useRef<Set<number>>(new Set());

  const refreshFollowUps = useCallback(async () => {
    const items = await listFollowUps();
    setFollowUpItems(items);
    if (shouldNotifyDesktop(false)) {
      for (const item of items) {
        const id = Number(item.messageId);
        if (item.isDue && !notifiedFollowUpsRef.current.has(id)) {
          notifiedFollowUpsRef.current.add(id);
          pushInAppToast({
            title: "Follow-up due",
            body: item.subject || "No reply received yet",
            onOpen: () => {
              setMode("mail");
              select(id, { range: false, toggle: false });
            },
          });
          void notifyDesktop(
            "Follow-up due",
            item.subject || "No reply received yet",
            JSON.stringify({ kind: "mail", messageId: id }),
          );
        }
      }
    }
  }, []);

  useEffect(() => {
    if (source !== "store") return;
    void refreshFollowUps();
    const t = setInterval(() => void refreshFollowUps(), 60000);
    return () => clearInterval(t);
  }, [source, refreshFollowUps]);

  // Check if a locked local encrypted vault exists on a keyring-less session.
  useEffect(() => {
    if (source !== "store") return;
    let alive = true;
    void getLocalVaultStatus().then((st) => {
      if (alive && st && !st.nativeKeyringAvailable && st.vaultExists && !st.vaultUnlocked) {
        setVaultBannerNeeded(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [source]);

  const refreshSubscriptions = useCallback(async () => {
    const items = await listSubscriptions();
    setSubscriptionItems(items);
  }, []);

  const onSelectSnoozed = useCallback(() => {
    setSnoozedOpen(true);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setScheduledOpen(false);
    setMentionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setUnifiedView(null);
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    void refreshSnoozed();
  }, [refreshSnoozed]);

  const onSelectFollowUps = useCallback(() => {
    setFollowUpsOpen(true);
    setSubscriptionsOpen(false);
    setSnoozedOpen(false);
    setScheduledOpen(false);
    setMentionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setUnifiedView(null);
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    void refreshFollowUps();
  }, [refreshFollowUps]);

  const onSelectSubscriptions = useCallback(() => {
    setSubscriptionsOpen(true);
    setFollowUpsOpen(false);
    setSnoozedOpen(false);
    setScheduledOpen(false);
    setMentionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setUnifiedView(null);
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    void refreshSubscriptions();
  }, [refreshSubscriptions]);

  const onSelectDrafts = useCallback(() => {
    setDraftsOpen(true);
    setAttachmentsOpen(false);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setScheduledOpen(false);
    setMentionsOpen(false);
    setSnoozedOpen(false);
    setUnifiedView(null);
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    void refreshDrafts();
  }, [refreshDrafts]);

  const onSelectTasks = useCallback(() => {
    setMode("tasks");
  }, []);

  const onSelectAttachments = useCallback(() => {
    setAttachmentsOpen(true);
    setDraftsOpen(false);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setScheduledOpen(false);
    setMentionsOpen(false);
    setSnoozedOpen(false);
    setUnifiedView(null);
    setOpenSmart(undefined);
    setQuery(EMPTY_QUERY);
    setMode("mail");
  }, []);

  const onResumeDraft = useCallback(
    (d: SavedDraft) => {
      try {
        localStorage.setItem("lm-mail:compose-draft-id", String(d.id));
      } catch {
        // ignore
      }
      void callHost("open_compose", { mode: "new", theme: null, messageId: null });
    },
    [],
  );

  const onDiscardDraft = useCallback(
    (draftId: number) => {
      void removeSavedDraft(draftId).then(() => refreshDrafts());
    },
    [refreshDrafts],
  );

  const onDuplicateDraft = useCallback(
    (d: SavedDraft) => {
      const acct = statuses?.find((a) => Number(a.id) === Number(d.accountId)) ?? statuses?.[0];
      if (!acct) return;
      void callHost<number>("save_draft", {
        draftId: null,
        accountId: Number(acct.id),
        from: acct.email,
        to: d.to,
        cc: d.cc,
        bcc: d.bcc,
        subject: d.subject.trim() ? `${d.subject.trim()} (Copy)` : "(Copy)",
        bodyPlain: d.bodyPlain,
        bodyHtml: d.bodyHtml,
        richText: d.richText,
        inReplyTo: null,
        references: [],
        syncRemote: false,
      })
        .then(() => refreshDrafts())
        .catch(() => {});
    },
    [statuses, refreshDrafts],
  );

  const onPreviewAttachment = useCallback(
    (messageId: number, partId: number, partsOverride?: readonly number[]) => {
      const derived =
        partsOverride ??
        (body?.attachments
          ?.filter((a) => a.downloaded)
          .map((a) => Number(a.partId)) ?? []);
      const parts = derived.includes(partId) ? derived : [partId, ...derived];
      setQuickLook({ messageId, partId, parts, zoom: 1, loading: true, error: null, data: null });
      void previewAttachment(messageId, partId)
        .then((data) => {
          setQuickLook((cur) =>
            cur && cur.messageId === messageId && cur.partId === partId
              ? { ...cur, loading: false, error: null, data }
              : cur,
          );
        })
        .catch((e) => {
          setQuickLook((cur) =>
            cur && cur.messageId === messageId && cur.partId === partId
              ? { ...cur, loading: false, error: String(e), data: null }
              : cur,
          );
        });
    },
    [body],
  );

  const onCreateRuleFromMessage = useCallback((senderAddr: string, subject: string) => {
    const cleanAddr = senderAddr.trim();
    const ruleTitle = cleanAddr
      ? `From ${cleanAddr.split("@")[0] ?? cleanAddr}`
      : subject.trim().slice(0, 32) || "New rule";
    setRuleSeed({
      name: ruleTitle,
      field: cleanAddr ? "from" : "subject",
      value: cleanAddr || subject.trim(),
    });
    setSettingsInitialTab("rules");
    setSettingsOpen(true);
  }, []);

  const onAddContactFromSender = useCallback(
    async (name: string, addr: string, isVip: boolean) => {
      const existing = contactLookup.get(addr.trim().toLowerCase());
      await saveContactEntry({
        id: existing ? existing.id : null,
        displayName: name.trim() || addr.trim(),
        givenName: null,
        familyName: null,
        organization: null,
        title: null,
        birthday: null,
        isVip,
        emails: [addr.trim()],
        phones: [],
      });
      await refreshContactLookup();
    },
    [contactLookup, refreshContactLookup],
  );

  const onFilterFromSender = useCallback((addr: string) => {
    setMode("mail");
    setScheduledOpen(false);
    setMentionsOpen(false);
    setSnoozedOpen(false);
    setFollowUpsOpen(false);
    setSubscriptionsOpen(false);
    setDraftsOpen(false);
    setAttachmentsOpen(false);
    setQuery({ tokens: [{ field: "from", value: addr.trim() }], text: "" });
  }, []);

  const onMarkAllReadMailbox = useCallback(
    (mailboxId: number) => {
      setActionError(null);
      void markAllRead(mailboxId)
        .then(() => reloadStore(false))
        .catch((e) => setActionError(String(e)));
    },
    [reloadStore],
  );

  const onRenameMailbox = useCallback(
    async (mailboxId: number, newName: string) => {
      setActionError(null);
      try {
        await renameMailbox(mailboxId, newName);
        await reloadStore(false);
      } catch (e) {
        setActionError(String(e));
      }
    },
    [reloadStore],
  );

  const onDeleteMailbox = useCallback(
    async (mailboxId: number) => {
      setActionError(null);
      try {
        await deleteMailbox(mailboxId);
        await reloadStore(false);
      } catch (e) {
        setActionError(String(e));
      }
    },
    [reloadStore],
  );

  /**
   * 03 §9 point 5: opening a saved search re-runs it.
   *
   * ⚠⚠ THE PREDICATE GOES STRAIGHT TO `search_messages`, and the field is
   * CLEARED rather than filled with it. Filling the field would re-enter the
   * search effect and re-derive a query from the text — a second parse of a
   * string that is already exactly what the backend wants — and any difference
   * between the two parses would show as a saved search that returns something
   * else when opened. One path, per `smart.rs`'s own argument for storing the
   * string rather than an AST.
   * ⚠ Clearing the query makes the search effect return early, so it does not
   * race this and overwrite the rows with an empty-query result.
   */
  const onSelectSmart = useCallback((m: SmartMailbox) => {
    const id = Number(m.id);
    setQuery(EMPTY_QUERY);
    setUnifiedView(null);
    setScheduledOpen(false);
    setMentionsOpen(false);
    setOpenSmart(id);
    setNaming(undefined);
    void searchMessages(m.predicate, 0, 200).then((r) => {
      if (!r) return;
      setSearchUsedIndex(r.usedIndex);
      setLoaded({ messages: r.messages, total: r.total, ...(r.error ? { error: r.error } : {}) });
    });
  }, []);

  const onRemoveSmart = useCallback(
    (id: number) => {
      void removeSmartMailbox(id).then(async (ok) => {
        if (!ok) return;
        // ⚠ Re-read the list rather than splicing it locally. The same argument
        // the re-consent path makes: the store is what the sidebar shows, and
        // "we just pressed delete" is not the same fact as "the row is gone".
        const sm = await loadSmartMailboxes();
        if (sm) setSmart(sm);
        // Removing the mailbox that is currently open has to put the list
        // somewhere real, or the user is left reading results from a saved
        // search that no longer exists.
        if (openSmart === id) {
          setOpenSmart(undefined);
          const p = await loadMessages(mailbox.id, "dateReceived", 0, 200);
          if (p) setLoaded(p);
        }
      });
    },
    [openSmart, mailbox.id],
  );

  /** `⌘⇧S`. ⚠ Refuses when there is no search on screen: §9 point 5 saves the
   *  search that is showing, and with an empty field there is nothing to name.
   *  `smart::save` would refuse the empty predicate anyway — this just declines
   *  to open a naming row that could only end in that refusal. */
  const onSaveSearch = useCallback(() => {
    if (!scopedQuery.trim()) return;
    setNaming({ value: toQueryString(query) });
  }, [scopedQuery, query]);

  const onCommitName = useCallback(() => {
    const value = naming?.value ?? "";
    void saveSmartMailbox(value, scopedQuery).then(async (r) => {
      if (!r.ok) {
        // ⚠ The row STAYS OPEN carrying the backend's sentence. Closing it on a
        // duplicate name would discard what the user typed and tell them
        // nothing.
        setNaming({ value, error: r.detail });
        return;
      }
      setNaming(undefined);
      const sm = await loadSmartMailboxes();
      if (sm) setSmart(sm);
    });
  }, [naming, scopedQuery]);

  const onCreateSmart = useCallback(async (name: string, predicate: string): Promise<string | null> => {
    const r = await saveSmartMailbox(name, predicate);
    if (!r.ok) return r.detail;
    const sm = await loadSmartMailboxes();
    if (sm) setSmart(sm);
    return null;
  }, []);

  // ⚠ Empty while deciding, NOT the fixture. Rendering invented mail for the
  // one frame it takes to resolve an `invoke` is a flash of fake data on every
  // launch — the same shape as the 13 palette repaints the self-test gate was
  // added to stop.
  const messages =
    source === "store" ? (loaded?.messages ?? []) : source === "fixture" ? MESSAGES : [];
  const inboxMeetingLinks = useMemo<readonly InboxMeetingLink[]>(() => {
    const out: InboxMeetingLink[] = [];
    const seen = new Set<string>();
    for (const m of messages) {
      const mtg = extractMeetingUrl(m.subject, m.preview);
      if (!mtg || seen.has(mtg.url)) continue;
      seen.add(mtg.url);
      out.push({
        messageId: m.id,
        subject: m.subject || "(No subject)",
        sender: m.from.name || m.from.addr,
        url: mtg.url,
        label: mtg.label,
      });
      if (out.length >= 12) break;
    }
    return out;
  }, [messages]);
  const order = useMemo(() => messages.map((m) => m.id), [messages]);

  // ⚠⚠ 03 §5'S VIRTUALISED LIST, AND THE GATE IS THE INTERESTING PART.
  //
  // The store can page and order a whole mailbox — `list::page` takes an offset
  // and returns the TRUE total — so the list can scroll 200,000 rows while
  // holding ~30. It could not do that until 2026-08-31: it asked for 200 rows
  // once and never asked again, which is why NFR-2 ("60 fps at 200k rows") had
  // nothing to measure.
  //
  // ⚠ It engages only where the store's order IS the user's order:
  //   · `grouped` shows one row per THREAD (03 §5) and `list::page` pages
  //     MESSAGES, so collapsing client-side changes how many rows exist.
  //     ❗ Grouping is ON BY DEFAULT, so the default view is still paged.
  //   · a search is its own ordered set, already server-side and already a page.
  //   · `subject` has no ordering in `Sort` (`dateReceived | sender`), and
  //     sorting one loaded page by subject while showing a 200k scrollbar
  //     would be a lie the user cannot see.
  // Each of those is a real gap rather than a simplification, and each is named
  // in HANDOFF rather than left for the next reader to rediscover.
  const serverSort: Sort | undefined =
    sort === "date" ? "dateReceived" : sort === "from" ? "sender" : "subject";
  const [searchServerBusy, setSearchServerBusy] = useState(false);
  const [searchServerNote, setSearchServerNote] = useState("");
  const canVirtualise =
    source === "store" &&
    queryIsEmpty(query) &&
    serverSort !== undefined &&
    openSmart === undefined;
  const win = useMessageWindow(
    mailbox.id,
    serverSort ?? "dateReceived",
    canVirtualise,
    unifiedView === null ? grouped : false,
    unifiedView,
  );
  winRefreshRef.current = canVirtualise ? win.refresh : null;
  const virtualWindow = canVirtualise ? win : undefined;
  const statusTotal = virtualWindow ? virtualWindow.total : messages.length;
  const statusUnread = virtualWindow
    ? unifiedView !== null
      ? unifiedView === "all_inboxes"
        ? (boxes ?? [])
            .filter((b) => (b.role ?? "").toLowerCase() === "inbox")
            .reduce((acc, b) => acc + b.unread, 0)
        : messages.filter((m) => m.unread).length
      : (boxes?.find((b) => b.id === mailbox.id)?.unread ?? 0)
    : messages.filter((m) => m.unread).length;

  const findMessage = useCallback(
    (id: number) => virtualWindow?.findById(id) ?? messages.find((m) => m.id === id),
    [virtualWindow, messages],
  );
  findMessageRef.current = findMessage;

  const optimisticRemoveFromList = useCallback(
    (removedIds: readonly number[]) => {
      if (removedIds.length === 0) return;
      const gone = new Set(removedIds);
      const firstGoneIdx = messages.findIndex((m) => gone.has(m.id));
      const remaining = messages.filter((m) => !gone.has(m.id));
      setSelection((prev) => {
        const kept = [...prev].filter((id) => !gone.has(id));
        if (kept.length > 0) return new Set(kept);
        let nextMsg: Message | undefined =
          firstGoneIdx >= 0 && remaining.length > 0
            ? remaining[Math.min(firstGoneIdx, remaining.length - 1)]
            : undefined;
        if (!nextMsg && virtualWindow) {
          const vIdx = virtualWindow.indexOfId(removedIds[0]!);
          if (vIdx >= 0) {
            const after = virtualWindow.at(vIdx + 1);
            const before = vIdx > 0 ? virtualWindow.at(vIdx - 1) : undefined;
            nextMsg = (after && !gone.has(after.id) ? after : undefined) ?? (before && !gone.has(before.id) ? before : undefined);
          }
        }
        if (!nextMsg) nextMsg = remaining[0];
        if (nextMsg) {
          setAnchor(nextMsg.id);
          return new Set([nextMsg.id]);
        }
        return new Set();
      });
      setLoaded((prev) => {
        if (!prev) return prev;
        const filtered = prev.messages.filter((m) => !gone.has(m.id));
        const removedCount = prev.messages.length - filtered.length;
        if (removedCount === 0) return prev;
        return {
          ...prev,
          messages: filtered,
          total: Math.max(0, prev.total - removedCount),
        };
      });
    },
    [messages, virtualWindow],
  );

  const refreshAfterAction = useCallback(
    async (removedIds?: readonly number[]) => {
      if (removedIds && removedIds.length > 0) {
        optimisticRemoveFromList(removedIds);
      }
      if (virtualWindow) virtualWindow.refresh();
      const loadPage = async () => {
        if (openSmart !== undefined) {
          const sm = smart?.find((x) => Number(x.id) === openSmart);
          if (sm) {
            const r = await searchMessages(sm.predicate, 0, 200);
            if (r) {
              setSearchUsedIndex(r.usedIndex);
              setLoaded({ messages: r.messages, total: r.total, ...(r.error ? { error: r.error } : {}) });
            }
          }
        } else if (unifiedView !== null) {
          const p = await loadUnifiedMessages(unifiedView, serverSort ?? "dateReceived", 0, 200);
          if (p) setLoaded(p);
        } else if (!queryIsEmpty(query)) {
          const r = await searchMessages(scopedQuery, 0, 200);
          if (r) {
            setSearchUsedIndex(r.usedIndex);
            setLoaded({ messages: r.messages, total: r.total, ...(r.error ? { error: r.error } : {}) });
          }
        } else {
          const p = await loadMessages(mailbox.id, serverSort ?? "dateReceived", 0, 200, grouped);
          if (p) setLoaded(p);
        }
      };
      const [mbs] = await Promise.all([loadMailboxes(), loadPage()]);
      if (mbs) {
        setBoxes(
          mbs.map((m) => ({
            id: Number(m.id),
            accountId: Number(m.accountId),
            parentId: m.parentId !== null ? Number(m.parentId) : null,
            name: m.name,
            path: m.path,
            delimiter: m.delimiter,
            role: m.role,
            total: Number(m.total),
            unread: Number(m.unread),
            accountName: m.accountName,
          })),
        );
      }
    },
    [optimisticRemoveFromList, virtualWindow, openSmart, unifiedView, smart, query, scopedQuery, mailbox.id, serverSort, grouped],
  );

  const activeMailboxId =
    openSmart === undefined && unifiedView === null && queryIsEmpty(query) ? mailbox.id : null;

  const onRowAction = useCallback(
    (
      messageId: number,
      action: "archive" | "delete" | "toggleRead" | "toggleFlag" | "snooze",
    ) => {
      if (source !== "store") return;
      const srcMb = activeMailboxId;
      setActionError(null);
      if (action === "archive") {
        if (srcMb !== null) optimisticRemoveFromList([messageId]);
        void archiveMessages([messageId], srcMb).then(async (res) => {
          if (!res.ok) {
            if (res.error) setActionError(res.error);
            await refreshAfterAction();
            return;
          }
          showMailUndo("Archived 1 message", [messageId], srcMb);
          await refreshAfterAction();
        });
      } else if (action === "delete") {
        optimisticRemoveFromList([messageId]);
        void deleteMessages([messageId], srcMb).then(async (res) => {
          if (!res.ok) {
            if (res.error) setActionError(res.error);
            await refreshAfterAction();
            return;
          }
          showMailUndo("Moved 1 message to Trash", [messageId], srcMb);
          await refreshAfterAction();
        });
      } else if (action === "toggleRead") {
        const msg = findMessage(messageId);
        const makeSeen = msg ? msg.unread : true;
        void setMessagesFlags([messageId], srcMb, { seen: makeSeen }).then(async (res) => {
          if (!res.ok) {
            if (res.error) setActionError(res.error);
            return;
          }
          await refreshAfterAction();
        });
      } else if (action === "toggleFlag") {
        const msg = findMessage(messageId);
        const makeFlagged = msg ? !msg.flagged : true;
        void setMessagesFlags([messageId], srcMb, { flagged: makeFlagged }).then(async (res) => {
          if (!res.ok) {
            if (res.error) setActionError(res.error);
            return;
          }
          await refreshAfterAction();
        });
      } else if (action === "snooze") {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(9, 0, 0, 0);
        const untilUtc = Math.floor(tomorrow.getTime() / 1000);
        void snoozeMessages([messageId], untilUtc).then(async (res) => {
          if (!res.ok) {
            if (res.error) setActionError(res.error);
            return;
          }
          await refreshSnoozed();
          await refreshAfterAction([messageId]);
        });
      }
    },
    [source, activeMailboxId, findMessage, optimisticRemoveFromList, refreshAfterAction, refreshSnoozed, showMailUndo],
  );

  const onArchiveSelected = useCallback(() => {
    if (source !== "store" || selection.size === 0) return;
    const ids = [...selection];
    const srcMb = activeMailboxId;
    setActionError(null);
    if (srcMb !== null) optimisticRemoveFromList(ids);
    void archiveMessages(ids, srcMb).then(async (res) => {
      if (!res.ok) {
        if (res.error) setActionError(res.error);
        await refreshAfterAction();
        return;
      }
      showMailUndo(
        `Archived ${ids.length} message${ids.length === 1 ? "" : "s"}`,
        ids,
        srcMb,
      );
      await refreshAfterAction();
    });
  }, [source, selection, activeMailboxId, optimisticRemoveFromList, refreshAfterAction, showMailUndo]);

  const onDeleteSelected = useCallback(() => {
    if (source !== "store" || selection.size === 0) return;
    const ids = [...selection];
    const srcMb = activeMailboxId;
    setActionError(null);
    optimisticRemoveFromList(ids);
    void deleteMessages(ids, srcMb).then(async (res) => {
      if (!res.ok) {
        if (res.error) setActionError(res.error);
        await refreshAfterAction();
        return;
      }
      showMailUndo(
        `Moved ${ids.length} message${ids.length === 1 ? "" : "s"} to Trash`,
        ids,
        srcMb,
      );
      await refreshAfterAction();
    });
  }, [source, selection, activeMailboxId, optimisticRemoveFromList, refreshAfterAction, showMailUndo]);

  const onSnoozeSelected = useCallback(
    (untilUtc: number) => {
      if (source !== "store" || selection.size === 0) return;
      const ids = [...selection];
      setActionError(null);
      void snoozeMessages(ids, untilUtc).then(async (res) => {
        if (!res.ok) {
          if (res.error) setActionError(res.error);
          return;
        }
        await refreshSnoozed();
        await refreshAfterAction(ids);
      });
    },
    [source, selection, refreshSnoozed, refreshAfterAction],
  );

  const onUnsnoozeOne = useCallback(
    async (messageId: number) => {
      setActionError(null);
      const res = await unsnoozeMessages([messageId]);
      if (!res.ok && res.error) {
        setActionError(res.error);
        return;
      }
      await refreshSnoozed();
      await reloadStore(false);
    },
    [refreshSnoozed, reloadStore],
  );

  const onRescheduleSnooze = useCallback(
    async (messageId: number, untilUtc: number) => {
      setActionError(null);
      const res = await snoozeMessages([messageId], untilUtc);
      if (!res.ok && res.error) {
        setActionError(res.error);
        return;
      }
      await refreshSnoozed();
    },
    [refreshSnoozed],
  );

  const onToggleReadSelected = useCallback(() => {
    if (source !== "store" || selection.size === 0) return;
    const ids = [...selection];
    const anyUnread = ids.some((id) => findMessage(id)?.unread ?? true);
    setActionError(null);
    void setMessagesFlags(ids, activeMailboxId, { seen: anyUnread }).then(async (res) => {
      if (!res.ok) {
        if (res.error) setActionError(res.error);
        return;
      }
      await refreshAfterAction();
    });
  }, [source, selection, activeMailboxId, findMessage, refreshAfterAction]);

  const onMarkSelectedRead = useCallback(() => {
    if (source !== "store" || selection.size === 0) return;
    const ids = [...selection];
    setActionError(null);
    void setMessagesFlags(ids, activeMailboxId, { seen: true }).then(async (res) => {
      if (!res.ok) {
        if (res.error) setActionError(res.error);
        return;
      }
      await refreshAfterAction();
    });
  }, [source, selection, activeMailboxId, refreshAfterAction]);

  const onToggleFlagSelected = useCallback(() => {
    if (source !== "store" || selection.size === 0) return;
    const ids = [...selection];
    const anyUnflagged = ids.some((id) => !(findMessage(id)?.flagged ?? false));
    setActionError(null);
    void setMessagesFlags(ids, activeMailboxId, { flagged: anyUnflagged }).then(async (res) => {
      if (!res.ok) {
        if (res.error) setActionError(res.error);
        return;
      }
      await refreshAfterAction();
    });
  }, [source, selection, activeMailboxId, findMessage, refreshAfterAction]);

  const onMarkJunkSelected = useCallback(
    (isJunk: boolean) => {
      if (source !== "store" || selection.size === 0) return;
      const ids = [...selection];
      const srcMb = activeMailboxId;
      setActionError(null);
      optimisticRemoveFromList(ids);
      void markMessagesJunk(ids, srcMb, isJunk).then(async (res) => {
        if (!res.ok) {
          if (res.error) setActionError(res.error);
          await refreshAfterAction();
          return;
        }
        showMailUndo(
          isJunk
            ? `Marked ${ids.length} message${ids.length === 1 ? "" : "s"} as Junk`
            : `Moved ${ids.length} message${ids.length === 1 ? "" : "s"} out of Junk`,
          ids,
          srcMb,
          isJunk ? "junk" : "notJunk",
        );
        await refreshAfterAction();
      });
    },
    [source, selection, activeMailboxId, optimisticRemoveFromList, refreshAfterAction, showMailUndo],
  );

  const onApplyRulesSelected = useCallback(() => {
    if (source !== "store" || selection.size === 0) return;
    const ids = [...selection];
    const mbId = activeMailboxId ?? mailbox.id;
    setActionError(null);
    void runRulesOnMessages(ids, mbId).then(async (res) => {
      if (!res.ok) {
        if (res.error) setActionError(res.error);
        return;
      }
      await refreshAfterAction();
    });
  }, [source, selection, activeMailboxId, mailbox.id, refreshAfterAction]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    void setWindowTheme(theme);
  }, [theme]);

  // Latest state, readable synchronously by the self-test. `useState` values
  // captured in a closure would be the render-time snapshot, which is exactly
  // the staleness the async controls exist to avoid.
  const snap = useRef<AppSnapshot>(null!);
  snap.current = {
    layout, sidebar, addresses, menubar, theme, query, sort, grouped,
    selection: [...selection], headerOpen, sortbar,
  };

  // §5: Shift extends from the anchor and REPLACES the selection — a range
  // taken after a toggle must not silently keep strays scrolled out of view.
  const select = useCallback(
    (id: number, mods: { range: boolean; toggle: boolean }) => {
      setSelection((prev) => {
        const next = new Set<number>();
        if (mods.range) {
          if (virtualWindow) {
            const va = virtualWindow.indexOfId(anchor);
            const vb = virtualWindow.indexOfId(id);
            if (va >= 0 && vb >= 0) {
              const [lo, hi] = va <= vb ? [va, vb] : [vb, va];
              for (let k = lo; k <= hi; k++) {
                const row = virtualWindow.at(k);
                if (row) next.add(row.id);
              }
              if (next.size > 0) return next;
            }
          }
          const a = order.indexOf(anchor);
          const b = order.indexOf(id);
          if (a >= 0 && b >= 0) {
            const [lo, hi] = a <= b ? [a, b] : [b, a];
            for (let k = lo; k <= hi; k++) next.add(order[k]!);
            return next;
          }
          next.add(id);
          setAnchor(id);
          return next;
        }
        if (mods.toggle) {
          prev.forEach((v) => next.add(v));
          next.has(id) ? next.delete(id) : next.add(id);
          setAnchor(id);
          return next;
        }
        next.add(id);
        setAnchor(id);
        return next;
      });
    },
    [anchor, order, virtualWindow],
  );

  const stepSelection = useCallback(
    (forward: boolean) => {
      if (virtualWindow && virtualWindow.total > 0) {
        const curIdx = selectedId !== undefined ? virtualWindow.indexOfId(selectedId) : -1;
        const nextIdx =
          curIdx === -1
            ? forward
              ? 0
              : virtualWindow.total - 1
            : Math.max(0, Math.min(virtualWindow.total - 1, curIdx + (forward ? 1 : -1)));
        virtualWindow.ensure(nextIdx, nextIdx + 1);
        const hit = virtualWindow.at(nextIdx);
        if (hit) {
          pendingVirtualSelectRef.current = null;
          select(hit.id, { range: false, toggle: false });
        } else {
          pendingVirtualSelectRef.current = nextIdx;
        }
      } else {
        const curIdx = selectedId !== undefined ? order.indexOf(selectedId) : -1;
        const nextIdx =
          curIdx === -1
            ? forward
              ? 0
              : order.length - 1
            : Math.max(0, Math.min(order.length - 1, curIdx + (forward ? 1 : -1)));
        const nextId = order[nextIdx];
        if (nextId !== undefined) {
          select(nextId, { range: false, toggle: false });
        }
      }
    },
    [virtualWindow, selectedId, order, select],
  );

  // Commit deferred keyboard navigation once the target virtual page lands.
  useEffect(() => {
    const target = pendingVirtualSelectRef.current;
    if (target === null || !virtualWindow) return;
    const hit = virtualWindow.at(target);
    if (hit) {
      pendingVirtualSelectRef.current = null;
      select(hit.id, { range: false, toggle: false });
    }
  });

  // Two frames, not one: the first lets React commit, the second lets style and
  // layout settle before anything measures geometry.
  //
  // Raced against a timer because requestAnimationFrame does NOT fire in a
  // backgrounded or unmapped window, and the self-test has to run in exactly
  // those conditions — an offscreen webview under Xvfb, or a browser tab that
  // is not the active one. Without the fallback the run simply never finishes
  // and the status bar sits on "checking…" forever, which is what happened.
  const tick = () =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      requestAnimationFrame(() => requestAnimationFrame(finish));
      setTimeout(finish, 50);
    });

  const ranRef = useRef(false);
  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;

    // `flushSync` is the load-bearing part, not `tick`. A bare `fn(); await
    // tick()` only waits a bounded interval and resolves on whichever of the
    // rAF pair or the 50ms timer fires FIRST — so under a loaded container the
    // timer won, the harness read the DOM before React had committed, and
    // required checks failed on some images and passed on others with the same
    // binary. flushSync commits before it returns, which makes the read
    // ordered rather than merely likely. `tick` stays for layout and style
    // recalc, but it is no longer what makes the check correct.
    const after = async (fn: () => void): Promise<void> => {
      flushSync(fn);
      await tick();
    };
    const controls: Controls = {
      setLayout: (m) => after(() => setLayout(m)),
      setSidebar: (on) => after(() => setSidebar(on)),
      setAddresses: (on) => after(() => setAddresses(on)),
      setMenubar: (on) => after(() => setMenubar(on)),
      setSortbar: (on) => after(() => setSortbar(on)),
      setTheme: (m) => after(() => setTheme(m)),
      setQuery: (q) => after(() => setQuery(typeof q === "string" ? { tokens: [], text: q } : q)),
      setSort: (k) => after(() => setSort(k)),
      setGrouped: (on) => after(() => setGrouped(on)),
      setSelection: (arr) => after(() => setSelection(new Set(arr))),
      toggleThread: (id) => after(() => setOpenThreads((s) => toggle(s, id))),
      toggleDisclosure: (l) => after(() => setExpanded((s) => toggle(s, l))),
      toggleSection: (a) => after(() => setCollapsedSections((s) => toggle(s, a))),
      setHeaderOpen: (on) => after(() => setHeaderOpen(on)),
      snapshot: () => snap.current,
    };

    void (async () => {
      // ⚠ ONLY WHEN ASKED. This suite drives the live window — it switches
      // theme, layout, sidebar and menu bar, doubles the root font size and
      // mirrors the document to RTL — and it used to do all of that on every
      // mount. MEASURED 2026-08-13 on a plain launch: 13 whole-window palette
      // repaints in 1.58 s, including single-frame flashes of the light palette
      // between dark frames. The app was running its acceptance suite in front
      // of the user, in the AppImage and the browser alike.
      //
      // The checks are NOT made gentler in response — driving real state is
      // where their value comes from, and Findings 12, 13 and 14 all came out
      // of it. They simply do not run unbidden. `--selftest` for the matrix,
      // `?selftest=1` for a browser session.
      //
      // ⚠ This gate cannot fail silently, and that is deliberate: if it ever
      // stops letting the suite run, nothing calls `reportSelfTest`, the Rust
      // side's 45 s watchdog fires, and the binary exits 2 — which
      // `test-matrix.sh` reports as the app never having started. Perturbation
      // -tested, packaging/perturb-selftest-gate.sh.
      if (!(await selftestRequested())) return;
      // ⚠ Before anything else: the suite asserts on the fixture's exact
      // contents, so the rows have to be the fixture's before it looks.
      setSource("fixture");
      setSelfTestRunning(true);
      await tick();
      const report = await runSelfTest(controls);
      const failed = report.checks.filter((c) => c.required && !c.passed);
      // Surfaced in the status bar as well as reported, so a browser run says
      // the same thing the AppImage does.
      setSelfTest({ total: report.checks.length, failed: failed.length });
      (window as unknown as { __results?: unknown }).__results = report.checks;
      await reportSelfTest(report);
    })();
  }, []);

  // The host owns both of these answers; asking it keeps one source of truth.
  // Failure is not fatal — `host.ts` falls back to the same defaults the Rust
  // side would, so a browser session behaves like a defaulted desktop.
  useEffect(() => {
    void (async () => {
      const [layoutInfo, mod] = await Promise.all([buttonLayout(), modifierDefault()]);
      setWm({ side: layoutInfo.side, order: layoutInfo.order });
      setModifier(mod);
    })();
  }, []);

  // ⚠⚠ THE THEME IS HANDED OVER, and it is a product fix rather than a harness
  // one. The compose window mounts `<Compose/>`, not `<App/>`, so it never had
  // this state — and `tokens.css` gives `:root:not([data-theme])` the DARK
  // token set, so a user on Light who pressed New Message got a dark window.
  // ❗ The dependency array now names `theme`, which is the part that is easy
  // to get wrong: without it this closure keeps the theme it was built with and
  // the window opens in whatever was in force when the callback was last
  // memoised, which is a subtler version of the same bug.
  const openCompose = useCallback(
    (opts?: { mode: "reply" | "reply_all" | "forward"; messageId: number }) => {
      const invoke = (window as unknown as {
        __TAURI__?: { core?: { invoke: (c: string, a?: unknown) => Promise<unknown> } };
      }).__TAURI__?.core?.invoke;
      if (invoke) {
        void invoke("open_compose", {
          theme,
          mode: opts?.mode ?? null,
          messageId: opts?.messageId ?? null,
        }).catch(() => undefined);
      } else {
        const extra = opts ? `&mode=${opts.mode}&replyTo=${opts.messageId}` : "";
        window.open(`${location.pathname}?compose=1&theme=${theme}${extra}`, "_blank", "width=720,height=560");
      }
    },
    [theme],
  );

  const onReplySelected = useCallback(() => {
    if (source !== "store" || viewingId === undefined) return;
    openCompose({ mode: "reply", messageId: viewingId });
  }, [source, viewingId, openCompose]);

  const onReplyAllSelected = useCallback(() => {
    if (source !== "store" || viewingId === undefined) return;
    openCompose({ mode: "reply_all", messageId: viewingId });
  }, [source, viewingId, openCompose]);

  const onForwardSelected = useCallback(() => {
    if (source !== "store" || viewingId === undefined) return;
    openCompose({ mode: "forward", messageId: viewingId });
  }, [source, viewingId, openCompose]);

  const onForwardAsAttachment = useCallback(
    (messageId: number) => {
      if (source !== "store") return;
      void getMessageEmlAttachment(messageId)
        .then((dto) => {
          try {
            localStorage.setItem(
              "lm-mail:compose-eml-forward",
              JSON.stringify({
                subject: `Fwd: ${dto.subject}`,
                attachment: {
                  filename: dto.filename,
                  mimeType: dto.mimeType,
                  dataBase64: dto.bytesB64,
                  size: dto.sizeBytes,
                },
              }),
            );
          } catch {
            // ignore storage errors
          }
          openCompose();
        })
        .catch((e) => setActionError(String(e)));
    },
    [source, openCompose],
  );

  const handleLaunchAction = useCallback(
    (arg: string) => {
      if (!arg) return;
      if (arg === "--compose") {
        openCompose();
      } else if (arg === "--new-event") {
        setMode("calendar");
        setCalNewEventTick((n) => n + 1);
      } else if (/^mailto:/i.test(arg)) {
        const withoutScheme = arg.slice(7);
        const qIdx = withoutScheme.indexOf("?");
        const pathPart = qIdx >= 0 ? withoutScheme.slice(0, qIdx) : withoutScheme;
        const queryPart = qIdx >= 0 ? withoutScheme.slice(qIdx + 1) : "";
        const params = new URLSearchParams(queryPart);
        const splitAddr = (s: string) =>
          s
            .split(",")
            .map((x) => decodeURIComponent(x.trim()))
            .filter(Boolean);
        try {
          localStorage.setItem(
            "lm-mail:compose-mailto",
            JSON.stringify({
              to: splitAddr(pathPart),
              cc: splitAddr(params.get("cc") ?? ""),
              bcc: splitAddr(params.get("bcc") ?? ""),
              subject: params.get("subject") ?? "",
              body: params.get("body") ?? "",
            }),
          );
        } catch {
          // ignore
        }
        openCompose();
      } else if (/^amalgative-mail:/i.test(arg)) {
        const qIdx = arg.indexOf("?");
        const qs = new URLSearchParams(qIdx >= 0 ? arg.slice(qIdx + 1) : "");
        const kind = qs.get("kind");
        if (kind === "calendar") {
          setMode("calendar");
          const st = Number(qs.get("startUtc"));
          if (Number.isFinite(st) && st > 0) setCalAnchor(new Date(st * 1000));
          const eid = Number(qs.get("eventId"));
          if (Number.isFinite(eid) && eid > 0) setCalFocusEventId(eid);
          if (qs.get("meetingUrl")) setCallDrawerOpen(true);
        } else if (kind === "tasks") {
          setMode("tasks");
        } else {
          setMode("mail");
          void resolveAmalgativeMailLink(arg)
            .then((target) => {
              if (target.found && target.messageId !== null) {
                const mid = Number(target.messageId);
                setSelection(new Set([mid]));
                setAnchor(mid);
              } else if (target.searchQuery) {
                setQuery({ tokens: [], text: target.searchQuery });
              }
            })
            .catch(() => {
              // ignore malformed launch link
            });
        }
      } else if (arg.startsWith("import-ics:")) {
        const icsPath = arg.slice("import-ics:".length).trim();
        if (icsPath) {
          setMode("calendar");
          setPendingImportIcsPath(icsPath);
        }
      } else if (arg.startsWith("open-eml:")) {
        const emlPath = arg.slice("open-eml:".length).trim();
        if (emlPath) {
          setRawSourceOpen({ messageId: 0, text: "", loading: true, error: null, copied: false });
          void readEmlFilePreview(emlPath)
            .then((text) => {
              setRawSourceOpen({ messageId: 0, text, loading: false, error: null, copied: false });
            })
            .catch((e) => {
              setRawSourceOpen({ messageId: 0, text: "", loading: false, error: String(e), copied: false });
            });
        }
      }
    },
    [openCompose],
  );

  // Consume CLI launch actions (--compose, --new-event, mailto:...) once at startup
  // and listen for actions forwarded by a second single-instance launch.
  useEffect(() => {
    void takeLaunchAction().then((arg) => {
      if (arg) handleLaunchAction(arg);
    });
    const ev = (window as unknown as {
      __TAURI__?: {
        event?: {
          listen: (e: string, h: (evt: { payload: string }) => void) => Promise<() => void>;
        };
      };
    }).__TAURI__?.event;
    if (!ev) return;
    let live = true;
    let off: (() => void) | undefined;
    void ev
      .listen("launch:action", (evt) => {
        if (live && typeof evt.payload === "string") {
          handleLaunchAction(evt.payload);
        }
      })
      .then((u) => {
        off = u;
      })
      .catch(() => {
        // optional event
      });
    return () => {
      live = false;
      off?.();
    };
  }, [handleLaunchAction]);

  const onViewRawSource = useCallback((messageId: number) => {
    setRawSourceOpen({ messageId, text: "", loading: true, error: null, copied: false });
    void fetchMessageRawSource(messageId)
      .then((text) => {
        setRawSourceOpen((cur) =>
          cur && cur.messageId === messageId
            ? { messageId, text, loading: false, error: null, copied: false }
            : cur,
        );
      })
      .catch((e) => {
        setRawSourceOpen((cur) =>
          cur && cur.messageId === messageId
            ? { messageId, text: "", loading: false, error: String(e), copied: false }
            : cur,
        );
      });
  }, []);

  const onEmptyMailbox = useCallback(
    async (mailboxId: number) => {
      setActionError(null);
      try {
        const n = await emptyMailbox(mailboxId);
        setOutboxNotice(`Emptied ${n} message(s).`);
        await reloadStore(false);
        if (mailbox.id === mailboxId) {
          setLoaded({ messages: [], total: 0 });
          setSelection(new Set());
        }
      } catch (e) {
        setActionError(String(e));
      }
    },
    [reloadStore, mailbox.id],
  );

  const onSaveAllAttachments = useCallback(
    async (messageId: number, partIds: readonly number[]) => {
      setActionError(null);
      for (const pid of partIds) {
        await saveAttachment(messageId, pid);
      }
    },
    [],
  );

  const onQuickReply = useCallback(
    async (
      messageId: number,
      text: string,
      replyMode: "reply" | "reply_all" = "reply",
      opts?: {
        accountId?: number;
        fromEmail?: string;
        cc?: readonly string[];
        bcc?: readonly string[];
      },
    ) => {
      setActionError(null);
      const seed = await callHost<ComposeSeed | null>("prepare_compose", {
        messageId,
        mode: replyMode,
      });
      if (!seed) {
        setActionError("Could not prepare reply.");
        return;
      }
      const targetAcctId = opts?.accountId ?? Number(seed.accountId);
      const acct = statuses?.find((s) => Number(s.id) === targetAcctId) ?? statuses?.[0];
      if (!acct) {
        setActionError("No account is available to send from.");
        return;
      }
      const mergedCc = new Set<string>(replyMode === "reply_all" ? seed.cc : []);
      for (const c of opts?.cc ?? []) mergedCc.add(c);
      await composeAndQueue({
        accountId: Number(acct.id),
        from: opts?.fromEmail || acct.email,
        to: seed.to,
        cc: [...mergedCc],
        bcc: [...(opts?.bcc ?? [])],
        subject: seed.subject,
        body: `${text.trim()}\n\n${seed.body}`,
        htmlBody: null,
        attachments: [],
        inReplyTo: seed.inReplyTo,
        references: seed.references,
        holdSecs: getUndoHoldSecs(),
        sendAt: null,
        replyTo: null,
        priority: null,
      });
      setOutboxNotice(replyMode === "reply_all" ? "Reply All queued." : "Reply queued.");
      await refreshOutbox();
    },
    [statuses, refreshOutbox],
  );

  const onPopOutReply = useCallback(
    (messageId: number, text: string, replyMode: "reply" | "reply_all" = "reply") => {
      try {
        if (text.trim()) {
          localStorage.setItem("lm-mail:compose-quick-prefix", text);
        }
      } catch {
        // ignore
      }
      openCompose({ mode: replyMode, messageId });
    },
    [openCompose],
  );

  const onSaveAttachment = useCallback(async (messageId: number, partId: number) => {
    setActionError(null);
    try {
      const saved = await saveAttachment(messageId, partId);
      if (saved) {
        setSavedAttachment({
          messageId,
          partId,
          filename: saved.filename,
          path: saved.path,
        });
      }
    } catch (e) {
      setActionError(String(e));
    }
  }, []);

  const onOpenAttachment = useCallback(async (messageId: number, partId: number) => {
    setActionError(null);
    try {
      await openAttachment(messageId, partId);
    } catch (e) {
      setActionError(String(e));
    }
  }, []);

  const onWindowAction = useCallback((a: WinAction) => {
    if (a === "close" && getMinimizeOnClosePref()) {
      void windowCommand("minimise");
      return;
    }
    void windowCommand(a);
  }, []);

  const onMoveMessages = useCallback(
    (ids: readonly number[], destMailboxId: number) => {
      if (source !== "store" || ids.length === 0) return;
      const srcMb = activeMailboxId;
      setActionError(null);
      if (srcMb !== null) optimisticRemoveFromList(ids);
      void moveMessages(ids, srcMb, destMailboxId).then(async (res) => {
        if (!res.ok) {
          if (res.error) setActionError(res.error);
          await refreshAfterAction();
          return;
        }
        showMailUndo(
          `Moved ${ids.length} message${ids.length === 1 ? "" : "s"}`,
          ids,
          srcMb,
        );
        await refreshAfterAction();
      });
    },
    [source, activeMailboxId, optimisticRemoveFromList, refreshAfterAction, showMailUndo],
  );

  const onCreateMailbox = useCallback(
    async (accountId: number, name: string, parentId?: number | null) => {
      setActionError(null);
      try {
        await createMailbox(accountId, name, parentId);
        await reloadStore(false);
      } catch (e) {
        setActionError(String(e));
      }
    },
    [reloadStore],
  );

  const moveTargets = useMemo(() => {
    if (source !== "store" || !boxes) return [];
    const cur = boxes.find((b) => b.id === mailbox.id);
    const sameAcct = cur
      ? boxes.filter((b) => b.accountId === cur.accountId)
      : boxes;
    if (cur) {
      return flattenFolderTree(buildAccountFolderTree(sameAcct))
        .filter((n) => n.box !== null && n.box.id !== mailbox.id)
        .map((n) => ({ id: n.box!.id, name: n.fullLabel }));
    }
    const groupedByAcct = new Map<number, StoreBox[]>();
    for (const b of sameAcct) {
      const arr = groupedByAcct.get(b.accountId) ?? [];
      arr.push(b);
      groupedByAcct.set(b.accountId, arr);
    }
    const out: { id: number; name: string }[] = [];
    for (const acctBoxes of groupedByAcct.values()) {
      for (const n of flattenFolderTree(buildAccountFolderTree(acctBoxes))) {
        if (n.box !== null && n.box.id !== mailbox.id) {
          out.push({ id: n.box.id, name: n.fullLabel });
        }
      }
    }
    return out;
  }, [source, boxes, mailbox.id]);

      // Silent launch update check (respects local-only egress mode, MAS, and user preference).
  useEffect(() => {
    if (
      source !== "store" ||
      appStoreBuild ||
      autoCheckRanRef.current ||
      !getAutoCheckUpdatesPref()
    ) {
      return;
    }
    autoCheckRanRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdates()
        .then((res) => {
          if (
            res.updateAvailable &&
            res.latestVersion &&
            res.latestVersion !== getSkippedUpdateVersionPref()
          ) {
            setUpdateBanner(res);
            if (
              getAutoDownloadUpdatesPref() &&
              res.installMethod === "appimage" &&
              res.writable
            ) {
              void applyAppimageUpdate(res.latestVersion)
                .then((staged) => setUpdateStaged(staged))
                .catch(() => undefined);
            }
          }
        })
        .catch(() => undefined);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [source, appStoreBuild]);

  // Auto-archive newly arrived unread Inbox messages belonging to muted threads.
  useEffect(() => {
    if (source !== "store" || mutedThreads.size === 0 || !activeMailboxId) return;
    const curBox = boxes?.find((b) => b.id === activeMailboxId);
    const isInbox =
      curBox &&
      ((curBox.role ?? "").toLowerCase() === "inbox" ||
        curBox.name.trim().toLowerCase() === "inbox");
    if (!isInbox) return;
    const toArchive: number[] = [];
    for (const m of messages) {
      if (!m.unread) continue;
      if (processedMutedIdsRef.current.has(m.id)) continue;
      if (mutedThreads.has(m.parent ?? m.id)) {
        processedMutedIdsRef.current.add(m.id);
        toArchive.push(m.id);
      }
    }
    if (toArchive.length > 0) {
      void archiveMessages(toArchive, activeMailboxId)
        .then(() => reloadStore(false))
        .catch(() => undefined);
    }
  }, [source, messages, mutedThreads, activeMailboxId, boxes, reloadStore]);

  const onOneClickUnsubscribe = useCallback(async (messageId: number) => {
    await oneClickUnsubscribe(messageId);
  }, []);

  const onOpenPopout = useCallback(
    (messageId: number) => {
      if (source !== "store") return;
      void openMessageWindow(messageId, theme).catch((e: unknown) =>
        setActionError(String(e)),
      );
    },
    [source, theme],
  );

  // Track total unread across refreshes so background sync arrivals notify cleanly.
  const prevUnreadRef = useRef<number | null>(null);
  useEffect(() => {
    if (source !== "store" || !boxes) return;
    const inboxUnread = boxes
      .filter((b) => (b.role ?? "").toLowerCase() === "inbox" || b.name.toUpperCase() === "INBOX")
      .reduce((sum, b) => sum + b.unread, 0);
    void setBadgeCount(inboxUnread > 0 ? inboxUnread : null);
    const total = boxes.reduce((sum, b) => sum + b.unread, 0);
    if (prevUnreadRef.current !== null && total > prevUnreadRef.current && getNotificationsPref()) {
      const diff = total - prevUnreadRef.current;
      const latestUnread = messages
        .filter((m) => m.unread)
        .sort((a, b) => b.ts - a.ts)[0];
      const latestMuted = latestUnread
        ? mutedThreads.has(latestUnread.parent ?? latestUnread.id)
        : false;
      if (!latestMuted && shouldNotifyDesktop(false)) {
        const msgBody =
          diff === 1 ? "1 new unread message." : `${String(diff)} new unread messages.`;
        pushInAppToast({
          title: "Amalgative Mail",
          body: msgBody,
          onOpen: () => {
            setMode("mail");
            if (latestUnread) {
              setSelection(new Set([latestUnread.id]));
              setAnchor(latestUnread.id);
            }
          },
        });
        void notifyDesktop(
          "Amalgative Mail",
          msgBody,
          JSON.stringify({
            kind: "mail",
            ...(latestUnread ? { messageId: latestUnread.id } : {}),
          }),
        );
      }
    }
    prevUnreadRef.current = total;
  }, [source, boxes, messages, mutedThreads]);

  // Configurable auto-mark-as-read timer when a single unread message is opened.
  useEffect(() => {
    if (source !== "store" || mode !== "mail" || selection.size !== 1) return;
    const id = [...selection][0];
    if (id === undefined) return;
    const msg = findMessage(id);
    if (!msg?.unread) return;
    const delay = getMarkReadDelayMs();
    if (delay < 0) return;
    const timer = window.setTimeout(() => {
      void setMessagesFlags([id], activeMailboxId, { seen: true }).then(async (res) => {
        if (res.ok) await refreshAfterAction();
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [source, mode, selection, findMessage, activeMailboxId, refreshAfterAction]);

  const onSyncNow = useCallback(() => {
    if (syncingNow) return;
    if (workOffline) {
      setOutboxNotice("Currently offline — turn off Work Offline to sync.");
      return;
    }
    setSyncingNow(true);
    setActionError(null);
    void syncNow()
      .then(() => {
        setLastSyncAt(Math.floor(Date.now() / 1000));
        return reloadStore(false);
      })
      .catch((e) => setActionError(String(e)))
      .finally(() => setSyncingNow(false));
  }, [syncingNow, workOffline, reloadStore]);

  const onCleanupSender = useCallback(
    async (opts: {
      readonly action: "archive" | "move" | "delete";
      readonly messageIds: readonly number[];
      readonly pattern: string;
      readonly matchDomain: boolean;
      readonly destMailboxId?: number;
      readonly createRule: boolean;
    }) => {
      if (opts.messageIds.length === 0) return;
      setActionError(null);
      if (opts.action === "archive") {
        await archiveMessages(opts.messageIds, null);
        setOutboxNotice(`Archived ${opts.messageIds.length} message(s) from ${opts.pattern}.`);
      } else if (opts.action === "move" && opts.destMailboxId !== undefined) {
        await moveMessages(opts.messageIds, null, opts.destMailboxId);
        setOutboxNotice(`Moved ${opts.messageIds.length} message(s) from ${opts.pattern}.`);
      } else if (opts.action === "delete") {
        await deleteMessages(opts.messageIds, null);
        setOutboxNotice(`Deleted ${opts.messageIds.length} message(s) from ${opts.pattern}.`);
      }
      await refreshAfterAction();
      if (opts.createRule) {
        setRuleSeed({
          name: `Clean up ${opts.pattern}`,
          field: "from",
          value: opts.pattern,
        });
        setSettingsInitialTab("rules");
        setSettingsOpen(true);
      }
    },
    [refreshAfterAction],
  );

  const onMarkAllRead = useCallback(() => {
    if (source !== "store" || activeMailboxId === null) return;
    setActionError(null);
    void markAllRead(activeMailboxId)
      .then(() => refreshAfterAction())
      .catch((e) => setActionError(String(e)));
  }, [source, activeMailboxId, refreshAfterAction]);

  const onComposeTo = useCallback(
    (email: string) => {
      try {
        localStorage.setItem("lm-mail:compose-to", email);
      } catch {
        // ignore
      }
      openCompose();
    },
    [openCompose],
  );

  const onSetFlagColour = useCallback(
    (colourMask: number) => {
      if (source !== "store" || selection.size === 0) return;
      const ids = [...selection];
      setActionError(null);
      void setMessageFlagColour(ids, activeMailboxId, colourMask).then(async (res) => {
        if (!res.ok) {
          if (res.error) setActionError(res.error);
          return;
        }
        await refreshAfterAction();
      });
    },
    [source, selection, activeMailboxId, refreshAfterAction],
  );

  const onBlockSender = useCallback(
    (msgId: number, senderAddr: string | null) => {
      if (source !== "store") return;
      const addr = (senderAddr ?? "").trim();
      if (!addr) {
        setActionError("No sender address available to block.");
        return;
      }
      setActionError(null);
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
        .then(() => markMessagesJunk([msgId], activeMailboxId, true))
        .then(async () => {
          setOutboxNotice(`Blocked ${addr} (moved to Junk).`);
          await refreshAfterAction([msgId]);
        })
        .catch((e: unknown) => setActionError(String(e)));
    },
    [source, activeMailboxId, refreshAfterAction],
  );

  const onUnsubscribe = useCallback(
    (url: string | null, mailto: string | null) => {
      if (url) {
        let host = "";
        try {
          host = new URL(url).hostname;
        } catch {
          host = url;
        }
        setLinkClick({
          messageId: BigInt(viewingId ?? 0),
          url,
          asciiHost: host,
          unicodeHost: host,
          isInternationalised: false,
          cleanUrl: url,
          strippedParams: 0,
        });
        return;
      }
      if (mailto) {
        const withoutScheme = mailto.replace(/^mailto:/i, "");
        const qIdx = withoutScheme.indexOf("?");
        const pathPart = qIdx >= 0 ? withoutScheme.slice(0, qIdx) : withoutScheme;
        const queryPart = qIdx >= 0 ? withoutScheme.slice(qIdx + 1) : "";
        const params = new URLSearchParams(queryPart);
        try {
          localStorage.setItem(
            "lm-mail:compose-mailto",
            JSON.stringify({
              to: pathPart.split(",").map((x) => decodeURIComponent(x.trim())).filter(Boolean),
              cc: [],
              bcc: [],
              subject: params.get("subject") ?? "Unsubscribe",
              body: params.get("body") ?? "Unsubscribe",
            }),
          );
        } catch {
          // ignore
        }
        openCompose();
      }
    },
    [viewingId, openCompose],
  );

  const onContextAction = useCallback(
    (action: ContextMessageAction) => {
      if (action === "reply") onReplySelected();
      else if (action === "replyAll") onReplyAllSelected();
      else if (action === "forward") onForwardSelected();
      else if (action === "forwardAsAttachment") {
        const id = viewingId ?? selectedId;
        if (id !== undefined) onForwardAsAttachment(id);
      }
      else if (action === "toggleRead") onToggleReadSelected();
      else if (action === "toggleFlag") onToggleFlagSelected();
      else if (action === "archive") onArchiveSelected();
      else if (action === "junk") onMarkJunkSelected(true);
      else if (action === "notJunk") onMarkJunkSelected(false);
      else if (action === "blockSender") {
        const id = selectedId;
        if (id !== undefined) {
          onBlockSender(id, findMessage(id)?.from.addr ?? null);
        }
      } else if (action === "createRule") {
        const id = selectedId;
        if (id !== undefined) {
          const msg = findMessage(id);
          if (msg) onCreateRuleFromMessage(msg.from.addr, msg.subject);
        }
      } else if (action === "addToTasks") {
        const id = selectedId;
        if (id !== undefined) {
          const msg = findMessage(id);
          if (msg) {
            void saveTask({
              id: null,
              summary: msg.subject?.trim() || "(No subject)",
              description: `From ${msg.from.name || msg.from.addr}\n[msg:${msg.id}]`,
              priority: 0,
              dueUtc: null,
              isAllDay: false,
            }).then(() => listTasks(false).then((rows) => setTasksCount(rows.length)));
          }
        }
      } else if (action === "muteThread") {
        const id = selectedId;
        if (id !== undefined) {
          const msg = findMessage(id);
          onToggleMuteThread(msg?.parent ?? id);
        }
      } else if (action === "copyLink") {
        const id = viewingId ?? selectedId;
        if (id !== undefined) {
          void navigator.clipboard?.writeText(`amalgative-mail://open?messageId=${id}`);
        }
      } else if (action === "delete") onDeleteSelected();
    },
    [
      onReplySelected,
      onReplyAllSelected,
      onForwardSelected,
      onToggleReadSelected,
      onToggleFlagSelected,
      onArchiveSelected,
      onMarkJunkSelected,
      onBlockSender,
      onCreateRuleFromMessage,
      onToggleMuteThread,
      selectedId,
      findMessage,
      onDeleteSelected,
    ],
  );

  const nativeMac = isMacPlatform();
  const menuState: MenuState = {
    mode, layout, sidebar, menubar, addresses, headerAddressMode, compactMsgButtons, theme, darkMessages, sort, grouped, inboxCategories: inboxCatsEnabled, workOffline, enabledSurfaces, modifier, sortbar,
  };
  const menuActions: MenuActions = {
    setMode,
    setLayout,
    setSidebar,
    setMenubar,
    setAddresses,
    setHeaderAddressMode,
    setCompactMsgButtons,
    setSortbar,
    setTheme: (t: Theme) => setTheme(t),
    setDarkMessages,
    setSort,
    setGrouped,
    openAttachments: () => onSelectAttachments(),
    openInsights: () => {
      setMode("mail");
      setScheduledOpen(false);
      setSnoozedOpen(false);
      setFollowUpsOpen(false);
      setSubscriptionsOpen(false);
      setDraftsOpen(false);
      setAttachmentsOpen(false);
      setMentionsOpen(false);
      setInsightsOpen(true);
    },
    openTasks: () => {
      if (!enabledSurfacesRef.current.tasks) return;
      onSelectTasks();
    },
    openCallChat: () => {
      if (!enabledSurfacesRef.current.calls) return;
      if (mode === "mail") {
        setCallDrawerOpen((o) => {
          if (!o) {
            setTasksDrawerOpen(false);
            setAssistantOpen(false);
          }
          return !o;
        });
      } else {
        setCallDrawerOpen(false);
        setMode("calls");
      }
    },
    setInboxCategories: (on: boolean) => {
      setInboxCategoriesPref(on);
      setInboxCatsEnabled(on);
      if (!on) setInboxCategory("all");
    },
    syncAllDav: () => {
      if (workOffline) {
        setOutboxNotice("Currently offline — turn off Work Offline to sync.");
        return;
      }
      void syncAllDavSources();
    },
    toggleWorkOffline,
    openProfilesSettings: () => {
      setSettingsInitialTab("general");
      setSettingsOpen(true);
    },
    openSettings: () => {
      setSettingsInitialTab("general");
      setSettingsOpen(true);
    },
    ...(appStoreBuild
      ? {}
      : {
          checkForUpdates: () => {
            setSettingsInitialTab("updates");
            setSettingsAutoCheckTick((n) => n + 1);
            setSettingsOpen(true);
          },
        }),
    openAbout: () => setAboutOpen(true),
    openHelp: () => setHelpOpen(true),
    supportDev: () => void openExternalUrl("https://ko-fi.com/amalgative"),
    openShortcuts: () => setShortcutsOpen(true),
    openCommandPalette: () => setPaletteOpen(true),
    openConnectionDoctor: () => setDoctorOpen(true),
    editCommand: (cmd) => {
      if (cmd === "copy") {
        const selText = window.getSelection()?.toString() ?? "";
        const ok = document.execCommand("copy");
        if (!ok && selText) {
          void navigator.clipboard?.writeText(selText);
        }
        return;
      }
      try {
        document.execCommand(cmd);
      } catch {
        // ignore if unsupported in context
      }
    },
    syncNow: onSyncNow,
    openOnboarding: () => {
      setSkipped(false);
      setShowOnboarding(true);
    },
    openCompose: () => openCompose(),
    windowCommand: onWindowAction,
    ...(source === "store" && activeMailboxId !== null ? { markAllRead: onMarkAllRead } : {}),
    ...(source === "store" && selectedId !== undefined
      ? {
          replySelected: onReplySelected,
          replyAllSelected: onReplyAllSelected,
          forwardSelected: onForwardSelected,
          viewRawSourceSelected: () => onViewRawSource(selectedId),
        }
      : {}),
    ...(source === "store" && selection.size > 0
      ? {
          archiveSelected: onArchiveSelected,
          deleteSelected: onDeleteSelected,
          toggleReadSelected: onToggleReadSelected,
          toggleFlagSelected: onToggleFlagSelected,
          markJunkSelected: () => onMarkJunkSelected(true),
          markNotJunkSelected: () => onMarkJunkSelected(false),
          applyRulesSelected: onApplyRulesSelected,
        }
      : {}),
  };
  const menus = buildMenus(menuState, menuActions);
  const nativeMenuDispatchRef = useRef<(id: string) => void>(() => {});
  nativeMenuDispatchRef.current = (id: string) => {
    switch (id) {
      case "app.about": menuActions.openAbout(); break;
      case "app.check_updates": menuActions.checkForUpdates?.(); break;
      case "app.settings": menuActions.openSettings(); break;
      case "file.new_message": menuActions.openCompose(); break;
      case "file.add_account": menuActions.openOnboarding(); break;
      case "file.profiles": menuActions.openProfilesSettings?.(); break;
      case "file.command_palette": menuActions.openCommandPalette?.(); break;
      case "file.work_offline": menuActions.toggleWorkOffline?.(); break;
      case "view.mode.mail": menuActions.setMode("mail"); break;
      case "view.mode.calendar": menuActions.setMode("calendar"); break;
      case "view.mode.contacts": menuActions.setMode("contacts"); break;
      case "view.mode.tasks": menuActions.setMode("tasks"); break;
      case "view.mode.calls": setCallDrawerOpen(false); menuActions.setMode("calls"); break;
      case "view.call_chat": menuActions.openCallChat?.(); break;
      case "view.attachments": menuActions.openAttachments?.(); break;
      case "view.insights": menuActions.openInsights?.(); break;
      case "view.layout.classic": menuActions.setLayout("classic"); break;
      case "view.layout.wide": menuActions.setLayout("wide"); break;
      case "view.layout.list": menuActions.setLayout("list"); break;
      case "view.toggle_sidebar": menuActions.setSidebar(!sidebar); break;
      case "view.toggle_sortbar": menuActions.setSortbar(!sortbar); break;
      case "view.toggle_addresses": menuActions.setAddresses(!addresses); break;
      case "view.toggle_compact_buttons": menuActions.setCompactMsgButtons(!compactMsgButtons); break;
      case "view.theme.light": menuActions.setTheme("light"); break;
      case "view.theme.dark": menuActions.setTheme("dark"); break;
      case "view.theme.oled": menuActions.setTheme("oled"); break;
      case "view.toggle_dark_messages": menuActions.setDarkMessages(!darkMessages); break;
      case "view.sort.date": menuActions.setSort("date"); break;
      case "view.sort.from": menuActions.setSort("from"); break;
      case "view.sort.subject": menuActions.setSort("subject"); break;
      case "view.toggle_grouped": menuActions.setGrouped(!grouped); break;
      case "view.toggle_inbox_categories": menuActions.setInboxCategories?.(!inboxCatsEnabled); break;
      case "mailbox.sync_now": menuActions.syncNow?.(); break;
      case "mailbox.sync_dav": menuActions.syncAllDav?.(); break;
      case "mailbox.mark_all_read": menuActions.markAllRead?.(); break;
      case "message.reply": menuActions.replySelected?.(); break;
      case "message.reply_all": menuActions.replyAllSelected?.(); break;
      case "message.forward": menuActions.forwardSelected?.(); break;
      case "message.toggle_read": menuActions.toggleReadSelected?.(); break;
      case "message.toggle_flag": menuActions.toggleFlagSelected?.(); break;
      case "message.archive": menuActions.archiveSelected?.(); break;
      case "message.delete": menuActions.deleteSelected?.(); break;
      case "message.mark_junk": menuActions.markJunkSelected?.(); break;
      case "message.mark_not_junk": menuActions.markNotJunkSelected?.(); break;
      case "message.apply_rules": menuActions.applyRulesSelected?.(); break;
      case "message.view_source": menuActions.viewRawSourceSelected?.(); break;
      case "window.connection_doctor": menuActions.openConnectionDoctor?.(); break;
      case "help.docs": menuActions.openHelp(); break;
      case "help.shortcuts": menuActions.openShortcuts?.(); break;
      case "help.support": menuActions.supportDev?.(); break;
      default: break;
    }
  };
  useEffect(() => {
    if (!nativeMac) return;
    const ev = (window as unknown as {
      __TAURI__?: {
        event?: {
          listen: (e: string, h: (evt: { payload: string }) => void) => Promise<() => void>;
        };
      };
    }).__TAURI__?.event;
    if (!ev) return;
    let live = true;
    let off: (() => void) | undefined;
    void ev
      .listen("native:menu", (evt) => {
        if (live && typeof evt.payload === "string") {
          nativeMenuDispatchRef.current(evt.payload);
        }
      })
      .then((u) => {
        off = u;
      })
      .catch(() => {
        // optional event
      });
    return () => {
      live = false;
      off?.();
    };
  }, [nativeMac]);

  useEffect(() => {
    const ev = (window as unknown as {
      __TAURI__?: {
        event?: {
          listen: (e: string, h: (evt: { payload: string }) => void) => Promise<() => void>;
        };
      };
    }).__TAURI__?.event;
    if (!ev) return;
    let live = true;
    let off: (() => void) | undefined;
    void ev
      .listen("notify:clicked", (evt) => {
        if (!live || typeof evt.payload !== "string") return;
        try {
          const data = JSON.parse(evt.payload) as {
            kind?: "mail" | "calendar" | "tasks";
            messageId?: number;
            eventId?: number;
            startUtc?: number;
            meetingUrl?: string;
          };
          if (data.kind === "calendar") {
            setMode("calendar");
            if (typeof data.startUtc === "number") {
              setCalAnchor(new Date(data.startUtc * 1000));
            }
            if (typeof data.eventId === "number") {
              setCalFocusEventId(data.eventId);
            }
            if (typeof data.meetingUrl === "string" && data.meetingUrl.trim()) {
              setCallDrawerOpen(true);
            }
          } else if (data.kind === "tasks") {
            setMode("tasks");
          } else if (data.kind === "mail") {
            setMode("mail");
            if (typeof data.messageId === "number") {
              setSelection(new Set([data.messageId]));
              setAnchor(data.messageId);
            }
          }
        } catch {
          // ignore malformed payload
        }
      })
      .then((u) => {
        off = u;
      })
      .catch(() => {
        // optional event
      });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  // §12. Bound on the document so the shortcut works wherever focus is, except
  // inside a text field — a user typing "n" in the search box wants the letter,
  // not a compose window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing =
        t?.tagName === "INPUT" || t?.tagName === "TEXTAREA" || t?.isContentEditable === true;
      if (aboutOpen && e.key === "Escape") {
        e.preventDefault();
        setAboutOpen(false);
        return;
      }
      if (helpOpen && e.key === "Escape") {
        e.preventDefault();
        setHelpOpen(false);
        return;
      }
      if (shortcutsOpen && e.key === "Escape") {
        e.preventDefault();
        setShortcutsOpen(false);
        return;
      }
      if (quickLook) {
        if (e.key === "Escape") {
          e.preventDefault();
          setQuickLook(null);
          return;
        }
        if (quickLook.parts.length > 1 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
          e.preventDefault();
          const idx = quickLook.parts.indexOf(quickLook.partId);
          const nextIdx =
            e.key === "ArrowRight"
              ? (idx + 1) % quickLook.parts.length
              : (idx - 1 + quickLook.parts.length) % quickLook.parts.length;
          onPreviewAttachment(quickLook.messageId, quickLook.parts[nextIdx]!, quickLook.parts);
          return;
        }
        if (quickLook.data?.kind === "image") {
          if (e.key === "+" || e.key === "=") {
            e.preventDefault();
            setQuickLook((cur) =>
              cur ? { ...cur, zoom: Math.min(2, +(cur.zoom + 0.25).toFixed(2)) } : cur,
            );
            return;
          }
          if (e.key === "-") {
            e.preventDefault();
            setQuickLook((cur) =>
              cur ? { ...cur, zoom: Math.max(0.5, +(cur.zoom - 0.25).toFixed(2)) } : cur,
            );
            return;
          }
          if (e.key === "0") {
            e.preventDefault();
            setQuickLook((cur) => (cur ? { ...cur, zoom: 1 } : cur));
            return;
          }
        }
      }
      if (rawSourceOpen && e.key === "Escape") {
        e.preventDefault();
        setRawSourceOpen(null);
        return;
      }
      if (paletteOpen && e.key === "Escape") {
        e.preventDefault();
        setPaletteOpen(false);
        return;
      }
      if (
        mode === "mail" &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "f" &&
        !settingsOpen &&
        !paletteOpen &&
        !quickLook
      ) {
        e.preventDefault();
        setRpFindTick((t) => t + 1);
        return;
      }
      const cmd = matchShortcut(e, modifier);
      if (
        !cmd &&
        mode === "mail" &&
        !typing &&
        !settingsOpen &&
        !aboutOpen &&
        !helpOpen &&
        !shortcutsOpen &&
        !paletteOpen &&
        !rawSourceOpen &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        (e.key === "m" || e.key === "M")
      ) {
        e.preventDefault();
        setFocusMode((v) => !v);
        return;
      }
      if (
        !cmd &&
        mode === "mail" &&
        source === "store" &&
        !typing &&
        !settingsOpen &&
        !aboutOpen &&
        !helpOpen &&
        !shortcutsOpen &&
        !paletteOpen &&
        !rawSourceOpen &&
        !quickFiler &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "p" || e.key === "P") &&
        selection.size > 0
      ) {
        e.preventDefault();
        void buildPrintableMessagesHtml([...selection])
          .then((html) => printHtmlDocument(html))
          .catch((err) => setActionError(String(err)));
        return;
      }
      if (
        !cmd &&
        mode === "mail" &&
        !typing &&
        !settingsOpen &&
        !aboutOpen &&
        !helpOpen &&
        !shortcutsOpen &&
        !paletteOpen &&
        !rawSourceOpen &&
        !quickFiler &&
        !document.querySelector(".onboarding-scrim") &&
        shortcutPrefs.preset !== "default"
      ) {
        const sk = matchSingleKeyShortcut(e, shortcutPrefs.preset, shortcutPrefs.overrides);
        if (sk && sk !== "next" && sk !== "prev") {
          e.preventDefault();
          if (sk === "archive") onArchiveSelected();
          else if (sk === "delete") onDeleteSelected();
          else if (sk === "reply") onReplySelected();
          else if (sk === "replyAll") onReplyAllSelected();
          else if (sk === "forward") onForwardSelected();
          else if (sk === "compose") openCompose();
          else if (sk === "toggleFlag") onToggleFlagSelected();
          else if (sk === "toggleRead") onToggleReadSelected();
          else if (sk === "find") document.querySelector<HTMLInputElement>(".search input")?.focus();
          return;
        }
      }
      if (!cmd) {
        if (
          !typing &&
          e.key === "?" &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !settingsOpen &&
          !aboutOpen &&
          !helpOpen &&
          !paletteOpen &&
          !document.querySelector(".onboarding-scrim")
        ) {
          e.preventDefault();
          setShortcutsOpen(true);
          return;
        }
        if (
          !typing &&
          mode === "mail" &&
          !settingsOpen &&
          !aboutOpen &&
          !helpOpen &&
          !shortcutsOpen &&
          !paletteOpen &&
          !rawSourceOpen &&
          !document.querySelector(".onboarding-scrim") &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          ((virtualWindow && virtualWindow.total > 0) || order.length > 0) &&
          (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k")
        ) {
          e.preventDefault();
          const forward = e.key === "ArrowDown" || e.key === "j";
          stepSelection(forward);
        } else if (
          mode === "mail" &&
          !typing &&
          !settingsOpen &&
          !aboutOpen &&
          !helpOpen &&
          !shortcutsOpen &&
          !paletteOpen &&
          !rawSourceOpen &&
          !quickFiler &&
          !scheduledOpen &&
          !snoozedOpen &&
          !followUpsOpen &&
          !subscriptionsOpen &&
          !draftsOpen &&
          !attachmentsOpen &&
          !mentionsOpen &&
          !document.querySelector(".onboarding-scrim") &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          selection.size > 0 &&
          (e.key === "Delete" || e.key === "Backspace")
        ) {
          e.preventDefault();
          onDeleteSelected();
        } else if (
          mode === "mail" &&
          !typing &&
          !settingsOpen &&
          !aboutOpen &&
          !helpOpen &&
          !shortcutsOpen &&
          !paletteOpen &&
          !rawSourceOpen &&
          !quickFiler &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          e.key === " " &&
          body?.attachments?.some((a) => a.downloaded)
        ) {
          const firstDl = body.attachments.find((a) => a.downloaded);
          if (firstDl) {
            e.preventDefault();
            onPreviewAttachment(Number(body.messageId), Number(firstDl.partId));
          }
        } else if (
          mode === "mail" &&
          !typing &&
          !settingsOpen &&
          !aboutOpen &&
          !helpOpen &&
          !shortcutsOpen &&
          !paletteOpen &&
          !rawSourceOpen &&
          !quickFiler &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          selection.size > 0 &&
          (e.key === "v" || e.key === "V")
        ) {
          e.preventDefault();
          setQuickFilerQuery("");
          setQuickFilerIdx(0);
          setQuickFiler("move");
        } else if (
          mode === "mail" &&
          !typing &&
          !settingsOpen &&
          !aboutOpen &&
          !helpOpen &&
          !shortcutsOpen &&
          !paletteOpen &&
          !rawSourceOpen &&
          !quickFiler &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          selection.size > 0 &&
          (e.key === "l" || e.key === "L")
        ) {
          e.preventDefault();
          setQuickFilerQuery("");
          setQuickFilerIdx(0);
          setQuickFiler("tag");
        }
        return;
      }
      // ⚠⚠ `saveSearch` IS ALLOWED WHILE TYPING, and that is not a loosening of
      // the rule — it is the rule applied. The exclusion exists so a letter
      // typed into a field stays a letter; `⌘⇧S` is not a letter. And §9 point
      // 5's whole gesture is "I have just typed a search, keep it", which means
      // focus is in the search field every single time. Excluded, this shortcut
      // would be unreachable by the only route anyone would use it from —
      // working perfectly in a test that dispatches on `document`, dead in the
      // app. `settings` is here for the same reason: it must never be
      // unreachable.
      if (
        typing &&
        cmd !== "settings" &&
        cmd !== "saveSearch" &&
        cmd !== "commandPalette" &&
        cmd !== "modeMail" &&
        cmd !== "modeCalendar" &&
        cmd !== "modeContacts" &&
        cmd !== "modeTasks" &&
        cmd !== "modeCalls" &&
        cmd !== "toggleCallChat"
      )
        return;
      e.preventDefault();
      if (cmd === "settings") setSettingsOpen(true);
      else if (cmd === "commandPalette") setPaletteOpen((v) => !v);
      else if (cmd === "syncNow") onSyncNow();
      else if (cmd === "compose") openCompose();
      else if (cmd === "toggleSidebar") setSidebar((v) => !v);
      else if (cmd === "closeWindow") onWindowAction("close");
      else if (cmd === "find") document.querySelector<HTMLInputElement>(".search input")?.focus();
      else if (cmd === "saveSearch") onSaveSearch();
      else if (cmd === "archive") onArchiveSelected();
      else if (cmd === "delete") onDeleteSelected();
      else if (cmd === "toggleRead") onToggleReadSelected();
      else if (cmd === "toggleFlag") onToggleFlagSelected();
      else if (cmd === "togglePin") {
        if (selectedId !== undefined) togglePinnedMessage(selectedId);
      } else if (cmd === "toggleJunk") {
        const curBox = boxes?.find((b) => b.id === activeMailboxId);
        const inJunk = (curBox?.role ?? "").toLowerCase() === "junk";
        onMarkJunkSelected(!inJunk);
      } else if (cmd === "quickFollowUp") {
        if (source === "store" && selectedId !== undefined) {
          const remindAt = Math.floor((Date.now() + 3 * 86400 * 1000) / 1000);
          void setFollowUp(selectedId, remindAt).then(() => refreshFollowUps());
        }
      } else if (cmd === "reply") onReplySelected();
      else if (cmd === "replyAll") onReplyAllSelected();
      else if (cmd === "forward") onForwardSelected();
      else if (cmd === "modeMail") setMode("mail");
      else if (cmd === "modeCalendar") setMode("calendar");
      else if (cmd === "modeContacts") setMode("contacts");
      else if (cmd === "modeTasks") setMode("tasks");
      else if (cmd === "modeCalls") {
        setCallDrawerOpen(false);
        setMode("calls");
      }
      else if (cmd === "toggleCallChat") menuActions.openCallChat?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [
    modifier,
    mode,
    settingsOpen,
    aboutOpen,
    helpOpen,
    shortcutsOpen,
    paletteOpen,
    rawSourceOpen,
    quickLook,
    quickFiler,
    scheduledOpen,
    snoozedOpen,
    followUpsOpen,
    subscriptionsOpen,
    draftsOpen,
    attachmentsOpen,
    mentionsOpen,
    virtualWindow,
    selection,
    body,
    onPreviewAttachment,
    order,
    selectedId,
    select,
    onSyncNow,
    openCompose,
    onWindowAction,
    onSaveSearch,
    onArchiveSelected,
    onDeleteSelected,
    onToggleReadSelected,
    onToggleFlagSelected,
    onMarkJunkSelected,
    refreshFollowUps,
    source,
    boxes,
    activeMailboxId,
    onReplySelected,
    onReplyAllSelected,
    onForwardSelected,
  ]);

  const toggle = <T,>(set: ReadonlySet<T>, v: T): ReadonlySet<T> => {
    const n = new Set(set);
    n.has(v) ? n.delete(v) : n.add(v);
    return n;
  };

  // 03 §14's onboarding, shown when the store has no enabled accounts.
  //
  // ⚠⚠ DERIVED, never stored. `setup_state` asks the store; there is no
  // "completed" flag, because a flag can disagree with reality and a flag
  // saying *done* beside a store with no accounts is a state nothing recovers
  // from. `undefined` means "not asked yet" and is distinct from "no accounts"
  // — rendering onboarding during the gap would flash it at every launch.
  const [setup, setSetup] = useState<SetupState | undefined>();
  const [skipped, setSkipped] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const refreshSetup = useCallback(() => {
    void callHost<SetupState>("setup_state").then((s) => {
      // ⚠ Absent host (a plain browser tab during development) is NOT "no
      // accounts": it is "cannot tell", and it must not force onboarding onto
      // a self-test run that has no backend.
      if (s) setSetup(s);
    });
  }, []);
  useEffect(() => refreshSetup(), [refreshSetup]);

  // NFR-2 — 03 §5's "60 fps at 200k rows", finally emitted.
  //
  // ⚠ Reported through `callHost` to `frame_report`, which prints to stdout the
  // way `ui_ready` does, because the rig reads the process's output and a value
  // returned across the IPC boundary would have nowhere to go.
  useEffect(() => {
    if (!frameProbe) return;
    return startFrameProbe((s) => {
      void callHost("frame_report", {
        frames: s.frames,
        p50: s.p50,
        p95: s.p95,
        p99: s.p99,
        worst: s.worst,
        withinBudgetPct: s.withinBudgetPct,
        bursts: s.bursts,
        fetches: s.fetches,
        ipcMs: s.ipcMs,
        mapMs: s.mapMs,
        ipcWorst: s.ipcWorst,
        mapWorst: s.mapWorst,
        listCommits: s.listCommits,
        listP95: s.listP95,
        listWorst: s.listWorst,
        // ⚠ Read HERE rather than inside `frames.ts`. Putting it in the summary
        // made `frames` import `window` while `window` already imports
        // `frames` — a cycle that TypeScript accepts and that fails at runtime
        // only under an initialisation order nobody tests. The reporter knows
        // both modules already, so it is the honest place for it.
        pageSize: pageSize(),
      });
    });
  }, [frameProbe]);

  useEffect(() => {
    if (mode !== "calendar" || source !== "store") return;
    const q = calSearch.trim();
    if (!q) {
      setCalSearchHits([]);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      void searchCalendarEvents(q, 25).then((hits) => {
        if (live) setCalSearchHits(hits);
      });
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [mode, source, calSearch]);

  const onCreateEventFromMessage = useCallback(
    (m: Message) => {
      const attendeeSet = new Set<string>();
      if (m.from.addr) attendeeSet.add(m.from.addr.trim());
      for (const r of [...m.to, ...(m.cc ?? [])]) {
        if (r.addr) attendeeSet.add(r.addr.trim());
      }
      const cleanSubject = m.subject.replace(/^(?:re|fwd|fw):\s*/i, "").trim() || "(No title)";
      const detectedMtg = extractMeetingUrl(m.preview, `${m.subject}\n${m.body}`);
      const ownAddr = (
        statuses?.find((s) => Number(s.id) === Number(m.accountId))?.email ?? ""
      )
        .trim()
        .toLowerCase();
      if (ownAddr) {
        for (const a of [...attendeeSet]) {
          if (a.toLowerCase() === ownAddr) attendeeSet.delete(a);
        }
      }
      const descParts = [
        m.preview ? m.preview.trim() : "",
        detectedMtg ? `Join (${detectedMtg.label}): ${detectedMtg.url}` : "",
        `From: ${m.from.name ? `${m.from.name} <${m.from.addr}>` : m.from.addr}`,
        `Original email: amalgative-mail://open?messageId=${m.id}`,
      ].filter(Boolean);
      const seedBase: CalendarEventSeed = {
        summary: cleanSubject,
        description: descParts.join("\n\n"),
        ...(detectedMtg ? { location: detectedMtg.url } : {}),
        attendees: [...attendeeSet].slice(0, 15),
      };
      const openSeed = (seed: CalendarEventSeed) => {
        if (seed.startUtc) {
          setCalAnchor(new Date(seed.startUtc * 1000));
        }
        setCalEventSeed(seed);
        setMode("calendar");
      };
      if (source === "store") {
        void parseNaturalEventText(`${cleanSubject} ${m.preview ?? ""}`.slice(0, 240))
          .then((parsed) => {
            if (parsed && Number(parsed.startUtc) > 0) {
              openSeed({
                ...seedBase,
                startUtc: Number(parsed.startUtc),
                endUtc:
                  Number(parsed.endUtc) > Number(parsed.startUtc)
                    ? Number(parsed.endUtc)
                    : Number(parsed.startUtc) + 3600,
              });
            } else {
              openSeed(seedBase);
            }
          })
          .catch(() => openSeed(seedBase));
      } else {
        openSeed(seedBase);
      }
    },
    [source],
  );

  const totalInboxUnread = useMemo(() => {
    if (boxes && boxes.length > 0) {
      return boxes
        .filter((b) => (b.role ?? "").toLowerCase() === "inbox")
        .reduce((acc, b) => acc + Math.max(0, b.unread), 0);
    }
    return messages.filter((m) => m.unread).length;
  }, [boxes, messages]);

  useEffect(() => {
    const title =
      totalInboxUnread > 0 ? `Amalgative Mail (${totalInboxUnread})` : "Amalgative Mail";
    document.title = title;
    void setWindowTitle(title);
  }, [totalInboxUnread]);

  return (
    <div
      className={`shell${focusMode && mode === "mail" ? " is-focus-reading" : ""}`}
      data-layout={layout}
      data-mode={mode}
      data-sidebar={sidebar && !(focusMode && mode === "mail") ? "on" : "off"}
    >
      <div className="backdrop" />

      {/* 03 §14's onboarding, OVER the shell rather than instead of it.
          ⚠⚠ An earlier draft returned early and rendered onboarding ALONE.
          That would have taken `.sidebar` and the message list out of the DOM
          on a store with no accounts — which is exactly what the nine-image
          matrix runs — and turned 74/74 into a failure on every image.
          ⚠ It is also the worse product: 03 §14 says "the first sync runs
          behind the UI; the app is usable while it fills in", which only means
          anything if the UI is there to run behind. Every mail client on this
          desktop puts setup in a sheet over its main window. */}
      {(showOnboarding || (setup?.needsOnboarding && !skipped)) && (
        <Onboarding
          theme={theme}
          setTheme={setTheme}
          onDone={() => {
            setSkipped(true);
            setShowOnboarding(false);
            refreshSetup();
            void reloadStore(false);
          }}
          onSkip={() => {
            setSkipped(true);
            setShowOnboarding(false);
          }}
        />
      )}

      {/* §3.1: decorations are off, so the window controls are the only mouse
          affordance for moving/closing — and they must survive hiding the bar,
          which is why they move into the toolbar rather than disappearing. */}
      {!nativeMac && menubar && (
        <Menus
          menus={menus}
          trailing={<WindowControls side={wm.side} order={wm.order} onAction={onWindowAction} />}
        />
      )}

      <div className="toolbar" data-tauri-drag-region>
        {!nativeMac && !menubar && <WindowControls side={wm.side} order={wm.order} onAction={onWindowAction} />}
        <div className="tb" role="button" tabIndex={0} aria-label="Sidebar"
             title="Toggle Sidebar" data-tip="Toggle Sidebar"
             onClick={() => setSidebar((s) => !s)}>
          <Icon name="sidebar" />
        </div>
        {countEnabledSurfaces(enabledSurfaces) > 1 && (
          <div className="mode-switch" role="tablist" aria-label="Workspace">
            {enabledSurfaces.mail && (
              <button
                type="button"
                role="tab"
                aria-label="Mail"
                title={`Mail (${fmtKeyCombo("Mod+1", modifier)})`}
                data-tip="Mail"
                aria-selected={mode === "mail"}
                className={`mode-seg${mode === "mail" ? " active" : ""}`}
                onClick={() => setMode("mail")}
              >
                <Icon name="envelope" size={15} />
              </button>
            )}
            {enabledSurfaces.calendar && (
              <button
                type="button"
                role="tab"
                aria-label="Calendar"
                title={`Calendar (${fmtKeyCombo("Mod+2", modifier)})`}
                data-tip="Calendar"
                aria-selected={mode === "calendar"}
                className={`mode-seg${mode === "calendar" ? " active" : ""}`}
                onClick={() => setMode("calendar")}
              >
                <Icon name="calendar" size={15} />
              </button>
            )}
            {enabledSurfaces.contacts && (
              <button
                type="button"
                role="tab"
                aria-label="Contacts"
                title={`Contacts (${fmtKeyCombo("Mod+3", modifier)})`}
                data-tip="Contacts"
                aria-selected={mode === "contacts"}
                className={`mode-seg${mode === "contacts" ? " active" : ""}`}
                onClick={() => setMode("contacts")}
              >
                <Icon name="contacts" size={15} />
              </button>
            )}
            {enabledSurfaces.tasks && (
              <button
                type="button"
                role="tab"
                aria-label="Tasks"
                title={`Tasks & Reminders (${fmtKeyCombo("Mod+4", modifier)})`}
                data-tip="Tasks"
                aria-selected={mode === "tasks"}
                className={`mode-seg${mode === "tasks" ? " active" : ""}`}
                onClick={() => setMode("tasks")}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M8 12l3 3 5-6" />
                </svg>
                {tasksCount > 0 && <span className="mode-badge">{tasksCount}</span>}
              </button>
            )}
            {enabledSurfaces.calls && (
              <button
                type="button"
                role="tab"
                aria-label="Calls & Chat"
                title={`Calls & Chat (${fmtKeyCombo("Mod+5", modifier)})`}
                data-tip="Calls & Chat"
                aria-selected={mode === "calls"}
                className={`mode-seg${mode === "calls" ? " active" : ""}`}
                onClick={() => {
                  setCallDrawerOpen(false);
                  setMode("calls");
                }}
              >
                <Icon name="video" size={15} />
                {chatUnreadCount > 0 && (
                  <span className="mode-badge">{chatUnreadCount > 9 ? "9+" : chatUnreadCount}</span>
                )}
              </button>
            )}
          </div>
        )}
        {mode === "mail" ? (
          <>
            <div className="tb accent" role="button" tabIndex={0} aria-label="New Message"
                 title="New Message" data-tip="New Message"
                 onClick={() => openCompose()}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCompose(); }
                 }}>
              <Icon name="compose" />
            </div>
            <div className={`tb${syncingNow ? " spinning" : ""}`} role="button" tabIndex={0}
                 aria-label="Get New Mail" title="Get New Mail" data-tip="Get New Mail"
                 onClick={onSyncNow}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSyncNow(); }
                 }}>
              <Icon name="refresh" />
            </div>
            <div className="tb" role="button" tabIndex={0} aria-label="Reply"
                 title="Reply" data-tip="Reply"
                 onClick={onReplySelected}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onReplySelected(); }
                 }}>
              <Icon name="reply" />
            </div>
            <div className="tb" role="button" tabIndex={0} aria-label="Forward"
                 title="Forward" data-tip="Forward"
                 onClick={onForwardSelected}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onForwardSelected(); }
                 }}>
              <Icon name="forward" />
            </div>
            <div className="tb" role="button" tabIndex={0} aria-label="Archive"
                 title="Archive" data-tip="Archive"
                 onClick={onArchiveSelected}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onArchiveSelected(); }
                 }}>
              <Icon name="archive" />
            </div>
            <div className="tb" role="button" tabIndex={0} aria-label="Delete"
                 title="Delete" data-tip="Delete"
                 onClick={onDeleteSelected}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onDeleteSelected(); }
                 }}>
              <Icon name="trash" />
            </div>
            <SearchField
              query={query}
              onChange={setQuery}
              onFocusChange={setSearchFocused}
              {...(source === "store" ? { onSaveSearch } : {})}
              {...(boxes ? { scope, onScope: setScope, suggest: fetchSuggestions } : {})}
            />
          </>
        ) : mode === "calendar" ? (
          <>
            <span className="rp-pop-anchor">
              <button
                type="button"
                className="cal-tb-heading cal-tb-heading-btn"
                title="Jump to date"
                onClick={() => setCalJumpOpen((v) => !v)}
              >
                {calHeadingLabel}
              </button>
              {calJumpOpen && (
                <div className="cal-jump-pop" role="dialog" aria-label="Jump to date">
                  <input
                    type="date"
                    aria-label="Select date"
                    autoFocus
                    value={`${calAnchor.getFullYear()}-${String(calAnchor.getMonth() + 1).padStart(2, "0")}-${String(calAnchor.getDate()).padStart(2, "0")}`}
                    onChange={(e) => {
                      const val = e.currentTarget.value;
                      if (!val) return;
                      const [yy, mm, dd] = val.split("-").map(Number);
                      if (yy && mm && dd) {
                        setCalAnchor(new Date(yy, mm - 1, dd));
                      }
                      setCalJumpOpen(false);
                    }}
                  />
                </div>
              )}
            </span>
            <button
              type="button"
              className="btn primary cal-tb-new"
              aria-label="New Event"
              title="New Event"
              data-tip="New Event"
              onClick={() => setCalNewEventTick((n) => n + 1)}
            >
              +
            </button>
            <div className="cal-views" role="tablist" aria-label="Calendar span">
              {(["day", "week", "month", "year", "agenda"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={calSpan === v}
                  className={`cal-view-btn${calSpan === v ? " active" : ""}`}
                  onClick={() => setCalSpan(v)}
                >
                  {v[0]?.toUpperCase() + v.slice(1)}
                </button>
              ))}
            </div>
            <div className="cal-tb-nav">
              <button
                type="button"
                className="btn"
                aria-label="Previous period"
                title="Previous period"
                data-tip="Previous"
                onClick={() => stepCalPeriod(-1)}
              >
                ◀
              </button>
              <button
                type="button"
                className="btn"
                title="Jump to today"
                data-tip="Today"
                onClick={() => {
                  const now = new Date();
                  setCalAnchor(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
                }}
              >
                Today
              </button>
              <button
                type="button"
                className="btn"
                aria-label="Next period"
                title="Next period"
                data-tip="Next"
                onClick={() => stepCalPeriod(1)}
              >
                ▶
              </button>
            </div>
            <div className="cal-tb-search cal-search-wrap">
              <Icon name="search" size={14} />
              <input
                type="search"
                aria-label="Search calendar"
                placeholder="Search all events…"
                value={calSearch}
                onFocus={() => setCalSearchOpen(true)}
                onBlur={() => window.setTimeout(() => setCalSearchOpen(false), 180)}
                onChange={(e) => {
                  setCalSearch(e.currentTarget.value);
                  setCalSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setCalSearch("");
                    setCalSearchHits([]);
                    setCalSearchOpen(false);
                  }
                }}
              />
              {calSearchOpen && calSearch.trim().length > 0 && (
                <div className="cal-search-pop" role="listbox" aria-label="Matching calendar events">
                  {calSearchHits.length === 0 ? (
                    <div className="cal-search-empty">No matching events across your calendars.</div>
                  ) : (
                    calSearchHits.map((hit) => {
                      const startDate = new Date(Number(hit.startUtc) * 1000);
                      const when = hit.isAllDay
                        ? startDate.toLocaleDateString(undefined, {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                          })
                        : startDate.toLocaleString(undefined, {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                          });
                      return (
                        <button
                          key={`${String(hit.eventId)}-${String(hit.startUtc)}`}
                          type="button"
                          className="cal-search-item"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setCalAnchor(
                              new Date(
                                startDate.getFullYear(),
                                startDate.getMonth(),
                                startDate.getDate(),
                              ),
                            );
                            if (calSpan === "year") setCalSpan("month");
                            setCalFocusEventId(Number(hit.eventId));
                            setCalSearchOpen(false);
                          }}
                        >
                          <span
                            className="cal-dot"
                            style={{ background: hit.calendarColour }}
                            aria-hidden="true"
                          />
                          <span className="cal-search-main">
                            <strong>{hit.summary}</strong>
                            <span className="cal-search-meta">
                              {when}
                              {hit.location ? ` · ${hit.location}` : ""}
                              {` · ${hit.calendarName}`}
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </>
        ) : mode === "contacts" ? (
          <>
            <span className="cal-tb-heading">Contacts</span>
            <button
              type="button"
              className="btn primary cal-tb-new"
              aria-label="New Contact"
              title="New Contact"
              data-tip="New Contact"
              onClick={() => setContactsNewTick((n) => n + 1)}
            >
              +
            </button>
            <div className="cal-views" role="tablist" aria-label="Contacts filter">
              <button
                type="button"
                role="tab"
                aria-selected={contactsFilter === "all"}
                className={`cal-view-btn${contactsFilter === "all" ? " active" : ""}`}
                onClick={() => setContactsFilter("all")}
              >
                All{contactsCounts.all > 0 ? ` (${contactsCounts.all})` : ""}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={contactsFilter === "vip"}
                className={`cal-view-btn${contactsFilter === "vip" ? " active" : ""}`}
                onClick={() => setContactsFilter("vip")}
              >
                VIP{contactsCounts.vip > 0 ? ` (${contactsCounts.vip})` : ""}
              </button>
            </div>
            <div className="cal-tb-search">
              <Icon name="search" size={13} />
              <input
                type="search"
                aria-label="Search contacts"
                placeholder="Search contacts…"
                value={contactsQuery}
                onChange={(e) => setContactsQuery(e.currentTarget.value)}
              />
            </div>
          </>
        ) : mode === "tasks" ? (
          <>
            <span className="cal-tb-heading">Tasks</span>
            <button
              type="button"
              className="btn primary cal-tb-new"
              aria-label="New Task"
              title="New Task"
              data-tip="New Task"
              onClick={() => setTasksNewTick((n) => n + 1)}
            >
              +
            </button>
            <div className="cal-tb-search">
              <Icon name="search" size={13} />
              <input
                type="search"
                aria-label="Search tasks"
                placeholder="Search tasks…"
                value={tasksQuery}
                onChange={(e) => setTasksQuery(e.currentTarget.value)}
              />
            </div>
          </>
        ) : mode === "calls" ? (
          <>
            <span className="cal-tb-heading">Calls &amp; Chat</span>
            <button
              type="button"
              className="btn primary cal-tb-new"
              aria-label="New Instant Call"
              title="New Instant Call"
              data-tip="New Instant Call"
              onClick={() => setCallsNewTick((n) => n + 1)}
            >
              +
            </button>
            <div className="cal-tb-search">
              <Icon name="search" size={13} />
              <input
                type="search"
                aria-label="Search contacts for call or chat"
                placeholder="Search contacts…"
                value={callsQuery}
                onChange={(e) => setCallsQuery(e.currentTarget.value)}
              />
            </div>
          </>
        ) : (
          <div className="toolbar-spacer" />
        )}
        {source === "store" && enabledSurfaces.calls && (() => {
          const nextMtg = upcomingMeetings.find(
            (m) => nowSec >= m.startUtc - 900 && nowSec <= m.endUtc,
          );
          if (!nextMtg) return null;
          const isLive = nowSec >= nextMtg.startUtc;
          const mins = Math.max(1, Math.round((nextMtg.startUtc - nowSec) / 60));
          return (
            <button
              type="button"
              className="tb-meeting-pill"
              title={`Join ${nextMtg.summary} (${nextMtg.label})`}
              aria-label={`Join ${nextMtg.summary}`}
              onClick={() => void launchExternalCall(nextMtg.url)}
            >
              <span className="tb-meeting-dot" aria-hidden="true" />
              <span className="tb-meeting-label">Join · {nextMtg.summary}</span>
              <span className="tb-meeting-when">{isLive ? "Live" : `${mins}m`}</span>
            </button>
          );
        })()}
        {mode === "mail" && source === "store" && enabledSurfaces.calls && (
          <div
            className={`tb tb-call-wrap${callDrawerOpen ? " accent" : ""}`}
            role="button"
            tabIndex={0}
            aria-label="Calls & Chat"
            title="Calls & Chat Drawer"
            data-tip="Calls & Chat Drawer"
            aria-pressed={callDrawerOpen}
            onClick={() => {
              setCallDrawerOpen((o) => {
                if (!o) {
                  setTasksDrawerOpen(false);
                  setAssistantOpen(false);
                }
                return !o;
              });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setCallDrawerOpen((o) => {
                  if (!o) {
                    setTasksDrawerOpen(false);
                    setAssistantOpen(false);
                  }
                  return !o;
                });
              }
            }}
          >
            <Icon name="video" />
            {chatUnreadCount > 0 && (
              <span
                className="tb-unread-dot"
                aria-label={`${chatUnreadCount} unread chat messages`}
              >
                {chatUnreadCount > 9 ? "9+" : chatUnreadCount}
              </span>
            )}
          </div>
        )}
        {mode === "mail" && source === "store" && enabledSurfaces.tasks && (
          <div
            className={`tb${tasksDrawerOpen ? " accent" : ""}`}
            role="button"
            tabIndex={0}
            aria-label="Tasks Drawer"
            title="Today & Tasks Drawer"
            data-tip="Tasks Drawer"
            aria-pressed={tasksDrawerOpen}
            onClick={() => {
              setTasksDrawerOpen((o) => {
                if (!o) {
                  setAssistantOpen(false);
                  setCallDrawerOpen(false);
                }
                return !o;
              });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setTasksDrawerOpen((o) => {
                  if (!o) {
                    setAssistantOpen(false);
                    setCallDrawerOpen(false);
                  }
                  return !o;
                });
              }
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <line x1="15" y1="4" x2="15" y2="20" />
              <path d="M6.5 11.5l1.8 1.8 3.2-3.6" />
            </svg>
          </div>
        )}
        {aiEnabled && (
          <div
            className={`tb${assistantOpen ? " accent" : ""}`}
            role="button"
            tabIndex={0}
            aria-label="Assistant"
            title="AI Assistant"
            data-tip="AI Assistant"
            aria-pressed={assistantOpen}
            onClick={() => {
              setAssistantOpen((o) => {
                if (!o) {
                  setTasksDrawerOpen(false);
                  setCallDrawerOpen(false);
                }
                return !o;
              });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setAssistantOpen((o) => {
                  if (!o) {
                    setTasksDrawerOpen(false);
                    setCallDrawerOpen(false);
                  }
                  return !o;
                });
              }
            }}
          >
            <Icon name="sparkles" />
          </div>
        )}
        {/* §3.2 rule 1: Settings is never only in the menu bar, because
            View ▸ Show Menu Bar can hide the bar. This gear and the shortcut
            are the two paths that make hiding it recoverable. It previously
            toggled email addresses — a control labelled Settings that did
            something else entirely. */}
        <div className="tb" role="button" tabIndex={0} aria-label="Settings"
             title="Settings" data-tip="Settings"
             onClick={() => setSettingsOpen(true)}
             onKeyDown={(e) => {
               if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSettingsOpen(true); }
             }}>
          <Icon name="gear" />
        </div>
      </div>

      {mode === "mail" &&
        source === "store" &&
        (searchFocused || query.tokens.length > 0 || query.text.trim().length > 0) &&
        (() => {
          const daysAgo = (d: number) =>
            new Date(Date.now() - d * 86400 * 1000).toISOString().slice(0, 10);
          const chipDefs: { label: string; field: "has" | "is" | "after" | "account"; value: string }[] = [
            { label: "Has Attachment", field: "has", value: "attachment" },
            { label: "Unread", field: "is", value: "unread" },
            { label: "Flagged", field: "is", value: "flagged" },
            { label: "Last 7d", field: "after", value: daysAgo(7) },
            { label: "Last 30d", field: "after", value: daysAgo(30) },
          ];
          const enabledAccts = (statuses ?? []).filter((a) => a.enabled);
          if (enabledAccts.length > 1) {
            for (const a of enabledAccts.slice(0, 4)) {
              chipDefs.push({ label: a.displayName || a.email, field: "account", value: a.email });
            }
          }
          const hasAny = query.tokens.length > 0 || query.text.trim().length > 0;
          return (
            <div className="search-filter-bar" role="toolbar" aria-label="Search quick filters">
              {chipDefs.map((c) => {
                const active = query.tokens.some(
                  (t) => t.field === c.field && t.value === c.value,
                );
                return (
                  <button
                    key={`${c.field}:${c.value}`}
                    type="button"
                    className={`search-chip${active ? " is-active" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const exists = query.tokens.some(
                        (t) => t.field === c.field && t.value === c.value,
                      );
                      setQuery({
                        ...query,
                        tokens: exists
                          ? query.tokens.filter(
                              (t) => !(t.field === c.field && t.value === c.value),
                            )
                          : [...query.tokens, { field: c.field, value: c.value }],
                      });
                    }}
                  >
                    {c.label}
                  </button>
                );
              })}
              {hasAny && (
                <button
                  type="button"
                  className="search-chip search-chip-clear"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setQuery(EMPTY_QUERY)}
                >
                  Clear filters
                </button>
              )}
            </div>
          );
        })()}

      {source === "store" && (() => {
        const erroredAccounts = (statuses ?? []).filter(
          (a) => a.enabled && (a.needsReconsent || a.state === "error"),
        );
        if (erroredAccounts.length === 0) return null;
        const sig = erroredAccounts
          .map((a) => `${String(a.id)}:${a.needsReconsent ? 1 : 0}:${a.state}:${a.detail ?? ""}`)
          .sort()
          .join("|");
        if (dismissedAcctBannerSig === sig) return null;
        const primary = erroredAccounts[0]!;
        const multi = erroredAccounts.length > 1;
        return (
          <div className="account-alert-banner" role="alert">
            <div className="account-alert-main">
              <span className="account-alert-dot" aria-hidden="true" />
              <span>
                {multi ? (
                  <>
                    <strong>{erroredAccounts.length} accounts</strong> need attention to resume syncing.
                  </>
                ) : (
                  <>
                    <strong>{primary.email}</strong>{" "}
                    {primary.needsReconsent
                      ? "needs you to sign in again to resume syncing."
                      : "lost its server connection."}
                  </>
                )}
              </span>
            </div>
            <div className="account-alert-actions">
              {primary.needsReconsent ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={reconsentBusy}
                  onClick={() => {
                    setReconsentBusy(true);
                    setReconsentResult(undefined);
                    setReconnectNeedsPw(false);
                    void reconsentAccount(primary.id)
                      .then(async (r) => {
                        setReconsentResult(r.detail);
                        const st = await loadAccountStatus();
                        if (st) {
                          setStatuses(st);
                          if (!r.ok) {
                            setErrorFor(st.find((a) => a.id === primary.id) ?? primary);
                          }
                        }
                      })
                      .finally(() => setReconsentBusy(false));
                  }}
                >
                  {reconsentBusy ? "Waiting for browser…" : "Sign in again"}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={reconsentBusy}
                  onClick={() => {
                    setReconsentBusy(true);
                    setReconsentResult(undefined);
                    void reconnectAccount(primary.id)
                      .then(async (r) => {
                        setReconsentResult(r.detail);
                        setReconnectNeedsPw(Boolean(r.needsPassword));
                        const st = await loadAccountStatus();
                        if (st) {
                          setStatuses(st);
                          if (!r.ok) {
                            setErrorFor(st.find((a) => a.id === primary.id) ?? primary);
                          }
                        }
                      })
                      .finally(() => setReconsentBusy(false));
                  }}
                >
                  {reconsentBusy ? "Reconnecting…" : "Reconnect"}
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (multi) {
                    setDoctorOpen(true);
                  } else {
                    setReconsentResult(undefined);
                    setReconnectNeedsPw(false);
                    setErrorFor(primary);
                  }
                }}
              >
                Details
              </button>
              <button
                type="button"
                className="btn"
                aria-label="Dismiss account alert"
                onClick={() => setDismissedAcctBannerSig(sig)}
              >
                ×
              </button>
            </div>
          </div>
        );
      })()}

      {vaultBannerNeeded && (
        <div className="vault-unlock-banner" role="region" aria-label="Unlock local encrypted vault">
          <span><strong>Local vault is locked.</strong> Enter your passphrase to unlock stored account credentials:</span>
          <input
            type="password"
            placeholder="Vault passphrase"
            value={vaultBannerPass}
            onChange={(e) => setVaultBannerPass(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && vaultBannerPass.length >= 6) {
                setVaultBannerErr("");
                void unlockLocalVault(vaultBannerPass, false)
                  .then(() => {
                    setVaultBannerPass("");
                    setVaultBannerNeeded(false);
                  })
                  .catch((err) => setVaultBannerErr(String(err)));
              }
            }}
          />
          <button
            type="button"
            className="btn primary"
            disabled={vaultBannerPass.length < 6}
            onClick={() => {
              setVaultBannerErr("");
              void unlockLocalVault(vaultBannerPass, false)
                .then(() => {
                  setVaultBannerPass("");
                  setVaultBannerNeeded(false);
                })
                .catch((err) => setVaultBannerErr(String(err)));
            }}
          >
            Unlock Vault
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setVaultBannerNeeded(false)}
          >
            Dismiss
          </button>
          {vaultBannerErr && <span className="onboarding-error">{vaultBannerErr}</span>}
        </div>
      )}

      {updateBanner?.updateAvailable && updateBanner.latestVersion && (
        <div className="update-banner" role="status" aria-live="polite">
          <div className="update-banner-main">
            <span>
              <strong>Amalgative Mail v{updateBanner.latestVersion}</strong> is available
              {updateStaged ? " (downloaded & verified)" : ""}.
            </span>
            {updateBannerErr && <span className="update-banner-err">{updateBannerErr}</span>}
          </div>
          <div className="update-banner-actions">
            {updateBanner.installMethod === "appimage" ||
            updateBanner.installMethod === "macos" ||
            updateBanner.installMethod === "windows" ? (
              <button
                type="button"
                className="btn primary"
                disabled={updateBannerBusy}
                onClick={() => {
                  setUpdateBannerBusy(true);
                  setUpdateBannerErr("");
                  const action = updateStaged
                    ? restartIntoUpdate(updateStaged.newPath)
                    : applyAppimageUpdate(updateBanner.latestVersion!).then((res) => {
                        setUpdateStaged(res);
                        return restartIntoUpdate(res.newPath);
                      });
                  void action
                    .catch((e: unknown) => setUpdateBannerErr(String(e)))
                    .finally(() => setUpdateBannerBusy(false));
                }}
              >
                {updateBannerBusy
                  ? "Downloading…"
                  : updateStaged
                    ? updateBanner.installMethod === "macos"
                      ? `Open Installer (v${updateBanner.latestVersion})`
                      : updateBanner.installMethod === "windows"
                        ? `Run Installer (v${updateBanner.latestVersion})`
                        : `Restart to Update (v${updateBanner.latestVersion})`
                    : updateBanner.installMethod === "macos"
                      ? "Download & Open Installer"
                      : updateBanner.installMethod === "windows"
                        ? "Download & Run Installer"
                        : "Update & Restart"}
              </button>
            ) : updateBanner.upgradeHint ? (
              <>
                <code className="update-cmd-hint">{updateBanner.upgradeHint}</code>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(updateBanner.upgradeHint!)
                      .catch(() => undefined);
                    setOutboxNotice("Upgrade command copied.");
                  }}
                >
                  Copy
                </button>
              </>
            ) : null}
            {updateBanner.releaseNotes && (
              <button
                type="button"
                className="btn"
                onClick={() => setUpdateBannerNotesOpen((v) => !v)}
              >
                What&apos;s New
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSkippedUpdateVersionPref(updateBanner.latestVersion!);
                setUpdateBanner(null);
              }}
            >
              Skip
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Dismiss update banner"
              onClick={() => setUpdateBanner(null)}
            >
              ×
            </button>
          </div>
          {updateBannerNotesOpen && updateBanner.releaseNotes && (
            <pre className="update-notes-box">{updateBanner.releaseNotes}</pre>
          )}
        </div>
      )}

      <div className="panes">
        {mode === "calendar" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Calendar…</div>}>
          <CalendarView
            span={calSpan}
            onSpanChange={setCalSpan}
            anchor={calAnchor}
            onAnchorChange={setCalAnchor}
            searchQuery={calSearch}
            newEventTick={calNewEventTick}
            onConsumedNewEvent={() => setCalNewEventTick(0)}
            pendingImportIcsPath={pendingImportIcsPath}
            onConsumedImportIcs={() => setPendingImportIcsPath(null)}
            pendingEventSeed={calEventSeed}
            onConsumedEventSeed={() => setCalEventSeed(null)}
            pendingFocusEventId={calFocusEventId}
            onConsumedFocusEvent={() => setCalFocusEventId(null)}
            showRail={sidebar}
            refreshTick={syncRefreshTick + tasksTick}
            onOpenContacts={enabledSurfaces.contacts ? () => setMode("contacts") : undefined}
            onOpenTasks={enabledSurfaces.tasks ? () => setMode("tasks") : undefined}
            onEmailEvent={({ to, subject, body }) => {
              try {
                localStorage.setItem(
                  "lm-mail:compose-mailto",
                  JSON.stringify({
                    subject,
                    body,
                    ...(to.length > 0 ? { to } : {}),
                  }),
                );
              } catch {
                // ignore
              }
              openCompose();
            }}
            onTasksChanged={() => {
              setTasksTick((n) => n + 1);
              void listTasks(false).then((rows) => setTasksCount(rows.length));
            }}
          />
          </Suspense>
        ) : mode === "contacts" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Contacts…</div>}>
          <ContactsView
            refreshTick={syncRefreshTick}
            onComposeTo={onComposeTo}
            onViewContactMessages={onFilterFromSender}
            query={contactsQuery}
            filter={contactsFilter}
            newContactTick={contactsNewTick}
            onConsumedNewContact={() => setContactsNewTick(0)}
            showRail={sidebar}
            onCountsChange={onContactsCountsChange}
          />
          </Suspense>
        ) : mode === "tasks" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Tasks…</div>}>
          <TasksView
            query={tasksQuery}
            newTaskTick={tasksNewTick}
            onConsumedNewTask={() => setTasksNewTick(0)}
            showRail={sidebar}
            refreshTick={syncRefreshTick + tasksTick}
            onCountChange={setTasksCount}
            onOpenMessage={(msgId) => {
              setMode("mail");
              select(msgId, { range: false, toggle: false });
            }}
            onScheduleTask={(task) => {
              const now = Math.floor(Date.now() / 1000);
              const baseStart =
                task.dueUtc && !task.isAllDay
                  ? task.dueUtc
                  : task.dueUtc
                    ? Math.floor(
                        new Date(`${new Date(task.dueUtc * 1000).toISOString().slice(0, 10)}T09:00:00`).getTime() /
                          1000,
                      )
                    : Math.ceil(now / 1800) * 1800;
              setCalEventSeed({
                summary: task.summary,
                description: task.description,
                attendees: [],
                startUtc: baseStart,
                endUtc: baseStart + 1800,
              });
              setCalAnchor(new Date(baseStart * 1000));
              setMode("calendar");
            }}
          />
          </Suspense>
        ) : mode === "calls" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Calls &amp; Chat…</div>}>
            <CallChatDrawer
              variant="workspace"
              showRail={sidebar}
              searchQuery={callsQuery}
              newCallTick={callsNewTick}
              onConsumedNewCall={() => setCallsNewTick(0)}
              refreshTick={syncRefreshTick}
              accounts={statuses}
              inboxMeetingLinks={inboxMeetingLinks}
              activeEmailRef={
                selectedId !== undefined ? `amalgative-mail://open?messageId=${selectedId}` : null
              }
              upcomingMeetings={upcomingMeetings}
              onOpenEmailRef={(uri) => handleLaunchAction(uri)}
              onUnreadCountChange={setChatUnreadCount}
              activeSender={
                selectedId !== undefined
                  ? (() => {
                      const sm = findMessage(selectedId);
                      return sm?.from.addr
                        ? { name: sm.from.name || sm.from.addr, email: sm.from.addr }
                        : null;
                    })()
                  : null
              }
              onComposeTo={onComposeTo}
              onEmailInvite={(subject, body, to) => {
                try {
                  localStorage.setItem(
                    "lm-mail:compose-mailto",
                    JSON.stringify({
                      subject,
                      body,
                      ...(to && to.length > 0 ? { to } : {}),
                    }),
                  );
                } catch {
                  // ignore
                }
                openCompose();
              }}
            />
          </Suspense>
        ) : (
          <>
        <Sidebar
          onAddAccount={() => {
            setSkipped(false);
            setShowOnboarding(true);
          }}
          // ⚠⚠ THE MAILBOX ROW DOES NOT CLAIM SELECTION WHILE THE LIST IS
          // SHOWING SOMETHING ELSE. `selected` keys off the mailbox NAME and
          // `mailbox` keeps its last value through both a search and an open
          // smart mailbox — so without this the sidebar renders TWO
          // `aria-selected` rows and asserts two things are open at once.
          //
          // ⚠ Both cases, and the second was found only after fixing the first:
          // the smart-mailbox case was caught on the rig, and the identical
          // contradiction for a running SEARCH was still there one screenshot
          // later. `⌘⇧S`'s transient item is what is selected during a search;
          // before it existed nothing competed with the mailbox row, so this is
          // a contradiction the new item introduced rather than exposed.
          // ⚠ Empty string, not `undefined` — the prop is required, and no
          // mailbox can be named "", so it matches nothing by construction.
          selectedId={source === "store" ? mailbox.id : undefined}
          onOpenConnectionDoctor={() => setDoctorOpen(true)}
          selected={
            source === "store"
              ? openSmart !== undefined || unifiedView !== null || scheduledOpen || snoozedOpen || followUpsOpen || subscriptionsOpen || draftsOpen || mentionsOpen || !queryIsEmpty(query)
                ? ""
                : mailbox.label
              : "All Inboxes"
          }
          {...(source === "store" && boxes
            ? {
                boxes,
                onSelect: onSelectMailbox,
                onMoveMessages,
                onCreateMailbox,
                unifiedView,
                onSelectUnified,
                scheduledOpen,
                scheduledCount: pendingOutbox.length,
                onSelectScheduled,
                ...(amalgativeConnected
                  ? {
                      mentionsOpen,
                      mentionsCount: unreadMentionsCount,
                      onSelectMentions: () => {
                        setScheduledOpen(false);
                        setSnoozedOpen(false);
                        setFollowUpsOpen(false);
                        setSubscriptionsOpen(false);
                        setDraftsOpen(false);
                        setAttachmentsOpen(false);
                        setMentionsOpen(true);
                        setMode("mail");
                      },
                    }
                  : {}),
                snoozedOpen,
                snoozedCount: snoozedItems.length,
                onSelectSnoozed,
                followUpsOpen,
                followUpsCount: followUpItems.filter((i) => i.isDue).length,
                onSelectFollowUps,
                subscriptionsOpen,
                onSelectSubscriptions,
                draftsOpen,
                draftsCount: savedDrafts.length,
                onSelectDrafts,
                tasksCount,
                onSelectTasks: enabledSurfaces.tasks ? onSelectTasks : undefined,
                attachmentsOpen,
                onSelectAttachments,
                onMarkAllReadMailbox,
                onRenameMailbox,
                onDeleteMailbox,
                pinnedFolderIds,
                onTogglePinFolder,
                onEmptyMailbox,
                onExportMailbox,
                onRunRulesMailbox,
              }
            : {})}
          mailTags={mailTags}
          msgTagsMap={msgTagsMap}
          activeTagId={activeTagId}
          onSelectTag={(id) => {
            setActiveTagId(id);
            if (id) {
              setScheduledOpen(false);
    setMentionsOpen(false);
              setSnoozedOpen(false);
              setDraftsOpen(false);
              setAttachmentsOpen(false);
              setMode("mail");
            }
          }}
          onCreateTag={onCreateTag}
          onDeleteTag={onDeleteTag}
          onDropMessagesOnTag={onDropMessagesOnTag}
          onDropMessagesOnFavorite={(ids, fav) => {
            if (fav === "flagged") {
              void setMessagesFlags(ids, activeMailboxId, { flagged: true }).then(() => {
                setOutboxNotice(
                  ids.length === 1 ? "Flagged 1 message." : `Flagged ${ids.length} messages.`,
                );
                void reloadStore(false);
              });
            } else if (fav === "unread") {
              void setMessagesFlags(ids, activeMailboxId, { seen: false }).then(() => {
                setOutboxNotice(
                  ids.length === 1
                    ? "Marked 1 message unread."
                    : `Marked ${ids.length} messages unread.`,
                );
                void reloadStore(false);
              });
            }
          }}
          expanded={expanded}
          collapsed={source === "store" ? storeCollapsedSections : collapsedSections}
          onToggleDisclosure={(l) => setExpanded((s) => toggle(s, l))}
          onToggleSection={(a) => {
            if (source === "store") {
              setStoreCollapsedSections((s) => {
                const next = toggle(s, a);
                setCollapsedSectionsPref([...next]);
                return next;
              });
            } else {
              setCollapsedSections((s) => toggle(s, a));
            }
          }}
          progress={progress}
          {...(source === "store" && boxes
            ? {
                smart: smart ?? [],
                onSelectSmart,
                onRemoveSmart,
                onCreateSmart,
                ...(openSmart !== undefined ? { selectedSmart: openSmart } : {}),
                // §9 point 5's transient item — present only while a search is
                // actually showing. ⚠ Keyed off the QUERY, not off `loaded`:
                // an empty result set is still a search being shown, and the
                // item vanishing on zero hits would take away the thing the
                // user is about to press ⌘⇧S on.
                ...(!queryIsEmpty(query)
                  ? {
                      searchResults: {
                        label: describeQuery(query),
                        count: loaded?.total ?? 0,
                      },
                      onSelectSearch: () => undefined,
                    }
                  : {}),
                ...(naming
                  ? {
                      naming: {
                        value: naming.value,
                        ...(naming.error ? { error: naming.error } : {}),
                        onChange: (v: string) => setNaming({ value: v }),
                        onCommit: onCommitName,
                        onCancel: () => setNaming(undefined),
                      },
                    }
                  : {}),
              }
            : {})}
          {...(statuses
            ? {
                statuses,
                onOpenError: (a: AccountStatus) => {
                  setReconsentResult(undefined);
                  setReconnectNeedsPw(false);
                  setErrorFor(a);
                },
              }
            : {})}
        />
        {errorFor && (
          <AccountError
            account={errorFor}
            busy={reconsentBusy}
            showPasswordPrompt={reconnectNeedsPw}
            {...(reconsentResult ? { result: reconsentResult } : {})}
            onClose={() => {
              setReconnectNeedsPw(false);
              setErrorFor(undefined);
            }}
            onReconsent={(id) => {
              setReconsentBusy(true);
              setReconsentResult(undefined);
              setReconnectNeedsPw(false);
              void reconsentAccount(id)
                .then(async (r) => {
                  setReconsentResult(r.detail);
                  const st = await loadAccountStatus();
                  if (st) {
                    setStatuses(st);
                    setErrorFor(st.find((a) => a.id === id && a.state === "error"));
                  }
                })
                .finally(() => setReconsentBusy(false));
            }}
            onReconnect={(id, password) => {
              setReconsentBusy(true);
              setReconsentResult(undefined);
              void reconnectAccount(id, password)
                .then(async (r) => {
                  setReconsentResult(r.detail);
                  setReconnectNeedsPw(Boolean(r.needsPassword));
                  const st = await loadAccountStatus();
                  if (st) {
                    setStatuses(st);
                    if (r.ok) {
                      setReconnectNeedsPw(false);
                      setErrorFor(st.find((a) => a.id === id && a.state === "error"));
                    }
                  }
                })
                .finally(() => setReconsentBusy(false));
            }}
          />
        )}
        {mentionsOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Mentions…</div>}>
          <MentionsView onUnreadChange={setUnreadMentionsCount} />
          </Suspense>
        ) : scheduledOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Scheduled…</div>}>
          <OutboxView
            entries={outboxEntries}
            nowSec={nowSec}
            onRecall={onRecallSubmission}
            onSendNow={onSendSubmissionNow}
            onReschedule={onRescheduleSubmission}
            onRetry={onRetrySubmission}
            onDiscard={onDiscardSubmission}
            onOpenCompose={() => openCompose()}
          />
          </Suspense>
        ) : snoozedOpen && source === "store" ? (
          <SnoozedView
            items={snoozedItems}
            onUnsnooze={onUnsnoozeOne}
            onReschedule={onRescheduleSnooze}
          />
        ) : followUpsOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Follow-Ups…</div>}>
          <FollowUpsView
            items={followUpItems}
            onOpenMessage={(id) => {
              setFollowUpsOpen(false);
              setSelection(new Set([id]));
            }}
            onNudge={(item) => {
              let toAddr = "";
              if (item.toAddrs) {
                try {
                  const parsed = JSON.parse(item.toAddrs) as { addr?: string }[];
                  if (Array.isArray(parsed) && parsed[0]?.addr) toAddr = parsed[0].addr;
                } catch {
                  toAddr = item.toAddrs;
                }
              }
              const subj = item.subject.startsWith("Re:") ? item.subject : `Re: ${item.subject}`;
              try {
                localStorage.setItem(
                  "lm-mail:compose-mailto",
                  JSON.stringify({
                    to: toAddr ? [toAddr] : [],
                    cc: [],
                    bcc: [],
                    subject: subj,
                    body: "Hi,\n\nJust following up on my previous note.\n",
                  }),
                );
              } catch {
                // ignore
              }
              openCompose();
            }}
            onSnooze={async (id, remindAt) => {
              await snoozeFollowUp(id, remindAt);
              notifiedFollowUpsRef.current.delete(id);
              await refreshFollowUps();
            }}
            onDismiss={async (id) => {
              await dismissFollowUp(id);
              notifiedFollowUpsRef.current.delete(id);
              await refreshFollowUps();
            }}
          />
          </Suspense>
        ) : subscriptionsOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Subscriptions…</div>}>
          <SubscriptionsView
            items={subscriptionItems}
            onUnsubscribe={async (item) => {
              if (item.oneClick && item.unsubscribeUrl) {
                await oneClickUnsubscribe(Number(item.latestMessageId));
              } else if (item.unsubscribeUrl) {
                await openExternalUrl(item.unsubscribeUrl);
              } else if (item.unsubscribeMailto) {
                handleLaunchAction(item.unsubscribeMailto);
              }
            }}
            onArchiveAll={async (senderAddr) => {
              await archiveSubscriptionSender(senderAddr);
              await refreshSubscriptions();
            }}
            onAutoArchive={async (senderAddr, senderName) => {
              await autoArchiveSubscriptionSender(senderAddr, senderName);
            }}
          />
          </Suspense>
        ) : draftsOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Drafts…</div>}>
          <DraftsView
            drafts={savedDrafts}
            onResume={onResumeDraft}
            onDiscard={onDiscardDraft}
            onDuplicate={onDuplicateDraft}
            onNewMessage={() => openCompose()}
          />
          </Suspense>
        ) : insightsOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Insights…</div>}>
            <InsightsView
              onSearchSender={(addr) => {
                setInsightsOpen(false);
                onFilterFromSender(addr);
              }}
              onArchiveSender={async (ids, pattern) => {
                await archiveMessages(ids, null);
                setOutboxNotice(`Archived ${ids.length} message(s) from ${pattern}.`);
                await refreshAfterAction();
              }}
              onClose={() => setInsightsOpen(false)}
            />
          </Suspense>
        ) : attachmentsOpen && source === "store" ? (
          <Suspense fallback={<div style={{ padding: 16, opacity: 0.65, fontSize: 13 }}>Loading Attachments…</div>}>
            <AttachmentsView
              onOpenMessage={(msgId) => {
                setAttachmentsOpen(false);
                select(msgId, { range: false, toggle: false });
              }}
              onPreviewAttachment={onPreviewAttachment}
            />
          </Suspense>
        ) : (
          <>
        <MessageList
          {...(virtualWindow && !activeTagId && !/\btag:/i.test(query.text) ? { window: virtualWindow } : {})}
          messages={(() => {
            const tagToken = /\btag:([^\s]+)/i.exec(query.text)?.[1]?.toLowerCase() ?? null;
            const resolvedTagId =
              activeTagId ??
              (tagToken
                ? mailTags.find((t) => t.name.toLowerCase() === tagToken)?.id ?? "__missing__"
                : null);
            if (!resolvedTagId) return messages;
            return messages.filter((m) => (msgTagsMap[String(m.id)] ?? []).includes(resolvedTagId));
          })()}
          selection={selection}
          openThreads={openThreads as ReadonlySet<number>}
          grouped={grouped}
          sortbar={sortbar}
          sort={sort}
          query={/\btag:[^\s]+/i.test(query.text) ? { ...query, text: query.text.replace(/\btag:[^\s]+\s*/gi, "") } : query}
          mailTags={mailTags}
          msgTagsMap={msgTagsMap}
          onToggleTag={onToggleTag}
          showAvatars={showAvatars}
          showDateGroups={showDateGroups}
          contactLookup={contactLookup}
          {...(source === "store" ? { onOpenPopout } : {})}
          {...(source === "store"
            ? {
                onMarkIdsRead: (ids: readonly number[]) => {
                  if (ids.length === 0) return;
                  void setMessagesFlags([...ids], activeMailboxId, { seen: true }).then((res) => {
                    if (!res.ok && res.error) setActionError(res.error);
                    void reloadStore();
                  });
                },
              }
            : {})}
          {...(searchUsedIndex !== undefined ? { searchUsedIndex } : {})}
          onSelect={select}
          onContextAction={onContextAction}
          onFilterFromSender={onFilterFromSender}
          {...(source === "store" ? { onRowAction } : {})}
          {...(source === "store" ? { onSetFlagColour } : {})}
          quickFilter={quickFilter}
          onQuickFilterChange={setQuickFilter}
          {...(source === "store" && unifiedView !== null && statuses && statuses.length > 1
            ? {
                accountFilterOptions: (() => {
                  const domCounts = new Map<string, number>();
                  for (const st of statuses) {
                    const dom = st.displayName.includes("@")
                      ? (st.displayName.split("@")[1] ?? st.displayName)
                      : st.displayName;
                    domCounts.set(dom, (domCounts.get(dom) ?? 0) + 1);
                  }
                  return statuses.map((st) => {
                    const dom = st.displayName.includes("@")
                      ? (st.displayName.split("@")[1] ?? st.displayName)
                      : st.displayName;
                    return {
                      id: Number(st.id),
                      label: (domCounts.get(dom) ?? 0) > 1 ? st.displayName : dom,
                    };
                  });
                })(),
              }
            : {})}
          showInboxCategories={
            source === "store" &&
            inboxCatsEnabled &&
            queryIsEmpty(query) &&
            (unifiedView === "all_inboxes" ||
              (activeMailboxId !== null &&
                (boxes?.find((b) => b.id === activeMailboxId)?.role ?? "").toLowerCase() === "inbox"))
          }
          inboxCategory={inboxCategory}
          onInboxCategoryChange={setInboxCategory}
          categoryOverrides={categoryOverrides}
          onRecategorizeSender={(addr, cat) => {
            setSenderCategoryOverride(addr, cat);
            setCategoryOverrides(getCategoryOverrides());
          }}
          {...(source === "store" ? { onSaveSearch } : {})}
          {...(source === "store" && activeMailboxId !== null && boxes
            ? {
                onSearchServer: () => {
                  const cur = boxes.find((b) => b.id === activeMailboxId);
                  if (!cur || !cur.accountId) return;
                  const q = query.text.trim() || query.tokens.map((t) => `${t.field}:${t.value}`).join(" ");
                  if (!q) return;
                  setSearchServerBusy(true);
                  setSearchServerNote("");
                  void searchImapServer(cur.accountId, cur.id, q, 25)
                    .then((res) => {
                      setSearchServerNote(res.detail);
                      void reloadStore();
                    })
                    .catch((err) => setSearchServerNote(`Error: ${String(err)}`))
                    .finally(() => setSearchServerBusy(false));
                },
                searchServerBusy,
                searchServerNote,
              }
            : {})}
          showAccountDot={unifiedView === "all_inboxes"}
          showResizeHandle={layout === "classic"}
          {...(source === "store" && activeMailboxId !== null && boxes
            ? (() => {
                const cur = boxes.find((b) => b.id === activeMailboxId);
                if (!cur) return {};
                const r = (cur.role ?? "").toLowerCase();
                const n = cur.name.trim().toLowerCase();
                const label: "Trash" | "Junk" | null =
                  r === "trash" || ["trash", "deleted", "deleted items", "bin"].includes(n)
                    ? "Trash"
                    : r === "junk" || r === "spam" || ["junk", "spam", "junk e-mail"].includes(n)
                      ? "Junk"
                      : null;
                return label
                  ? { emptyableLabel: label, onEmptyMailbox: () => void onEmptyMailbox(cur.id) }
                  : {};
              })()
            : {})}
          moveTargets={moveTargets}
          mutedThreads={mutedThreads}
          onMoveTo={(destId) => {
            if (selection.size > 0) onMoveMessages([...selection], destId);
          }}
          onBulkAction={(act) => {
            if (act === "markRead") onMarkSelectedRead();
            else if (act === "notJunk") onMarkJunkSelected(false);
            else if (act === "archive") onArchiveSelected();
            else if (act === "delete") onDeleteSelected();
            else if (act === "move") {
              setQuickFilerQuery("");
              setQuickFilerIdx(0);
              setQuickFiler("move");
            } else if (act === "tag") {
              setQuickFilerQuery("");
              setQuickFilerIdx(0);
              setQuickFiler("tag");
            } else if (act === "clear") {
              setSelection(new Set());
            }
          }}
          onToggleThread={(id) => setOpenThreads((s) => toggle(s, id))}
          onSort={setSort}
          onToggleGrouped={() => setGrouped((g) => !g)}
        />
        <ReadingPane
          messages={messages}
          selection={selection}
          showAddresses={addresses}
          headerOpen={headerOpen}
          onToggleHeader={() => setHeaderOpen((h) => !h)}
          body={body}
          imip={imip}
          onAllowRemote={allowRemote}
          onRespondImip={onRespondImip}
          onViewInCalendar={(startUtc) => {
            setCalAnchor(new Date(startUtc * 1000));
            setMode("calendar");
          }}
          onArchive={onArchiveSelected}
          onDelete={onDeleteSelected}
          onMarkRead={onMarkSelectedRead}
          {...(source === "store"
            ? {
                onBulkMarkRead: (read: boolean) => {
                  if (selection.size === 0) return;
                  const ids = [...selection];
                  setActionError(null);
                  void setMessagesFlags(ids, activeMailboxId, { seen: read }).then(async (res) => {
                    if (!res.ok) {
                      if (res.error) setActionError(res.error);
                      return;
                    }
                    await refreshAfterAction();
                  });
                },
              }
            : {})}
          onToggleFlag={onToggleFlagSelected}
          {...(source === "store" && unifiedView === null && openSmart === undefined && activeMailboxId !== null && boxes
            ? (() => {
                const cur = boxes.find((b) => b.id === activeMailboxId);
                if (!cur) return {};
                const r = (cur.role ?? "").toLowerCase();
                const n = cur.name.trim().toLowerCase();
                const isJunk =
                  r === "junk" || r === "spam" || ["junk", "spam", "junk e-mail"].includes(n);
                return isJunk
                  ? { isJunkMailbox: true, onMarkNotJunk: () => onMarkJunkSelected(false) }
                  : {};
              })()
            : {})}
          {...(source === "store"
            ? {
                onSetFlagColour,
                onBlockSender,
                onUnsubscribe,
                onOneClickUnsubscribe,
                threadMembers,
                activeThreadMsgId: viewingId,
                onSelectThreadMessage: (id: number) => setActiveThreadMsgId(id),
                onSnooze: onSnoozeSelected,
                onSetFollowUp: (msgId: number, remindAt: number) => {
                  void setFollowUp(msgId, remindAt).then(() => refreshFollowUps());
                },
                moveTargets,
                onMoveTo: (destId: number) => {
                  if (selection.size > 0) onMoveMessages([...selection], destId);
                },
              }
            : {})}
          onSaveAttachment={(msgId, partId) => void onSaveAttachment(msgId, partId)}
          onSaveAllAttachments={onSaveAllAttachments}
          onOpenAttachment={(msgId, partId) => void onOpenAttachment(msgId, partId)}
          onDownloadAttachment={async (msgId, partId) => {
            await downloadAttachment(msgId, partId);
            if (selection.size === 1 && selection.has(msgId)) {
              const next = await loadBody(msgId, darkMessages);
              if (next) setBody(next);
            }
          }}
          {...(source === "store"
            ? {
                onQuickReply,
                replyAccounts: (statuses ?? [])
                  .filter((s) => s.enabled)
                  .map((s) => ({
                    id: Number(s.id),
                    email: s.email,
                    displayName: s.displayName,
                  })),
                onPopOutReply,
                onPreviewAttachment,
                onCreateRuleFromMessage,
                onFilterFromSender,
                onComposeToAddr: onComposeTo,
                onAddContactFromSender: enabledSurfaces.contacts ? onAddContactFromSender : undefined,
                contactLookup,
                storeBacked: true,
              }
            : {})}
          onCreateEventFromMessage={enabledSurfaces.calendar ? onCreateEventFromMessage : undefined}
          onAddToTasks={
            enabledSurfaces.tasks
              ? (msg) => {
                  void saveTask({
                    id: null,
                    summary: msg.subject?.trim() || "(No subject)",
                    description: `From ${msg.from.name || msg.from.addr}\n[msg:${msg.id}]`,
                    priority: 0,
                    dueUtc: null,
                    isAllDay: false,
                  }).then(() => listTasks(false).then((rows) => setTasksCount(rows.length)));
                }
              : undefined
          }
          onForwardAsAttachment={source === "store" ? onForwardAsAttachment : undefined}
          darkTheme={bodyDark}
          darkMessages={darkMessages}
          onToggleDarkMessages={() => setDarkMessages(!darkMessages)}
          headerAddressMode={headerAddressMode}
          compactMsgButtons={compactMsgButtons}
          onToggleCompactMsgButtons={() => setCompactMsgButtons(!compactMsgButtons)}
          showAccountBadge={source === "store" && (statuses?.length ?? 0) > 1}
          findOpenTick={rpFindTick}
          onReply={onReplySelected}
          onReplyAll={onReplyAllSelected}
          onForward={onForwardSelected}
          {...(source === "store"
            ? { onExportEml: exportMessageEml, onViewSource: onViewRawSource }
            : {})}
          {...(selectedId !== undefined
            ? {
                isMuted: mutedThreads.has(findMessage(selectedId)?.parent ?? selectedId),
                onToggleMuteThread: () =>
                  onToggleMuteThread(findMessage(selectedId)?.parent ?? selectedId),
                activeTagIds: msgTagsMap[String(viewingId ?? selectedId)] ?? [],
              }
            : {})}
          mailTags={mailTags}
          onToggleTag={onToggleTag}
          onBulkToggleTag={(tagId: string) => {
            if (selection.size === 0) return;
            const ids = [...selection];
            let latest = getMessageTagsMap();
            const allHave = ids.every((id) => (latest[String(id)] ?? []).includes(tagId));
            for (const id of ids) {
              const has = (latest[String(id)] ?? []).includes(tagId);
              if (allHave ? has : !has) {
                latest = toggleMessageTag(id, tagId);
              }
            }
            setMsgTagsMap(latest);
          }}
          {...(source === "store" ? { onCleanupSender } : {})}
          focusMode={focusMode}
          onToggleFocusMode={() => setFocusMode((v) => !v)}
          onPrevMessage={() => stepSelection(false)}
          onNextMessage={() => stepSelection(true)}
          onSelectAll={() => {
            const ids = virtualWindow && virtualWindow.total > 0
              ? (() => {
                  const out: number[] = [];
                  for (let i = 0; i < virtualWindow.total; i++) {
                    const row = virtualWindow.at(i);
                    if (row) out.push(row.id);
                  }
                  return out.length > 0 ? out : order;
                })()
              : order;
            if (ids.length > 0) setSelection(new Set(ids));
          }}
          onSelectUnread={() => {
            const unreadIds: number[] = [];
            if (virtualWindow && virtualWindow.total > 0) {
              for (let i = 0; i < virtualWindow.total; i++) {
                const row = virtualWindow.at(i);
                if (row?.unread) unreadIds.push(row.id);
              }
            } else {
              for (const m of messages) {
                if (m.unread) unreadIds.push(m.id);
              }
            }
            setSelection(new Set(unreadIds));
          }}
          onInvertSelection={() => {
            const allIds = virtualWindow && virtualWindow.total > 0
              ? (() => {
                  const out: number[] = [];
                  for (let i = 0; i < virtualWindow.total; i++) {
                    const row = virtualWindow.at(i);
                    if (row) out.push(row.id);
                  }
                  return out.length > 0 ? out : order;
                })()
              : order;
            setSelection((prev) => new Set(allIds.filter((id) => !prev.has(id))));
          }}
          onClearSelection={() => setSelection(new Set())}
          {...(source === "store"
            ? {
                onSetThreadRead: (ids: readonly number[], read: boolean) => {
                  void setMessagesFlags(ids, null, { seen: read })
                    .then(() => refreshAfterAction())
                    .catch((e) => setActionError(String(e)));
                },
              }
            : {})}
        />
          </>
        )}
        {mode === "mail" && source === "store" && enabledSurfaces.tasks && tasksDrawerOpen && (
          <Suspense fallback={null}>
            <TasksDrawer
              refreshTick={syncRefreshTick + tasksTick}
              selectedMessage={
                selectedId !== undefined
                  ? (() => {
                      const sm = findMessage(selectedId);
                      return sm
                        ? {
                            id: sm.id,
                            subject: sm.subject || "(No subject)",
                            from: sm.from.name || sm.from.addr,
                          }
                        : null;
                    })()
                  : null
              }
              onLookupMessage={(mid) => {
                const sm = findMessage(mid);
                return sm
                  ? {
                      subject: sm.subject || "(No subject)",
                      from: sm.from.name || sm.from.addr,
                    }
                  : undefined;
              }}
              onOpenFullTasks={() => setMode("tasks")}
              onOpenMessage={(msgId) => {
                setMode("mail");
                select(msgId, { range: false, toggle: false });
              }}
              onTasksChanged={() => {
                setTasksTick((n) => n + 1);
                void listTasks(false).then((rows) => setTasksCount(rows.length));
              }}
              onClose={() => setTasksDrawerOpen(false)}
            />
          </Suspense>
        )}
        {aiEnabled && assistantOpen && (
          <Suspense fallback={null}>
          <AssistantPanel
            selectedMessageId={selectedId}
            onSelectMessage={(id) => {
              setSelection(new Set([id]));
              setAnchor(id);
            }}
            onOpenSettings={() => setSettingsOpen(true)}
            onClose={() => setAssistantOpen(false)}
          />
          </Suspense>
        )}
          </>
        )}
        {mode === "mail" && source === "store" && enabledSurfaces.calls && callDrawerOpen && (
          <Suspense fallback={null}>
            <CallChatDrawer
              variant="drawer"
              onOpenFullView={() => {
                setCallDrawerOpen(false);
                setMode("calls");
              }}
              refreshTick={syncRefreshTick}
              accounts={statuses}
              inboxMeetingLinks={inboxMeetingLinks}
              activeEmailRef={
                selectedId !== undefined ? `amalgative-mail://open?messageId=${selectedId}` : null
              }
              upcomingMeetings={upcomingMeetings}
              onOpenEmailRef={(uri) => handleLaunchAction(uri)}
              onUnreadCountChange={setChatUnreadCount}
              activeSender={
                selectedId !== undefined
                  ? (() => {
                      const sm = findMessage(selectedId);
                      return sm?.from.addr
                        ? { name: sm.from.name || sm.from.addr, email: sm.from.addr }
                        : null;
                    })()
                  : null
              }
              onComposeTo={onComposeTo}
              onEmailInvite={(subject, body, to) => {
                try {
                  localStorage.setItem(
                    "lm-mail:compose-mailto",
                    JSON.stringify({
                      subject,
                      body,
                      ...(to && to.length > 0 ? { to } : {}),
                    }),
                  );
                } catch {
                  // ignore
                }
                openCompose();
              }}
              onClose={() => setCallDrawerOpen(false)}
            />
          </Suspense>
        )}
      </div>

      {activeRecall && (
        <div className="linkbar" role="status">
          <div className="linkbar-note">
            Sending &ldquo;{activeRecall.subject || "(No subject)"}&rdquo; in{" "}
            {formatHoldDuration(Number(activeRecall.notBefore) - nowSec)}
          </div>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => void onRecallSubmission(Number(activeRecall.id))}
          >
            Recall
          </button>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => void onSendSubmissionNow(Number(activeRecall.id))}
          >
            Send Now
          </button>
          <button
            type="button"
            className="blocked-btn"
            aria-label="Dismiss recall bar"
            onClick={() => {
              const id = Number(activeRecall.id);
              setDismissedRecallIds((prev) => new Set(prev).add(id));
            }}
          >
            &times;
          </button>
        </div>
      )}

      {outboxNotice && (
        <div className="linkbar" role="status">
          <div className="linkbar-note">{outboxNotice}</div>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => {
              setOutboxNotice(null);
              openCompose();
            }}
          >
            Compose
          </button>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => setOutboxNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {failedOutbox.length > 0 && (
        <div className="linkbar" role="alert">
          <div className="linkbar-note">
            Send failed{failedOutbox[0]?.subject ? ` (${failedOutbox[0].subject})` : ""}:{" "}
            {failedOutbox[0]?.lastError ?? "permanent failure"}
          </div>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => {
              const first = failedOutbox[0];
              if (!first) return;
              void onRetrySubmission(Number(first.id));
            }}
          >
            Retry
          </button>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => {
              const first = failedOutbox[0];
              if (!first) return;
              void onDiscardSubmission(Number(first.id));
            }}
          >
            Delete
          </button>
        </div>
      )}

      {savedAttachment && (
        <div className="linkbar" role="status">
          <div className="linkbar-note">
            Saved {savedAttachment.filename} to <code>{savedAttachment.path}</code>
          </div>
          <button
            type="button"
            className="blocked-btn"
            onClick={() =>
              void onOpenAttachment(savedAttachment.messageId, savedAttachment.partId)
            }
          >
            Open
          </button>
          <button
            type="button"
            className="blocked-btn"
            onClick={() => setSavedAttachment(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div className="linkbar" role="alert">
          <div className="linkbar-note">{actionError}</div>
          <button type="button" className="blocked-btn" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {linkClick && (
        <div className="linkbar" role="alertdialog">
          <div className="linkbar-url">
            {linkClick.strippedParams > 0 ? linkClick.cleanUrl : linkClick.url}
          </div>
          {linkClick.strippedParams > 0 && (
            <span className="linkbar-clean-badge">
              Stripped {linkClick.strippedParams} tracking param
              {linkClick.strippedParams === 1 ? "" : "s"}
            </span>
          )}
          {linkClick.isInternationalised && (
            <div className="linkbar-idn">
              This host is internationalised. It resolves to{" "}
              <code>{linkClick.asciiHost}</code>.
            </div>
          )}
          {/^https?:\/\//i.test(linkClick.url.trim()) && (
            <button
              type="button"
              className="blocked-btn primary"
              onClick={() => {
                const target =
                  linkClick.strippedParams > 0 ? linkClick.cleanUrl : linkClick.url;
                void openExternalUrl(target)
                  .then(() => setLinkClick(null))
                  .catch((e) => setActionError(String(e)));
              }}
            >
              {linkClick.strippedParams > 0 ? "Open Clean Link" : "Open in Browser"}
            </button>
          )}
          {linkClick.strippedParams > 0 && /^https?:\/\//i.test(linkClick.url.trim()) && (
            <button
              type="button"
              className="blocked-btn"
              onClick={() => {
                const target = linkClick.url;
                void openExternalUrl(target)
                  .then(() => setLinkClick(null))
                  .catch((e) => setActionError(String(e)));
              }}
            >
              Open Original
            </button>
          )}
          <button
            type="button"
            className="blocked-btn"
            onClick={() => {
              const target =
                linkClick.strippedParams > 0 ? linkClick.cleanUrl : linkClick.url;
              void navigator.clipboard?.writeText(target);
              setLinkClick(null);
            }}
          >
            {linkClick.strippedParams > 0 ? "Copy Clean URL" : "Copy Link"}
          </button>
          <button type="button" className="blocked-btn" onClick={() => setLinkClick(null)}>
            Dismiss
          </button>
        </div>
      )}

      {mailUndoToast && (
        <div className="mail-undo-toast" role="status" aria-live="polite">
          <span>{mailUndoToast.label}</span>
          <button
            type="button"
            className="mail-undo-btn"
            onClick={() => void onUndoMailAction()}
          >
            {mailUndoToast.stackCount > 1
              ? `Undo (${mailUndoToast.stackCount})`
              : `Undo (${fmtKeyCombo("Mod+Z", modifier)})`}
          </button>
          <button
            type="button"
            className="mail-undo-dismiss"
            aria-label="Dismiss undo notice"
            onClick={() => {
              if (mailUndoTimerRef.current !== null) {
                window.clearTimeout(mailUndoTimerRef.current);
                mailUndoTimerRef.current = null;
              }
              setMailUndoToast(null);
            }}
          >
            ×
          </button>
        </div>
      )}

      {inAppToasts.length > 0 && (
        <div className="inapp-toast-stack" aria-live="polite">
          {inAppToasts.map((t) => (
            <div key={t.id} className="inapp-toast" role="status">
              <button
                type="button"
                className="inapp-toast-body"
                onClick={() => {
                  setInAppToasts((prev) => prev.filter((item) => item.id !== t.id));
                  t.onOpen();
                }}
              >
                <strong>{t.title}</strong>
                <span>{t.body}</span>
              </button>
              <div className="inapp-toast-actions">
                {t.actionUrl && (
                  <button
                    type="button"
                    className="btn primary call-btn-sm"
                    onClick={() => {
                      setInAppToasts((prev) => prev.filter((item) => item.id !== t.id));
                      void launchExternalCall(t.actionUrl!);
                    }}
                  >
                    Join
                  </button>
                )}
                <button
                  type="button"
                  className="call-icon-btn"
                  aria-label="Dismiss notification"
                  onClick={() => setInAppToasts((prev) => prev.filter((item) => item.id !== t.id))}
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="statusbar">
        <span>
          {/* ⚠ Pluralised. HANDOFF has carried "1 messages" as a known defect
              since session 9; it is one line and it was in the way. */}
          {/* ⚠⚠ THE MAILBOX'S COUNT, NOT THE LOADED PAGE'S, when the list is
              virtualised. `messages` is one page of 200; saying "200 messages"
              beside a scrollbar for 200,000 would be the same lie
              `aria-rowcount` was telling until today.
              ⚠ Unread comes from the SIDEBAR's row in that case, because it is
              a count the store already keeps — counting `messages` would count
              the page, and there is no honest way to count the unloaded rest
              from here. */}
          {/* ⚠⚠ "conversations" WHEN GROUPED, AND THE OLD WORDING WAS A LIE THE
              SCREENSHOT CAUGHT. With migration 0010 the grouped list holds one
              row per THREAD, so this counter read "10000 messages" over a
              mailbox of 200,000 — a number that is right about the rows and
              wrong about the noun, in the one place the user checks how much
              mail they have. */}
          {grouped && virtualWindow
            ? statusTotal === 1
              ? "1 conversation"
              : `${statusTotal} conversations`
            : statusTotal === 1
              ? "1 message"
              : `${statusTotal} messages`}
          ,{" "}
          {statusUnread} unread
        </span>
        {/* The layout modes now live in View, where §3.2 puts them; this is
            back to being a status readout rather than a control. */}
        {/* Three states, not two. "checking…" used to be the `else`, which was
            right while the suite ran on every mount and became a permanent lie
            the moment it was gated: a plain launch would sit on "checking…"
            for the life of the window, reporting work that was never going to
            happen. Nobody asked for a self-test, so the status bar says
            nothing about one. */}
        <span className="right">
          <span className="status-dnd-anchor">
            <button
              type="button"
              className={`status-dnd-pill${quietHours.pausedUntilUtc > Math.floor(Date.now() / 1000) || isNotificationsQuietNow(quietHours, false) ? " is-quiet" : ""}`}
              title="Notifications / Do Not Disturb"
              onClick={() => setDndPopOpen((v) => !v)}
            >
              <span
                className={`status ${quietHours.pausedUntilUtc > Math.floor(Date.now() / 1000) || isNotificationsQuietNow(quietHours, false) ? "status-warn" : "status-idle"}`}
                aria-hidden="true"
              />
              {quietHours.pausedUntilUtc > Math.floor(Date.now() / 1000)
                ? "Paused"
                : isNotificationsQuietNow(quietHours, false)
                  ? "Quiet"
                  : "Alerts"}
            </button>
            {dndPopOpen && (
              <div className="status-dnd-pop" role="menu" aria-label="Pause notifications">
                <button
                  type="button"
                  className="mi ctx-item"
                  onClick={() => {
                    const next = {
                      ...quietHours,
                      pausedUntilUtc: Math.floor(Date.now() / 1000) + 3600,
                    };
                    setQuietHours(next);
                    setQuietHoursPref(next);
                    setDndPopOpen(false);
                  }}
                >
                  Pause for 1 hour
                </button>
                <button
                  type="button"
                  className="mi ctx-item"
                  onClick={() => {
                    const tmr = new Date();
                    tmr.setDate(tmr.getDate() + 1);
                    tmr.setHours(9, 0, 0, 0);
                    const next = {
                      ...quietHours,
                      pausedUntilUtc: Math.floor(tmr.getTime() / 1000),
                    };
                    setQuietHours(next);
                    setQuietHoursPref(next);
                    setDndPopOpen(false);
                  }}
                >
                  Pause until tomorrow 9 AM
                </button>
                <button
                  type="button"
                  className="mi ctx-item"
                  onClick={() => {
                    const next = { ...quietHours, pausedUntilUtc: 0 };
                    setQuietHours(next);
                    setQuietHoursPref(next);
                    setDndPopOpen(false);
                  }}
                >
                  Resume notifications
                </button>
              </div>
            )}
          </span>
          {" · "}
          {source === "store" && (
            <span className="rp-pop-anchor">
              <button
                type="button"
                className={`status-doctor-pill${workOffline ? " is-offline" : ""}`}
                title={workOffline ? "Working offline — click for sync activity" : "Live sync activity & connections"}
                aria-expanded={connPopOpen}
                onClick={() => {
                  setDndPopOpen(false);
                  setConnPopOpen((v) => !v);
                }}
              >
                <span
                  className={`status ${workOffline ? "status-offline" : syncingNow ? "status-busy" : "status-idle"}`}
                  aria-hidden="true"
                />
                {workOffline ? "Offline" : syncingNow ? "Syncing…" : "Connections"}
              </button>
              {connPopOpen && (
                <div className="conn-activity-pop" role="dialog" aria-label="Sync activity and connections">
                  <div className="conn-activity-hdr">
                    <strong>Sync Activity</strong>
                    <button
                      type="button"
                      className={`btn${workOffline ? " primary" : ""}`}
                      onClick={toggleWorkOffline}
                    >
                      {workOffline ? "Go Online" : "Work Offline"}
                    </button>
                  </div>
                  <div className="conn-activity-meta">
                    <span>
                      Last sync:{" "}
                      {lastSyncAt
                        ? new Date(lastSyncAt * 1000).toLocaleTimeString([], {
                            hour: "numeric",
                            minute: "2-digit",
                          })
                        : "Waiting / on open"}
                    </span>
                    <span>Outbox queued: {pendingOutbox.length}</span>
                  </div>
                  {statuses && statuses.length > 0 && (
                    <div className="conn-activity-accts">
                      {statuses.map((st) => (
                        <div key={String(st.id)} className="conn-activity-row">
                          <span
                            className={`status-dot ${st.state === "error" ? "is-err" : st.state === "offline" ? "is-off" : "is-ok"}`}
                            aria-hidden="true"
                          />
                          <span className="conn-activity-email" title={st.email}>
                            {st.email}
                          </span>
                          <span className="conn-activity-state">{workOffline ? "paused" : st.state}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="conn-activity-foot">
                    <button
                      type="button"
                      className="btn"
                      disabled={workOffline || syncingNow}
                      onClick={() => {
                        setConnPopOpen(false);
                        onSyncNow();
                      }}
                    >
                      Sync All Now
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setConnPopOpen(false);
                        setDoctorOpen(true);
                      }}
                    >
                      Connection Doctor
                    </button>
                  </div>
                </div>
              )}
            </span>
          )}
          {" · "}
          {selfTest
            ? `self-test ${selfTest.total - selfTest.failed}/${selfTest.total}` +
              (selfTest.failed ? ` · ${selfTest.failed} REQUIRED FAILED` : "") + " · "
            : selfTestRunning
              ? "checking… · "
              : ""}
          layout: {layout}
        </span>
      </div>

      {settingsOpen && (
        <Suspense fallback={null}>
        <Settings
          state={menuState}
          initialTab={settingsInitialTab}
          autoCheckUpdatesTick={settingsAutoCheckTick}
          ruleSeed={ruleSeed}
          onConsumedRuleSeed={() => setRuleSeed(null)}
          onClose={onCloseSettings}
          setMenubar={setMenubar}
          setAddresses={setAddresses}
          setHeaderAddressMode={setHeaderAddressMode}
          setCompactMsgButtons={setCompactMsgButtons}
          setTheme={(t) => setTheme(t)}
          setDarkMessages={setDarkMessages}
          setModifier={setModifier}
          aiEnabled={aiEnabled}
          appStoreBuild={appStoreBuild}
          onSetAiEnabled={onSetAiEnabled}
          onSettingsRestored={() => {
            setMutedThreads(getMutedThreads());
            setMailTags(getMailTags());
            setMsgTagsMap(getMessageTagsMap());
            setAiEnabled(getAiEnabledPref());
            setShowAvatars(getShowAvatarsPref());
            void reloadStore(false);
          }}
          onShowAvatarsChange={setShowAvatars}
          onDateGroupsChange={setShowDateGroups}
          onQuietHoursChange={setQuietHours}
          onAmalgativeConnectionChanged={(connected) => {
            setAmalgativeConnected(connected);
            void refreshAmalgativeState();
          }}
          accounts={statuses}
          // ⚠⚠ RE-READ, never patched in place. The pane can succeed at the
          // store and still leave the account looking different from what was
          // asked for — a keyring that refused a delete reports failure with
          // the row already gone — so the list comes from the store rather
          // than from "we just pressed the button". `AccountError`'s
          // re-consent takes the same care for the same reason.
          onAccountsChanged={() => {
            refreshSetup();
            void reloadStore(false);
          }}
          onReconsent={(a: AccountStatus) => {
            setReconsentResult(undefined);
            setErrorFor(a);
          }}
        />
        </Suspense>
      )}
      {helpOpen && (
        <div
          className="sheet-scrim"
          onPointerDown={(e) => e.target === e.currentTarget && setHelpOpen(false)}
        >
          <div
            className="sheet about-dialog help-dialog"
            id="help-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Amalgative Mail Help"
          >
            <h2>Amalgative Mail Help</h2>
            <p className="about-ver">
              Keyboard shortcuts ({modifier === "ctrl" ? "Ctrl" : "Super"})
            </p>
            <div className="help-grid">
              <span>New message</span><code>{modifier === "ctrl" ? "Ctrl" : "Super"}+N</code>
              <span>Reply / Reply All / Forward</span><code>R / ⇧R / ⇧F</code>
              <span>Get new mail</span><code>{modifier === "ctrl" ? "Ctrl" : "Super"}+⇧N</code>
              <span>Mail / Calendar / Contacts</span><code>1 / 2 / 3</code>
              <span>Toggle sidebar</span><code>{modifier === "ctrl" ? "Ctrl" : "Super"}+Alt+S</code>
              <span>Mark read / Flag</span><code>⇧U / ⇧L</code>
              <span>Archive / Delete</span><code>Alt+A / Backspace</code>
              <span>Next / Previous message</span><code>J / K or ↓ / ↑</code>
              <span>Settings</span><code>{modifier === "ctrl" ? "Ctrl" : "Super"}+,</code>
            </div>
            <p className="about-meta">
              CalDAV/CardDAV sync lives in Settings → Import. Default signatures live in Settings → Composing.
              Optional AI Assistant can be toggled in Settings → General.
            </p>
            <div className="about-actions">
              <button
                type="button"
                className="btn primary"
                autoFocus
                onClick={() => setHelpOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {quickFiler && (() => {
        const q = quickFilerQuery.trim().toLowerCase();
        const items =
          quickFiler === "move"
            ? moveTargets
                .filter((mb) => !q || mb.name.toLowerCase().includes(q))
                .map((mb) => ({ id: String(mb.id), label: mb.name, colour: undefined as string | undefined }))
            : mailTags
                .filter((tg) => !q || tg.name.toLowerCase().includes(q))
                .map((tg) => ({ id: tg.id, label: tg.name, colour: tg.colour }));
        const safeIdx = items.length > 0 ? Math.min(quickFilerIdx, items.length - 1) : 0;
        const applyItem = (item: { id: string; label: string }) => {
          const ids = [...selection];
          if (quickFiler === "move") {
            if (ids.length > 0) onMoveMessages(ids, Number(item.id));
          } else {
            for (const id of ids) onToggleTag(id, item.id);
          }
          setQuickFiler(null);
        };
        return (
          <div
            className="sheet-scrim"
            onPointerDown={(e) => e.target === e.currentTarget && setQuickFiler(null)}
          >
            <div
              className="sheet quick-filer-pop"
              role="dialog"
              aria-modal="true"
              aria-label={quickFiler === "move" ? "Quick Move" : "Quick Tag"}
            >
              <h3>{quickFiler === "move" ? "Move to Folder (V)" : "Apply Tag (L)"}</h3>
              <input
                type="search"
                autoFocus
                placeholder={quickFiler === "move" ? "Filter folders…" : "Filter tags…"}
                value={quickFilerQuery}
                onChange={(e) => {
                  setQuickFilerQuery(e.currentTarget.value);
                  setQuickFilerIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setQuickFiler(null);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setQuickFilerIdx((i) => Math.min(items.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setQuickFilerIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && items[safeIdx]) {
                    e.preventDefault();
                    applyItem(items[safeIdx]!);
                  }
                }}
              />
              <div className="quick-filer-list">
                {items.length === 0 ? (
                  <p className="prefs-note">No matches.</p>
                ) : (
                  items.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`quick-filer-item${idx === safeIdx ? " active" : ""}`}
                      onClick={() => applyItem(item)}
                    >
                      {item.colour && (
                        <span
                          className="tag-dot"
                          style={{ background: item.colour }}
                          aria-hidden="true"
                        />
                      )}
                      <span>{item.label}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        );
      })()}
      {aboutOpen && (
        <div
          className="sheet-scrim"
          onPointerDown={(e) => e.target === e.currentTarget && setAboutOpen(false)}
        >
          <div
            className="sheet about-dialog"
            id="about-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="About Amalgative Mail"
          >
            <h2>Amalgative Mail</h2>
            <p className="about-ver">Version {__APP_VERSION__}</p>
            <p className="about-desc">
              Desktop email, calendar, and contacts for Linux, macOS, and Windows.
            </p>
            <p className="about-meta">
              Licensed under Apache-2.0 · Offline-first SQLite store
            </p>
            <div className="about-actions">
              <button
                type="button"
                className="btn"
                onClick={() => void openExternalUrl("https://ko-fi.com/amalgative")}
              >
                Support on Ko-fi
              </button>
              <button
                type="button"
                className="btn primary"
                autoFocus
                onClick={() => setAboutOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {paletteOpen && (
        <Suspense fallback={null}>
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          items={(() => {
            const nextMtg = upcomingMeetings[0];
            const videoProv = getVideoProviderPref();
            const list: PaletteItem[] = [
              ...(enabledSurfaces.calls && nextMtg
                ? [
                    {
                      id: "act-join-next-meeting",
                      group: "Meeting",
                      label: `Join Next Meeting: ${nextMtg.summary}`,
                      hint: nextMtg.label,
                      run: () => void launchExternalCall(nextMtg.url),
                    },
                  ]
                : []),
              ...(enabledSurfaces.mail
                ? [{ id: "act-compose", group: "Action", label: "New Message", hint: fmtKeyCombo("Mod+N", modifier), run: () => openCompose() }]
                : []),
              ...(enabledSurfaces.calls
                ? [
                    {
                      id: "act-call-chat",
                      group: "View",
                      label: "Toggle Calls & Chat",
                      hint: fmtKeyCombo("Mod+Shift+M", modifier),
                      run: () => menuActions.openCallChat?.(),
                    },
                    {
                      id: "act-instant-call",
                      group: "Action",
                      label: `Start Instant Video Call (${videoProviderLabel(videoProv)})`,
                      run: () => void launchExternalCall(buildVideoCallUrl(videoProv)),
                    },
                  ]
                : []),
              ...(enabledSurfaces.tasks
                ? [{ id: "act-tasks", group: "View", label: "Open Tasks & Reminders", hint: fmtKeyCombo("Mod+4", modifier), run: () => setMode("tasks") }]
                : []),
              ...(enabledSurfaces.calls
                ? [
                    {
                      id: "act-calls",
                      group: "View",
                      label: "Open Calls & Chat",
                      hint: fmtKeyCombo("Mod+5", modifier),
                      run: () => {
                        setCallDrawerOpen(false);
                        setMode("calls");
                      },
                    },
                  ]
                : []),
              ...(enabledSurfaces.mail
                ? [
                    { id: "act-attachments", group: "View", label: "Open Attachments Browser", run: () => onSelectAttachments() },
                    {
                      id: "act-insights",
                      group: "View",
                      label: "Open Mail Insights & Hygiene",
                      run: () => {
                        setMode("mail");
                        setScheduledOpen(false);
                        setSnoozedOpen(false);
                        setFollowUpsOpen(false);
                        setSubscriptionsOpen(false);
                        setDraftsOpen(false);
                        setAttachmentsOpen(false);
                        setMentionsOpen(false);
                        setInsightsOpen(true);
                      },
                    },
                    {
                      id: "act-inbox-cats",
                      group: "View",
                      label: inboxCatsEnabled ? "Disable Inbox Categories" : "Enable Inbox Categories",
                      run: () => {
                        const next = !inboxCatsEnabled;
                        setInboxCategoriesPref(next);
                        setInboxCatsEnabled(next);
                        if (!next) setInboxCategory("all");
                      },
                    },
                  ]
                : []),
              { id: "act-sync-dav", group: "Action", label: "Sync All Calendars & Contacts", run: () => void syncAllDavSources() },
              { id: "act-profiles", group: "Action", label: "Switch / Manage Profiles…", run: () => { setSettingsInitialTab("general"); setSettingsOpen(true); } },
              ...paletteProfiles.map((name) => ({
                id: `profile-${name}`,
                group: "Profile",
                label: `Launch Profile: ${name}`,
                run: () => void launchProfile(name),
              })),
              { id: "act-sync", group: "Action", label: "Get New Mail (Sync Now)", run: () => onSyncNow() },
              { id: "act-sidebar", group: "Action", label: sidebar ? "Hide Sidebar" : "Show Sidebar", run: () => setSidebar((v) => !v) },
              { id: "act-settings", group: "Settings", label: "Settings: General & Appearance", hint: fmtKeyCombo("Mod+,", modifier), run: () => { setSettingsInitialTab("general"); setSettingsOpen(true); } },
              { id: "act-settings-accounts", group: "Settings", label: "Settings: Accounts & Sync", run: () => { setSettingsInitialTab("accounts"); setSettingsOpen(true); } },
              { id: "act-settings-rules", group: "Settings", label: "Settings: Mail Rules & Filters", run: () => { setSettingsInitialTab("rules"); setSettingsOpen(true); } },
              { id: "act-settings-compose", group: "Settings", label: "Settings: Composing & Signatures", run: () => { setSettingsInitialTab("composing"); setSettingsOpen(true); } },
              { id: "act-settings-security", group: "Settings", label: "Settings: Security & Encryption", run: () => { setSettingsInitialTab("security"); setSettingsOpen(true); } },
              { id: "act-settings-storage", group: "Settings", label: "Settings: Storage & Import", run: () => { setSettingsInitialTab("data"); setSettingsOpen(true); } },
              { id: "act-shortcuts", group: "Action", label: "Keyboard Shortcuts", hint: "?", run: () => setShortcutsOpen(true) },
              { id: "act-conn-doctor", group: "Action", label: "Open Connection Doctor", run: () => setDoctorOpen(true) },
              { id: "act-theme-light", group: "Theme", label: "Switch to Light Theme", run: () => setTheme("light") },
              { id: "act-theme-dark", group: "Theme", label: "Switch to Dark Theme", run: () => setTheme("dark") },
              { id: "act-theme-oled", group: "Theme", label: "Switch to OLED Theme", run: () => setTheme("oled") },
              ...(enabledSurfaces.mail ? [{ id: "ws-mail", group: "Workspace", label: "Go to Mail", hint: fmtKeyCombo("Mod+1", modifier), run: () => setMode("mail") }] : []),
              ...(enabledSurfaces.calendar
                ? [
                    { id: "ws-cal", group: "Workspace", label: "Go to Calendar", hint: fmtKeyCombo("Mod+2", modifier), run: () => setMode("calendar") },
                    { id: "ws-new-event", group: "Calendar", label: "New Event…", run: () => { setMode("calendar"); setCalNewEventTick((n) => n + 1); } },
                  ]
                : []),
              ...(enabledSurfaces.contacts ? [{ id: "ws-contacts", group: "Workspace", label: "Go to Contacts", hint: fmtKeyCombo("Mod+3", modifier), run: () => setMode("contacts") }] : []),
              ...(enabledSurfaces.tasks
                ? [{ id: "ws-tasks-drawer", group: "Tasks", label: tasksDrawerOpen ? "Hide Tasks Drawer" : "Show Tasks Drawer", run: () => setTasksDrawerOpen((v) => { if (!v) { setAssistantOpen(false); setCallDrawerOpen(false); } return !v; }) }]
                : []),
              ...(enabledSurfaces.calls
                ? [{ id: "ws-call-drawer", group: "Calls & Chat", label: callDrawerOpen ? "Hide Calls & Chat Drawer" : "Show Calls & Chat Drawer", run: () => setCallDrawerOpen((v) => { if (!v) { setTasksDrawerOpen(false); setAssistantOpen(false); } return !v; }) }]
                : []),
            ];
            if (source === "store" && activeMailboxId !== null) {
              list.push({ id: "act-mark-all", group: "Action", label: "Mark All as Read", run: () => onMarkAllRead() });
            }
            if (selectedId !== undefined) {
              const tKey = findMessage(selectedId)?.parent ?? selectedId;
              const isMutedNow = mutedThreads.has(tKey);
              list.push({
                id: "act-mute-thread",
                group: "Action",
                label: isMutedNow ? "Unmute Thread" : "Mute Thread",
                run: () => onToggleMuteThread(tKey),
              });
              for (const tg of mailTags) {
                const has = (msgTagsMap[String(selectedId)] ?? []).includes(tg.id);
                list.push({
                  id: `tag-toggle-${tg.id}`,
                  group: "Tag",
                  label: has ? `Remove tag “${tg.name}”` : `Tag message as “${tg.name}”`,
                  run: () => onToggleTag(selectedId, tg.id),
                });
              }
            }
            for (const tg of mailTags) {
              list.push({
                id: `tag-filter-${tg.id}`,
                group: "Filter",
                label: `Filter by tag: ${tg.name}`,
                run: () => {
                  setMode("mail");
                  setActiveTagId(tg.id);
                },
              });
            }
            if (boxes) {
              for (const b of boxes) {
                list.push({
                  id: `mb-${b.id}`,
                  group: "Mailbox",
                  label: b.name,
                  ...(b.unread > 0 ? { hint: `${b.unread} unread` } : {}),
                  run: () => {
                    setMode("mail");
                    onSelectMailbox(b.id, b.name);
                  },
                });
              }
            }
            if (smart) {
              for (const s of smart) {
                list.push({
                  id: `sm-${s.id}`,
                  group: "Smart Mailbox",
                  label: s.name,
                  hint: s.predicate,
                  run: () => {
                    setMode("mail");
                    onSelectSmart(s);
                  },
                });
              }
            }
            return list;
          })()}
        />
        </Suspense>
      )}
      {shortcutsOpen && (
        <Suspense fallback={null}>
        <ShortcutsModal
          modifier={modifier}
          onClose={() => setShortcutsOpen(false)}
          onOpenSettings={() => {
            setSettingsInitialTab("general");
            setSettingsOpen(true);
          }}
        />
        </Suspense>
      )}
      {doctorOpen && (
        <Suspense fallback={null}>
        <ConnectionDoctorModal
          onClose={() => setDoctorOpen(false)}
          onAccountsChanged={() => {
            void loadAccountStatus().then((st) => {
              if (st) setStatuses(st);
            });
          }}
        />
        </Suspense>
      )}
      {rawSourceOpen && (
        <div
          className="sheet-scrim"
          onPointerDown={(e) => e.target === e.currentTarget && setRawSourceOpen(null)}
        >
          <div
            className="sheet raw-source-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={rawSourceOpen.messageId === 0 ? "EML Message Preview" : "Raw Message Source"}
          >
            <div className="sheet-head">
              <h2>{rawSourceOpen.messageId === 0 ? "EML Message Preview" : "Headers & Source"}</h2>
              <span className="raw-source-acts">
                <button
                  type="button"
                  className={`btn${(rawSourceOpen.viewTab ?? "headers") === "headers" ? " primary" : ""}`}
                  disabled={rawSourceOpen.loading || !!rawSourceOpen.error}
                  onClick={() =>
                    setRawSourceOpen((cur) => (cur ? { ...cur, viewTab: "headers" } : cur))
                  }
                >
                  Headers
                </button>
                <button
                  type="button"
                  className={`btn${rawSourceOpen.viewTab === "raw" ? " primary" : ""}`}
                  disabled={rawSourceOpen.loading || !!rawSourceOpen.error}
                  onClick={() =>
                    setRawSourceOpen((cur) => (cur ? { ...cur, viewTab: "raw" } : cur))
                  }
                >
                  Raw Source
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={rawSourceOpen.loading || !!rawSourceOpen.error}
                  onClick={() => {
                    void navigator.clipboard?.writeText(rawSourceOpen.text).then(() => {
                      setRawSourceOpen((cur) => (cur ? { ...cur, copied: true } : cur));
                    });
                  }}
                >
                  {rawSourceOpen.copied ? "Copied" : "Copy All"}
                </button>
                <button type="button" className="btn primary" onClick={() => setRawSourceOpen(null)}>
                  Close
                </button>
              </span>
            </div>
            {rawSourceOpen.loading ? (
              <div className="raw-source-status">Loading source…</div>
            ) : rawSourceOpen.error ? (
              <div className="raw-source-status raw-source-err">{rawSourceOpen.error}</div>
            ) : (rawSourceOpen.viewTab ?? "headers") === "headers" ? (() => {
              const parsed = parseRawHeaders(rawSourceOpen.text);
              return (
                <div className="hdr-inspector">
                  <table className="hdr-table">
                    <tbody>
                      {parsed.summary.map((h, i) => (
                        <tr key={`${h.name}-${i}`}>
                          <th>{h.name}</th>
                          <td>{h.value}</td>
                          <td>
                            <button
                              type="button"
                              className="task-pill task-pill-btn"
                              onClick={() => void navigator.clipboard?.writeText(h.value)}
                            >
                              Copy
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {parsed.receivedHops.length > 0 && (
                    <div className="hdr-hops">
                      <h4>Routing Hops ({parsed.receivedHops.length})</h4>
                      <ol>
                        {parsed.receivedHops.map((hop, i) => (
                          <li key={i}>{hop}</li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              );
            })() : (
              <pre className="raw-source-pre">{rawSourceOpen.text}</pre>
            )}
          </div>
        </div>
      )}
      {quickLook && (
        <div
          className="sheet-scrim"
          onPointerDown={(e) => e.target === e.currentTarget && setQuickLook(null)}
        >
          <div
            className="sheet ql-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Attachment preview"
          >
            <div className="sheet-head">
              <h2>
                {quickLook.data?.filename ?? "Attachment Preview"}
                {quickLook.parts.length > 1 && (
                  <span className="ql-counter">
                    {` (${quickLook.parts.indexOf(quickLook.partId) + 1} / ${quickLook.parts.length})`}
                  </span>
                )}
                {quickLook.data && (
                  <span className="ql-meta">
                    {quickLook.data.mimeType}
                    {Number(quickLook.data.sizeBytes) > 0
                      ? ` · ${
                          Number(quickLook.data.sizeBytes) >= 1024 * 1024
                            ? `${(Number(quickLook.data.sizeBytes) / (1024 * 1024)).toFixed(1)} MB`
                            : Number(quickLook.data.sizeBytes) >= 1024
                              ? `${Math.round(Number(quickLook.data.sizeBytes) / 1024)} KB`
                              : `${Number(quickLook.data.sizeBytes)} B`
                        }`
                      : ""}
                  </span>
                )}
              </h2>
              <span className="raw-source-acts">
                {quickLook.data?.textContent && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const txt = quickLook.data?.textContent;
                      if (!txt) return;
                      void navigator.clipboard?.writeText(txt).then(() => {
                        setQuickLook((cur) => (cur ? { ...cur, copied: true } : cur));
                      });
                    }}
                  >
                    {quickLook.copied ? "Copied" : "Copy Text"}
                  </button>
                )}
                {quickLook.parts.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      title="Previous attachment (←)"
                      onClick={() => {
                        const idx = quickLook.parts.indexOf(quickLook.partId);
                        const prevIdx =
                          (idx - 1 + quickLook.parts.length) % quickLook.parts.length;
                        onPreviewAttachment(
                          quickLook.messageId,
                          quickLook.parts[prevIdx]!,
                          quickLook.parts,
                        );
                      }}
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="btn"
                      title="Next attachment (→)"
                      onClick={() => {
                        const idx = quickLook.parts.indexOf(quickLook.partId);
                        const nextIdx = (idx + 1) % quickLook.parts.length;
                        onPreviewAttachment(
                          quickLook.messageId,
                          quickLook.parts[nextIdx]!,
                          quickLook.parts,
                        );
                      }}
                    >
                      →
                    </button>
                  </>
                )}
                {quickLook.data?.kind === "image" && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      title="Zoom out"
                      onClick={() =>
                        setQuickLook((cur) =>
                          cur ? { ...cur, zoom: Math.max(0.5, +(cur.zoom - 0.25).toFixed(2)) } : cur,
                        )
                      }
                    >
                      −
                    </button>
                    <button
                      type="button"
                      className="btn ql-zoom-readout"
                      title="Reset zoom"
                      onClick={() => setQuickLook((cur) => (cur ? { ...cur, zoom: 1 } : cur))}
                    >
                      {Math.round(quickLook.zoom * 100)}%
                    </button>
                    <button
                      type="button"
                      className="btn"
                      title="Zoom in"
                      onClick={() =>
                        setQuickLook((cur) =>
                          cur ? { ...cur, zoom: Math.min(2, +(cur.zoom + 0.25).toFixed(2)) } : cur,
                        )
                      }
                    >
                      +
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => void onSaveAttachment(quickLook.messageId, quickLook.partId)}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void onOpenAttachment(quickLook.messageId, quickLook.partId)}
                >
                  Open Externally
                </button>
                <button type="button" className="btn primary" onClick={() => setQuickLook(null)}>
                  Close
                </button>
              </span>
            </div>
            {quickLook.loading ? (
              <div className="raw-source-status">Loading preview…</div>
            ) : quickLook.error ? (
              <div className="raw-source-status raw-source-err">{quickLook.error}</div>
            ) : quickLook.data?.kind === "image" && quickLook.data.previewUrl ? (
              <div className="ql-frame-wrap">
                <iframe
                  className="ql-frame"
                  title={quickLook.data.filename}
                  src={quickLook.data.previewUrl}
                  sandbox=""
                  style={
                    quickLook.zoom !== 1
                      ? { transform: `scale(${quickLook.zoom})`, transformOrigin: "center top" }
                      : undefined
                  }
                />
              </div>
            ) : quickLook.data?.textContent !== null && quickLook.data?.textContent !== undefined ? (
              <pre className="raw-source-pre ql-text">{quickLook.data.textContent}</pre>
            ) : (
              <div className="raw-source-status">
                Inline preview is not available for {quickLook.data?.mimeType ?? "this file type"}. Use Save or Open Externally.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
