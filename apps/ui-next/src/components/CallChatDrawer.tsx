import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { ContactInfo } from "../ipc/ContactInfo";
import {
  chatMatrixConnect,
  chatMatrixDisconnect,
  chatMatrixGetConfig,
  chatMatrixListRooms,
  chatMatrixRoomFeed,
  chatMatrixSendMessage,
  chatTeamsChatFeed,
  chatTeamsListChats,
  chatTeamsSendMessage,
  chatWebhookDelete,
  chatWebhookList,
  chatWebhookSave,
  chatWebhookSend,
  loadContacts,
  type MatrixConfigDto,
  type PassthroughMemberDto,
  type PassthroughMessageDto,
  type PassthroughRoomDto,
  type TeamsChatListDto,
  type WebhookChannelDto,
} from "../lib/store";
import {
  buildChatUrl,
  buildVideoCallUrl,
  deleteSavedCallRoom,
  getContactCallPref,
  getVideoCustomBasePref,
  getVideoProviderPref,
  launchExternalCall,
  listSavedCallRooms,
  saveCallRoom,
  VIDEO_CALL_PROVIDERS,
  videoProviderLabel,
  type SavedCallRoom,
  type VideoCallProvider,
} from "../lib/videoCall";
import { Icon } from "./Icon";

export interface UpcomingMeeting {
  readonly eventId: number;
  readonly summary: string;
  readonly startUtc: number;
  readonly endUtc: number;
  readonly location?: string | null;
  readonly url: string;
  readonly label: string;
  readonly attendees?: readonly string[];
}

export interface InboxMeetingLink {
  readonly messageId: number;
  readonly subject: string;
  readonly sender: string;
  readonly url: string;
  readonly label: string;
}

export interface CallChatDrawerProps {
  readonly variant?: "drawer" | "workspace";
  readonly showRail?: boolean;
  readonly searchQuery?: string;
  readonly newCallTick?: number;
  readonly onConsumedNewCall?: () => void;
  readonly onOpenFullView?: () => void;
  readonly onClose?: () => void;
  readonly onEmailInvite?: (subject: string, body: string, to?: readonly string[]) => void;
  readonly onComposeTo?: (email: string) => void;
  readonly onOpenEmailRef?: (uri: string) => void;
  readonly onUnreadCountChange?: (unread: number) => void;
  readonly activeSender?: { readonly name: string; readonly email: string } | null;
  readonly activeEmailRef?: string | null;
  readonly accounts?: readonly AccountStatus[];
  readonly inboxMeetingLinks?: readonly InboxMeetingLink[];
  readonly upcomingMeetings: readonly UpcomingMeeting[];
  readonly refreshTick?: number;
}

type GroupId = "dm" | "matrix" | "webhooks" | `teams:${number}` | `org:${string}`;
type ConnectTab = "matrix" | "webhook" | "room";

const MUTED_SENDERS_KEY = "lm-mail:chat-muted-senders";

