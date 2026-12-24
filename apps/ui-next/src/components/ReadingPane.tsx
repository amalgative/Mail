import { useEffect, useRef, useState } from "react";
import type { Message } from "../lib/types";
import type { MessageBody } from "../ipc/MessageBody";
import type { ImipInvite } from "../ipc/ImipInvite";
import type { ThreadMember } from "../ipc/ThreadMember";
import { parseParties, partyLabel, type HeaderAddressMode } from "../lib/format";
import { FLAG_COLOURS, flagColourHex } from "../lib/flags";
import { getReaderZoomPref, isMdnHandled, markMdnHandled, setReaderZoomPref, type MailTag } from "../lib/prefs";
import {
  amalgativeFileToProject,
  amalgativeGetConfig,
  amalgativeListCloudProjects,
  amalgativeListDestinations,
  amalgativeListFiledForMessage,
  amalgativeSaveAttachment,
  decryptMessageCrypto,
  findInMessage,
  openAmalgativeUri,
  sendReadReceipt,
  verifyMessageCrypto,
  type AmalgativeConfigDto,
  type AmalgativeDestinationsDto,
  type AmalgativeFiledThreadDto,
  type AmalgativeProjectDto,
  type CryptoDecryptResult,
  type CryptoVerifyResult,
} from "../lib/store";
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
  readonly onQuickReply?: (messageId: number, text: string) => Promise<void>;
  readonly onPopOutReply?: (messageId: number, text: string) => void;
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
  { icon: "envelope", label: "Mark as Read", key: "read" },
  { icon: "flag", label: "Flag", key: "flag" },
] as const;

