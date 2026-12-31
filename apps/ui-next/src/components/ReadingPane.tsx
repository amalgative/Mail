import { useEffect, useRef, useState } from "react";
import type { Message } from "../lib/types";
import type { MessageBody } from "../ipc/MessageBody";
import type { ImipInvite } from "../ipc/ImipInvite";
import type { ThreadMember } from "../ipc/ThreadMember";
import { parseParties, partyLabel, type HeaderAddressMode } from "../lib/format";
import { fmtKeyCombo } from "../lib/menus";
import { FLAG_COLOURS, flagColourHex, flagColourLabel } from "../lib/flags";
import {
  buildVideoCallUrl,
  extractMeetingUrl,
  getVideoProviderPref,
  launchExternalCall,
} from "../lib/videoCall";
import { computeFreeSlots, formatAvailabilityText } from "../lib/availability";
import {
  getAccountAliases,
  getAccountColoursMap,
  getEnabledSurfacesPref,
  getMessageNote,
  getQuickReplyChipsPref,
  getReaderTypographyPref,
  getReaderZoomPref,
  getSnoozePresetsPref,
  isMdnHandled,
  isMessagePinned,
  markMdnHandled,
  setMessageNote,
  setReaderTypographyPref,
  setReaderZoomPref,
  togglePinnedMessage,
  type MailTag,
  type ReaderTypographyPref,
} from "../lib/prefs";
import {
  amalgativeFileToProject,
  amalgativeGetConfig,
  amalgativeListCloudProjects,
  amalgativeListDestinations,
  amalgativeListFiledForMessage,
  amalgativeSaveAttachment,
  buildPrintableMessagesHtml,
  chatListShareTargets,
  chatPostShareTarget,
  decryptMessageCrypto,
  exportMessagesEml,
  exportMessagesMbox,
  exportMessagesPrintHtml,
  findInMessage,
  loadOccurrences,
  openAmalgativeUri,
  previewSenderCleanup,
  sendReadReceipt,
  verifyMessageCrypto,
  type AmalgativeConfigDto,
  type AmalgativeDestinationsDto,
  type AmalgativeFiledThreadDto,
  type AmalgativeProjectDto,
  type ChatShareTargetDto,
  type CryptoDecryptResult,
  type CryptoVerifyResult,
  type SenderCleanupPreviewDto,
} from "../lib/store";
import { printHtmlDocument } from "../lib/printMessages";
import { snoozePresets } from "./SnoozedView";
import { Icon } from "./Icon";
import { avatarColour, loadContactPhotoUrl } from "../lib/avatar";

export interface MoveTargetMailbox {
  readonly id: number;
  readonly name: string;
}