function loadMutedSenders(): string[] {
  try {
    const raw = localStorage.getItem(MUTED_SENDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveMutedSenders(list: readonly string[]): void {
  try {
    localStorage.setItem(MUTED_SENDERS_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

function formatMeetingCountdown(m: UpcomingMeeting, nowSec: number): {
  text: string;
  live: boolean;
} {
  if (nowSec >= m.startUtc && nowSec <= m.endUtc) {
    return { text: "Live now", live: true };
  }
  const diffMin = Math.round((m.startUtc - nowSec) / 60);
  if (diffMin > 0 && diffMin <= 90) {
    return { text: `In ${diffMin}m`, live: false };
  }
  const dt = new Date(m.startUtc * 1000);
  return {
    text: dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    live: false,
  };
}

function initialsOf(name: string): string {
  const parts = name
    .trim()
    .split(/[\s@._-]+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

function webhookProviderLabel(kind: string): string {
  switch (kind) {
    case "discord":
      return "Discord";
    case "slack":
      return "Slack";
    case "teams":
      return "Microsoft Teams";
    case "google_chat":
      return "Google Chat";
    default:
      return "Webhook";
  }
}

export function CallChatDrawer({
  variant = "drawer",
  showRail = true,
  searchQuery = "",
  newCallTick = 0,
  onConsumedNewCall,
  onOpenFullView,
  onClose,
  onEmailInvite,
  onComposeTo,
  onOpenEmailRef,
  onUnreadCountChange,
  activeSender,
  activeEmailRef = null,
  accounts = [],
  inboxMeetingLinks = [],
  upcomingMeetings,
  refreshTick = 0,
}: CallChatDrawerProps) {
  const topicInputRef = useRef<HTMLInputElement>(null);
  const [topic, setTopic] = useState("");
  const [provider, setProvider] = useState<VideoCallProvider>(() => getVideoProviderPref());
  const [customBase, setCustomBase] = useState<string>(() => getVideoCustomBasePref());
  const [, setPrefTick] = useState(0);
  const [rooms, setRooms] = useState<SavedCallRoom[]>(() => listSavedCallRooms());
  const [notice, setNotice] = useState("");
  const [contacts, setContacts] = useState<readonly ContactInfo[]>([]);
  const [contactQuery, setContactQuery] = useState("");
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  // Pass-through state (Matrix BYO, Microsoft Teams Graph, Outbound Webhooks)
  const [matrixCfg, setMatrixCfg] = useState<MatrixConfigDto>({
    homeserverUrl: "",
    userId: "",
    connected: false,
  });
  const [matrixRooms, setMatrixRooms] = useState<readonly PassthroughRoomDto[]>([]);
  const [webhooks, setWebhooks] = useState<readonly WebhookChannelDto[]>([]);
  const [teamsByAccount, setTeamsByAccount] = useState<Record<number, TeamsChatListDto>>({});

  // 4-column Discord workspace navigation
  const [activeGroup, setActiveGroup] = useState<GroupId>("dm");
  const [selectedRoomId, setSelectedRoomId] = useState<string>("");
  const [peopleOpen, setPeopleOpen] = useState(true);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectTab, setConnectTab] = useState<ConnectTab>("matrix");

  // Active room feed & composer
  const [feedMessages, setFeedMessages] = useState<readonly PassthroughMessageDto[]>([]);
  const [feedMembers, setFeedMembers] = useState<readonly PassthroughMemberDto[]>([]);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedErr, setFeedErr] = useState("");
  const [composerText, setComposerText] = useState("");
  const [attachEmailLink, setAttachEmailLink] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [webhookLog, setWebhookLog] = useState<
    Record<string, Array<{ id: string; text: string; createdAt: number; emailRef: string | null }>>
  >({});

  // Local per-sender mute (Guideline 1.2 local moderation — zero server UGC)
  const [mutedSenders, setMutedSenders] = useState<string[]>(() => loadMutedSenders());
  const [showMutedInFeed, setShowMutedInFeed] = useState(false);

  // Connect / Add form states
  const [mxHomeserver, setMxHomeserver] = useState("");
  const [mxIdent, setMxIdent] = useState("");
  const [mxPassword, setMxPassword] = useState("");
  const [mxBusy, setMxBusy] = useState(false);
  const [mxErr, setMxErr] = useState("");

  const [whName, setWhName] = useState("");
  const [whKind, setWhKind] = useState<"discord" | "slack" | "teams" | "google_chat">("discord");
  const [whUrl, setWhUrl] = useState("");
  const [whOpenUrl, setWhOpenUrl] = useState("");
  const [whBusy, setWhBusy] = useState(false);
  const [whErr, setWhErr] = useState("");

  const [roomName, setRoomName] = useState("");
  const [roomUrl, setRoomUrl] = useState("");
  const [roomKind, setRoomKind] = useState<"call" | "chat">("call");
  const [roomErr, setRoomErr] = useState("");
  const [drawerAddOpen, setDrawerAddOpen] = useState(false);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? "" : prev));
    }, 2800);
  }, []);

  const copyText = useCallback(
    (text: string, label = "Link copied.") => {
      void navigator.clipboard
        ?.writeText(text)
        .then(() => flashNotice(label))
        .catch(() => flashNotice("Could not copy link."));
    },
    [flashNotice],
  );

  // Clear unread badge in pass-through mode (we don't poll remote chat servers in background)
  useEffect(() => {
    onUnreadCountChange?.(0);
  }, [onUnreadCountChange]);

  const reloadPassthrough = useCallback(async () => {
    try {
      const [cfg, whs] = await Promise.all([chatMatrixGetConfig(), chatWebhookList()]);
      setMatrixCfg(cfg);
      setWebhooks(whs);
      if (cfg.connected) {
        try {
          const rms = await chatMatrixListRooms();
          setMatrixRooms(rms);
        } catch (e) {
          setFeedErr(String(e));
        }
      } else {
        setMatrixRooms([]);
      }
    } catch {
      // ignore outside Tauri
    }
  }, []);

  useEffect(() => {
    void reloadPassthrough();
  }, [refreshTick, reloadPassthrough]);

  // Microsoft accounts for optional Teams pass-through
  const microsoftAccounts = useMemo(
    () =>
      accounts.filter((a) => {
        if (!a.enabled) return false;
        const em = a.email.toLowerCase();
        return (
          em.endsWith("@outlook.com") ||
          em.endsWith("@hotmail.com") ||
          em.endsWith("@live.com") ||
          em.endsWith("@msn.com") ||
          em.includes(".onmicrosoft.com") ||
          em.includes("@amalgative.com")
        );
      }),
    [accounts],
  );

  // Contact / organization groups for Col 1 rail
  const orgGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of contacts) {
      const org = (c.organization ?? "").trim();
      if (!org) continue;
      counts.set(org, (counts.get(org) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([name, count]) => ({ name, count }));
  }, [contacts]);

  // Load Teams chats when a Teams group is selected
  useEffect(() => {
    if (!activeGroup.startsWith("teams:")) return;
    const accountId = Number(activeGroup.slice("teams:".length));
    if (!Number.isFinite(accountId)) return;
    let live = true;
    setFeedErr("");
    void chatTeamsListChats(accountId)
      .then((res) => {
        if (!live) return;
        setTeamsByAccount((prev) => ({ ...prev, [accountId]: res }));
        if (res.chats.length > 0) {
          setSelectedRoomId((prev) =>
            prev && res.chats.some((c) => c.id === prev) ? prev : res.chats[0]!.id,
          );
        }
      })
      .catch((e) => {
        if (live) setFeedErr(String(e));
      });
    return () => {
      live = false;
    };
  }, [activeGroup]);

  // Auto-select first room when switching to Matrix or Webhooks
  useEffect(() => {
    if (activeGroup === "matrix") {
      setSelectedRoomId((prev) =>
        prev && matrixRooms.some((r) => r.id === prev) ? prev : (matrixRooms[0]?.id ?? ""),
      );
    } else if (activeGroup === "webhooks") {
      setSelectedRoomId((prev) =>
        prev && webhooks.some((w) => w.id === prev) ? prev : (webhooks[0]?.id ?? ""),
      );
    }
  }, [activeGroup, matrixRooms, webhooks]);

  // Load Matrix or Teams room feed
  const refreshActiveFeed = useCallback(async () => {
    if (activeGroup === "matrix" && matrixCfg.connected && selectedRoomId) {
      setFeedLoading(true);
      setFeedErr("");
      try {
        const feed = await chatMatrixRoomFeed(selectedRoomId, 40);
        setFeedMessages(feed.messages);
        setFeedMembers(feed.members);
      } catch (e) {
        setFeedErr(String(e));
      } finally {
        setFeedLoading(false);
      }
      return;
    }
    if (activeGroup.startsWith("teams:") && selectedRoomId) {
      const accountId = Number(activeGroup.slice("teams:".length));
      if (!Number.isFinite(accountId)) return;
      setFeedLoading(true);
      setFeedErr("");
      try {
        const feed = await chatTeamsChatFeed(accountId, selectedRoomId);
        setFeedMessages(feed.messages);
        setFeedMembers(feed.members);
      } catch (e) {
        setFeedErr(String(e));
      } finally {
        setFeedLoading(false);
      }
      return;
    }
    setFeedMessages([]);
    setFeedMembers([]);
  }, [activeGroup, matrixCfg.connected, selectedRoomId]);

  useEffect(() => {
    void refreshActiveFeed();
  }, [refreshActiveFeed]);

  useEffect(() => {
    const syncProv = () => {
      setProvider(getVideoProviderPref());
      setCustomBase(getVideoCustomBasePref());
      setPrefTick((n) => n + 1);
    };
    const syncRooms = () => setRooms(listSavedCallRooms());
    window.addEventListener("lm-video-prefs-changed", syncProv);
    window.addEventListener("lm-saved-rooms-changed", syncRooms);
    window.addEventListener("storage", syncRooms);
    return () => {
      window.removeEventListener("lm-video-prefs-changed", syncProv);
      window.removeEventListener("lm-saved-rooms-changed", syncRooms);
      window.removeEventListener("storage", syncRooms);
    };
  }, []);

  useEffect(() => {
    const t = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    let live = true;
    void loadContacts()
      .then((rows) => {
        if (live && Array.isArray(rows)) setContacts(rows);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [refreshTick]);

  useEffect(() => {
    if (variant === "workspace" && newCallTick > 0) {
      setActiveGroup("dm");
      setConnectOpen(false);
      window.setTimeout(() => {
        topicInputRef.current?.focus();
        topicInputRef.current?.select();
      }, 20);
      onConsumedNewCall?.();
    }
  }, [variant, newCallTick, onConsumedNewCall]);

  const toggleMuteSender = useCallback((senderId: string) => {
    setMutedSenders((prev) => {
      const next = prev.includes(senderId)
        ? prev.filter((id) => id !== senderId)
        : [...prev, senderId];
      saveMutedSenders(next);
      return next;
    });
  }, []);

  const filteredContacts = useMemo(() => {
    const q = (variant === "workspace" ? searchQuery || contactQuery : contactQuery)
      .trim()
      .toLowerCase();
    const orgFilter = activeGroup.startsWith("org:") ? activeGroup.slice(4).toLowerCase() : "";
    const withEmail = contacts.filter((c) => {
      if (c.emails.length === 0) return false;
      if (orgFilter && (c.organization ?? "").trim().toLowerCase() !== orgFilter) return false;
      return true;
    });
    const matches = q
      ? withEmail.filter(
          (c) =>
            c.displayName.toLowerCase().includes(q) ||
            c.emails.some((e) => e.toLowerCase().includes(q)) ||
            (c.organization ?? "").toLowerCase().includes(q),
        )
      : withEmail;
    return matches.slice(0, variant === "workspace" ? 40 : 12);
  }, [contacts, contactQuery, searchQuery, variant, activeGroup]);

  const handleSaveRoom = (e: React.FormEvent) => {
    e.preventDefault();
    setRoomErr("");
    const saved = saveCallRoom({ name: roomName, url: roomUrl, kind: roomKind });
    if (!saved) {
      setRoomErr("Enter a name and valid https:// or http:// URL.");
      return;
    }
    setRooms(listSavedCallRooms());
    setRoomName("");
    setRoomUrl("");
    setConnectOpen(false);
    setDrawerAddOpen(false);
    flashNotice(`Saved "${saved.name}".`);
  };

  const handleConnectMatrix = (e: React.FormEvent) => {
    e.preventDefault();
    setMxErr("");
    setMxBusy(true);
    void chatMatrixConnect(mxHomeserver, mxIdent, mxPassword.trim() ? mxPassword : null)
      .then((cfg) => {
        setMatrixCfg(cfg);
        setMxPassword("");
        setMxIdent("");
        setConnectOpen(false);
        setActiveGroup("matrix");
        flashNotice(`Connected to ${cfg.homeserverUrl}.`);
        return chatMatrixListRooms().then((rms) => {
          setMatrixRooms(rms);
          if (rms[0]) setSelectedRoomId(rms[0].id);
        });
      })
      .catch((err) => setMxErr(String(err)))
      .finally(() => setMxBusy(false));
  };

  const handleDisconnectMatrix = () => {
    void chatMatrixDisconnect()
      .then(() => {
        setMatrixCfg({ homeserverUrl: "", userId: "", connected: false });
        setMatrixRooms([]);
        setFeedMessages([]);
        setFeedMembers([]);
        if (activeGroup === "matrix") setActiveGroup("dm");
        flashNotice("Disconnected Matrix homeserver.");
      })
      .catch((err) => setFeedErr(String(err)));
  };

  const handleSaveWebhook = (e: React.FormEvent) => {
    e.preventDefault();
    setWhErr("");
    setWhBusy(true);
    void chatWebhookSave(whName, whKind, whUrl, whOpenUrl.trim() || null)
      .then((saved) => {
        setWebhooks((prev) => [...prev, saved]);
        setWhName("");
        setWhUrl("");
        setWhOpenUrl("");
        setConnectOpen(false);
        setActiveGroup("webhooks");
        setSelectedRoomId(saved.id);
        flashNotice(`Added #${saved.name} (${webhookProviderLabel(saved.kind)}).`);
      })
      .catch((err) => setWhErr(String(err)))
      .finally(() => setWhBusy(false));
  };

  const handleDeleteWebhook = (id: string, name: string) => {
    void chatWebhookDelete(id)
      .then(() => {
        setWebhooks((prev) => prev.filter((w) => w.id !== id));
        if (selectedRoomId === id) setSelectedRoomId("");
        flashNotice(`Removed #${name}.`);
      })
      .catch((err) => setFeedErr(String(err)));
  };

  const handleSendComposer = (e: React.FormEvent) => {
    e.preventDefault();
    const text = composerText.trim();
    if (!text || sendBusy || !selectedRoomId) return;
    const emailRef = attachEmailLink && activeEmailRef ? activeEmailRef : null;
    setFeedErr("");
    setSendBusy(true);

    if (activeGroup === "matrix") {
      void chatMatrixSendMessage(selectedRoomId, text, emailRef)
        .then((msg) => {
          setFeedMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
          setComposerText("");
          setAttachEmailLink(false);
        })
        .catch((err) => setFeedErr(String(err)))
        .finally(() => setSendBusy(false));
      return;
    }

    if (activeGroup.startsWith("teams:")) {
      const accountId = Number(activeGroup.slice("teams:".length));
      void chatTeamsSendMessage(accountId, selectedRoomId, text, emailRef)
        .then((msg) => {
          setFeedMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
          setComposerText("");
          setAttachEmailLink(false);
        })
        .catch((err) => setFeedErr(String(err)))
        .finally(() => setSendBusy(false));
      return;
    }

    if (activeGroup === "webhooks") {
      void chatWebhookSend(selectedRoomId, text, emailRef)
        .then(() => {
          setWebhookLog((prev) => ({
            ...prev,
            [selectedRoomId]: [
              ...(prev[selectedRoomId] ?? []),
              {
                id: `sent-${Date.now()}`,
                text,
                createdAt: Math.floor(Date.now() / 1000),
                emailRef,
              },
            ],
          }));
          setComposerText("");
          setAttachEmailLink(false);
          flashNotice("Posted via webhook.");
        })
        .catch((err) => setFeedErr(String(err)))
        .finally(() => setSendBusy(false));
      return;
    }
    setSendBusy(false);
  };

  const handleStartCall = () => {
    const url = buildVideoCallUrl(provider, { title: topic.trim() || undefined });
    void launchExternalCall(url);
    flashNotice("Opened call link.");
  };

  const handleCopyInvite = () => {
    const title = topic.trim() || "Video call";
    const url = buildVideoCallUrl(provider, { title });
    copyText(`${title}\nJoin: ${url}`, "Invite copied.");
  };

  const handleEmailInvite = () => {
    const title = topic.trim() || "Quick video call";
    const url = buildVideoCallUrl(provider, { title });
    onEmailInvite?.(`Call invite: ${title}`, `Hi,\n\nJoin here: ${url}\n`);
  };

  // =========================================================================
  // 4-COLUMN DISCORD-STYLE WORKSPACE (variant === "workspace")
  // =========================================================================
  if (variant === "workspace") {
    const activeTeamsAccountId = activeGroup.startsWith("teams:")
      ? Number(activeGroup.slice("teams:".length))
      : null;
    const activeTeamsData =
      activeTeamsAccountId !== null ? teamsByAccount[activeTeamsAccountId] : undefined;
    const activeMatrixRoom =
      activeGroup === "matrix" ? matrixRooms.find((r) => r.id === selectedRoomId) ?? null : null;
    const activeTeamsRoom =
      activeTeamsData?.chats.find((c) => c.id === selectedRoomId) ?? null;
    const activeWebhook =
      activeGroup === "webhooks" ? webhooks.find((w) => w.id === selectedRoomId) ?? null : null;

    const mutedCount = feedMessages.filter((m) => mutedSenders.includes(m.senderId)).length;
    const visibleMessages = showMutedInFeed
      ? feedMessages
      : feedMessages.filter((m) => !mutedSenders.includes(m.senderId));

    const currentGroupTitle =
      activeGroup === "dm"
        ? "Direct & Calls"
        : activeGroup === "matrix"
          ? "Matrix (BYO)"
          : activeGroup === "webhooks"
            ? "Webhooks"
            : activeGroup.startsWith("teams:")
              ? `Teams (${accounts.find((a) => Number(a.id) === activeTeamsAccountId)?.email ?? "M365"})`
              : activeGroup.slice(4);

    const savedChatRooms = rooms.filter((r) => r.kind === "chat");
    const savedVideoRooms = rooms.filter((r) => r.kind === "call");

    return (
      <section className="call-discord-shell" aria-label="Calls & Chat Workspace">
        {/* Column 1: Groups Rail */}
        {showRail && (
          <nav className="call-dc-groups" aria-label="Chat and Call Groups">
            <button
              type="button"
              className={`call-dc-pill ${activeGroup === "dm" && !connectOpen ? "active" : ""}`}
              title="Direct Messages, Meetings & Instant Calls"
              onClick={() => {
                setConnectOpen(false);
                setActiveGroup("dm");
              }}
            >
              DM
            </button>

            <div className="call-dc-sep" />

            <button
              type="button"
              className={`call-dc-pill ${activeGroup === "matrix" && !connectOpen ? "active" : ""} ${matrixCfg.connected ? "is-live" : ""}`}
              title={
                matrixCfg.connected
                  ? `Matrix: ${matrixCfg.homeserverUrl}`
                  : "Connect your own Matrix homeserver"
              }
              onClick={() => {
                if (matrixCfg.connected) {
                  setConnectOpen(false);
                  setActiveGroup("matrix");
                } else {
                  setConnectTab("matrix");
                  setConnectOpen(true);
                }
              }}
            >
              MX
              {matrixCfg.connected && <span className="call-dc-dot" aria-hidden="true" />}
            </button>

            {microsoftAccounts.map((acc) => {
              const gid: GroupId = `teams:${Number(acc.id)}`;
              return (
                <button
                  key={String(acc.id)}
                  type="button"
                  className={`call-dc-pill ${activeGroup === gid && !connectOpen ? "active" : ""}`}
                  title={`Microsoft Teams (${acc.email})`}
                  onClick={() => {
                    setConnectOpen(false);
                    setActiveGroup(gid);
                  }}
                >
                  MS
                </button>
              );
            })}

            <button
              type="button"
              className={`call-dc-pill ${activeGroup === "webhooks" && !connectOpen ? "active" : ""} ${webhooks.length > 0 ? "is-live" : ""}`}
              title={`Outbound Webhooks (${webhooks.length} configured)`}
              onClick={() => {
                if (webhooks.length > 0) {
                  setConnectOpen(false);
                  setActiveGroup("webhooks");
                } else {
                  setConnectTab("webhook");
                  setConnectOpen(true);
                }
              }}
            >
              WH
              {webhooks.length > 0 && <span className="call-dc-dot" aria-hidden="true" />}
            </button>

            {orgGroups.length > 0 && <div className="call-dc-sep" />}
            {orgGroups.map((org) => {
              const gid: GroupId = `org:${org.name}`;
              return (
                <button
                  key={org.name}
                  type="button"
                  className={`call-dc-pill ${activeGroup === gid && !connectOpen ? "active" : ""}`}
                  title={`${org.name} (${org.count} contacts)`}
                  onClick={() => {
                    setConnectOpen(false);
                    setActiveGroup(gid);
                  }}
                >
                  {initialsOf(org.name)}
                </button>
              );
            })}

            <div className="call-dc-groups-spacer" />

            <button
              type="button"
              className={`call-dc-pill call-dc-pill-add ${connectOpen ? "active" : ""}`}
              title="Connect Matrix, add a Discord/Slack/Teams/Google Chat webhook, or save a room link"
              aria-label="Connect service or add channel"
              onClick={() => setConnectOpen((v) => !v)}
            >
              +
            </button>
          </nav>
        )}

        {/* Column 2: Rooms & Video Channels */}
        {showRail && (
          <aside className="call-dc-rooms" aria-label="Rooms and Video Channels">
            <div className="call-dc-rooms-hdr">
              <strong className="call-dc-rooms-title" title={currentGroupTitle}>
                {currentGroupTitle}
              </strong>
              <button
                type="button"
                className="call-icon-btn"
                title="Refresh channels"
                aria-label="Refresh channels"
                onClick={() => {
                  void reloadPassthrough();
                  void refreshActiveFeed();
                }}
              >
                <Icon name="refresh" size={12} />
              </button>
            </div>

            <div className="call-dc-rooms-scroll">
              {activeGroup === "matrix" && (
                <div className="call-dc-sec">
                  <div className="call-dc-sec-hdr">
                    <span>MATRIX ROOMS</span>
                    <button
                      type="button"
                      className="call-link-btn"
                      onClick={handleDisconnectMatrix}
                    >
                      Disconnect
                    </button>
                  </div>
                  {matrixRooms.length === 0 ? (
                    <div className="call-dc-muted">No joined rooms found.</div>
                  ) : (
                    matrixRooms.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        className={`call-dc-chan ${selectedRoomId === r.id ? "active" : ""}`}
                        onClick={() => {
                          setConnectOpen(false);
                          setSelectedRoomId(r.id);
                        }}
                      >
                        <span className="call-dc-chan-hash">#</span>
                        <span className="call-dc-chan-name">{r.name}</span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {activeGroup.startsWith("teams:") && (
                <div className="call-dc-sec">
                  <div className="call-dc-sec-hdr">
                    <span>TEAMS CHATS</span>
                  </div>
                  {activeTeamsData?.scopeMissing ? (
                    <div className="call-dc-muted">
                      {activeTeamsData.detail ?? "Chat.Read permission not granted."}
                    </div>
                  ) : (activeTeamsData?.chats.length ?? 0) === 0 ? (
                    <div className="call-dc-muted">No recent Teams chats.</div>
                  ) : (
                    activeTeamsData!.chats.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`call-dc-chan ${selectedRoomId === c.id ? "active" : ""}`}
                        onClick={() => {
                          setConnectOpen(false);
                          setSelectedRoomId(c.id);
                        }}
                      >
                        <span className="call-dc-chan-hash">#</span>
                        <span className="call-dc-chan-name">{c.name}</span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {activeGroup === "webhooks" && (
                <div className="call-dc-sec">
                  <div className="call-dc-sec-hdr">
                    <span>WEBHOOK CHANNELS</span>
                    <button
                      type="button"
                      className="call-link-btn"
                      onClick={() => {
                        setConnectTab("webhook");
                        setConnectOpen(true);
                      }}
                    >
                      + Add
                    </button>
                  </div>
                  {webhooks.length === 0 ? (
                    <div className="call-dc-muted">No webhook channels yet.</div>
                  ) : (
                    webhooks.map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        className={`call-dc-chan ${selectedRoomId === w.id ? "active" : ""}`}
                        onClick={() => {
                          setConnectOpen(false);
                          setSelectedRoomId(w.id);
                        }}
                      >
                        <span className="call-dc-chan-hash">#</span>
                        <span className="call-dc-chan-name">{w.name}</span>
                        <span className="call-dc-chan-tag">{w.kind}</span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {(activeGroup === "dm" || activeGroup.startsWith("org:")) && (
                <div className="call-dc-sec">
                  <div className="call-dc-sec-hdr">
                    <span>CHAT CHANNELS</span>
                    <button
                      type="button"
                      className="call-link-btn"
                      onClick={() => {
                        setConnectTab("room");
                        setConnectOpen(true);
                      }}
                    >
                      + Add
                    </button>
                  </div>
                  {savedChatRooms.length === 0 && webhooks.length === 0 && !matrixCfg.connected ? (
                    <div className="call-dc-muted">
                      Connect Matrix, add a webhook, or save a room link.
                    </div>
                  ) : (
                    <>
                      {savedChatRooms.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className="call-dc-chan"
                          title={r.url}
                          onClick={() => void launchExternalCall(r.url)}
                        >
                          <span className="call-dc-chan-hash">#</span>
                          <span className="call-dc-chan-name">{r.name}</span>
                          <span className="call-dc-chan-tag">↗</span>
                        </button>
                      ))}
                      {webhooks.slice(0, 5).map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          className="call-dc-chan"
                          onClick={() => {
                            setActiveGroup("webhooks");
                            setSelectedRoomId(w.id);
                          }}
                        >
                          <span className="call-dc-chan-hash">#</span>
                          <span className="call-dc-chan-name">{w.name}</span>
                          <span className="call-dc-chan-tag">{w.kind}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}

              {/* Voice & Video Channels (always visible in Col 2) */}
              <div className="call-dc-sec">
                <div className="call-dc-sec-hdr">
                  <span>VOICE &amp; VIDEO</span>
                </div>
                {upcomingMeetings.map((m) => {
                  const status = formatMeetingCountdown(m, nowSec);
                  return (
                    <button
                      key={`${m.eventId}-${m.startUtc}`}
                      type="button"
                      className={`call-dc-chan ${status.live ? "is-live-chan" : ""}`}
                      title={`Join ${m.summary} (${m.label})`}
                      onClick={() => void launchExternalCall(m.url)}
                    >
                      <Icon name="video" size={12} />
                      <span className="call-dc-chan-name">{m.summary}</span>
                      <span className="call-dc-chan-tag">{status.text}</span>
                    </button>
                  );
                })}
                {savedVideoRooms.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="call-dc-chan"
                    title={r.url}
                    onClick={() => void launchExternalCall(r.url)}
                  >
                    <Icon name="video" size={12} />
                    <span className="call-dc-chan-name">{r.name}</span>
                    <span className="call-dc-chan-tag">↗</span>
                  </button>
                ))}
                {customBase && /^https?:\/\//i.test(customBase) && (
                  <button
                    type="button"
                    className="call-dc-chan"
                    title={customBase}
                    onClick={() => void launchExternalCall(buildVideoCallUrl("custom"))}
                  >
                    <Icon name="video" size={12} />
                    <span className="call-dc-chan-name">Custom Video Room</span>
                    <span className="call-dc-chan-tag">↗</span>
                  </button>
                )}
                {upcomingMeetings.length === 0 && savedVideoRooms.length === 0 && !customBase && (
                  <div className="call-dc-muted">No upcoming meetings today.</div>
                )}
              </div>
            </div>

            <div className="call-dc-rooms-foot">
              <span className="call-dc-foot-label">{videoProviderLabel(provider)}</span>
              <button
                type="button"
                className="btn primary call-btn-sm"
                onClick={handleStartCall}
              >
                Quick Call
              </button>
            </div>
          </aside>
        )}

        {/* Column 3: Chat Wall & Call Stage */}
        <main className="call-dc-stage" aria-label="Chat Wall and Call Stage">
          <header className="call-dc-stage-hdr">
            <div className="call-dc-stage-title">
              {connectOpen ? (
                <>
                  <strong>Connect External Service</strong>
                  <span className="call-dc-badge">100% pass-through · zero hosted content</span>
                </>
              ) : activeMatrixRoom ? (
                <>
                  <strong>#{activeMatrixRoom.name}</strong>
                  <span className="call-dc-badge">Matrix</span>
                </>
              ) : activeTeamsRoom ? (
                <>
                  <strong>#{activeTeamsRoom.name}</strong>
                  <span className="call-dc-badge">Microsoft Teams</span>
                </>
              ) : activeWebhook ? (
                <>
                  <strong>#{activeWebhook.name}</strong>
                  <span className="call-dc-badge">{webhookProviderLabel(activeWebhook.kind)} Webhook</span>
                </>
              ) : (
                <>
                  <strong>{currentGroupTitle}</strong>
                  <span className="call-dc-badge">Pass-Through</span>
                </>
              )}
            </div>
            <div className="call-dc-stage-actions">
              {activeMatrixRoom?.webUrl && (
                <button
                  type="button"
                  className="btn call-btn-sm"
                  onClick={() => void launchExternalCall(activeMatrixRoom.webUrl!)}
                >
                  Open in Matrix ↗
                </button>
              )}
              {activeTeamsRoom?.webUrl && (
                <button
                  type="button"
                  className="btn call-btn-sm"
                  onClick={() => void launchExternalCall(activeTeamsRoom.webUrl!)}
                >
                  Open in Teams ↗
                </button>
              )}
              {activeWebhook?.openUrl && (
                <button
                  type="button"
                  className="btn call-btn-sm"
                  onClick={() => void launchExternalCall(activeWebhook.openUrl!)}
                >
                  Open in {webhookProviderLabel(activeWebhook.kind)} ↗
                </button>
              )}
              {activeWebhook && (
                <button
                  type="button"
                  className="btn call-btn-sm"
                  onClick={() => handleDeleteWebhook(activeWebhook.id, activeWebhook.name)}
                >
                  Delete
                </button>
              )}
              <button
                type="button"
                className="btn call-btn-sm"
                title="Start a video call"
                onClick={handleStartCall}
              >
                <Icon name="video" size={12} /> Call
              </button>
              <button
                type="button"
                className={`btn call-btn-sm ${peopleOpen ? "primary" : ""}`}
                aria-pressed={peopleOpen}
                onClick={() => setPeopleOpen((v) => !v)}
              >
                People
              </button>
            </div>
          </header>

          {notice && <div className="call-drawer-notice call-ws-notice">{notice}</div>}
          {feedErr && <div className="tasks-drawer-error call-dc-err">{feedErr}</div>}

          {connectOpen ? (
            <div className="call-dc-connect">
              <div className="call-dc-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={connectTab === "matrix"}
                  className={`btn call-btn-sm ${connectTab === "matrix" ? "primary" : ""}`}
                  onClick={() => setConnectTab("matrix")}
                >
                  Matrix (BYO)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={connectTab === "webhook"}
                  className={`btn call-btn-sm ${connectTab === "webhook" ? "primary" : ""}`}
                  onClick={() => setConnectTab("webhook")}
                >
                  Incoming Webhook
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={connectTab === "room"}
                  className={`btn call-btn-sm ${connectTab === "room" ? "primary" : ""}`}
                  onClick={() => setConnectTab("room")}
                >
                  Save Room Link
                </button>
              </div>

              {connectTab === "matrix" && (
                <form className="call-dc-form" onSubmit={handleConnectMatrix}>
                  <p className="call-dc-help">
                    Connect directly from your device to your own Matrix homeserver (e.g.
                    company Synapse/Dendrite). Your access token is stored in your OS keyring —
                    Amalgative never hosts or proxies messages.
                  </p>
                  <label className="call-dc-field">
                    <span>Homeserver URL</span>
                    <input
                      type="url"
                      className="tasks-drawer-search"
                      placeholder="https://matrix.yourcompany.com"
                      value={mxHomeserver}
                      onChange={(e) => setMxHomeserver(e.currentTarget.value)}
                      required
                    />
                  </label>
                  <label className="call-dc-field">
                    <span>Username or Access Token</span>
                    <input
                      type="text"
                      className="tasks-drawer-search"
                      placeholder="@you:yourcompany.com or syt_..."
                      value={mxIdent}
                      onChange={(e) => setMxIdent(e.currentTarget.value)}
                      required
                    />
                  </label>
                  <label className="call-dc-field">
                    <span>Password (leave blank if using an access token)</span>
                    <input
                      type="password"
                      className="tasks-drawer-search"
                      placeholder="Optional"
                      value={mxPassword}
                      onChange={(e) => setMxPassword(e.currentTarget.value)}
                    />
                  </label>
                  {mxErr && <div className="tasks-drawer-error">{mxErr}</div>}
                  <div className="call-dc-form-actions">
                    <button type="submit" className="btn primary" disabled={mxBusy}>
                      {mxBusy ? "Connecting…" : "Connect Homeserver"}
                    </button>
                    <button type="button" className="btn" onClick={() => setConnectOpen(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {connectTab === "webhook" && (
                <form className="call-dc-form" onSubmit={handleSaveWebhook}>
                  <p className="call-dc-help">
                    Post updates and email/event links directly to Discord, Slack, Microsoft Teams,
                    or Google Chat via an incoming webhook URL stored in your OS keyring.
                  </p>
                  <label className="call-dc-field">
                    <span>Channel Name</span>
                    <input
                      type="text"
                      className="tasks-drawer-search"
                      placeholder="e.g. ops-updates"
                      value={whName}
                      onChange={(e) => setWhName(e.currentTarget.value)}
                      required
                    />
                  </label>
                  <label className="call-dc-field">
                    <span>Service</span>
                    <select
                      className="tasks-select"
                      value={whKind}
                      onChange={(e) =>
                        setWhKind(
                          e.currentTarget.value as "discord" | "slack" | "teams" | "google_chat",
                        )
                      }
                    >
                      <option value="discord">Discord</option>
                      <option value="slack">Slack</option>
                      <option value="teams">Microsoft Teams</option>
                      <option value="google_chat">Google Chat</option>
                    </select>
                  </label>
                  <label className="call-dc-field">
                    <span>Incoming Webhook URL (stored in OS keyring)</span>
                    <input
                      type="url"
                      className="tasks-drawer-search"
                      placeholder="https://discord.com/api/webhooks/..."
                      value={whUrl}
                      onChange={(e) => setWhUrl(e.currentTarget.value)}
                      required
                    />
                  </label>
                  <label className="call-dc-field">
                    <span>Open-in-App URL (optional)</span>
                    <input
                      type="url"
                      className="tasks-drawer-search"
                      placeholder="https://discord.com/channels/..."
                      value={whOpenUrl}
                      onChange={(e) => setWhOpenUrl(e.currentTarget.value)}
                    />
                  </label>
                  {whErr && <div className="tasks-drawer-error">{whErr}</div>}
                  <div className="call-dc-form-actions">
                    <button type="submit" className="btn primary" disabled={whBusy}>
                      {whBusy ? "Saving…" : "Save Webhook"}
                    </button>
                    <button type="button" className="btn" onClick={() => setConnectOpen(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {connectTab === "room" && (
                <form className="call-dc-form" onSubmit={handleSaveRoom}>
                  <p className="call-dc-help">
                    Pin any Jitsi, Google Meet, Zoom, Teams, Slack, or Discord link for one-click
                    launching.
                  </p>
                  <label className="call-dc-field">
                    <span>Room or Channel Name</span>
                    <input
                      type="text"
                      className="tasks-drawer-search"
                      placeholder="Daily Standup"
                      value={roomName}
                      onChange={(e) => setRoomName(e.currentTarget.value)}
                      required
                    />
                  </label>
                  <label className="call-dc-field">
                    <span>URL</span>
                    <input
                      type="url"
                      className="tasks-drawer-search"
                      placeholder="https://meet.jit.si/team-standup"
                      value={roomUrl}
                      onChange={(e) => setRoomUrl(e.currentTarget.value)}
                      required
                    />
                  </label>
                  <label className="call-dc-field">
                    <span>Type</span>
                    <select
                      className="tasks-select"
                      value={roomKind}
                      onChange={(e) => setRoomKind(e.currentTarget.value as "call" | "chat")}
                    >
                      <option value="call">Video Room</option>
                      <option value="chat">Chat Channel</option>
                    </select>
                  </label>
                  {roomErr && <div className="tasks-drawer-error">{roomErr}</div>}
                  <div className="call-dc-form-actions">
                    <button type="submit" className="btn primary">
                      Save Link
                    </button>
                    <button type="button" className="btn" onClick={() => setConnectOpen(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : activeMatrixRoom || activeTeamsRoom ? (
            /* Live Pass-Through Chat Timeline (Matrix or Microsoft Teams) */
            <div className="call-dc-feed-wrap">
              {mutedCount > 0 && (
                <div className="call-dc-muted-bar">
                  <span>
                    {mutedCount} message{mutedCount === 1 ? "" : "s"} from muted sender
                    {mutedCount === 1 ? "" : "s"} hidden locally.
                  </span>
                  <button
                    type="button"
                    className="call-link-btn"
                    onClick={() => setShowMutedInFeed((v) => !v)}
                  >
                    {showMutedInFeed ? "Hide muted" : "Show anyway"}
                  </button>
                </div>
              )}
              <div className="call-dc-timeline" role="log" aria-live="polite">
                {feedLoading && visibleMessages.length === 0 ? (
                  <div className="call-dc-muted">Loading messages…</div>
                ) : visibleMessages.length === 0 ? (
                  <div className="call-dc-muted">No messages yet in this room.</div>
                ) : (
                  visibleMessages.map((msg) => {
                    const isMuted = mutedSenders.includes(msg.senderId);
                    return (
                      <article
                        key={msg.id}
                        className={`call-dc-msg ${isMuted ? "is-muted" : ""}`}
                      >
                        <div className="call-dc-avatar" aria-hidden="true">
                          {initialsOf(msg.senderName)}
                        </div>
                        <div className="call-dc-msg-body">
                          <div className="call-dc-msg-hdr">
                            <strong>{msg.senderName}</strong>
                            <span className="call-dc-msg-ts">
                              {msg.createdAt > 0
                                ? new Date(msg.createdAt * 1000).toLocaleTimeString([], {
                                    hour: "numeric",
                                    minute: "2-digit",
                                  })
                                : ""}
                            </span>
                            <button
                              type="button"
                              className="call-link-btn call-dc-mute-btn"
                              onClick={() => toggleMuteSender(msg.senderId)}
                            >
                              {isMuted ? "Unmute" : "Mute"}
                            </button>
                          </div>
                          <div className="call-dc-msg-text">{msg.body}</div>
                          {msg.threadEmailRef && onOpenEmailRef && (
                            <button
                              type="button"
                              className="call-chat-email-ref"
                              onClick={() => onOpenEmailRef(msg.threadEmailRef!)}
                            >
                              Open linked email
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
                )}
              </div>

              <form className="call-dc-composer" onSubmit={handleSendComposer}>
                {activeEmailRef && (
                  <label className="call-dc-attach-email">
                    <input
                      type="checkbox"
                      checked={attachEmailLink}
                      onChange={(e) => setAttachEmailLink(e.currentTarget.checked)}
                    />
                    <span>Attach link to current email</span>
                  </label>
                )}
                <div className="call-dc-composer-row">
                  <input
                    type="text"
                    className="tasks-drawer-search"
                    placeholder={`Message #${(activeMatrixRoom ?? activeTeamsRoom)!.name}…`}
                    value={composerText}
                    onChange={(e) => setComposerText(e.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="btn primary call-btn-sm"
                    disabled={sendBusy || !composerText.trim()}
                  >
                    {sendBusy ? "Sending…" : "Send"}
                  </button>
                </div>
              </form>
            </div>
          ) : activeWebhook ? (
            /* Outbound Webhook Channel Stage */
            <div className="call-dc-feed-wrap">
              <div className="call-dc-timeline">
                <div className="call-dc-webhook-banner">
                  <strong>Outbound-only {webhookProviderLabel(activeWebhook.kind)} channel</strong>
                  <p>
                    Messages posted here are delivered directly from your device to your configured
                    incoming webhook URL. Reading history happens in{" "}
                    {webhookProviderLabel(activeWebhook.kind)}.
                  </p>
                </div>
                {(webhookLog[activeWebhook.id] ?? []).map((item) => (
                  <article key={item.id} className="call-dc-msg">
                    <div className="call-dc-avatar" aria-hidden="true">
                      YOU
                    </div>
                    <div className="call-dc-msg-body">
                      <div className="call-dc-msg-hdr">
                        <strong>You (sent via webhook)</strong>
                        <span className="call-dc-msg-ts">
                          {new Date(item.createdAt * 1000).toLocaleTimeString([], {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <div className="call-dc-msg-text">{item.text}</div>
                      {item.emailRef && onOpenEmailRef && (
                        <button
                          type="button"
                          className="call-chat-email-ref"
                          onClick={() => onOpenEmailRef(item.emailRef!)}
                        >
                          Open linked email
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
              <form className="call-dc-composer" onSubmit={handleSendComposer}>
                {activeEmailRef && (
                  <label className="call-dc-attach-email">
                    <input
                      type="checkbox"
                      checked={attachEmailLink}
                      onChange={(e) => setAttachEmailLink(e.currentTarget.checked)}
                    />
                    <span>Attach link to current email</span>
                  </label>
                )}
                <div className="call-dc-composer-row">
                  <input
                    type="text"
                    className="tasks-drawer-search"
                    placeholder={`Post to #${activeWebhook.name}…`}
                    value={composerText}
                    onChange={(e) => setComposerText(e.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="btn primary call-btn-sm"
                    disabled={sendBusy || !composerText.trim()}
                  >
                    {sendBusy ? "Posting…" : "Send"}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            /* Direct & Calls Hub Stage (Instant Call + Upcoming Meetings + Inbox Links + Saved Rooms) */
            <div className="call-dc-hub">
              <div className="call-ws-instant-bar">
                <input
                  ref={topicInputRef}
                  type="text"
                  className="tasks-drawer-search"
                  placeholder="Call topic or room name…"
                  aria-label="Call topic"
                  value={topic}
                  onChange={(e) => setTopic(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleStartCall();
                    }
                  }}
                />
                <select
                  className="tasks-select"
                  aria-label="Video call provider"
                  value={provider}
                  onChange={(e) => setProvider(e.currentTarget.value as VideoCallProvider)}
                >
                  {VIDEO_CALL_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn primary call-btn-sm" onClick={handleStartCall}>
                  <Icon name="video" size={12} /> Start Call
                </button>
                <button type="button" className="btn call-btn-sm" onClick={handleCopyInvite}>
                  Copy Invite
                </button>
                {onEmailInvite && (
                  <button type="button" className="btn call-btn-sm" onClick={handleEmailInvite}>
                    Email Invite
                  </button>
                )}
              </div>

              {upcomingMeetings.length > 0 && (
                <section className="call-dc-hub-sec">
                  <h4>Upcoming Calendar Meetings</h4>
                  <div className="call-ws-meeting-grid">
                    {upcomingMeetings.map((m) => {
                      const status = formatMeetingCountdown(m, nowSec);
                      return (
                        <div
                          key={`${m.eventId}-${m.startUtc}`}
                          className={`call-meeting-card ${status.live ? "is-live" : ""}`}
                        >
                          <div className="call-meeting-top">
                            <span className="call-meeting-title" title={m.summary}>
                              {m.summary}
                            </span>
                            <span className={`call-meeting-badge ${status.live ? "is-live" : ""}`}>
                              {status.text}
                            </span>
                          </div>
                          <div className="call-meeting-meta">
                            <span>{m.label}</span>
                            <div className="call-meeting-actions">
                              <button
                                type="button"
                                className="btn primary call-btn-xs"
                                onClick={() => void launchExternalCall(m.url)}
                              >
                                Join
                              </button>
                              <button
                                type="button"
                                className="btn call-btn-xs"
                                onClick={() => copyText(m.url)}
                              >
                                Copy
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {inboxMeetingLinks.length > 0 && (
                <section className="call-dc-hub-sec">
                  <h4>Call Links Detected in Inbox</h4>
                  <div className="call-ws-meeting-grid">
                    {inboxMeetingLinks.map((lnk) => (
                      <div key={lnk.messageId} className="call-meeting-card">
                        <div className="call-meeting-top">
                          <span className="call-meeting-title" title={lnk.subject}>
                            {lnk.subject}
                          </span>
                          <span className="call-meeting-badge">{lnk.label}</span>
                        </div>
                        <div className="call-meeting-meta">
                          <span>{lnk.sender}</span>
                          <div className="call-meeting-actions">
                            <button
                              type="button"
                              className="btn primary call-btn-xs"
                              onClick={() => void launchExternalCall(lnk.url)}
                            >
                              Join
                            </button>
                            {onOpenEmailRef && (
                              <button
                                type="button"
                                className="btn call-btn-xs"
                                onClick={() =>
                                  onOpenEmailRef(`amalgative-mail://open?messageId=${lnk.messageId}`)
                                }
                              >
                                Open email
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="call-dc-hub-sec">
                <div className="call-sec-hdr-row">
                  <h4>Connect Your Own Chat &amp; Call Tools</h4>
                  <button
                    type="button"
                    className="btn call-btn-sm"
                    onClick={() => {
                      setConnectTab("matrix");
                      setConnectOpen(true);
                    }}
                  >
                    + Connect Service
                  </button>
                </div>
                <p className="call-dc-help">
                  Amalgative Mail is 100% pass-through — connect your own Matrix homeserver,
                  Microsoft 365 Teams account, or Discord / Slack / Teams / Google Chat webhooks
                  using the <strong>+</strong> button on the left rail.
                </p>
              </section>
            </div>
          )}
        </main>

        {/* Column 4: People in Group */}
        {peopleOpen && (
          <aside className="call-dc-people" aria-label="People in Group">
            <div className="call-dc-rooms-hdr">
              <strong className="call-dc-rooms-title">
                {feedMembers.length > 0 ? `Members (${feedMembers.length})` : "People"}
              </strong>
            </div>
            <div className="call-dc-people-scroll">
              {feedMembers.length > 0 ? (
                feedMembers.map((mem) => {
                  const isMuted = mutedSenders.includes(mem.id);
                  return (
                    <div key={mem.id} className="call-person-row">
                      <div className="call-dc-avatar call-dc-avatar-sm" aria-hidden="true">
                        {initialsOf(mem.displayName)}
                      </div>
                      <div className="call-person-info">
                        <span className="call-person-name" title={mem.displayName}>
                          {mem.displayName}
                        </span>
                        <span className="call-person-sub" title={mem.email ?? mem.id}>
                          {mem.email ?? mem.id}
                        </span>
                      </div>
                      <div className="call-person-actions">
                        <button
                          type="button"
                          className="call-link-btn"
                          title={isMuted ? "Unmute locally" : "Mute locally"}
                          onClick={() => toggleMuteSender(mem.id)}
                        >
                          {isMuted ? "Unmute" : "Mute"}
                        </button>
                        {mem.email && onComposeTo && (
                          <button
                            type="button"
                            className="call-icon-btn"
                            title={`Email ${mem.displayName}`}
                            onClick={() => onComposeTo(mem.email!)}
                          >
                            <Icon name="envelope" size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              ) : (
                <>
                  <input
                    type="search"
                    className="tasks-drawer-search"
                    placeholder="Filter people…"
                    aria-label="Filter people"
                    value={contactQuery}
                    onChange={(e) => setContactQuery(e.currentTarget.value)}
                  />
                  {activeSender && (
                    <div className="call-person-row is-active">
                      <div className="call-person-info">
                        <span className="call-person-name" title={activeSender.name}>
                          {activeSender.name}
                        </span>
                        <span className="call-person-sub" title={activeSender.email}>
                          Current email sender
                        </span>
                      </div>
                      <div className="call-person-actions">
                        <button
                          type="button"
                          className="call-icon-btn"
                          title={`Video call ${activeSender.name}`}
                          onClick={() => {
                            const pref = getContactCallPref(activeSender.email);
                            const url = buildVideoCallUrl(pref ?? provider, {
                              title: `Call with ${activeSender.name}`,
                              email: activeSender.email,
                            });
                            void launchExternalCall(url);
                          }}
                        >
                          <Icon name="video" size={13} />
                        </button>
                        {onComposeTo && (
                          <button
                            type="button"
                            className="call-icon-btn"
                            title={`Email ${activeSender.name}`}
                            onClick={() => onComposeTo(activeSender.email)}
                          >
                            <Icon name="envelope" size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {filteredContacts.map((c) => {
                    const email = c.emails[0]!;
                    const pref = getContactCallPref(email);
                    const effProvider = pref ?? provider;
                    const chatUrl = buildChatUrl(
                      effProvider === "google_meet" ? "google_chat" : "teams",
                      email,
                    );
                    return (
                      <div key={String(c.id)} className="call-person-row">
                        <div className="call-dc-avatar call-dc-avatar-sm" aria-hidden="true">
                          {initialsOf(c.displayName || email)}
                        </div>
                        <div className="call-person-info">
                          <span className="call-person-name" title={c.displayName || email}>
                            {c.displayName || email}
                          </span>
                          <span className="call-person-sub" title={email}>
                            {email}
                          </span>
                        </div>
                        <div className="call-person-actions">
                          <button
                            type="button"
                            className="call-icon-btn"
                            title={`Video call ${c.displayName || email}`}
                            onClick={() => {
                              const url = buildVideoCallUrl(effProvider, {
                                title: `Call with ${c.displayName || email}`,
                                email,
                              });
                              void launchExternalCall(url);
                            }}
                          >
                            <Icon name="video" size={12} />
                          </button>
                          {chatUrl && (
                            <button
                              type="button"
                              className="call-icon-btn"
                              title={`Chat with ${c.displayName || email}`}
                              onClick={() => void launchExternalCall(chatUrl)}
                            >
                              <Icon name="chat" size={12} />
                            </button>
                          )}
                          {onComposeTo && (
                            <button
                              type="button"
                              className="call-icon-btn"
                              title={`Email ${c.displayName || email}`}
                              onClick={() => onComposeTo(email)}
                            >
                              <Icon name="envelope" size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </>
              )}

              {mutedSenders.length > 0 && (
                <div className="call-dc-muted-list">
                  <div className="call-dc-sec-hdr">
                    <span>MUTED LOCALLY ({mutedSenders.length})</span>
                  </div>
                  {mutedSenders.map((sid) => (
                    <div key={sid} className="call-dc-muted-row">
                      <span title={sid}>{sid}</span>
                      <button
                        type="button"
                        className="call-link-btn"
                        onClick={() => toggleMuteSender(sid)}
                      >
                        Unmute
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </section>
    );
  }

  // =========================================================================
  // COMPACT MAIL RIGHT-HAND DRAWER (variant === "drawer")
  // =========================================================================
  return (
    <aside className="call-drawer" aria-label="Calls and Chat">
      <div className="call-drawer-hdr">
        <div className="call-drawer-title">
          <Icon name="video" size={15} />
          <h3>Calls &amp; Chat</h3>
        </div>
        <div className="call-drawer-hdr-actions">
          {onOpenFullView && (
            <button
              type="button"
              className="call-link-btn"
              title="Open full Calls & Chat workspace (Mod+5)"
              onClick={onOpenFullView}
            >
              Full View ↗
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="cal-close-btn"
              aria-label="Close Calls and Chat panel"
              onClick={onClose}
            >
              ×
            </button>
          )}
        </div>
      </div>

      {notice && <div className="call-drawer-notice">{notice}</div>}

      <div className="call-drawer-scroll">
        <section className="call-drawer-sec">
          <h4 className="tasks-drawer-sec-hdr">Instant Call</h4>
          <input
            type="text"
            className="tasks-drawer-search"
            placeholder="Call topic or room name…"
            aria-label="Call topic"
            value={topic}
            onChange={(e) => setTopic(e.currentTarget.value)}
          />
          <select
            className="tasks-select"
            aria-label="Video call provider"
            value={provider}
            onChange={(e) => setProvider(e.currentTarget.value as VideoCallProvider)}
          >
            {VIDEO_CALL_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <div className="call-btn-row">
            <button type="button" className="btn primary call-btn-sm" onClick={handleStartCall}>
              <Icon name="video" size={12} /> Start Call
            </button>
            <button type="button" className="btn call-btn-sm" onClick={handleCopyInvite}>
              Copy
            </button>
            {onEmailInvite && (
              <button type="button" className="btn call-btn-sm" onClick={handleEmailInvite}>
                Email
              </button>
            )}
          </div>
        </section>

        {upcomingMeetings.length > 0 && (
          <section className="call-drawer-sec">
            <h4 className="tasks-drawer-sec-hdr">Upcoming Meetings</h4>
            {upcomingMeetings.map((m) => {
              const status = formatMeetingCountdown(m, nowSec);
              return (
                <div
                  key={`${m.eventId}-${m.startUtc}`}
                  className={`call-meeting-card ${status.live ? "is-live" : ""}`}
                >
                  <div className="call-meeting-top">
                    <span className="call-meeting-title" title={m.summary}>
                      {m.summary}
                    </span>
                    <span className={`call-meeting-badge ${status.live ? "is-live" : ""}`}>
                      {status.text}
                    </span>
                  </div>
                  <div className="call-meeting-meta">
                    <span>{m.label}</span>
                    <button
                      type="button"
                      className="btn primary call-btn-xs"
                      onClick={() => void launchExternalCall(m.url)}
                    >
                      Join
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {inboxMeetingLinks.length > 0 && (
          <section className="call-drawer-sec">
            <h4 className="tasks-drawer-sec-hdr">Inbox Call Links</h4>
            {inboxMeetingLinks.slice(0, 4).map((lnk) => (
              <div key={lnk.messageId} className="call-room-row">
                <span className="call-room-icon" aria-hidden="true">
                  <Icon name="video" size={13} />
                </span>
                <button
                  type="button"
                  className="call-room-open"
                  title={lnk.subject}
                  onClick={() => void launchExternalCall(lnk.url)}
                >
                  {lnk.subject}
                </button>
              </div>
            ))}
          </section>
        )}

        <section className="call-drawer-sec">
          <div className="call-sec-hdr-row">
            <h4 className="tasks-drawer-sec-hdr">Saved Rooms &amp; Channels</h4>
            <button
              type="button"
              className="call-link-btn"
              onClick={() => {
                setRoomErr("");
                setDrawerAddOpen((v) => !v);
              }}
            >
              {drawerAddOpen ? "Cancel" : "+ Save"}
            </button>
          </div>
          {drawerAddOpen && (
            <form className="call-room-form" onSubmit={handleSaveRoom}>
              <input
                type="text"
                className="tasks-drawer-search"
                placeholder="Room or channel name…"
                value={roomName}
                onChange={(e) => setRoomName(e.currentTarget.value)}
              />
              <input
                type="url"
                className="tasks-drawer-search"
                placeholder="https://meet.jit.si/team-standup"
                value={roomUrl}
                onChange={(e) => setRoomUrl(e.currentTarget.value)}
              />
              <div className="call-room-form-row">
                <select
                  className="tasks-select"
                  value={roomKind}
                  onChange={(e) => setRoomKind(e.currentTarget.value as "call" | "chat")}
                >
                  <option value="call">Video Room</option>
                  <option value="chat">Chat Channel</option>
                </select>
                <button type="submit" className="btn primary call-btn-sm">
                  Save
                </button>
              </div>
              {roomErr && <div className="tasks-drawer-error">{roomErr}</div>}
            </form>
          )}
          {rooms.length === 0 ? (
            <div className="tasks-drawer-empty">
              Open Full View to connect Matrix, Teams, or webhooks, or save quick links here.
            </div>
          ) : (
            rooms.map((room) => (
              <div key={room.id} className="call-room-row">
                <span className="call-room-icon" aria-hidden="true">
                  <Icon name={room.kind === "chat" ? "chat" : "video"} size={13} />
                </span>
                <button
                  type="button"
                  className="call-room-open"
                  title={room.url}
                  onClick={() => void launchExternalCall(room.url)}
                >
                  {room.name}
                </button>
                <button
                  type="button"
                  className="call-icon-btn"
                  title="Remove saved room"
                  onClick={() => {
                    deleteSavedCallRoom(room.id);
                    setRooms(listSavedCallRooms());
                  }}
                >
                  ×
                </button>
              </div>
            ))
          )}
        </section>

        <section className="call-drawer-sec">
          <h4 className="tasks-drawer-sec-hdr">Quick People</h4>
          {activeSender && (
            <div className="call-person-row is-active">
              <div className="call-person-info">
                <span className="call-person-name">{activeSender.name}</span>
                <span className="call-person-sub">Current email sender</span>
              </div>
              <button
                type="button"
                className="call-icon-btn"
                title={`Call ${activeSender.name}`}
                onClick={() =>
                  void launchExternalCall(
                    buildVideoCallUrl(provider, {
                      title: `Call with ${activeSender.name}`,
                      email: activeSender.email,
                    }),
                  )
                }
              >
                <Icon name="video" size={13} />
              </button>
            </div>
          )}
          {filteredContacts.slice(0, 6).map((c) => {
            const email = c.emails[0]!;
            return (
              <div key={String(c.id)} className="call-person-row">
                <div className="call-person-info">
                  <span className="call-person-name">{c.displayName || email}</span>
                  <span className="call-person-sub">{email}</span>
                </div>
                <button
                  type="button"
                  className="call-icon-btn"
                  title={`Call ${c.displayName || email}`}
                  onClick={() =>
                    void launchExternalCall(
                      buildVideoCallUrl(provider, {
                        title: `Call with ${c.displayName || email}`,
                        email,
                      }),
                    )
                  }
                >
                  <Icon name="video" size={12} />
                </button>
              </div>
            );
          })}
        </section>
      </div>
    </aside>
  );
}