export function ReadingPane({
  messages, selection, showAddresses, headerOpen: open, onToggleHeader,
  body, imip, onAllowRemote, onRespondImip, onViewInCalendar, onArchive, onDelete, onMarkRead, onToggleFlag,
  onSetFlagColour, onBlockSender, onUnsubscribe, onOneClickUnsubscribe, threadMembers, activeThreadMsgId, onSelectThreadMessage,
  isJunkMailbox = false, onMarkNotJunk,
  onSnooze, onSetFollowUp, onMoveTo, moveTargets,
  onSaveAttachment, onSaveAllAttachments, onOpenAttachment, onDownloadAttachment, onQuickReply, onPopOutReply, onReply, onReplyAll, onForward, onExportEml, onViewSource,
  onPreviewAttachment, onForwardAsAttachment, onCreateEventFromMessage, onAddToTasks, darkTheme = true, darkMessages = false, onToggleDarkMessages, headerAddressMode, compactMsgButtons = false, onToggleCompactMsgButtons, showAccountBadge = false, findOpenTick = 0, onCreateRuleFromMessage, onFilterFromSender, onComposeToAddr, onAddContactFromSender, contactLookup, storeBacked,
  isMuted, onToggleMuteThread, mailTags, activeTagIds, onToggleTag,
}: Props) {
  const [zoom, setZoom] = useState<number>(() => getReaderZoomPref());
  const [exportNote, setExportNote] = useState<string>("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozeCustom, setSnoozeCustom] = useState("");
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [tagPopOpen, setTagPopOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const [mdnTick, setMdnTick] = useState(0);
  const [mdnStatus, setMdnStatus] = useState("");
  const [senderPopOpen, setSenderPopOpen] = useState(false);
  const [senderNote, setSenderNote] = useState("");
  const [trustPopOpen, setTrustPopOpen] = useState(false);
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
  const [quickSending, setQuickSending] = useState(false);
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
  }, [body?.messageId]);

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
    <div className="rp-snooze-pop rp-flag-pop" role="menu" aria-label="Flag colour">
      <div className="flag-swatch-row">
        {FLAG_COLOURS.map((fc) => (
          <button
            key={fc.mask}
            type="button"
            className="flag-swatch"
            title={fc.name}
            aria-label={`${fc.name} flag`}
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
                    : b.key === "read"
                      ? onMarkRead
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
            {onSetFlagColour && (
              <div className="rp-pop-anchor">
                <div
                  className="bulk-btn"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSnoozeOpen(false);
                    setMoveOpen(false);
                    setFlagOpen((v) => !v);
                  }}
                >
                  <Icon name="flag" size={15} />
                  <span>Colour</span>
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
          </div>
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
                  </div>
                  {senderNote && <div className="sc-note">{senderNote}</div>}
                </div>
              );
            })()}
          </div>
          {resolvedTo.length > 0 && (
            <div className="to">
              To: {resolvedTo.map((t) => partyLabel(t, activeAddrMode)).join(", ")}
            </div>
          )}
        </div>
        {showAccountBadge && body?.accountEmail && (
          <span
            className="rp-acct-pill"
            title={`Received by ${body.accountName ? `${body.accountName} (${body.accountEmail})` : body.accountEmail}`}
          >
            {body.accountEmail.includes("@")
              ? body.accountEmail.split("@")[1]
              : body.accountEmail}
          </span>
        )}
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
                    {[
                      { label: "1d", days: 1 },
                      { label: "3d", days: 3 },
                      { label: "7d", days: 7 },
                    ].map((opt) => (
                      <button
                        key={opt.days}
                        type="button"
                        className="rp-more-pill"
                        onClick={() => {
                          setMoreOpen(false);
                          onSetFollowUp(Number(m.id), Math.floor(Date.now() / 1000) + opt.days * 86400);
                        }}
                      >
                        {opt.label}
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
                    try {
                      frameRef.current?.contentWindow?.print();
                    } catch {
                      window.print();
                    }
                  }}
                >
                  Print
                </button>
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
              title="Find in message (Ctrl+Shift+F)"
              data-tip="Find (Ctrl+Shift+F)"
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

      {(body?.unsubscribeUrl || body?.unsubscribeMailto) && (onUnsubscribe || onOneClickUnsubscribe) && (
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

      {body?.readReceiptTo && mdnTick >= 0 && !isMdnHandled(Number(body.messageId)) && (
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

      {threadMembers && threadMembers.length > 1 && onSelectThreadMessage && (
        <div className="thread-strip" role="list" aria-label="Conversation messages">
          <span className="thread-strip-label">{threadMembers.length} messages in conversation</span>
          <div className="thread-strip-cards">
            {threadMembers.map((tm) => {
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
                  {!isActive && tm.preview && (
                    <span className="thread-card-prev">{tm.preview}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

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
                {/* ⚠⚠ THE NOTICE STAYS UP AFTER CONSENT, and only its wording
                  * changes. It used to disappear — the core zeroed the count
                  * when the sender was allowlisted — so clicking "Always load
                  * from <sender>" removed the warning while `serve_remote`
                  * still resolved to nothing. The button looked like it had
                  * worked and no image ever appeared.
                  *
                  * ⚠ Pluralised in both branches. "1 remote images" is the
                  * kind of detail that reads as carelessness everywhere else
                  * in the app. */}
                {body.remoteAllowed
                  ? body.remoteImages === 1
                    ? "Loaded 1 remote image (sender allowed)"
                    : `Loaded ${body.remoteImages} remote images (sender allowed)`
                  : body.remoteImages === 1
                    ? "Blocked 1 remote image"
                    : `Blocked ${body.remoteImages} remote images`}
              </span>
              {/* ⚠ No "Load once" button. 10 §4 gives Load and "Always load
                * from <sender>"; a one-shot load needs the same fetch path
                * that does not exist yet, so offering it would be a control
                * that silently does nothing. Only the durable decision is
                * offered, and it is honest about what it records. */}
              {/* ⚠ No button once consent is recorded. Offering it again
                * would invite the user to re-grant something already granted
                * in the hope of a different outcome. */}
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
            key={`${body.messageId}:${body.remoteAllowed ? "r1" : "r0"}:${findFrameUrl ?? body.frameUrl}`}
            className="body-frame"
            title="Message body"
            src={findFrameUrl ?? body.frameUrl}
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
        <div className="chips">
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

      {onQuickReply && body && !body.error && (
        <div className="quick-reply" role="region" aria-label="Quick reply">
          <textarea
            rows={2}
            placeholder="Quick reply… (Ctrl+Enter to send)"
            value={quickText}
            onChange={(e) => setQuickText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && quickText.trim() && !quickSending) {
                e.preventDefault();
                setQuickSending(true);
                void onQuickReply(Number(body.messageId), quickText)
                  .then(() => setQuickText(""))
                  .finally(() => setQuickSending(false));
              }
            }}
          />
          <div className="quick-reply-actions">
            {onPopOutReply && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onPopOutReply(Number(body.messageId), quickText);
                  setQuickText("");
                }}
              >
                Pop out
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={!quickText.trim() || quickSending}
              onClick={() => {
                if (!quickText.trim() || quickSending) return;
                setQuickSending(true);
                void onQuickReply(Number(body.messageId), quickText)
                  .then(() => setQuickText(""))
                  .finally(() => setQuickSending(false));
              }}
            >
              {quickSending ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
