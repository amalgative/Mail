import { useEffect, useMemo, useState } from "react";
import { loadContacts } from "../lib/store";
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
