import { useCallback, useEffect, useMemo, useState } from "react";
import {
  amalgativeGetConfig,
  amalgativeListChatMessages,
  amalgativeListChatRooms,
  amalgativePostChatMessage,
  amalgativeStartHuddle,
  loadContacts,
  type AmalgativeChatMessageDto,
  type AmalgativeChatRoomDto,
  type AmalgativeConfigDto,
  type AmalgativeHuddleStartedEventDto,
} from "../lib/store";
import type { ContactInfo } from "../ipc/ContactInfo";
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

export interface CallChatDrawerProps {
  readonly onClose: () => void;
  readonly onEmailInvite?: (subject: string, body: string, to?: readonly string[]) => void;
  readonly onComposeTo?: (email: string) => void;
  readonly onOpenEmailRef?: (uri: string) => void;
  readonly onUnreadCountChange?: (unread: number) => void;
  readonly activeSender?: { readonly name: string; readonly email: string } | null;
  readonly upcomingMeetings: readonly UpcomingMeeting[];
  readonly refreshTick?: number;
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

export function CallChatDrawer({
  onClose,
  onEmailInvite,
  onComposeTo,
  onOpenEmailRef,
  onUnreadCountChange,
  activeSender,
  upcomingMeetings,
  refreshTick = 0,
}: CallChatDrawerProps) {
  const [topic, setTopic] = useState("");
  const [provider, setProvider] = useState<VideoCallProvider>(() => getVideoProviderPref());
  const [customBase, setCustomBase] = useState<string>(() => getVideoCustomBasePref());
  const [, setPrefTick] = useState(0);
  const [rooms, setRooms] = useState<SavedCallRoom[]>(() => listSavedCallRooms());
  const [addOpen, setAddOpen] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [roomUrl, setRoomUrl] = useState("");
  const [roomKind, setRoomKind] = useState<"call" | "chat">("call");
  const [roomErr, setRoomErr] = useState("");
  const [notice, setNotice] = useState("");
  const [contacts, setContacts] = useState<readonly ContactInfo[]>([]);
  const [contactQuery, setContactQuery] = useState("");
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [amCfg, setAmCfg] = useState<AmalgativeConfigDto | null>(null);
  const [chatRooms, setChatRooms] = useState<AmalgativeChatRoomDto[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [chatMessages, setChatMessages] = useState<AmalgativeChatMessageDto[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatErr, setChatErr] = useState("");
  const [liveHuddle, setLiveHuddle] = useState<AmalgativeHuddleStartedEventDto | null>(null);

  const loadRooms = useCallback(async () => {
    try {
      const list = await amalgativeListChatRooms();
      setChatRooms([...list]);
      setSelectedRoomId((prev) => {
        if (prev && list.some((r) => r.id === prev)) return prev;
        return list[0]?.id ?? "";
      });
      setChatErr("");
    } catch (e) {
      setChatErr(String(e));
    }
  }, []);

  useEffect(() => {
    let live = true;
    void amalgativeGetConfig().then((c) => {
      if (!live) return;
      setAmCfg(c);
      if (c?.connected) void loadRooms();
    });
    return () => {
      live = false;
    };
  }, [refreshTick, loadRooms]);

  useEffect(() => {
    if (!amCfg?.connected || !selectedRoomId) {
      setChatMessages([]);
      return;
    }
    let live = true;
    void amalgativeListChatMessages(selectedRoomId, null, 50)
      .then((page) => {
        if (!live) return;
        setChatMessages([...page.messages]);
        setChatRooms((prev) =>
          prev.map((r) => (r.id === selectedRoomId ? { ...r, unread: 0 } : r)),
        );
      })
      .catch((e) => {
        if (live) setChatErr(String(e));
      });
    return () => {
      live = false;
    };
  }, [amCfg?.connected, selectedRoomId]);

  useEffect(() => {
    const ev = (
      window as unknown as {
        __TAURI__?: {
          event?: {
            listen: (e: string, h: (evt: { payload: unknown }) => void) => Promise<() => void>;
          };
        };
      }
    ).__TAURI__?.event;
    if (!ev) return;
    let live = true;
    const unsubs: Array<() => void> = [];
    void ev
      .listen("amalgative://chat-message", (evt) => {
        if (!live) return;
        const msg = evt.payload as AmalgativeChatMessageDto | null;
        if (!msg || typeof msg.id !== "string") return;
        if (msg.roomId === selectedRoomId) {
          setChatMessages((prev) =>
            prev.some((m) => m.id === msg.id) ? prev : [...prev, msg],
          );
        } else {
          setChatRooms((prev) =>
            prev.map((r) => (r.id === msg.roomId ? { ...r, unread: r.unread + 1 } : r)),
          );
        }
      })
      .then((u) => {
        if (live) unsubs.push(u);
        else u();
      });
    void ev
      .listen("amalgative://huddle-started", (evt) => {
        if (!live) return;
        const h = evt.payload as AmalgativeHuddleStartedEventDto | null;
        if (h && typeof h.joinUrl === "string") setLiveHuddle(h);
      })
      .then((u) => {
        if (live) unsubs.push(u);
        else u();
      });
    return () => {
      live = false;
      for (const u of unsubs) u();
    };
  }, [selectedRoomId]);

  useEffect(() => {
    const total = chatRooms.reduce((acc, r) => acc + Math.max(0, r.unread), 0);
    onUnreadCountChange?.(total);
  }, [chatRooms, onUnreadCountChange]);

  const selectedRoom = chatRooms.find((r) => r.id === selectedRoomId) ?? null;

  const handleStartHuddle = () => {
    setChatErr("");
    setChatBusy(true);
    const title = topic.trim() || selectedRoom?.name || "Workspace Huddle";
    void amalgativeStartHuddle(title, selectedRoomId || null, [])
      .then((h) => {
        void launchExternalCall(h.joinUrl);
        flashNotice("Started Amalgative Huddle.");
      })
      .catch((e) => setChatErr(String(e)))
      .finally(() => setChatBusy(false));
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoomId || !chatDraft.trim() || chatBusy) return;
    setChatErr("");
    setChatBusy(true);
    const text = chatDraft.trim();
    void amalgativePostChatMessage(selectedRoomId, text, null)
      .then((msg) => {
        setChatMessages((prev) =>
          prev.some((m) => m.id === msg.id) ? prev : [...prev, msg],
        );
        setChatDraft("");
      })
      .catch((err) => setChatErr(String(err)))
      .finally(() => setChatBusy(false));
  };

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
      .catch(() => {
        // ignore when unavailable
      });
    return () => {
      live = false;
    };
  }, [refreshTick]);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? "" : prev));
    }, 2600);
  };

  const copyText = (text: string, label = "Link copied.") => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => flashNotice(label))
      .catch(() => flashNotice("Could not copy link."));
  };

  const filteredContacts = useMemo(() => {
    const q = contactQuery.trim().toLowerCase();
    const withEmail = contacts.filter((c) => c.emails.length > 0);
    const matches = q
      ? withEmail.filter(
          (c) =>
            c.displayName.toLowerCase().includes(q) ||
            c.emails.some((e) => e.toLowerCase().includes(q)) ||
            (c.organization ?? "").toLowerCase().includes(q),
        )
      : withEmail;
    return matches.slice(0, 12);
  }, [contacts, contactQuery]);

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
    setAddOpen(false);
    flashNotice(`Saved "${saved.name}".`);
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

  return (
    <aside className="call-drawer" role="region" aria-label="Calls and Chat">
      <div className="call-drawer-hdr">
        <div className="call-drawer-title">
          <Icon name="video" size={14} />
          <span>Calls &amp; Chat</span>
        </div>
        <button
          type="button"
          className="tasks-drawer-close"
          aria-label="Close Calls and Chat"
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </div>

      {notice && <div className="call-drawer-notice">{notice}</div>}

      <div className="call-drawer-scroll">
        {amCfg?.connected && (
          <section className="call-drawer-sec">
            <div className="call-sec-hdr-row">
              <h4 className="tasks-drawer-sec-hdr">Workspace Chat &amp; Huddle</h4>
              <div className="call-person-actions">
                <button
                  type="button"
                  className="call-link-btn"
                  disabled={chatBusy}
                  onClick={handleStartHuddle}
                >
                  + Huddle
                </button>
                <button
                  type="button"
                  className="call-link-btn"
                  disabled={chatBusy}
                  onClick={() => void loadRooms()}
                >
                  Refresh
                </button>
              </div>
            </div>
            {liveHuddle && (
              <div className="call-huddle-live" role="status">
                <span className="call-meeting-title" title={liveHuddle.title}>
                  Live: {liveHuddle.title}
                </span>
                <button
                  type="button"
                  className="btn primary call-btn-sm"
                  onClick={() => void launchExternalCall(liveHuddle.joinUrl)}
                >
                  Join
                </button>
                <button
                  type="button"
                  className="call-icon-btn"
                  aria-label="Dismiss huddle alert"
                  onClick={() => setLiveHuddle(null)}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            )}
            {chatErr && <div className="tasks-drawer-error">{chatErr}</div>}
            {chatRooms.length === 0 ? (
              <div className="tasks-drawer-empty">
                No workspace chat channels reported by your Amalgative Server yet. Use + Huddle to
                start an instant room.
              </div>
            ) : (
              <>
                <div className="call-chat-room-bar">
                  <select
                    className="tasks-select"
                    aria-label="Workspace chat room"
                    value={selectedRoomId}
                    onChange={(e) => setSelectedRoomId(e.currentTarget.value)}
                  >
                    {chatRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        #{r.name}
                        {r.unread > 0 ? ` (${r.unread})` : ""}
                      </option>
                    ))}
                  </select>
                  {selectedRoom?.huddleUrl && (
                    <button
                      type="button"
                      className="btn primary call-btn-sm"
                      onClick={() => void launchExternalCall(selectedRoom.huddleUrl!)}
                    >
                      Join Room Huddle
                    </button>
                  )}
                </div>
                <div className="call-chat-timeline" role="log" aria-label="Chat messages">
                  {chatMessages.length === 0 ? (
                    <div className="tasks-drawer-empty">No messages in this room yet.</div>
                  ) : (
                    chatMessages.map((msg) => (
                      <div key={msg.id} className="call-chat-msg">
                        <div className="call-chat-msg-head">
                          <strong>{msg.senderName}</strong>
                          <span>
                            {msg.createdAt > 0
                              ? new Date(msg.createdAt * 1000).toLocaleTimeString([], {
                                  hour: "numeric",
                                  minute: "2-digit",
                                })
                              : ""}
                          </span>
                        </div>
                        <div className="call-chat-msg-body">{msg.body}</div>
                        {msg.threadEmailRef && (
                          <button
                            type="button"
                            className="call-chat-ref-pill"
                            title={msg.threadEmailRef}
                            onClick={() => {
                              if (onOpenEmailRef) {
                                onOpenEmailRef(msg.threadEmailRef!);
                                flashNotice("Opened linked email.");
                              } else {
                                copyText(msg.threadEmailRef!, "Email reference copied.");
                              }
                            }}
                          >
                            Open linked email
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
                <form className="call-chat-compose" onSubmit={handleSendChat}>
                  <input
                    type="text"
                    className="tasks-drawer-search"
                    placeholder="Message room…"
                    aria-label="Message room"
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="btn primary call-btn-sm"
                    disabled={chatBusy || !chatDraft.trim()}
                  >
                    Send
                  </button>
                </form>
              </>
            )}
          </section>
        )}

        <section className="call-drawer-sec">
          <h4 className="tasks-drawer-sec-hdr">Upcoming Meetings</h4>
          {upcomingMeetings.length === 0 ? (
            <div className="tasks-drawer-empty">
              No video meetings found in the next 24 hours.
            </div>
          ) : (
            upcomingMeetings.map((m) => {
              const cd = formatMeetingCountdown(m, nowSec);
              return (
                <div key={`${m.eventId}:${m.startUtc}`} className="call-meeting-card">
                  <div className="call-meeting-top">
                    <span className="call-meeting-title" title={m.summary}>
                      {m.summary}
                    </span>
                    <span className={`call-countdown${cd.live ? " is-live" : ""}`}>
                      {cd.text}
                    </span>
                  </div>
                  <div className="call-meeting-meta">
                    <span>{m.label}</span>
                    {m.location && <span className="call-meeting-loc">{m.location}</span>}
                  </div>
                  <div className="call-meeting-actions">
                    <button
                      type="button"
                      className="btn primary call-btn-sm"
                      onClick={() => void launchExternalCall(m.url)}
                    >
                      Join
                    </button>
                    <button
                      type="button"
                      className="btn call-btn-sm"
                      onClick={() => copyText(m.url)}
                    >
                      Copy
                    </button>
                    {onEmailInvite && (
                      <button
                        type="button"
                        className="btn call-btn-sm"
                        title="Email meeting notes or follow-up"
                        onClick={() => {
                          const dateStr = new Date(m.startUtc * 1000).toLocaleDateString([], {
                            weekday: "short",
                            month: "short",
                            day: "numeric",
                          });
                          onEmailInvite(
                            `Notes: ${m.summary} (${dateStr})`,
                            `Hi everyone,\n\nQuick notes and action items from ${m.summary}:\n\nSummary\n- \n\nAction Items\n- \n\nLink: ${m.url}\n`,
                            m.attendees,
                          );
                        }}
                      >
                        Notes
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>

        <section className="call-drawer-sec">
          <h4 className="tasks-drawer-sec-hdr">Instant Call</h4>
          <div className="call-instant-box">
            <input
              type="text"
              className="tasks-drawer-search"
              placeholder="Meeting topic (optional)…"
              aria-label="Meeting topic"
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
            <div className="call-meeting-actions">
              <button type="button" className="btn primary call-btn-sm" onClick={handleStartCall}>
                Start Call
              </button>
              <button type="button" className="btn call-btn-sm" onClick={handleCopyInvite}>
                Copy Invite
              </button>
              {onEmailInvite && (
                <button type="button" className="btn call-btn-sm" onClick={handleEmailInvite}>
                  Email
                </button>
              )}
            </div>
          </div>
        </section>

        <section className="call-drawer-sec">
          <div className="call-sec-hdr-row">
            <h4 className="tasks-drawer-sec-hdr">Saved Rooms &amp; Channels</h4>
            <button
              type="button"
              className="call-link-btn"
              onClick={() => {
                setRoomErr("");
                setAddOpen((v) => !v);
              }}
            >
              {addOpen ? "Cancel" : "+ Save"}
            </button>
          </div>
          {addOpen && (
            <form className="call-room-form" onSubmit={handleSaveRoom}>
              <input
                type="text"
                className="tasks-drawer-search"
                placeholder="Room or channel name…"
                aria-label="Room or channel name"
                value={roomName}
                onChange={(e) => setRoomName(e.currentTarget.value)}
              />
              <input
                type="url"
                className="tasks-drawer-search"
                placeholder="https://meet.jit.si/team-standup"
                aria-label="Room or channel URL"
                value={roomUrl}
                onChange={(e) => setRoomUrl(e.currentTarget.value)}
              />
              <div className="call-room-form-row">
                <select
                  className="tasks-select"
                  aria-label="Room type"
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
          {customBase && /^https?:\/\//i.test(customBase) && (
            <div className="call-room-row is-pinned">
              <span className="call-room-icon" aria-hidden="true">
                <Icon name="video" size={13} />
              </span>
              <button
                type="button"
                className="call-room-open"
                title={customBase}
                onClick={() => void launchExternalCall(buildVideoCallUrl("custom"))}
              >
                Amalgative Huddle (Custom)
              </button>
            </div>
          )}
          {rooms.length === 0 && !customBase ? (
            <div className="tasks-drawer-empty">
              Pin frequent Jitsi, Huddle, Teams, Slack, or Matrix links for one-click access.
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
                  title="Copy link"
                  aria-label={`Copy ${room.name} link`}
                  onClick={() => copyText(room.url)}
                >
                  <Icon name="link" size={12} />
                </button>
                <button
                  type="button"
                  className="call-icon-btn"
                  title="Remove"
                  aria-label={`Remove ${room.name}`}
                  onClick={() => setRooms(deleteSavedCallRoom(room.id))}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))
          )}
        </section>

        <section className="call-drawer-sec">
          <h4 className="tasks-drawer-sec-hdr">Quick Chat &amp; Call</h4>
          {activeSender?.email && (
            <div className="call-person-row is-pinned">
              <div className="call-person-info">
                <strong>{activeSender.name || activeSender.email}</strong>
                <span>{activeSender.email}</span>
              </div>
              <div className="call-person-actions">
                {(() => {
                  const p = getContactCallPref(activeSender.email) ?? provider;
                  return (
                    <button
                      type="button"
                      className="call-icon-btn"
                      title={`Start video call (${videoProviderLabel(p)})`}
                      aria-label={`Call ${activeSender.email}`}
                      onClick={() =>
                        void launchExternalCall(
                          buildVideoCallUrl(p, {
                            title: activeSender.name || activeSender.email,
                            email: activeSender.email,
                          }),
                        )
                      }
                    >
                      <Icon name="video" size={12} />
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className="call-icon-btn"
                  title="Chat on Teams"
                  aria-label={`Teams chat with ${activeSender.email}`}
                  onClick={() => void launchExternalCall(buildChatUrl("teams", activeSender.email))}
                >
                  <Icon name="chat" size={12} />
                </button>
                <button
                  type="button"
                  className="call-icon-btn"
                  title="Open Google Chat"
                  aria-label="Open Google Chat"
                  onClick={() =>
                    void launchExternalCall(buildChatUrl("google_chat", activeSender.email))
                  }
                >
                  <span className="call-g-badge" aria-hidden="true">G</span>
                </button>
                {onComposeTo && (
                  <button
                    type="button"
                    className="call-icon-btn"
                    title="Send email"
                    aria-label={`Email ${activeSender.email}`}
                    onClick={() => onComposeTo(activeSender.email)}
                  >
                    <Icon name="envelope" size={12} />
                  </button>
                )}
              </div>
            </div>
          )}
          <input
            type="search"
            className="tasks-drawer-search"
            placeholder="Filter contacts…"
            aria-label="Filter contacts for call or chat"
            value={contactQuery}
            onChange={(e) => setContactQuery(e.currentTarget.value)}
          />
          {filteredContacts.length === 0 ? (
            <div className="tasks-drawer-empty">No matching contacts.</div>
          ) : (
            filteredContacts.map((c) => {
              const email = c.emails[0]!;
              return (
                <div key={c.id} className="call-person-row">
                  <div className="call-person-info">
                    <strong>{c.displayName || email}</strong>
                    <span>{email}</span>
                  </div>
                  <div className="call-person-actions">
                    {(() => {
                      const p = getContactCallPref(email) ?? provider;
                      return (
                        <button
                          type="button"
                          className="call-icon-btn"
                          title={`Start video call (${videoProviderLabel(p)})`}
                          aria-label={`Call ${c.displayName || email}`}
                          onClick={() =>
                            void launchExternalCall(
                              buildVideoCallUrl(p, {
                                title: c.displayName || email,
                                email,
                              }),
                            )
                          }
                        >
                          <Icon name="video" size={12} />
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      className="call-icon-btn"
                      title="Chat on Teams"
                      aria-label={`Teams chat with ${c.displayName || email}`}
                      onClick={() => void launchExternalCall(buildChatUrl("teams", email))}
                    >
                      <Icon name="chat" size={12} />
                    </button>
                    {onComposeTo && (
                      <button
                        type="button"
                        className="call-icon-btn"
                        title="Send email"
                        aria-label={`Email ${c.displayName || email}`}
                        onClick={() => onComposeTo(email)}
                      >
                        <Icon name="envelope" size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>
      </div>
    </aside>
  );
}