interface Props {
  readonly messages: readonly Message[];
  readonly selection: ReadonlySet<number>;
  readonly showAddresses: boolean;
  readonly headerOpen: boolean;
  readonly onToggleHeader: () => void;
  /** ⚠ `undefined` means "not loaded yet", `null` means "there is no store to
   *  load from" — the browser preview. Rendering the same thing for both would
   *  make a permanently-loading pane indistinguishable from a working one. */
  readonly body?: MessageBody | null;
  readonly imip?: ImipInvite | null;
  readonly onAllowRemote?: (address: string, displayName: string | null) => void;
  readonly onRespondImip?: (
    messageId: number,
    partstat: "ACCEPTED" | "TENTATIVE" | "DECLINED",
  ) => void;
  readonly onViewInCalendar?: (startUtc: number) => void;
  readonly onArchive?: () => void;
  readonly onDelete?: () => void;
  readonly onMarkRead?: () => void;
  readonly onBulkMarkRead?: (read: boolean) => void;
  readonly onToggleFlag?: () => void;
  readonly isJunkMailbox?: boolean;
  readonly onMarkNotJunk?: () => void;
  readonly onSetFlagColour?: (colourMask: number) => void;
  readonly onBlockSender?: (messageId: number, senderAddr: string | null) => void;
  readonly onUnsubscribe?: (url: string | null, mailto: string | null) => void;
  readonly onOneClickUnsubscribe?: (messageId: number) => Promise<void> | void;
  readonly threadMembers?: readonly ThreadMember[];
  readonly activeThreadMsgId?: number;
  readonly onSelectThreadMessage?: (id: number) => void;
  readonly onSnooze?: (untilUtc: number) => void;
  readonly onSetFollowUp?: (messageId: number, remindAt: number) => void;
  readonly onMoveTo?: (destMailboxId: number) => void;
  readonly moveTargets?: readonly MoveTargetMailbox[];
  readonly onSaveAttachment?: (messageId: number, partId: number) => void;
  readonly onSaveAllAttachments?: (messageId: number, partIds: readonly number[]) => Promise<void>;
  readonly onOpenAttachment?: (messageId: number, partId: number) => void;
  readonly onDownloadAttachment?: (messageId: number, partId: number) => Promise<void>;
  readonly onQuickReply?: (
    messageId: number,
    text: string,
    mode: "reply" | "reply_all",
    opts?: {
      accountId?: number;
      fromEmail?: string;
      cc?: readonly string[];
      bcc?: readonly string[];
    },
  ) => Promise<void>;
  readonly replyAccounts?: readonly {
    readonly id: number;
    readonly email: string;
    readonly displayName: string;
  }[];
  readonly onPopOutReply?: (messageId: number, text: string, mode: "reply" | "reply_all") => void;
  readonly onReply?: () => void;
  readonly onReplyAll?: () => void;
  readonly onForward?: () => void;
  readonly onExportEml?: (messageId: number) => Promise<string>;
  readonly onViewSource?: (messageId: number) => void;
  readonly onPreviewAttachment?: (messageId: number, partId: number) => void;
  readonly onForwardAsAttachment?: (messageId: number) => void;
  readonly onCreateEventFromMessage?: (message: Message) => void;
  readonly onAddToTasks?: (message: Message) => void;
  readonly darkTheme?: boolean;
  readonly darkMessages?: boolean;
  readonly onToggleDarkMessages?: () => void;
  readonly headerAddressMode?: HeaderAddressMode;
  readonly compactMsgButtons?: boolean;
  readonly onToggleCompactMsgButtons?: () => void;
  readonly showAccountBadge?: boolean;
  readonly findOpenTick?: number;
  readonly onCreateRuleFromMessage?: (senderAddr: string, subject: string) => void;
  readonly onFilterFromSender?: (senderAddr: string) => void;
  readonly onComposeToAddr?: (addr: string) => void;
  readonly onAddContactFromSender?: (name: string, addr: string, isVip: boolean) => Promise<void>;
  readonly contactLookup?: ReadonlyMap<string, { id: number; displayName: string; isVip: boolean }>;
  readonly storeBacked?: boolean;
  readonly isMuted?: boolean;
  readonly onToggleMuteThread?: () => void;
  readonly mailTags?: readonly MailTag[];
  readonly activeTagIds?: readonly string[];
  readonly onToggleTag?: (messageId: number, tagId: string) => void;
  readonly onBulkToggleTag?: (tagId: string) => void;
  readonly onCleanupSender?: (opts: {
    readonly action: "archive" | "move" | "delete";
    readonly messageIds: readonly number[];
    readonly pattern: string;
    readonly matchDomain: boolean;
    readonly destMailboxId?: number;
    readonly createRule: boolean;
  }) => Promise<void>;
  readonly focusMode?: boolean;
  readonly onToggleFocusMode?: () => void;
  readonly onPrevMessage?: () => void;
  readonly onNextMessage?: () => void;
  readonly onSelectAll?: () => void;
  readonly onSelectUnread?: () => void;
  readonly onInvertSelection?: () => void;
  readonly onClearSelection?: () => void;
  readonly onSetThreadRead?: (messageIds: readonly number[], read: boolean) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function memberInitials(display: string): string {
  const parts = display
    .replace(/[<>"]/g, " ")
    .split(/[\s@.]+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]![0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : "";
  return (first + second).toUpperCase();
}

const BULK = [
  { icon: "archive", label: "Archive", key: "archive" },
  { icon: "trash", label: "Delete", key: "delete" },
  { icon: "flag", label: "Flag", key: "flag" },
] as const;

export function ReadingPane({
  messages, selection, showAddresses, headerOpen: open, onToggleHeader,
  body, imip, onAllowRemote, onRespondImip, onViewInCalendar, onArchive, onDelete, onMarkRead, onBulkMarkRead, onToggleFlag,
  onSetFlagColour, onBlockSender, onUnsubscribe, onOneClickUnsubscribe, threadMembers, activeThreadMsgId, onSelectThreadMessage,
  isJunkMailbox = false, onMarkNotJunk,
  onSnooze, onSetFollowUp, onMoveTo, moveTargets,
  onSaveAttachment, onSaveAllAttachments, onOpenAttachment, onDownloadAttachment, onQuickReply, replyAccounts, onPopOutReply, onReply, onReplyAll, onForward, onExportEml, onViewSource,
  onPreviewAttachment, onForwardAsAttachment, onCreateEventFromMessage, onAddToTasks, darkTheme = true, darkMessages = false, onToggleDarkMessages, headerAddressMode, compactMsgButtons = false, onToggleCompactMsgButtons, showAccountBadge = false, findOpenTick = 0, onCreateRuleFromMessage, onFilterFromSender, onComposeToAddr, onAddContactFromSender, contactLookup, storeBacked,
  isMuted, onToggleMuteThread, mailTags, activeTagIds, onToggleTag, onBulkToggleTag, onCleanupSender,
  focusMode = false, onToggleFocusMode, onPrevMessage, onNextMessage, onSelectAll, onSelectUnread, onInvertSelection, onClearSelection, onSetThreadRead,
}: Props) {
  const [zoom, setZoom] = useState<number>(() => getReaderZoomPref());
  const [readerTypo, setReaderTypo] = useState<ReaderTypographyPref>(() => getReaderTypographyPref());
  const [threadExpanded, setThreadExpanded] = useState(false);
  const [threadNewestFirst, setThreadNewestFirst] = useState(false);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [threadStripOpen, setThreadStripOpen] = useState(false);
  const [readStats, setReadStats] = useState<{ words: number; mins: number } | null>(null);
  const [threadExportOpen, setThreadExportOpen] = useState(false);
  const [threadNote, setThreadNote] = useState("");
  const [exportNote, setExportNote] = useState<string>("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [copiedRecips, setCopiedRecips] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [linksBusy, setLinksBusy] = useState(false);
  const [inspectedLinks, setInspectedLinks] = useState<
    readonly { text: string; href: string; host: string; mismatch: boolean }[]
  >([]);
  const attachmentsRef = useRef<HTMLDivElement | null>(null);
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozeCustom, setSnoozeCustom] = useState("");
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [tagPopOpen, setTagPopOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const [mdnTick, setMdnTick] = useState(0);
  const [mdnStatus, setMdnStatus] = useState("");
  const [senderPopOpen, setSenderPopOpen] = useState(false);
  const [senderNote, setSenderNote] = useState("");
  const [trustPopOpen, setTrustPopOpen] = useState(false);
  const [trackerPopOpen, setTrackerPopOpen] = useState(false);
  const [batchExportOpen, setBatchExportOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchNote, setBatchNote] = useState("");
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupAddr, setCleanupAddr] = useState("");
  const [cleanupDomain, setCleanupDomain] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<SenderCleanupPreviewDto | null>(null);
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [cleanupMoveId, setCleanupMoveId] = useState("");
  const [cleanupCreateRule, setCleanupCreateRule] = useState(false);
  const [cleanupErr, setCleanupErr] = useState("");
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCount, setFindCount] = useState(0);
  const [findIndex, setFindIndex] = useState(0);
  const [findFrameUrl, setFindFrameUrl] = useState<string | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [cryptoState, setCryptoState] = useState<CryptoVerifyResult | null>(null);
  const [decrypted, setDecrypted] = useState<CryptoDecryptResult | null>(null);
  const [decryptErr, setDecryptErr] = useState<string | null>(null);
  const [decryptBusy, setDecryptBusy] = useState(false);
  const [quickText, setQuickText] = useState("");
  const [quickMode, setQuickMode] = useState<"reply" | "reply_all">("reply");
  const [quickFocused, setQuickFocused] = useState(false);
  const [quickSending, setQuickSending] = useState(false);
  const [quickExtraOpen, setQuickExtraOpen] = useState(false);
  const [quickCc, setQuickCc] = useState("");
  const [quickBcc, setQuickBcc] = useState("");
  const [quickFromKey, setQuickFromKey] = useState("");
  const [imipConflicts, setImipConflicts] = useState<
    {
      loading: boolean;
      overlaps: readonly { summary: string; startUtc: number; endUtc: number }[];
      adjacent: string | null;
    } | null
  >(null);
  const [quickChips, setQuickChips] = useState<string[]>(() => getQuickReplyChipsPref());
  const [msgNoteOpen, setMsgNoteOpen] = useState(false);
  const [msgNoteText, setMsgNoteText] = useState("");
  const [msgNoteSaved, setMsgNoteSaved] = useState("");
  const selectedMsgId = selection.size === 1 ? [...selection][0] : undefined;
  const [isPinned, setIsPinned] = useState(() =>
    selectedMsgId !== undefined ? isMessagePinned(selectedMsgId) : false,
  );
  const [, setFlagLabelTick] = useState(0);
  const [acctColours, setAcctColours] = useState<Record<string, string>>(() => getAccountColoursMap());
  useEffect(() => {
    if (!storeBacked || !imip || imip.isAllDay) {
      setImipConflicts(null);
      return;
    }
    const start = Number(imip.startUtc);
    const end = Number(imip.endUtc) > start ? Number(imip.endUtc) : start + 1800;
    let live = true;
    setImipConflicts({ loading: true, overlaps: [], adjacent: null });
    void loadOccurrences(start - 7200, end + 7200)
      .then((rows) => {
        if (!live) return;
        if (!rows) {
          setImipConflicts(null);
          return;
        }
        const overlaps: { summary: string; startUtc: number; endUtc: number }[] = [];
        let adjacent: string | null = null;
        for (const o of rows) {
          if (o.isAllDay) continue;
          if (imip.uid && o.uid === imip.uid) continue;
          const os = Number(o.startUtc);
          const oe = Number(o.endUtc);
          if (os < end && oe > start) {
            overlaps.push({ summary: o.summary || "Busy", startUtc: os, endUtc: oe });
          } else if (!adjacent && (Math.abs(oe - start) <= 1800 || Math.abs(os - end) <= 1800)) {
            adjacent = o.summary || "Event";
          }
        }
        setImipConflicts({ loading: false, overlaps, adjacent });
      })
      .catch(() => {
        if (live) setImipConflicts(null);
      });
    return () => {
      live = false;
    };
  }, [storeBacked, imip]);

  useEffect(() => {
    const syncChips = () => setQuickChips(getQuickReplyChipsPref());
    const syncFlags = () => setFlagLabelTick((n) => n + 1);
    const syncPinned = () => setIsPinned(selectedMsgId !== undefined ? isMessagePinned(selectedMsgId) : false);
    const syncAcctColours = () => setAcctColours(getAccountColoursMap());
    window.addEventListener("lm-qr-chips-changed", syncChips);
    window.addEventListener("lm-flag-labels-changed", syncFlags);
    window.addEventListener("lm-pinned-msgs-changed", syncPinned);
    window.addEventListener("lm-account-colours-changed", syncAcctColours);
    return () => {
      window.removeEventListener("lm-qr-chips-changed", syncChips);
      window.removeEventListener("lm-flag-labels-changed", syncFlags);
      window.removeEventListener("lm-pinned-msgs-changed", syncPinned);
      window.removeEventListener("lm-account-colours-changed", syncAcctColours);
    };
  }, [selectedMsgId]);
  const quickAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const [saveAllNote, setSaveAllNote] = useState("");
  const [downloadingPartId, setDownloadingPartId] = useState<number | null>(null);
  const [unsubBusy, setUnsubBusy] = useState(false);
  const [unsubDone, setUnsubDone] = useState<string>("");
  const [senderPhotoUrl, setSenderPhotoUrl] = useState<string | null>(null);
  const [amCfg, setAmCfg] = useState<AmalgativeConfigDto | null>(null);
  const [filedThreads, setFiledThreads] = useState<readonly AmalgativeFiledThreadDto[]>([]);
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [cloudProjects, setCloudProjects] = useState<readonly AmalgativeProjectDto[]>([]);
  const [fileProjId, setFileProjId] = useState("");
  const [fileMode, setFileMode] = useState<"link" | "snapshot">("link");
  const [fileBusy, setFileBusy] = useState(false);
  const [shareChatOpen, setShareChatOpen] = useState(false);
  const [enabledSurfaces, setEnabledSurfaces] = useState(() => getEnabledSurfacesPref());
  useEffect(() => {
    const sync = () => setEnabledSurfaces(getEnabledSurfacesPref());
    window.addEventListener("lm-surfaces-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("lm-surfaces-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const [shareChatTargets, setShareChatTargets] = useState<readonly ChatShareTargetDto[]>([]);
  const [shareChatTargetId, setShareChatTargetId] = useState("");
  const [shareChatComment, setShareChatComment] = useState("");
  const [shareChatBusy, setShareChatBusy] = useState(false);
  const [saveAttPart, setSaveAttPart] = useState<{ partId: number; filename: string } | null>(null);
  const [dests, setDests] = useState<AmalgativeDestinationsDto | null>(null);
  const [destKind, setDestKind] = useState<"planroom" | "draft_space" | "sign_request">("planroom");
  const [destId, setDestId] = useState("");
  const [signEmails, setSignEmails] = useState("");
  const [amNote, setAmNote] = useState("");
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (!storeBacked) return;
    let live = true;
    void amalgativeGetConfig().then((c) => {
      if (live) setAmCfg(c);
    });
    return () => {
      live = false;
    };
  }, [storeBacked]);

  const activeMember =
    activeThreadMsgId !== undefined
      ? threadMembers?.find((tm) => Number(tm.id) === activeThreadMsgId)
      : undefined;

  const activeContactId =
    selection.size === 1
      ? (() => {
          const singleId = [...selection][0]!;
          const msg = messages.find((x) => x.id === singleId);
          const addr = (activeMember?.senderAddr ?? msg?.from.addr)?.trim().toLowerCase();
          return addr ? contactLookup?.get(addr)?.id ?? null : null;
        })()
      : null;

  useEffect(() => {
    setTrustPopOpen(false);
    setTrackerPopOpen(false);
    setQuickText("");
    setQuickMode("reply");
    setQuickFocused(false);
    setCopiedLink(false);
    setFindOpen(false);
    setFindQuery("");
    setFindCount(0);
    setFindIndex(0);
    setFindFrameUrl(null);
    setMoreOpen(false);
    setSnoozeOpen(false);
    setFlagOpen(false);
    setTagPopOpen(false);
    setFollowUpOpen(false);
    const curNote = body?.messageId ? getMessageNote(Number(body.messageId)) : "";
    setMsgNoteText(curNote);
    setMsgNoteSaved(curNote);
    setMsgNoteOpen(false);
    setNoticesOpen(false);
    setThreadStripOpen(false);
    setIsPinned(selectedMsgId !== undefined ? isMessagePinned(selectedMsgId) : false);
  }, [body?.messageId, selectedMsgId]);

  useEffect(() => {
    const compute = (text: string) => {
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      if (words >= 80) {
        setReadStats({ words, mins: Math.max(1, Math.round(words / 220)) });
      } else {
        setReadStats(null);
      }
    };
    if (storeBacked && body?.messageId !== undefined) {
      let alive = true;
      setReadStats(null);
      void buildPrintableMessagesHtml([Number(body.messageId)])
        .then((html) => {
          if (!alive) return;
          const plain = html
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<[^>]+>/g, " ");
          compute(plain);
        })
        .catch(() => {
          if (alive) setReadStats(null);
        });
      return () => {
        alive = false;
      };
    }
    setReadStats(null);
  }, [storeBacked, body?.messageId]);

  useEffect(() => {
    if (!moreOpen && !snoozeOpen && !flagOpen && !tagPopOpen && !followUpOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
        setSnoozeOpen(false);
        setFlagOpen(false);
        setTagPopOpen(false);
        setFollowUpOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMoreOpen(false);
        setSnoozeOpen(false);
        setFlagOpen(false);
        setTagPopOpen(false);
        setFollowUpOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen, snoozeOpen, flagOpen, tagPopOpen, followUpOpen]);

  useEffect(() => {
    if (findOpenTick > 0) {
      setFindOpen(true);
      window.setTimeout(() => findInputRef.current?.focus(), 0);
    }
  }, [findOpenTick]);

  const runFind = (q: string, idx: number) => {
    if (!body || !storeBacked) return;
    void findInMessage(Number(body.messageId), q, idx, darkTheme).then((res) => {
      if (!res) return;
      setFindCount(res.count);
      setFindIndex(res.activeIndex);
      setFindFrameUrl(q.trim() ? res.frameUrl : null);
    });
  };

  const closeFind = () => {
    setFindOpen(false);
    if (findQuery.trim() && body && storeBacked) {
      void findInMessage(Number(body.messageId), "", 0, darkTheme);
    }
    setFindQuery("");
    setFindCount(0);
    setFindIndex(0);
    setFindFrameUrl(null);
  };

  useEffect(() => {
    if (!storeBacked || !activeContactId) {
      setSenderPhotoUrl(null);
      return;
    }
    let alive = true;
    void loadContactPhotoUrl(activeContactId).then((url) => {
      if (alive) setSenderPhotoUrl(url);
    });
    return () => {
      alive = false;
    };
  }, [storeBacked, activeContactId]);

  const activeMsgId = body ? Number(body.messageId) : undefined;
  useEffect(() => {
    setSenderPopOpen(false);
    setSenderNote("");
    setUnsubDone("");
    setUnsubBusy(false);
    setDecrypted(null);
    setDecryptErr(null);
    setAmNote("");
    setSaveAttPart(null);
    setFileModalOpen(false);
    setShareChatOpen(false);
    setShareChatComment("");
    if (!storeBacked || !activeMsgId) {
      setCryptoState(null);
      setFiledThreads([]);
      return;
    }
    let live = true;
    void verifyMessageCrypto(activeMsgId).then((res) => {
      if (!live) return;
      setCryptoState(res && res.status !== "none" ? res : null);
    });
    void amalgativeListFiledForMessage(activeMsgId, null).then((rows) => {
      if (live) setFiledThreads(rows);
    });
    return () => {
      live = false;
    };
  }, [storeBacked, activeMsgId]);
  const renderFlagPopover = () => (
    <div className="rp-snooze-pop rp-flag-pop" role="menu" aria-label="Flag color">
      <div className="flag-swatch-row">
        {FLAG_COLOURS.map((fc) => (
          <button
            key={fc.mask}
            type="button"
            className="flag-swatch"
            title={flagColourLabel(fc.mask)}
            aria-label={`${flagColourLabel(fc.mask)} flag`}
            style={{ background: fc.hex }}
            onClick={() => {
              setFlagOpen(false);
              onSetFlagColour?.(fc.mask);
            }}
          />
        ))}
        <button
          type="button"
          className="flag-swatch clear"
          title="Clear flag"
          aria-label="Clear flag"
          onClick={() => {
            setFlagOpen(false);
            onSetFlagColour?.(0);
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
  const renderSnoozePopover = () => (
    <div className="rp-snooze-pop" role="menu" aria-label="Snooze until">
      {snoozePresets().map((p) => (
        <button
          key={p.label}
          type="button"
          className="rp-snooze-item"
          onClick={() => {
            setSnoozeOpen(false);
            onSnooze?.(p.unix);
          }}
        >
          {p.label}
        </button>
      ))}
      <div className="rp-snooze-custom">
        <input
          type="datetime-local"
          aria-label="Custom snooze time"
          value={snoozeCustom}
          onChange={(e) => setSnoozeCustom(e.currentTarget.value)}
        />
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            const ms = Date.parse(snoozeCustom);
            const ts = Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
            if (ts <= Math.floor(Date.now() / 1000)) return;
            setSnoozeOpen(false);
            onSnooze?.(ts);
          }}
        >
          Set
        </button>
      </div>
    </div>
  );
  const stepZoom = (delta: number) => {
    setZoom((z) => {
      const next = Math.max(85, Math.min(150, z + delta));
      setReaderZoomPref(next);
      return next;
    });
  };
  // §6: collapsed by default, because it keeps the body above the fold.

  // §5: more than one selected REPLACES the pane. Showing one message's body
  // while several are selected invites acting on the wrong one.
  if (selection.size > 1) {
    return (
      <div className="reading">
        <div className="bulk">
          <div className="bulk-count">{selection.size} messages selected</div>
          {(onSelectAll || onSelectUnread || onInvertSelection || onClearSelection) && (
            <div className="bulk-sel-tools" role="group" aria-label="Selection controls">
              {onSelectAll && (
                <button type="button" className="btn" onClick={onSelectAll}>
                  Select All
                </button>
              )}
              {onSelectUnread && (
                <button type="button" className="btn" onClick={onSelectUnread}>
                  Select Unread
                </button>
              )}
              {onInvertSelection && (
                <button type="button" className="btn" onClick={onInvertSelection}>
                  Invert
                </button>
              )}
              {onClearSelection && (
                <button type="button" className="btn" onClick={onClearSelection}>
                  Clear
                </button>
              )}
            </div>
          )}
          <div className="bulk-actions">
            {isJunkMailbox && onMarkNotJunk && (
              <div
                className="bulk-btn"
                role="button"
                tabIndex={0}
                onClick={() => onMarkNotJunk()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onMarkNotJunk();
                  }
                }}
              >
                <Icon name="inbox" size={15} />
                <span>Not Junk</span>
              </div>
            )}
            {BULK.map((b) => {
              const run =
                b.key === "archive"
                  ? onArchive
                  : b.key === "delete"
                    ? onDelete
                    : onToggleFlag;
              return (
                <div
                  key={b.label}
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => run?.()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      run?.();
                    }
                  }}
                >
                  <Icon name={b.icon} size={15} />
                  <span>{b.label}</span>
                </div>
              );
            })}
            <div
              className="bulk-btn"
              role="button"
              tabIndex={0}
              onClick={() => (onBulkMarkRead ? onBulkMarkRead(true) : onMarkRead?.())}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (onBulkMarkRead) onBulkMarkRead(true);
                  else onMarkRead?.();
                }
              }}
            >
              <Icon name="envelope" size={15} />
              <span>Mark Read</span>
            </div>
            {onBulkMarkRead && (
              <div
                className="bulk-btn"
                role="button"
                tabIndex={0}
                onClick={() => onBulkMarkRead(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onBulkMarkRead(false);
                  }
                }}
              >
                <Icon name="mailUnread" size={15} />
                <span>Mark Unread</span>
              </div>
            )}
            {onSetFlagColour && (
              <div
                className="bulk-btn"
                role="button"
                tabIndex={0}
                onClick={() => onSetFlagColour(0)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSetFlagColour(0);
                  }
                }}
              >
                <Icon name="close" size={15} />
                <span>Clear Flag</span>
              </div>
            )}
            {mailTags && mailTags.length > 0 && (onBulkToggleTag || onToggleTag) && (
              <div className="rp-pop-anchor">
                <div
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSnoozeOpen(false);
                    setMoveOpen(false);
                    setFlagOpen(false);
                    setBatchExportOpen(false);
                    setBulkTagOpen((v) => !v);
                  }}
                >
                  <Icon name="tag" size={15} />
                  <span>Tag</span>
                </div>
                {bulkTagOpen && (
                  <div className="rp-snooze-pop" role="menu" aria-label="Tag selected messages">
                    {mailTags.map((tg) => (
                      <button
                        key={tg.id}
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          setBulkTagOpen(false);
                          if (onBulkToggleTag) onBulkToggleTag(tg.id);
                          else if (onToggleTag) {
                            for (const id of selection) onToggleTag(id, tg.id);
                          }
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            display: "inline-block",
                            width: 8,
                            height: 8,
                            borderRadius: "50%",
                            background: tg.colour,
                            marginRight: 6,
                          }}
                        />
                        {tg.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {onSetFlagColour && (
              <div className="rp-pop-anchor">
                <div
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSnoozeOpen(false);
                    setMoveOpen(false);
                    setBulkTagOpen(false);
                    setFlagOpen((v) => !v);
                  }}
                >
                  <Icon name="flag" size={15} />
                  <span>Color</span>
                </div>
                {flagOpen && renderFlagPopover()}
              </div>
            )}
            {onSnooze && (
              <div className="rp-pop-anchor">
                <div
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setMoveOpen(false);
                    setSnoozeOpen((v) => !v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setMoveOpen(false);
                      setSnoozeOpen((v) => !v);
                    }
                  }}
                >
                  <Icon name="clock" size={15} />
                  <span>Snooze</span>
                </div>
                {snoozeOpen && renderSnoozePopover()}
              </div>
            )}
            {onMoveTo && moveTargets && moveTargets.length > 0 && (
              <div className="rp-pop-anchor">
                <div
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSnoozeOpen(false);
                    setMoveOpen((v) => !v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSnoozeOpen(false);
                      setMoveOpen((v) => !v);
                    }
                  }}
                >
                  <Icon name="folder" size={15} />
                  <span>Move</span>
                </div>
                {moveOpen && (
                  <div className="rp-snooze-pop" role="menu" aria-label="Move to folder">
                    {moveTargets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          setMoveOpen(false);
                          onMoveTo(t.id);
                        }}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {storeBacked && (
              <>
                <div className="rp-pop-anchor">
                  <div
                    className="bulk-btn"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSnoozeOpen(false);
                      setMoveOpen(false);
                      setFlagOpen(false);
                      setBatchExportOpen((v) => !v);
                    }}
                  >
                    <Icon name="download" size={15} />
                    <span>{batchBusy ? "Exporting…" : "Export"}</span>
                  </div>
                  {batchExportOpen && (
                    <div className="rp-snooze-pop" role="menu" aria-label="Export selected messages">
                      <button
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          setBatchExportOpen(false);
                          setBatchBusy(true);
                          setBatchNote("");
                          void exportMessagesEml([...selection])
                            .then((r) => setBatchNote(`Exported ${r.exported} .eml file(s) to ${r.path.split("/").pop() ?? r.path}`))
                            .catch((e) => setBatchNote(String(e)))
                            .finally(() => setBatchBusy(false));
                        }}
                      >
                        Export as .eml files…
                      </button>
                      <button
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          setBatchExportOpen(false);
                          setBatchBusy(true);
                          setBatchNote("");
                          void exportMessagesMbox([...selection])
                            .then((r) => setBatchNote(`Exported ${r.exported} message(s) to ${r.path.split("/").pop() ?? r.path}`))
                            .catch((e) => setBatchNote(String(e)))
                            .finally(() => setBatchBusy(false));
                        }}
                      >
                        Export as single .mbox…
                      </button>
                      <button
                        type="button"
                        className="rp-snooze-item"
                        onClick={() => {
                          setBatchExportOpen(false);
                          setBatchBusy(true);
                          setBatchNote("");
                          void exportMessagesPrintHtml([...selection])
                            .then((r) => setBatchNote(`Saved printable HTML: ${r.path.split("/").pop() ?? r.path}`))
                            .catch((e) => setBatchNote(String(e)))
                            .finally(() => setBatchBusy(false));
                        }}
                      >
                        Export as printable .html…
                      </button>
                    </div>
                  )}
                </div>
                <div
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setBatchBusy(true);
                    setBatchNote("");
                    void buildPrintableMessagesHtml([...selection])
                      .then((html) => {
                        printHtmlDocument(html);
                        setBatchNote(`Prepared ${selection.size} message(s) for printing.`);
                      })
                      .catch((e) => setBatchNote(String(e)))
                      .finally(() => setBatchBusy(false));
                  }}
                >
                  <Icon name="drafts" size={15} />
                  <span>Print</span>
                </div>
              </>
            )}
          </div>
          {batchNote && <div className="rp-export-note" role="status">{batchNote}</div>}
        </div>
      </div>
    );
  }

  const id = [...selection][0];
  const m = id === undefined ? undefined : messages.find((x) => x.id === id);
  if (!m) {
    return (
      <div className="reading">
        <div className="bulk">
          <div className="bulk-count">No message selected</div>
          <div className="rp-empty-hints" aria-hidden="true">
            <span><kbd className="rp-kbd-hint">J</kbd>/<kbd className="rp-kbd-hint">K</kbd> Navigate</span>
            <span><kbd className="rp-kbd-hint">C</kbd> Compose</span>
            <span><kbd className="rp-kbd-hint">/</kbd> Search</span>
            <span><kbd className="rp-kbd-hint">{fmtKeyCombo("Mod+K")}</kbd> Commands</span>
          </div>
        </div>
      </div>
    );
  }

  const headerSubject = activeMember?.subject || m.subject;
  const headerFrom = activeMember
    ? {
        name:
          activeMember.senderName ||
          activeMember.senderDisplay ||
          activeMember.senderAddr ||
          m.from.name,
        addr: activeMember.senderAddr || "",
      }
    : m.from;
  const headerInitials = activeMember
    ? memberInitials(headerFrom.name || headerFrom.addr)
    : m.initials;
  const headerDate =
    activeMember && Number(activeMember.dateReceived) > 0
      ? new Date(Number(activeMember.dateReceived) * 1000).toLocaleString()
      : m.date;

  const activeAddrMode: HeaderAddressMode = headerAddressMode ?? (showAddresses ? "both" : "name");
  const parsedBodyTo = parseParties(body?.toAddrs);
  const parsedBodyCc = parseParties(body?.ccAddrs);
  const parsedMemberTo = parseParties(activeMember?.toAddrs);
  const resolvedTo = activeMember
    ? parsedBodyTo.length > 0
      ? parsedBodyTo
      : parsedMemberTo.length > 0
        ? parsedMemberTo
        : m.to
    : m.to.length > 0
      ? m.to
      : parsedBodyTo.length > 0
        ? parsedBodyTo
        : body?.accountEmail
          ? [{ name: body.accountName || body.accountEmail, addr: body.accountEmail }]
          : [];
  const resolvedCc = activeMember
    ? parsedBodyCc
    : (m.cc && m.cc.length > 0 ? m.cc : parsedBodyCc) ?? [];

  const copyPartyAddr = (addr: string) => {
    if (!addr) return;
    void navigator.clipboard?.writeText(addr).then(() => {
      setCopiedAddr(addr);
      window.setTimeout(() => setCopiedAddr((cur) => (cur === addr ? null : cur)), 1400);
    });
  };

  const row = (label: string, value: string) =>
    value ? (
      <div className="drow" key={label}>
        <span className="dlabel">{label}</span>
        <span className="dval">{value}</span>
      </div>
    ) : null;

  const partyRow = (label: string, list: readonly { name: string; addr: string }[]) =>
    list.length > 0 ? (
      <div className="drow" key={label}>
        <span className="dlabel">{label}</span>
        <span className="dval hdr-party-list">
          {list.map((p, idx) => (
            <button
              key={`${label}-${p.addr || p.name}-${idx}`}
              type="button"
              className="hdr-party-chip"
              title={p.addr ? `Click to copy ${p.addr}` : undefined}
              onClick={() => copyPartyAddr(p.addr || p.name)}
            >
              {partyLabel(p, activeAddrMode)}
              {copiedAddr === (p.addr || p.name) ? " ✓" : ""}
            </button>
          ))}
        </span>
      </div>
    ) : null;

  return (
    <div className="reading">
      <h1>{headerSubject}</h1>
      <div className="hdr">
        <div
          className="avatar"
          style={
            senderPhotoUrl
              ? undefined
              : { background: avatarColour(headerFrom.addr || headerFrom.name), color: "#fff" }
          }
        >
          {senderPhotoUrl ? (
            <img src={senderPhotoUrl} alt="" className="avatar-img" />
          ) : (
            headerInitials
          )}
        </div>
        <div className="hdr-main">
          <div className="hdr-top">
            <div className="who sender-anchor">
            {headerFrom.addr ? (
              <button
                type="button"
                className="rp-sender-btn"
                aria-expanded={senderPopOpen}
                onClick={() => {
                  setSenderNote("");
                  setSenderPopOpen((v) => !v);
                }}
              >
                {partyLabel(headerFrom, activeAddrMode)}
              </button>
            ) : (
              partyLabel(headerFrom, activeAddrMode)
            )}
            {body?.senderTrust && body.senderTrust.status !== "unknown" && (
              <span className="trust-anchor">
                <button
                  type="button"
                  className={`trust-pill is-${body.senderTrust.status}`}
                  aria-expanded={trustPopOpen}
                  title={body.senderTrust.summary}
                  onClick={() => {
                    setSenderPopOpen(false);
                    setTrustPopOpen((v) => !v);
                  }}
                >
                  {body.senderTrust.status === "verified"
                    ? "✓ Verified"
                    : body.senderTrust.status === "warning"
                      ? "⚠ Unverified"
                      : "ⓘ Caution"}
                </button>
                {trustPopOpen && (
                  <div className="trust-pop" role="dialog" aria-label="Sender authentication details">
                    <div className="trust-pop-head">
                      <strong>Sender Authentication</strong>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setTrustPopOpen(false)}
                      >
                        Close
                      </button>
                    </div>
                    <div className="trust-pop-grid">
                      <div className="trust-row">
                        <span>SPF</span>
                        <span className={`trust-val is-${body.senderTrust.spf ?? "none"}`}>
                          {body.senderTrust.spf ?? "none"}
                        </span>
                      </div>
                      <div className="trust-row">
                        <span>DKIM</span>
                        <span className={`trust-val is-${body.senderTrust.dkim ?? "none"}`}>
                          {body.senderTrust.dkim ?? "none"}
                          {body.senderTrust.dkimDomain ? ` (${body.senderTrust.dkimDomain})` : ""}
                        </span>
                      </div>
                      <div className="trust-row">
                        <span>DMARC</span>
                        <span className={`trust-val is-${body.senderTrust.dmarc ?? "none"}`}>
                          {body.senderTrust.dmarc ?? "none"}
                        </span>
                      </div>
                    </div>
                    {body.senderTrust.warnings.length > 0 && (
                      <ul className="trust-warn-list">
                        {body.senderTrust.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </span>
            )}
            {senderPopOpen && headerFrom.addr && (() => {
              const addrLower = headerFrom.addr.toLowerCase();
              const known = contactLookup?.get(addrLower);
              return (
                <div className="sender-card-pop" role="dialog" aria-label="Sender actions">
                  <div className="sc-head">
                    <strong>{known?.displayName ?? (headerFrom.name || headerFrom.addr)}</strong>
                    {known?.isVip && <span className="sc-vip-badge">VIP</span>}
                  </div>
                  <div className="sc-addr">{headerFrom.addr}</div>
                  <div className="sc-acts">
                    {onComposeToAddr && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setSenderPopOpen(false);
                          onComposeToAddr(headerFrom.addr);
                        }}
                      >
                        Compose To
                      </button>
                    )}
                    {onFilterFromSender && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setSenderPopOpen(false);
                          onFilterFromSender(headerFrom.addr);
                        }}
                      >
                        All Mail from Sender
                      </button>
                    )}
                    {onAddContactFromSender && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void onAddContactFromSender(
                            headerFrom.name || headerFrom.addr,
                            headerFrom.addr,
                            known?.isVip ?? false,
                          ).then(() => setSenderNote(known ? "Contact updated" : "Added to Contacts"));
                        }}
                      >
                        {known ? "Update Contact" : "Add to Contacts"}
                      </button>
                    )}
                    {onAddContactFromSender && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          const nextVip = !(known?.isVip ?? false);
                          void onAddContactFromSender(
                            known?.displayName ?? (headerFrom.name || headerFrom.addr),
                            headerFrom.addr,
                            nextVip,
                          ).then(() => setSenderNote(nextVip ? "Marked VIP" : "Removed VIP"));
                        }}
                      >
                        {known?.isVip ? "Remove VIP" : "Mark VIP"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void navigator.clipboard?.writeText(headerFrom.addr).then(() =>
                          setSenderNote("Email copied"),
                        );
                      }}
                    >
                      Copy Email
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setSenderPopOpen(false);
                        void launchExternalCall(
                          buildVideoCallUrl(getVideoProviderPref(), {
                            title: headerFrom.name || headerFrom.addr,
                            email: headerFrom.addr,
                          }),
                        );
                      }}
                    >
                      Video Call
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        const prov = getVideoProviderPref();
                        const url = buildVideoCallUrl(prov === "custom" ? "custom" : "jitsi", {
                          title: headerFrom.name || headerFrom.addr,
                        });
                        void navigator.clipboard?.writeText(url).then(() =>
                          setSenderNote("Meeting link copied"),
                        );
                      }}
                    >
                      Copy Call Link
                    </button>
                  </div>
                  {senderNote && <div className="sc-note">{senderNote}</div>}
                </div>
              );
            })()}
          </div>
          <div className="hdr-top-right">
            <div className="date">{headerDate}</div>
            <span
              className={`chev hdr-chev${open ? " open" : ""}`}
              role="button"
              tabIndex={0}
              aria-expanded={open}
              aria-label={open ? "Hide details" : "Show details"}
              data-tip={open ? "Hide details" : "Show details"}
              title={open ? "Hide details" : "Show details"}
              onClick={onToggleHeader}
            >
              <Icon name="chevron" size={11} />
            </span>
          </div>
        </div>
        {(resolvedTo.length > 0 ||
          (showAccountBadge && body?.accountEmail) ||
          readStats ||
          (body?.attachments && body.attachments.length > 0)) && (
          <div className="hdr-sub">
            {resolvedTo.length > 0 && (
              <div className="to">
                To: {resolvedTo.map((t) => partyLabel(t, activeAddrMode)).join(", ")}
              </div>
            )}
            <div className="hdr-pills">
              {showAccountBadge && body?.accountEmail && (() => {
                const ac =
                  m.accountId !== undefined
                    ? acctColours[String(m.accountId)]?.trim() || undefined
                    : undefined;
                return (
                  <span
                    className="rp-acct-pill"
                    style={
                      ac
                        ? {
                            borderColor: `color-mix(in srgb, ${ac} 50%, var(--separator))`,
                            color: ac,
                          }
                        : undefined
                    }
                    title={`Received by ${body.accountName ? `${body.accountName} (${body.accountEmail})` : body.accountEmail}`}
                  >
                    {ac && (
                      <span
                        className="rp-acct-pill-dot"
                        style={{ background: ac }}
                        aria-hidden="true"
                      />
                    )}
                    {body.accountEmail.includes("@")
                      ? body.accountEmail.split("@")[1]
                      : body.accountEmail}
                  </span>
                );
              })()}
              {readStats && (
                <span
                  className="rp-readtime-pill"
                  title={`${readStats.words.toLocaleString()} words`}
                >
                  ~{readStats.mins} min read
                </span>
              )}
              {body?.attachments && body.attachments.length > 0 && (
                <button
                  type="button"
                  className="rp-att-jump-pill"
                  title="Jump to attachments"
                  onClick={() =>
                    attachmentsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                  }
                >
                  <Icon name="paperclip" size={11} />
                  <span>{body.attachments.length}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      </div>

      {open && (
        <div className="hdr-detail">
          {/* Absent fields are omitted rather than shown empty: a blank "Cc:"
              is noise pretending to be information. */}
          {partyRow("To", resolvedTo)}
          {partyRow("Cc", resolvedCc)}
          {row("Date", headerDate)}
          {row("Security", m.security ?? "")}
        </div>
      )}

      {(onReply || onReplyAll || onForward || onExportEml || body || (isJunkMailbox && onMarkNotJunk)) && (
        <div
          className={`rp-actions${compactMsgButtons ? " is-compact" : ""}`}
          ref={actionsRef}
          role="toolbar"
          aria-label="Message actions"
        >
          {isJunkMailbox && onMarkNotJunk && (
            <button
              type="button"
              className="rp-act-btn is-active"
              aria-label="Not Junk"
              title="Move to Inbox (Not Junk)"
              data-tip="Not Junk"
              onClick={onMarkNotJunk}
            >
              <Icon name="inbox" size={12} /> <span className="rp-act-lbl">Not Junk</span>
            </button>
          )}
          {onReply && (
            <button
              type="button"
              className="rp-act-btn"
              aria-label="Reply"
              title="Reply"
              data-tip="Reply"
              onClick={onReply}
            >
              <Icon name="reply" size={12} /> <span className="rp-act-lbl">Reply</span>
            </button>
          )}
          {onReplyAll && (
            <button
              type="button"
              className="rp-act-btn"
              aria-label="Reply All"
              title="Reply All"
              data-tip="Reply All"
              onClick={onReplyAll}
            >
              <Icon name="replyAll" size={12} /> <span className="rp-act-lbl">Reply All</span>
            </button>
          )}
          {onForward && (
            <button
              type="button"
              className="rp-act-btn"
              aria-label="Forward"
              title="Forward"
              data-tip="Forward"
              onClick={onForward}
            >
              <Icon name="forward" size={12} /> <span className="rp-act-lbl">Forward</span>
            </button>
          )}
          {(onSetFlagColour || onSnooze) && <span className="rp-act-sep" aria-hidden="true" />}
          {onSetFlagColour && (
            <span className="rp-pop-anchor">
              <button
                type="button"
                className={`rp-act-btn${flagOpen ? " is-active" : ""}`}
                aria-label="Flag"
                title="Flag message"
                data-tip="Flag"
                onClick={() => {
                  setSnoozeOpen(false);
                  setMoreOpen(false);
                  setFlagOpen((v) => !v);
                }}
                style={flagColourHex(m.flagColours, m.flagged) ? { color: flagColourHex(m.flagColours, m.flagged)! } : undefined}
              >
                <Icon name="flag" size={12} /> <span className="rp-act-lbl">Flag</span>
              </button>
              {flagOpen && renderFlagPopover()}
            </span>
          )}
          {onSnooze && (
            <span className="rp-pop-anchor">
              <button
                type="button"
                className={`rp-act-btn${snoozeOpen ? " is-active" : ""}`}
                aria-label="Snooze"
                title="Snooze message"
                data-tip="Snooze"
                onClick={() => {
                  setFlagOpen(false);
                  setMoreOpen(false);
                  setSnoozeOpen((v) => !v);
                }}
              >
                <Icon name="clock" size={12} /> <span className="rp-act-lbl">Snooze</span>
              </button>
              {snoozeOpen && renderSnoozePopover()}
            </span>
          )}
          {onCreateEventFromMessage && !imip && (
            <button
              type="button"
              className="rp-act-btn"
              aria-label="Create Calendar Event"
              title="Create calendar event from email"
              data-tip="Create Event"
              onClick={() => onCreateEventFromMessage(m)}
            >
              <Icon name="calendar" size={12} /> <span className="rp-act-lbl">Event</span>
            </button>
          )}
          <span className="rp-pop-anchor">
            <button
              type="button"
              className={`rp-act-btn${moreOpen ? " is-active" : ""}`}
              aria-label="More actions"
              title="More message actions"
              data-tip="More actions"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => {
                setFlagOpen(false);
                setSnoozeOpen(false);
                setMoreOpen((v) => !v);
              }}
            >
              <Icon name="more" size={12} /> <span className="rp-act-lbl">More</span>
            </button>
            {moreOpen && (
              <div className="rp-snooze-pop rp-more-pop" role="menu" aria-label="More message actions">
                <div className="rp-more-hdr">Organize</div>
                {onSetFollowUp && (
                  <div className="rp-more-row">
                    <span className="rp-more-lbl">Follow Up:</span>
                    {[...new Set([1, 3, 7, getSnoozePresetsPref().followUpDays])]
                      .sort((a, b) => a - b)
                      .map((days) => (
                        <button
                          key={days}
                          type="button"
                          className="rp-more-pill"
                          onClick={() => {
                            setMoreOpen(false);
                            onSetFollowUp(Number(m.id), Math.floor(Date.now() / 1000) + days * 86400);
                          }}
                        >
                          {days}d
                        </button>
                      ))}
                  </div>
                )}
                {mailTags && mailTags.length > 0 && onToggleTag && (
                  <div className="rp-more-row rp-more-tags">
                    <span className="rp-more-lbl">Tags:</span>
                    {mailTags.map((tg) => {
                      const has = Boolean(activeTagIds?.includes(tg.id));
                      return (
                        <button
                          key={tg.id}
                          type="button"
                          className={`rp-more-pill${has ? " active" : ""}`}
                          onClick={() => onToggleTag(body ? Number(body.messageId) : m.id, tg.id)}
                        >
                          <span className="tag-dot" style={{ background: tg.colour }} />
                          <span>{tg.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {onCreateEventFromMessage && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onCreateEventFromMessage(m);
                    }}
                  >
                    Create Event
                  </button>
                )}
                {onAddToTasks && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onAddToTasks(m);
                    }}
                  >
                    Add to Tasks
                  </button>
                )}
                {onCreateRuleFromMessage && (body?.senderAddr ?? m.from.addr) && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onCreateRuleFromMessage(body?.senderAddr ?? m.from.addr, m.subject);
                    }}
                  >
                    Create Rule…
                  </button>
                )}
                {amCfg?.connected && body && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      setFileModalOpen(true);
                      setAmNote("");
                      void amalgativeListCloudProjects()
                        .then((ps) => {
                          setCloudProjects(ps);
                          if (ps.length > 0 && !fileProjId) setFileProjId(ps[0]!.id);
                        })
                        .catch((e) => setAmNote(String(e)));
                    }}
                  >
                    File to Project…
                  </button>
                )}
                {body && enabledSurfaces.calls && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      setShareChatOpen(true);
                      setAmNote("");
                      void chatListShareTargets()
                        .then((targets) => {
                          setShareChatTargets(targets);
                          if (targets.length > 0 && !shareChatTargetId) {
                            setShareChatTargetId(targets[0]!.targetId);
                          }
                        })
                        .catch((e) => setAmNote(String(e)));
                    }}
                  >
                    Share to Chat…
                  </button>
                )}
                {(onToggleMuteThread || (onBlockSender && (body?.senderAddr || m.from.addr))) && (
                  <>
                    <div className="rp-more-sep" />
                    <div className="rp-more-hdr">Thread &amp; Sender</div>
                  </>
                )}
                {onToggleMuteThread && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onToggleMuteThread();
                    }}
                  >
                    {isMuted ? "Unmute Thread" : "Mute Thread"}
                  </button>
                )}
                {onBlockSender && (body?.senderAddr || m.from.addr) && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onBlockSender(body ? Number(body.messageId) : m.id, body?.senderAddr ?? m.from.addr);
                    }}
                  >
                    Block Sender
                  </button>
                )}
                <div className="rp-more-sep" />
                <div className="rp-more-hdr">Share &amp; Export</div>
                {onForwardAsAttachment && storeBacked && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onForwardAsAttachment(body ? Number(body.messageId) : m.id);
                    }}
                  >
                    Forward as .eml
                  </button>
                )}
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    const id = body ? Number(body.messageId) : m.id;
                    void navigator.clipboard
                      ?.writeText(`amalgative-mail://open?messageId=${id}`)
                      .then(() => {
                        setCopiedLink(true);
                        window.setTimeout(() => setCopiedLink(false), 1800);
                      });
                  }}
                >
                  {copiedLink ? "Link Copied" : "Copy Deep Link"}
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    const lines = [
                      `# ${m.subject || "(No subject)"}`,
                      "",
                      `- **From:** ${headerFrom.name ? `${headerFrom.name} <${headerFrom.addr}>` : headerFrom.addr}`,
                      `- **Date:** ${headerDate}`,
                      ...(resolvedTo.length > 0
                        ? [`- **To:** ${resolvedTo.map((p) => p.addr || p.name).join(", ")}`]
                        : []),
                      "",
                    ];
                    const finishCopy = (bodyTxt: string) => {
                      const md = `${lines.join("\n")}\n${bodyTxt}\n`;
                      void navigator.clipboard?.writeText(md).then(
                        () => {
                          setCopiedMd(true);
                          setExportNote("Copied message as Markdown.");
                          window.setTimeout(() => setCopiedMd(false), 1800);
                        },
                        () => setExportNote("Clipboard unavailable."),
                      );
                    };
                    if (storeBacked && body) {
                      void buildPrintableMessagesHtml([Number(body.messageId)])
                        .then((html) => {
                          const doc = new DOMParser().parseFromString(html, "text/html");
                          const txt = (doc.body?.textContent ?? "")
                            .replace(/\n{3,}/g, "\n\n")
                            .trim();
                          finishCopy(txt);
                        })
                        .catch((e) => setExportNote(String(e)));
                    } else {
                      finishCopy((m.body || m.preview || "").trim());
                    }
                  }}
                >
                  {copiedMd ? "Markdown Copied" : "Copy as Markdown"}
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    const seen = new Set<string>();
                    const out: string[] = [];
                    for (const pt of [headerFrom, ...resolvedTo, ...resolvedCc]) {
                      const addr = (pt.addr || "").trim();
                      const name = (pt.name || "").trim();
                      const key = (addr || name).toLowerCase();
                      if (!key || seen.has(key)) continue;
                      seen.add(key);
                      out.push(name && addr && name.toLowerCase() !== addr.toLowerCase() ? `${name} <${addr}>` : addr || name);
                    }
                    void navigator.clipboard?.writeText(out.join(", ")).then(
                      () => {
                        setCopiedRecips(true);
                        setExportNote(`Copied ${out.length} recipient${out.length === 1 ? "" : "s"}.`);
                        window.setTimeout(() => setCopiedRecips(false), 1800);
                      },
                      () => setExportNote("Clipboard unavailable."),
                    );
                  }}
                >
                  {copiedRecips ? "Recipients Copied" : "Copy All Recipients"}
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    void launchExternalCall(
                      buildVideoCallUrl(getVideoProviderPref(), {
                        title: m.subject || headerFrom.name || headerFrom.addr,
                        email: headerFrom.addr,
                      }),
                    );
                  }}
                >
                  Start Video Call
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    const prov = getVideoProviderPref();
                    const url = buildVideoCallUrl(prov === "custom" ? "custom" : "jitsi", {
                      title: m.subject || headerFrom.name || headerFrom.addr,
                    });
                    void navigator.clipboard?.writeText(url).then(
                      () => setExportNote("Copied meeting link."),
                      () => setExportNote("Clipboard unavailable."),
                    );
                  }}
                >
                  Copy Meeting Link
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    setLinksOpen(true);
                    setLinksBusy(true);
                    setInspectedLinks([]);
                    const parseLinksFromHtml = (html: string) => {
                      const doc = new DOMParser().parseFromString(html, "text/html");
                      const seen = new Set<string>();
                      const out: { text: string; href: string; host: string; mismatch: boolean }[] = [];
                      for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
                        const href = (a.getAttribute("href") ?? "").trim();
                        if (!/^(https?:|mailto:)/i.test(href) || seen.has(href)) continue;
                        seen.add(href);
                        let host = "";
                        try {
                          host = new URL(href).hostname.toLowerCase();
                        } catch {
                          host = "";
                        }
                        const text = (a.textContent ?? "").trim() || href;
                        let mismatch = false;
                        if (host && /^https?:/i.test(href)) {
                          const m = /(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(text);
                          if (m && m[1]) {
                            const textHost = m[1].toLowerCase().replace(/^www\./, "");
                            const realHost = host.replace(/^www\./, "");
                            if (textHost !== realHost) mismatch = true;
                          }
                        }
                        out.push({ text, href, host, mismatch });
                      }
                      setInspectedLinks(out);
                      setLinksBusy(false);
                    };
                    if (storeBacked && body) {
                      void buildPrintableMessagesHtml([Number(body.messageId)])
                        .then(parseLinksFromHtml)
                        .catch(() => setLinksBusy(false));
                    } else {
                      const raw = m.body || m.preview || "";
                      const matches = raw.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
                      const seen = new Set<string>();
                      const out = matches
                        .filter((u) => (seen.has(u) ? false : (seen.add(u), true)))
                        .map((href) => {
                          let host = "";
                          try {
                            host = new URL(href).hostname.toLowerCase();
                          } catch {
                            host = "";
                          }
                          return { text: href, href, host, mismatch: false };
                        });
                      setInspectedLinks(out);
                      setLinksBusy(false);
                    }
                  }}
                >
                  Inspect Links…
                </button>
                {onExportEml && body && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      setExportNote("");
                      void onExportEml(Number(body.messageId))
                        .then((p) => setExportNote(`Saved ${p.split("/").pop() ?? p}`))
                        .catch((e) => setExportNote(String(e)));
                    }}
                  >
                    Export .eml
                  </button>
                )}
                <button
                  type="button"
                  className="rp-snooze-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    if (storeBacked && body) {
                      setExportNote("");
                      void buildPrintableMessagesHtml([Number(body.messageId)])
                        .then((html) => printHtmlDocument(html))
                        .catch((e) => setExportNote(String(e)));
                    } else {
                      try {
                        frameRef.current?.contentWindow?.print();
                      } catch {
                        window.print();
                      }
                    }
                  }}
                >
                  Print
                </button>
                {storeBacked && onCleanupSender && (body?.senderAddr || m.from.addr) && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      const addr = (body?.senderAddr || m.from.addr || "").trim();
                      setMoreOpen(false);
                      setCleanupAddr(addr);
                      setCleanupDomain(false);
                      setCleanupCreateRule(false);
                      setCleanupMoveId(moveTargets?.[0] ? String(moveTargets[0].id) : "");
                      setCleanupErr("");
                      setCleanupPreview(null);
                      setCleanupOpen(true);
                      setCleanupLoading(true);
                      void previewSenderCleanup(addr, false)
                        .then(setCleanupPreview)
                        .catch((e) => setCleanupErr(String(e)))
                        .finally(() => setCleanupLoading(false));
                    }}
                  >
                    Clean up sender…
                  </button>
                )}
                {onViewSource && body && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onViewSource(Number(body.messageId));
                    }}
                  >
                    View Source
                  </button>
                )}
                <div className="rp-more-sep" />
                <div className="rp-more-hdr">View</div>
                {m && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      togglePinnedMessage(m.id);
                    }}
                  >
                    {isPinned ? "Unpin Message" : "Pin to Top"}
                  </button>
                )}
                {body && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      setMsgNoteOpen(true);
                    }}
                  >
                    {msgNoteSaved ? "Edit Private Note" : "Add Private Note"}
                  </button>
                )}
                {onToggleFocusMode && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onToggleFocusMode();
                    }}
                  >
                    {focusMode
                      ? `Exit Focus Reading (${fmtKeyCombo("Mod+Shift+M")})`
                      : `Focus Reading (${fmtKeyCombo("Mod+Shift+M")})`}
                  </button>
                )}
                <div className="rp-more-row">
                  <span className="rp-more-lbl">Width:</span>
                  <button
                    type="button"
                    className={`btn${readerTypo.width === "full" ? " primary" : ""}`}
                    onClick={() => {
                      const next: ReaderTypographyPref = { ...readerTypo, width: "full" };
                      setReaderTypo(next);
                      setReaderTypographyPref(next);
                    }}
                  >
                    Full
                  </button>
                  <button
                    type="button"
                    className={`btn${readerTypo.width === "reading" ? " primary" : ""}`}
                    onClick={() => {
                      const next: ReaderTypographyPref = { ...readerTypo, width: "reading" };
                      setReaderTypo(next);
                      setReaderTypographyPref(next);
                    }}
                  >
                    Narrow
                  </button>
                </div>
                <div className="rp-more-row">
                  <span className="rp-more-lbl">Font:</span>
                  <select
                    className="tasks-select"
                    aria-label="Reader font family"
                    value={readerTypo.fontFamily}
                    onChange={(e) => {
                      const next: ReaderTypographyPref = {
                        ...readerTypo,
                        fontFamily: e.currentTarget.value as ReaderTypographyPref["fontFamily"],
                      };
                      setReaderTypo(next);
                      setReaderTypographyPref(next);
                    }}
                  >
                    <option value="system">System</option>
                    <option value="sans">Sans</option>
                    <option value="serif">Serif</option>
                    <option value="mono">Mono</option>
                  </select>
                  <select
                    className="tasks-select"
                    aria-label="Reader line spacing"
                    value={readerTypo.lineHeight}
                    onChange={(e) => {
                      const next: ReaderTypographyPref = {
                        ...readerTypo,
                        lineHeight: e.currentTarget.value as ReaderTypographyPref["lineHeight"],
                      };
                      setReaderTypo(next);
                      setReaderTypographyPref(next);
                    }}
                  >
                    <option value="compact">Tight</option>
                    <option value="normal">Normal</option>
                    <option value="relaxed">Relaxed</option>
                  </select>
                </div>
                <div className="rp-more-row">
                  <span className="rp-more-lbl">Zoom:</span>
                  <button
                    type="button"
                    className="rp-more-pill"
                    onClick={() => stepZoom(-10)}
                  >
                    A−
                  </button>
                  <span className="rp-zoom-lbl">{zoom}%</span>
                  <button
                    type="button"
                    className="rp-more-pill"
                    onClick={() => stepZoom(10)}
                  >
                    A+
                  </button>
                </div>
                {onToggleCompactMsgButtons && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    role="menuitemcheckbox"
                    aria-checked={Boolean(compactMsgButtons)}
                    onClick={() => {
                      onToggleCompactMsgButtons();
                    }}
                  >
                    {compactMsgButtons ? "✓ " : ""}Icon-only message buttons
                  </button>
                )}
              </div>
            )}
          </span>
          <span className="rp-act-spacer" />
          {storeBacked && body && !body.error && (
            <button
              type="button"
              className={`rp-act-btn${findOpen ? " is-active" : ""}`}
              aria-label="Find in message"
              title={`Find in message (${fmtKeyCombo("Mod+Shift+F")})`}
              data-tip={`Find (${fmtKeyCombo("Mod+Shift+F")})`}
              onClick={() => {
                if (findOpen) {
                  closeFind();
                } else {
                  setFindOpen(true);
                  window.setTimeout(() => findInputRef.current?.focus(), 0);
                }
              }}
            >
              <Icon name="search" size={12} /> <span className="rp-act-lbl">Find</span>
            </button>
          )}
          {(onPrevMessage || onNextMessage) && (
            <span className="rp-act-group" aria-label="Message navigation">
              <button
                type="button"
                className="rp-act-btn"
                aria-label="Previous message"
                title="Previous message (K)"
                data-tip="Previous message"
                disabled={!onPrevMessage}
                onClick={() => onPrevMessage?.()}
              >
                ‹
              </button>
              <button
                type="button"
                className="rp-act-btn"
                aria-label="Next message"
                title="Next message (J)"
                data-tip="Next message"
                disabled={!onNextMessage}
                onClick={() => onNextMessage?.()}
              >
                ›
              </button>
            </span>
          )}
          <span className="rp-act-group rp-zoom-inline" aria-label="Message zoom">
            <button
              type="button"
              className="rp-act-btn"
              aria-label="Zoom out"
              title="Zoom out"
              data-tip="Zoom out"
              onClick={() => stepZoom(-10)}
            >
              A−
            </button>
            <span className="rp-zoom-lbl">{zoom}%</span>
            <button
              type="button"
              className="rp-act-btn"
              aria-label="Zoom in"
              title="Zoom in"
              data-tip="Zoom in"
              onClick={() => stepZoom(10)}
            >
              A+
            </button>
          </span>
          {onToggleDarkMessages && (
            <button
              type="button"
              className={`rp-act-btn${darkMessages ? " is-active" : ""}`}
              aria-pressed={Boolean(darkMessages)}
              aria-label={
                darkMessages
                  ? "Switch message content to light mode"
                  : "Switch message content to dark mode"
              }
              title={
                darkMessages
                  ? "Switch message content to light mode"
                  : "Switch message content to dark mode"
              }
              data-tip={darkMessages ? "Light messages" : "Dark messages"}
              onClick={onToggleDarkMessages}
            >
              <Icon name={darkMessages ? "sun" : "moon"} size={12} />
              <span className="rp-act-lbl">{darkMessages ? "Light Msg" : "Dark Msg"}</span>
            </button>
          )}
          {filedThreads.map((ft) => (
            <span key={ft.id} className="am-filed-badge" title={`Filed (${ft.mode})`}>
              Filed: {ft.projectName}
            </span>
          ))}
          {amNote && <span className="rp-export-note">{amNote}</span>}
          {exportNote && <span className="rp-export-note">{exportNote}</span>}
        </div>
      )}

      {body?.amalgativeBanner && body.amalgativeBanner.verified && (
        <div className="am-action-banner" role="region" aria-label="Amalgative action">
          <span className="am-banner-badge">Verified</span>
          <span className="am-banner-text">
            <strong>{body.amalgativeBanner.appName}</strong>
            {body.amalgativeBanner.resourceId ? ` · ${body.amalgativeBanner.resourceId}` : ""}
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              void openAmalgativeUri(body.amalgativeBanner!.openUri).catch((e) =>
                setAmNote(String(e)),
              );
            }}
          >
            {body.amalgativeBanner.actionLabel}
          </button>
        </div>
      )}

      {fileModalOpen && body && (
        <div className="am-inline-panel" role="dialog" aria-label="File email to Cloud Project Hub">
          <div className="am-inline-panel-row">
            <strong>File to Project Hub</strong>
            <select value={fileProjId} onChange={(e) => setFileProjId(e.target.value)}>
              {cloudProjects.length === 0 && <option value="">No projects found</option>}
              {cloudProjects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <select value={fileMode} onChange={(e) => setFileMode(e.target.value === "snapshot" ? "snapshot" : "link")}>
              <option value="link">Link thread (metadata only)</option>
              <option value="snapshot">Archive snapshot (.eml)</option>
            </select>
            <button
              type="button"
              className="btn primary"
              disabled={fileBusy || !fileProjId}
              onClick={() => {
                const proj = cloudProjects.find((p) => p.id === fileProjId);
                if (!proj) return;
                setFileBusy(true);
                void amalgativeFileToProject(Number(body.messageId), proj.id, proj.name, fileMode)
                  .then((row) => {
                    setFiledThreads((prev) => [row, ...prev]);
                    setAmNote(`Filed to ${proj.name} (${fileMode}).`);
                    setFileModalOpen(false);
                  })
                  .catch((e) => setAmNote(String(e)))
                  .finally(() => setFileBusy(false));
              }}
            >
              {fileBusy ? "Filing…" : "File"}
            </button>
            <button type="button" className="btn" onClick={() => setFileModalOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {shareChatOpen && body && enabledSurfaces.calls && (
        <div className="am-inline-panel" role="dialog" aria-label="Share email to Chat">
          <div className="am-inline-panel-row">
            <strong>Share to Chat</strong>
            <select
              value={shareChatTargetId}
              onChange={(e) => setShareChatTargetId(e.target.value)}
            >
              {shareChatTargets.length === 0 && (
                <option value="">No chat targets configured (connect Matrix or a webhook in Calls &amp; Chat)</option>
              )}
              {shareChatTargets.map((t) => (
                <option key={t.targetId} value={t.targetId}>
                  {t.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Optional comment…"
              value={shareChatComment}
              onChange={(e) => setShareChatComment(e.target.value)}
            />
            <button
              type="button"
              className="btn primary"
              disabled={shareChatBusy || !shareChatTargetId}
              onClick={() => {
                const target = shareChatTargets.find((t) => t.targetId === shareChatTargetId);
                if (!target) return;
                setShareChatBusy(true);
                const msgText = shareChatComment.trim()
                  ? `${shareChatComment.trim()}\nEmail: ${m.subject}`
                  : `Shared email: ${m.subject}`;
                void chatPostShareTarget(
                  shareChatTargetId,
                  msgText,
                  `amalgative-mail://open?messageId=${body.messageId}`,
                )
                  .then(() => {
                    setAmNote(`Shared to ${target.label}.`);
                    setShareChatComment("");
                    setShareChatOpen(false);
                  })
                  .catch((e) => setAmNote(String(e)))
                  .finally(() => setShareChatBusy(false));
              }}
            >
              {shareChatBusy ? "Sharing…" : "Share"}
            </button>
            <button type="button" className="btn" onClick={() => setShareChatOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {saveAttPart && body && (
        <div className="am-inline-panel" role="dialog" aria-label="Save attachment to Amalgative Server">
          <div className="am-inline-panel-row">
            <strong>Send “{saveAttPart.filename}”</strong>
            <select
              value={destKind}
              onChange={(e) => setDestKind(e.target.value as "planroom" | "draft_space" | "sign_request")}
            >
              <option value="planroom">Plan Room</option>
              <option value="draft_space">Draft Space</option>
              <option value="sign_request">Signing Request</option>
            </select>
            {destKind === "planroom" && (
              <select value={destId} onChange={(e) => setDestId(e.target.value)}>
                {(dests?.planrooms ?? []).length === 0 && <option value="">No plan rooms</option>}
                {(dests?.planrooms ?? []).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            )}
            {destKind === "draft_space" && (
              <select value={destId} onChange={(e) => setDestId(e.target.value)}>
                {(dests?.draftSpaces ?? []).length === 0 && <option value="">No draft spaces</option>}
                {(dests?.draftSpaces ?? []).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            )}
            {destKind === "sign_request" && (
              <input
                type="text"
                placeholder="Signer emails (comma-separated)"
                value={signEmails}
                onChange={(e) => setSignEmails(e.target.value)}
              />
            )}
            <button
              type="button"
              className="btn primary"
              disabled={fileBusy || (destKind !== "sign_request" && !destId)}
              onClick={() => {
                setFileBusy(true);
                const emails = signEmails
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                void amalgativeSaveAttachment(
                  Number(body.messageId),
                  saveAttPart.partId,
                  destKind,
                  destId,
                  saveAttPart.filename,
                  emails,
                )
                  .then((res) => {
                    setAmNote(res.label);
                    setSaveAttPart(null);
                  })
                  .catch((e) => setAmNote(String(e)))
                  .finally(() => setFileBusy(false));
              }}
            >
              {fileBusy ? "Saving…" : "Send"}
            </button>
            <button type="button" className="btn" onClick={() => setSaveAttPart(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {cryptoState && (
        <div
          className={`crypto-banner crypto-${cryptoState.status}`}
          role="status"
          aria-label="Message security status"
        >
          <span className="crypto-badge">
            {(cryptoState.protocol ?? "pgp").toUpperCase()}
          </span>
          <span className="crypto-detail">{cryptoState.detail}</span>
          {cryptoState.status === "encrypted" && body && !decrypted && (
            <button
              type="button"
              className="btn primary"
              disabled={decryptBusy}
              onClick={() => {
                setDecryptBusy(true);
                setDecryptErr(null);
                void decryptMessageCrypto(Number(body.messageId))
                  .then((res) => setDecrypted(res))
                  .catch((e) => setDecryptErr(String(e)))
                  .finally(() => setDecryptBusy(false));
              }}
            >
              {decryptBusy ? "Decrypting…" : "Decrypt Message"}
            </button>
          )}
          {decryptErr && <span className="crypto-err">{decryptErr}</span>}
        </div>
      )}
      {decrypted && (
        <div className="crypto-decrypted-box">
          <div className="crypto-decrypted-head">
            Decrypted ({decrypted.protocol.toUpperCase()})
            {decrypted.signature ? ` · ${decrypted.signature.detail}` : ""}
          </div>
          <pre className="crypto-decrypted-pre">{decrypted.plaintext}</pre>
        </div>
      )}

      {(() => {
        const hasUnsub = Boolean(
          (body?.unsubscribeUrl || body?.unsubscribeMailto) &&
            (onUnsubscribe || onOneClickUnsubscribe),
        );
        const hasMdn = Boolean(
          body?.readReceiptTo && mdnTick >= 0 && !isMdnHandled(Number(body.messageId)),
        );
        const noticeCount = (hasUnsub ? 1 : 0) + (hasMdn ? 1 : 0);
        const hasThread = Boolean(threadMembers && threadMembers.length > 1 && onSelectThreadMessage);
        const showSavedNotePill = Boolean(body && msgNoteSaved && !msgNoteOpen);
        if (noticeCount === 0 && !hasThread && !showSavedNotePill) return null;
        const noticeLabel = unsubDone
          ? unsubDone
          : noticeCount === 1 && hasUnsub
            ? `Mailing list ${noticesOpen ? "▾" : "▸"}`
            : noticeCount === 1 && hasMdn
              ? `Read receipt requested ${noticesOpen ? "▾" : "▸"}`
              : `${noticeCount} notices ${noticesOpen ? "▾" : "▸"}`;
        return (
          <div className="rp-pills-strip" role="region" aria-label="Message notices and conversation">
            {noticeCount > 0 && (
              <button
                type="button"
                className={`rp-pill-btn${noticesOpen ? " active" : ""}`}
                aria-expanded={noticesOpen}
                onClick={() => setNoticesOpen((v) => !v)}
              >
                {noticeLabel}
              </button>
            )}
            {hasThread && (
              <button
                type="button"
                className={`rp-pill-btn${threadStripOpen ? " active" : ""}`}
                aria-expanded={threadStripOpen}
                onClick={() => setThreadStripOpen((v) => !v)}
              >
                {threadMembers!.length} in thread {threadStripOpen ? "▾" : "▸"}
              </button>
            )}
            {showSavedNotePill && (
              <button
                type="button"
                className="rp-pill-btn rp-pill-note"
                title={msgNoteSaved}
                onClick={() => setMsgNoteOpen(true)}
              >
                Note: {msgNoteSaved.length > 36 ? `${msgNoteSaved.slice(0, 36)}…` : msgNoteSaved}
              </button>
            )}
          </div>
        );
      })()}

      {(body?.unsubscribeUrl || body?.unsubscribeMailto) &&
        (onUnsubscribe || onOneClickUnsubscribe) &&
        (noticesOpen || Boolean(unsubDone)) && (
        <div className="unsub-bar" role="region" aria-label="Mailing list">
          <span>{unsubDone || "This message is from a mailing list."}</span>
          <div className="unsub-actions">
            {body.unsubscribeOneClick && onOneClickUnsubscribe && !unsubDone && (
              <button
                type="button"
                className="btn primary"
                disabled={unsubBusy}
                onClick={() => {
                  setUnsubBusy(true);
                  void Promise.resolve(onOneClickUnsubscribe(Number(body.messageId)))
                    .then(() => setUnsubDone("Unsubscribed ✓"))
                    .catch((e: unknown) => setUnsubDone(`Unsubscribe failed: ${String(e)}`))
                    .finally(() => setUnsubBusy(false));
                }}
              >
                {unsubBusy ? "Unsubscribing…" : "One-Click Unsubscribe"}
              </button>
            )}
            {onUnsubscribe && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  onUnsubscribe(body.unsubscribeUrl ?? null, body.unsubscribeMailto ?? null)
                }
              >
                Unsubscribe
              </button>
            )}
          </div>
        </div>
      )}

      {body?.readReceiptTo && mdnTick >= 0 && !isMdnHandled(Number(body.messageId)) && noticesOpen && (
        <div className="unsub-bar mdn-bar" role="region" aria-label="Read receipt request">
          <span>Sender requested a read receipt ({body.readReceiptTo}).</span>
          <div className="mdn-bar-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const msgId = Number(body.messageId);
                void sendReadReceipt(msgId)
                  .then(() => {
                    markMdnHandled(msgId);
                    setMdnStatus("Read receipt queued.");
                    setMdnTick((t) => t + 1);
                  })
                  .catch((e) => setMdnStatus(String(e)));
              }}
            >
              Send Receipt
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                markMdnHandled(Number(body.messageId));
                setMdnTick((t) => t + 1);
              }}
            >
              Ignore
            </button>
          </div>
        </div>
      )}
      {mdnStatus && <div className="rp-export-note">{mdnStatus}</div>}

      {body && msgNoteOpen && (
        <div className="msg-note-bar" role="region" aria-label="Private message note">
          <div className="msg-note-head">
            <span className="msg-note-title">Private Note (local only)</span>
            <div className="msg-note-acts">
              {msgNoteText.trim() !== msgNoteSaved && (
                <button
                  type="button"
                  className="task-pill task-pill-btn"
                  onClick={() => {
                    setMessageNote(Number(body.messageId), msgNoteText);
                    setMsgNoteSaved(msgNoteText.trim());
                  }}
                >
                  Save
                </button>
              )}
              {msgNoteSaved && (
                <button
                  type="button"
                  className="task-pill task-pill-btn"
                  onClick={() => {
                    setMessageNote(Number(body.messageId), "");
                    setMsgNoteText("");
                    setMsgNoteSaved("");
                    setMsgNoteOpen(false);
                  }}
                >
                  Delete
                </button>
              )}
              <button
                type="button"
                className="task-pill task-pill-btn"
                onClick={() => setMsgNoteOpen(false)}
              >
                {msgNoteSaved ? "Hide" : "Close"}
              </button>
            </div>
          </div>
          <textarea
            rows={2}
            className="msg-note-input"
            placeholder="Write a personal note (never sent or shared)…"
            value={msgNoteText}
            onChange={(e) => setMsgNoteText(e.currentTarget.value)}
            onBlur={() => {
              if (msgNoteText.trim() !== msgNoteSaved) {
                setMessageNote(Number(body.messageId), msgNoteText);
                setMsgNoteSaved(msgNoteText.trim());
              }
            }}
          />
        </div>
      )}

      {threadMembers && threadMembers.length > 1 && onSelectThreadMessage && threadStripOpen && (() => {
        const chronoIds = [...threadMembers]
          .sort((a, b) => Number(a.dateReceived) - Number(b.dateReceived))
          .map((t) => Number(t.id));
        const latestId = chronoIds[chronoIds.length - 1];
        const orderedMembers = [...threadMembers].sort((a, b) =>
          threadNewestFirst
            ? Number(b.dateReceived) - Number(a.dateReceived)
            : Number(a.dateReceived) - Number(b.dateReceived),
        );
        const anyUnread = threadMembers.some((t) => (BigInt(t.flags) & 1n) === 0n);
        return (
          <div className="thread-strip" role="list" aria-label="Conversation messages">
            <div className="thread-strip-hdr">
              <span className="thread-strip-label">{threadMembers.length} messages in conversation</span>
              <div className="thread-strip-actions">
                <button
                  type="button"
                  className="task-pill task-pill-btn"
                  onClick={() => setThreadExpanded((v) => !v)}
                >
                  {threadExpanded ? "Collapse" : "Expand All"}
                </button>
                <button
                  type="button"
                  className="task-pill task-pill-btn"
                  title="Toggle conversation chronological order"
                  onClick={() => setThreadNewestFirst((v) => !v)}
                >
                  {threadNewestFirst ? "Newest 1st" : "Oldest 1st"}
                </button>
                {latestId !== undefined && latestId !== (activeThreadMsgId ?? m.id) && (
                  <button
                    type="button"
                    className="task-pill task-pill-btn"
                    title="Jump to latest message in thread"
                    onClick={() => onSelectThreadMessage(latestId)}
                  >
                    Latest
                  </button>
                )}
                {onSetThreadRead && (
                  <button
                    type="button"
                    className="task-pill task-pill-btn"
                    onClick={() => onSetThreadRead(chronoIds, anyUnread)}
                  >
                    {anyUnread ? "Mark Read" : "Mark Unread"}
                  </button>
                )}
                {storeBacked && (
                  <>
                    <button
                      type="button"
                      className="task-pill task-pill-btn"
                      onClick={() => {
                        setThreadNote("");
                        void buildPrintableMessagesHtml(chronoIds)
                          .then((html) => printHtmlDocument(html))
                          .catch((e) => setThreadNote(String(e)));
                      }}
                    >
                      Print Thread
                    </button>
                    <span className="rp-pop-anchor">
                      <button
                        type="button"
                        className="task-pill task-pill-btn"
                        onClick={() => setThreadExportOpen((v) => !v)}
                      >
                        Export Thread ▾
                      </button>
                      {threadExportOpen && (
                        <div className="rp-snooze-pop" role="menu" aria-label="Export conversation">
                          <button
                            type="button"
                            className="rp-snooze-item"
                            onClick={() => {
                              setThreadExportOpen(false);
                              void exportMessagesMbox(chronoIds)
                                .then((r) => setThreadNote(`Saved ${r.exported} msgs → ${r.path.split("/").pop() ?? r.path}`))
                                .catch((e) => setThreadNote(String(e)));
                            }}
                          >
                            Export .mbox
                          </button>
                          <button
                            type="button"
                            className="rp-snooze-item"
                            onClick={() => {
                              setThreadExportOpen(false);
                              void exportMessagesEml(chronoIds)
                                .then((r) => setThreadNote(`Saved ${r.exported} .eml → ${r.path.split("/").pop() ?? r.path}`))
                                .catch((e) => setThreadNote(String(e)));
                            }}
                          >
                            Export .eml folder
                          </button>
                          <button
                            type="button"
                            className="rp-snooze-item"
                            onClick={() => {
                              setThreadExportOpen(false);
                              void exportMessagesPrintHtml(chronoIds)
                                .then((r) => setThreadNote(`Saved printable HTML → ${r.path.split("/").pop() ?? r.path}`))
                                .catch((e) => setThreadNote(String(e)));
                            }}
                          >
                            Export printable .html
                          </button>
                        </div>
                      )}
                    </span>
                  </>
                )}
              </div>
            </div>
            {threadNote && <div className="rp-export-note" role="status">{threadNote}</div>}
            <div className="thread-strip-cards">
              {orderedMembers.map((tm) => {
                const tmId = Number(tm.id);
                const isActive = tmId === (activeThreadMsgId ?? m.id);
                const tmDate = new Date(Number(tm.dateReceived) * 1000).toLocaleString([], {
                  dateStyle: "medium",
                  timeStyle: "short",
                });
                const tmFlagHex = flagColourHex(Number(tm.flagColours), (BigInt(tm.flags) & 4n) !== 0n);
                return (
                  <button
                    key={tmId}
                    type="button"
                    role="listitem"
                    className={`thread-card${isActive ? " active" : ""}`}
                    onClick={() => onSelectThreadMessage(tmId)}
                  >
                    <span className="thread-card-top">
                      <span className="thread-card-sender">{tm.senderDisplay || tm.senderAddr || "Unknown"}</span>
                      <span className="thread-card-right">
                        {tmFlagHex && <Icon name="flag" size={11} />}
                        {tm.hasAttachments && <Icon name="paperclip" size={11} />}
                        <span>{tmDate}</span>
                      </span>
                    </span>
                    {(threadExpanded || !isActive) && tm.preview && (
                      <span className="thread-card-prev">{tm.preview}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {!imip && (() => {
        const detectedMtg = extractMeetingUrl(m.preview, `${m.subject}\n${m.body}`);
        if (!detectedMtg) return null;
        return (
          <div className="rp-meeting-banner" role="region" aria-label="Detected meeting link">
            <div className="rp-meeting-banner-info">
              <Icon name="video" size={13} />
              <span>
                <strong>{detectedMtg.label}</strong> meeting link detected
              </span>
            </div>
            <div className="rp-meeting-banner-actions">
              <button
                type="button"
                className="btn primary call-btn-sm"
                onClick={() => void launchExternalCall(detectedMtg.url)}
              >
                Join
              </button>
              {onCreateEventFromMessage && (
                <button
                  type="button"
                  className="btn call-btn-sm"
                  onClick={() => onCreateEventFromMessage(m)}
                >
                  Add to Calendar
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {imip && (
        <div className="imip-card" role="region" aria-label="Calendar invitation">
          <div className="imip-head">
            <Icon name="calendar" size={14} />
            <strong>{imip.summary}</strong>
            <span className="imip-method">{imip.method}</span>
            {imip.currentPartstat && (
              <span className={`imip-status-badge status-${imip.currentPartstat.toLowerCase()}`}>
                {imip.currentPartstat === "ACCEPTED"
                  ? "Accepted ✓"
                  : imip.currentPartstat === "TENTATIVE"
                    ? "Maybe ?"
                    : imip.currentPartstat === "DECLINED"
                      ? "Declined ✕"
                      : imip.currentPartstat}
              </span>
            )}
          </div>
          <div className="imip-meta">
            <span>
              {new Date(Number(imip.startUtc) * 1000).toLocaleString([], {
                dateStyle: "medium",
                timeStyle: imip.isAllDay ? undefined : "short",
              })}
            </span>
            {imip.location && <span> · {imip.location}</span>}
            {imip.organizerAddr && (
              <span> · Organizer: {imip.organizerName || imip.organizerAddr}</span>
            )}
          </div>
          {!imip.organizerAligned && imip.alignmentWarning && (
            <div className="imip-warn" role="alert">
              Warning: {imip.alignmentWarning}
            </div>
          )}
          {imip.updateDiff && <div className="imip-diff">{imip.updateDiff}</div>}
          {imipConflicts && !imipConflicts.loading && (
            <div
              className={`imip-conflict-strip${imipConflicts.overlaps.length > 0 ? " is-conflict" : " is-free"}`}
              role="status"
            >
              <span className="imip-conflict-dot" aria-hidden="true" />
              {imipConflicts.overlaps.length > 0 ? (
                <span>
                  Conflicts with{" "}
                  <strong>{imipConflicts.overlaps[0]!.summary}</strong> (
                  {new Date(imipConflicts.overlaps[0]!.startUtc * 1000).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  –
                  {new Date(imipConflicts.overlaps[0]!.endUtc * 1000).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  )
                  {imipConflicts.overlaps.length > 1
                    ? ` +${imipConflicts.overlaps.length - 1} more`
                    : ""}
                </span>
              ) : (
                <span>
                  No conflicts on your calendar
                  {imipConflicts.adjacent ? ` · Back-to-back with ${imipConflicts.adjacent}` : ""}
                </span>
              )}
            </div>
          )}
          {(imip.method === "REQUEST" || imip.method === "PUBLISH") && (
            <div className="imip-actions">
              {(
                [
                  ["ACCEPTED", "Accept"],
                  ["TENTATIVE", "Maybe"],
                  ["DECLINED", "Decline"],
                ] as const
              ).map(([status, label]) => (
                <button
                  key={status}
                  type="button"
                  className={`btn${imip.currentPartstat === status ? " primary" : ""}`}
                  onClick={() => onRespondImip?.(Number(imip.messageId), status)}
                >
                  {label}
                </button>
              ))}
              {onViewInCalendar && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => onViewInCalendar(Number(imip.startUtc))}
                >
                  View in Calendar
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 10 §4 layer 3 — THE ISOLATED FRAME.
        *
        * ⚠⚠ `src`, never `srcDoc`. `srcDoc` would mean this document holds the
        * message markup as a string and hands it to the frame, which puts
        * attacker-chosen bytes through the application's own origin — the
        * origin that has `__TAURI__` on its window. With `src` the bytes go
        * from the core to the webview over a scheme this document cannot read.
        *
        * ⚠⚠ `sandbox="allow-same-origin"` and NOTHING ELSE, per 10 §4. Every
        * token absent from that string is a capability withheld:
        *   no allow-scripts        — nothing in a message runs
        *   no allow-forms          — nothing in a message submits
        *   no allow-popups         — nothing in a message opens a window
        *   no allow-top-navigation — a message cannot navigate the app away
        * Adding one of these is a security change. It will not look like one
        * in a diff, which is why they are listed here rather than implied by
        * the single token that IS present.
        *
        * ⚠ `key` is the message id, so React REPLACES the frame rather than
        * reusing it across a selection change. A reused frame keeps the
        * previous document alive until the new one loads, and the handler
        * would be answering for a message that is no longer displayed. */}
      {body?.error ? (
        <div className="body body-error">{body.error}</div>
      ) : body ? (
        <>
          {body.senderTrust?.status === "warning" && (
            <div className="trust-warn-bar" role="alert">
              <strong>⚠ Sender verification warning:</strong>{" "}
              <span>{body.senderTrust.summary}</span>
            </div>
          )}
          {body.remoteImages > 0 && (
            <div className="blocked" role="status">
              <Icon name="envelope" size={14} />
              <span className="blocked-n">
                {body.remoteAllowed
                  ? body.remoteImages === 1
                    ? "Loaded 1 remote image (sender allowed)"
                    : `Loaded ${body.remoteImages} remote images (sender allowed)`
                  : body.remoteImages === 1
                    ? "Blocked 1 remote image"
                    : `Blocked ${body.remoteImages} remote images`}
              </span>
              {(body.blockedTrackerCount ?? 0) > 0 && (
                <span className="tracker-shield-anchor">
                  <button
                    type="button"
                    className="tracker-shield-pill"
                    aria-expanded={trackerPopOpen}
                    onClick={() => setTrackerPopOpen((v) => !v)}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      <path d="M9 12l2 2 4-4" />
                    </svg>
                    <span>
                      Blocked {body.blockedTrackerCount} tracker
                      {body.blockedTrackerCount === 1 ? "" : "s"}
                    </span>
                  </button>
                  {trackerPopOpen && (
                    <div className="tracker-shield-pop" role="dialog" aria-label="Blocked trackers">
                      <div className="tracker-shield-pop-title">Tracking Shield</div>
                      <ul className="tracker-shield-domains">
                        {(body.trackerDomains ?? []).map((dom) => (
                          <li key={dom}>{dom}</li>
                        ))}
                      </ul>
                      <p className="tracker-shield-note">
                        Known tracking pixels stay blocked even when you allow images from this sender.
                      </p>
                    </div>
                  )}
                </span>
              )}
              {!body.remoteAllowed && body.senderAddr && (
                <button
                  type="button"
                  className="blocked-btn"
                  onClick={() =>
                    onAllowRemote?.(body.senderAddr!, body.senderDisplay || null)
                  }
                >
                  {/* Shows the name, stores the address. */}
                  Always load from {body.senderDisplay || body.senderAddr}
                </button>
              )}
            </div>
          )}
          {body.remoteImages === 0 && (body.blockedTrackerCount ?? 0) > 0 && (
            <div className="tracker-shield-bar" role="status">
              <span className="tracker-shield-anchor">
                <button
                  type="button"
                  className="tracker-shield-pill"
                  aria-expanded={trackerPopOpen}
                  onClick={() => setTrackerPopOpen((v) => !v)}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="M9 12l2 2 4-4" />
                  </svg>
                  <span>
                    Blocked {body.blockedTrackerCount} tracker
                    {body.blockedTrackerCount === 1 ? "" : "s"}
                  </span>
                </button>
                {trackerPopOpen && (
                  <div className="tracker-shield-pop" role="dialog" aria-label="Blocked trackers">
                    <div className="tracker-shield-pop-title">Tracking Shield</div>
                    <ul className="tracker-shield-domains">
                      {(body.trackerDomains ?? []).map((dom) => (
                        <li key={dom}>{dom}</li>
                      ))}
                    </ul>
                    <p className="tracker-shield-note">
                      Known tracking pixels stay blocked even when you allow images from this sender.
                    </p>
                  </div>
                )}
              </span>
            </div>
          )}
          {findOpen && storeBacked && (
            <div className="rp-find-bar" role="search" aria-label="Find in message">
              <Icon name="search" size={13} />
              <input
                ref={findInputRef}
                type="search"
                className="rp-find-input"
                placeholder="Find in message…"
                value={findQuery}
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  setFindQuery(val);
                  runFind(val, 0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    closeFind();
                  } else if (e.key === "Enter" && findQuery.trim()) {
                    e.preventDefault();
                    const nextIdx =
                      findCount > 0
                        ? e.shiftKey
                          ? (findIndex - 1 + findCount) % findCount
                          : (findIndex + 1) % findCount
                        : 0;
                    runFind(findQuery, nextIdx);
                  }
                }}
              />
              <span className="rp-find-count">
                {findQuery.trim()
                  ? findCount > 0
                    ? `${findIndex + 1} of ${findCount}`
                    : "No matches"
                  : ""}
              </span>
              <button
                type="button"
                className="rp-act-btn"
                disabled={findCount === 0}
                title="Previous match (Shift+Enter)"
                onClick={() => {
                  if (findCount === 0) return;
                  runFind(findQuery, (findIndex - 1 + findCount) % findCount);
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="rp-act-btn"
                disabled={findCount === 0}
                title="Next match (Enter)"
                onClick={() => {
                  if (findCount === 0) return;
                  runFind(findQuery, (findIndex + 1) % findCount);
                }}
              >
                ↓
              </button>
              <button
                type="button"
                className="rp-act-btn"
                title="Close find bar (Esc)"
                onClick={closeFind}
              >
                ×
              </button>
            </div>
          )}
          <iframe
            ref={frameRef}
            key={`${body.messageId}:${body.remoteAllowed ? "r1" : "r0"}:${findFrameUrl ?? body.frameUrl}:${readerTypo.fontFamily}:${readerTypo.lineHeight}:${readerTypo.width}`}
            className="body-frame"
            title="Message body"
            src={(() => {
              const base = (findFrameUrl ?? body.frameUrl).replace(/\/t-[a-z]+-[a-z]+-[a-z]+/, "");
              if (
                readerTypo.fontFamily === "system" &&
                readerTypo.lineHeight === "normal" &&
                readerTypo.width === "full"
              ) {
                return base;
              }
              const hashIdx = base.indexOf("#");
              const suffix = `/t-${readerTypo.fontFamily}-${readerTypo.lineHeight}-${readerTypo.width}`;
              return hashIdx >= 0
                ? `${base.slice(0, hashIdx)}${suffix}${base.slice(hashIdx)}`
                : `${base}${suffix}`;
            })()}
            style={zoom !== 100 ? { zoom: `${String(zoom)}%` } : undefined}
            sandbox="allow-same-origin"
            referrerPolicy="no-referrer"
          />
        </>
      ) : body === null ? (
        <div className="body body-error">
          No store to read this message from.
        </div>
      ) : (
        <div className="body body-loading">Loading…</div>
      )}

      {body?.attachments && body.attachments.length > 0 ? (
        <div className="chips" ref={attachmentsRef}>
          {body.attachments.filter((a) => a.downloaded).length >= 2 && onSaveAllAttachments && (
            <button
              type="button"
              className="btn save-all-btn"
              onClick={() => {
                const downloadedIds = body.attachments
                  .filter((a) => a.downloaded)
                  .map((a) => Number(a.partId));
                setSaveAllNote("");
                void onSaveAllAttachments(Number(body.messageId), downloadedIds)
                  .then(() => setSaveAllNote(`Saved ${downloadedIds.length} attachments`))
                  .catch((e) => setSaveAllNote(String(e)));
              }}
            >
              Save All ({body.attachments.filter((a) => a.downloaded).length})
            </button>
          )}
          {saveAllNote && <span className="rp-export-note">{saveAllNote}</span>}
          {body.attachments.map((a) => {
            const msgId = Number(body.messageId);
            const pId = Number(a.partId);
            const act = () => {
              if (!a.downloaded) return;
              if (onPreviewAttachment) onPreviewAttachment(msgId, pId);
              else if (onSaveAttachment) onSaveAttachment(msgId, pId);
              else onOpenAttachment?.(msgId, pId);
            };
            return (
              <div
                key={String(a.partId)}
                className="chip"
                role="button"
                tabIndex={0}
                title={
                  a.downloaded
                    ? onPreviewAttachment
                      ? "Quick Look preview (Space)"
                      : "Save attachment to Downloads"
                    : "Attachment not downloaded yet"
                }
                onClick={act}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    act();
                  }
                }}
              >
                <Icon name="paperclip" size={13} />
                <span className="chip-n">{a.filename}</span>
                <span className="chip-s">
                  {a.downloaded
                    ? formatSize(Number(a.sizeBytes))
                    : `${formatSize(Number(a.sizeBytes))} · not downloaded`}
                </span>
                {!a.downloaded && onDownloadAttachment && (
                  <button
                    type="button"
                    className="chip-act"
                    disabled={downloadingPartId === pId}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDownloadingPartId(pId);
                      setSaveAllNote("");
                      void onDownloadAttachment(msgId, pId)
                        .catch((err) => setSaveAllNote(String(err)))
                        .finally(() => setDownloadingPartId(null));
                    }}
                  >
                    {downloadingPartId === pId ? "Downloading…" : "Download"}
                  </button>
                )}
                {a.downloaded && onPreviewAttachment && (
                  <button
                    type="button"
                    className="chip-act"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPreviewAttachment(msgId, pId);
                    }}
                  >
                    Preview
                  </button>
                )}
                {a.downloaded && onSaveAttachment && (
                  <button
                    type="button"
                    className="chip-act"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSaveAttachment(msgId, pId);
                    }}
                  >
                    Save
                  </button>
                )}
                {a.downloaded && amCfg?.connected && (
                  <button
                    type="button"
                    className="chip-act"
                    title="Send to Amalgative Plan Room, Draft Space, or Signing Request"
                    onClick={(e) => {
                      e.stopPropagation();
                      const lower = a.filename.toLowerCase();
                      const defaultKind: "planroom" | "draft_space" | "sign_request" =
                        lower.endsWith(".dxf") || lower.endsWith(".dwg") ? "draft_space" : "planroom";
                      setDestKind(defaultKind);
                      setSaveAttPart({ partId: pId, filename: a.filename });
                      setAmNote("");
                      void amalgativeListDestinations()
                        .then((d) => {
                          setDests(d);
                          const list = defaultKind === "draft_space" ? d.draftSpaces : d.planrooms;
                          setDestId(list[0]?.id ?? "");
                        })
                        .catch((err) => setAmNote(String(err)));
                    }}
                  >
                    Amalgative
                  </button>
                )}
                {a.downloaded && onOpenAttachment && (
                  <button
                    type="button"
                    className="chip-act"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenAttachment(msgId, pId);
                    }}
                  >
                    Open
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : m.files?.length ? (
        <div className="chips">
          {m.files.map((f) => (
            <div key={f.name} className="chip" role="button" tabIndex={0}>
              <Icon name="paperclip" size={13} />
              <span className="chip-n">{f.name}</span>
              <span className="chip-s">{f.size}</span>
            </div>
          ))}
        </div>
      ) : null}

      {onQuickReply && body && !body.error && (() => {
        const countAddrs = (raw: string | null | undefined): number => {
          if (!raw || !raw.trim()) return 0;
          try {
            const parsed = JSON.parse(raw) as unknown;
            if (Array.isArray(parsed)) return parsed.length;
          } catch {
            // fallback comma-separated
          }
          return raw.split(",").map((s) => s.trim()).filter(Boolean).length;
        };
        const hasMultipleRecipients = countAddrs(body.toAddrs) + countAddrs(body.ccAddrs) > 1;
        const replyTarget = body.senderDisplay || body.senderAddr || m.from.name || m.from.addr;
        const lineCount = quickText.split("\n").length;
        const expanded = quickFocused || quickText.length > 0 || quickExtraOpen;
        const rows = expanded ? Math.min(6, Math.max(2, lineCount)) : 1;
        const senderOptions: { key: string; accountId: number; email: string; label: string }[] = [];
        for (const acct of replyAccounts ?? []) {
          senderOptions.push({
            key: `${acct.id}:${acct.email}`,
            accountId: acct.id,
            email: acct.email,
            label: acct.email,
          });
          for (const alias of getAccountAliases(String(acct.id))) {
            if (alias.email && alias.email.toLowerCase() !== acct.email.toLowerCase()) {
              senderOptions.push({
                key: `${acct.id}:${alias.email}`,
                accountId: acct.id,
                email: alias.email,
                label: alias.name ? `${alias.name} <${alias.email}>` : alias.email,
              });
            }
          }
        }
        const threadFromKey = String(m.parent ?? m.id);
        let rememberedFromKey = "";
        try {
          const mapRaw = localStorage.getItem("lm-mail:thread-from");
          if (mapRaw) {
            const parsed = JSON.parse(mapRaw) as Record<string, string>;
            if (typeof parsed[threadFromKey] === "string") {
              rememberedFromKey = parsed[threadFromKey]!;
            }
          }
        } catch {
          rememberedFromKey = "";
        }
        const activeSenderOpt =
          senderOptions.find((o) => o.key === quickFromKey) ??
          (rememberedFromKey
            ? senderOptions.find((o) => o.key === rememberedFromKey)
            : undefined) ??
          senderOptions.find(
            (o) =>
              m.accountId !== undefined &&
              o.accountId === m.accountId &&
              o.email.toLowerCase() === (body.accountEmail ?? "").toLowerCase(),
          ) ??
          senderOptions.find((o) => m.accountId !== undefined && o.accountId === m.accountId);
        const parseExtraAddrs = (raw: string): string[] =>
          raw
            .split(/[,\n;]/)
            .map((s) => s.trim())
            .filter(Boolean);
        const submitQuickReply = () => {
          if (!quickText.trim() || quickSending) return;
          setQuickSending(true);
          const ccList = quickCc.trim() ? parseExtraAddrs(quickCc) : undefined;
          const bccList = quickBcc.trim() ? parseExtraAddrs(quickBcc) : undefined;
          const opts =
            activeSenderOpt || ccList || bccList
              ? {
                  ...(activeSenderOpt
                    ? { accountId: activeSenderOpt.accountId, fromEmail: activeSenderOpt.email }
                    : {}),
                  ...(ccList ? { cc: ccList } : {}),
                  ...(bccList ? { bcc: bccList } : {}),
                }
              : undefined;
          void onQuickReply(Number(body.messageId), quickText, quickMode, opts)
            .then(() => {
              setQuickText("");
              setQuickCc("");
              setQuickBcc("");
              setQuickExtraOpen(false);
              setQuickFocused(false);
            })
            .finally(() => setQuickSending(false));
        };
        return (
          <div className={`quick-reply${expanded ? " is-expanded" : ""}`} role="region" aria-label="Quick reply">
            <div className="quick-reply-head">
              <div className="quick-reply-modes" role="tablist" aria-label="Reply mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickMode === "reply"}
                  className={`quick-reply-mode${quickMode === "reply" ? " active" : ""}`}
                  onClick={() => {
                    setQuickMode("reply");
                    quickAreaRef.current?.focus();
                  }}
                >
                  <Icon name="reply" size={12} />
                  <span>Reply</span>
                </button>
                {hasMultipleRecipients && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={quickMode === "reply_all"}
                    className={`quick-reply-mode${quickMode === "reply_all" ? " active" : ""}`}
                    onClick={() => {
                      setQuickMode("reply_all");
                      quickAreaRef.current?.focus();
                    }}
                  >
                    <Icon name="replyAll" size={12} />
                    <span>Reply All</span>
                  </button>
                )}
              </div>
              <span className="quick-reply-target" title={replyTarget}>
                {quickMode === "reply_all" ? "Replying to all" : `Replying to ${replyTarget}`}
              </span>
              {expanded && senderOptions.length > 1 && (
                <select
                  className="quick-reply-from"
                  aria-label="Send reply from"
                  value={activeSenderOpt?.key ?? senderOptions[0]!.key}
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const nextKey = e.currentTarget.value;
                    setQuickFromKey(nextKey);
                    try {
                      const raw = localStorage.getItem("lm-mail:thread-from");
                      const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
                      map[threadFromKey] = nextKey;
                      const keys = Object.keys(map);
                      if (keys.length > 200) {
                        for (const k of keys.slice(0, keys.length - 200)) delete map[k];
                      }
                      localStorage.setItem("lm-mail:thread-from", JSON.stringify(map));
                    } catch {
                      // ignore storage errors
                    }
                  }}
                >
                  {senderOptions.map((o) => (
                    <option key={o.key} value={o.key}>
                      From: {o.label}
                    </option>
                  ))}
                </select>
              )}
              {expanded && (
                <button
                  type="button"
                  className={`quick-reply-expand${quickExtraOpen ? " is-active" : ""}`}
                  title="Add CC or BCC recipients"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setQuickExtraOpen((v) => !v)}
                >
                  <span>CC/BCC</span>
                </button>
              )}
              {onPopOutReply && (
                <button
                  type="button"
                  className="quick-reply-expand"
                  title="Expand to Composer"
                  onClick={() => {
                    onPopOutReply(Number(body.messageId), quickText, quickMode);
                    setQuickText("");
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="15 3 21 3 21 9" />
                    <polyline points="9 21 3 21 3 15" />
                    <line x1="21" y1="3" x2="14" y2="10" />
                    <line x1="3" y1="21" x2="10" y2="14" />
                  </svg>
                  <span>Expand</span>
                </button>
              )}
            </div>
            {expanded && quickExtraOpen && (
              <div className="quick-reply-extra">
                <input
                  type="text"
                  className="quick-reply-addr-input"
                  aria-label="Quick reply CC"
                  placeholder="CC: comma-separated emails…"
                  value={quickCc}
                  onFocus={() => setQuickFocused(true)}
                  onChange={(e) => setQuickCc(e.currentTarget.value)}
                />
                <input
                  type="text"
                  className="quick-reply-addr-input"
                  aria-label="Quick reply BCC"
                  placeholder="BCC: comma-separated emails…"
                  value={quickBcc}
                  onFocus={() => setQuickFocused(true)}
                  onChange={(e) => setQuickBcc(e.currentTarget.value)}
                />
              </div>
            )}
            {expanded && (
              <div className="quick-reply-chips" role="group" aria-label="Quick reply snippets">
                {storeBacked && (
                  <button
                    type="button"
                    className="tasks-chip"
                    title="Insert free 30-minute times from your calendar"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const nowMs = Date.now();
                      const nowSec = Math.floor(nowMs / 1000);
                      void loadOccurrences(nowSec, nowSec + 7 * 86400).then((occs) => {
                        const slots = computeFreeSlots(occs ?? [], nowMs, 30, 3, 2);
                        if (slots.length === 0) return;
                        const text = formatAvailabilityText(slots);
                        setQuickText((prev) => (prev.trim() ? `${prev.trim()}\n\n${text}` : text));
                        quickAreaRef.current?.focus();
                      });
                    }}
                  >
                    + Free Times
                  </button>
                )}
                {quickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="tasks-chip"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setQuickText((prev) => (prev.trim() ? `${prev.trim()} ${chip}` : chip));
                      quickAreaRef.current?.focus();
                    }}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={quickAreaRef}
              rows={rows}
              placeholder={
                quickMode === "reply_all"
                  ? `Quick reply all… (${fmtKeyCombo("Mod+Enter")} to send)`
                  : `Quick reply… (${fmtKeyCombo("Mod+Enter")} to send)`
              }
              value={quickText}
              onFocus={() => setQuickFocused(true)}
              onBlur={() => setQuickFocused(false)}
              onChange={(e) => setQuickText(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.blur();
                  return;
                }
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && quickText.trim() && !quickSending) {
                  e.preventDefault();
                  submitQuickReply();
                }
              }}
            />
            {expanded && (
              <div className="quick-reply-foot">
                <span className="quick-reply-hint">
                  {fmtKeyCombo("Mod+Enter")} to send · Queued with Undo Send
                </span>
                <div className="quick-reply-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!quickText.trim() || quickSending}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={submitQuickReply}
                  >
                    {quickSending ? "Sending…" : "Send"}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {linksOpen && (
        <div
          className="sheet-scrim"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect Links"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLinksOpen(false);
          }}
        >
          <div className="sheet">
            <div className="sheet-head">
              <h2>Inspect Links ({inspectedLinks.length})</h2>
              <button
                type="button"
                className="sheet-close"
                aria-label="Close Inspect Links"
                onClick={() => setLinksOpen(false)}
              >
                Done
              </button>
            </div>
            <div style={{ padding: 14, maxHeight: "65vh", overflowY: "auto" }}>
              {linksBusy ? (
                <p className="prefs-note">Scanning links…</p>
              ) : inspectedLinks.length === 0 ? (
                <p className="prefs-note">No links found in this message.</p>
              ) : (
                <div className="rp-links-list">
                  {inspectedLinks.map((lk) => (
                    <div key={lk.href} className={`rp-link-row${lk.mismatch ? " is-mismatch" : ""}`}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, display: "flex", gap: 6, alignItems: "center" }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {lk.text}
                          </span>
                          {lk.mismatch && <span className="rp-link-mismatch">Mismatch</span>}
                        </div>
                        <div className="rp-link-href" title={lk.href}>
                          {lk.href}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void navigator.clipboard?.writeText(lk.href)}
                      >
                        Copy
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {cleanupOpen && onCleanupSender && (
        <div
          className="sheet-scrim"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cleanupBusy) setCleanupOpen(false);
          }}
        >
          <div className="sheet cleanup-sheet" role="dialog" aria-modal="true" aria-label="Clean up sender">
            <div className="sheet-head">
              <h2>Clean Up Sender</h2>
              <span
                className="sheet-close"
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (!cleanupBusy) setCleanupOpen(false);
                }}
              >
                Close
              </span>
            </div>
            <div className="cleanup-body">
              <div className="cleanup-scope-row">
                <button
                  type="button"
                  className={`btn${!cleanupDomain ? " primary" : ""}`}
                  onClick={() => {
                    setCleanupDomain(false);
                    setCleanupLoading(true);
                    setCleanupErr("");
                    void previewSenderCleanup(cleanupAddr, false)
                      .then(setCleanupPreview)
                      .catch((e) => setCleanupErr(String(e)))
                      .finally(() => setCleanupLoading(false));
                  }}
                >
                  Exact: {cleanupAddr}
                </button>
                <button
                  type="button"
                  className={`btn${cleanupDomain ? " primary" : ""}`}
                  onClick={() => {
                    setCleanupDomain(true);
                    setCleanupLoading(true);
                    setCleanupErr("");
                    void previewSenderCleanup(cleanupAddr, true)
                      .then(setCleanupPreview)
                      .catch((e) => setCleanupErr(String(e)))
                      .finally(() => setCleanupLoading(false));
                  }}
                >
                  Domain: @{cleanupAddr.split("@")[1] ?? cleanupAddr}
                </button>
              </div>
              {cleanupLoading ? (
                <div className="cleanup-note">Scanning mailbox folders…</div>
              ) : cleanupPreview ? (
                <>
                  <div className="cleanup-summary">
                    Found <strong>{cleanupPreview.count}</strong> message
                    {cleanupPreview.count === 1 ? "" : "s"} matching <code>{cleanupPreview.pattern}</code>
                  </div>
                  {cleanupPreview.folders.length > 0 && (
                    <div className="cleanup-folders">
                      {cleanupPreview.folders.map((f) => (
                        <span key={f.mailboxId} className="task-pill">
                          {f.mailboxName}: {f.count}
                        </span>
                      ))}
                    </div>
                  )}
                  <label className="cleanup-rule-chk">
                    <input
                      type="checkbox"
                      checked={cleanupCreateRule}
                      onChange={(e) => setCleanupCreateRule(e.currentTarget.checked)}
                    />
                    <span>Also create a rule for future mail from {cleanupPreview.pattern}</span>
                  </label>
                  <div className="cleanup-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={cleanupBusy || cleanupPreview.count === 0}
                      onClick={() => {
                        setCleanupBusy(true);
                        setCleanupErr("");
                        void onCleanupSender({
                          action: "archive",
                          messageIds: cleanupPreview.messageIds,
                          pattern: cleanupPreview.pattern,
                          matchDomain: cleanupPreview.matchDomain,
                          createRule: cleanupCreateRule,
                        })
                          .then(() => setCleanupOpen(false))
                          .catch((e) => setCleanupErr(String(e)))
                          .finally(() => setCleanupBusy(false));
                      }}
                    >
                      Archive All ({cleanupPreview.count})
                    </button>
                    {moveTargets && moveTargets.length > 0 && (
                      <div className="cleanup-move-group">
                        <select
                          className="tasks-select"
                          value={cleanupMoveId}
                          onChange={(e) => setCleanupMoveId(e.currentTarget.value)}
                        >
                          {moveTargets.map((t) => (
                            <option key={t.id} value={String(t.id)}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn"
                          disabled={cleanupBusy || cleanupPreview.count === 0 || !cleanupMoveId}
                          onClick={() => {
                            setCleanupBusy(true);
                            setCleanupErr("");
                            void onCleanupSender({
                              action: "move",
                              messageIds: cleanupPreview.messageIds,
                              pattern: cleanupPreview.pattern,
                              matchDomain: cleanupPreview.matchDomain,
                              destMailboxId: Number(cleanupMoveId),
                              createRule: cleanupCreateRule,
                            })
                              .then(() => setCleanupOpen(false))
                              .catch((e) => setCleanupErr(String(e)))
                              .finally(() => setCleanupBusy(false));
                          }}
                        >
                          Move All
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn danger"
                      disabled={cleanupBusy || cleanupPreview.count === 0}
                      onClick={() => {
                        setCleanupBusy(true);
                        setCleanupErr("");
                        void onCleanupSender({
                          action: "delete",
                          messageIds: cleanupPreview.messageIds,
                          pattern: cleanupPreview.pattern,
                          matchDomain: cleanupPreview.matchDomain,
                          createRule: cleanupCreateRule,
                        })
                          .then(() => setCleanupOpen(false))
                          .catch((e) => setCleanupErr(String(e)))
                          .finally(() => setCleanupBusy(false));
                      }}
                    >
                      Delete All
                    </button>
                  </div>
                </>
              ) : null}
              {cleanupErr && <div className="tasks-error">{cleanupErr}</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
