import { useCallback, useEffect, useState } from "react";
import { ReadingPane } from "./ReadingPane";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";
import { WindowControls } from "./WindowControls";
import { windowCommand } from "../lib/host";
import {
  archiveMessages,
  buildPrintableMessagesHtml,
  deleteMessages,
  exportMessageEml,
  getMessageSummary,
  loadBody,
  loadMailboxes,
  loadMessageImip,
  oneClickUnsubscribe,
  openAttachment,
  respondToImip,
  saveAttachment,
  setMessagesFlags,
  setWindowTheme,
  type MessageSummaryDto,
} from "../lib/store";
import { printHtmlDocument } from "../lib/printMessages";
import type { ImipInvite } from "../ipc/ImipInvite";
import type { MessageBody } from "../ipc/MessageBody";
import {
  getMailTags,
  getMessageNote,
  getMessageTagsMap,
  isMessagePinned,
  setMessageNote,
  toggleMessageTag,
  togglePinnedMessage,
  type MailTag,
} from "../lib/prefs";
import { callHost } from "../lib/host";
import type { Message, Party } from "../lib/types";

function parseParties(raw: string | null): Party[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .map((p) => {
          if (typeof p === "string") return { name: p, addr: p };
          if (p && typeof p === "object") {
            const o = p as { name?: string; display?: string; addr?: string; email?: string };
            const addr = o.addr ?? o.email ?? "";
            const name = o.name ?? o.display ?? addr;
            return { name, addr };
          }
          return null;
        })
        .filter((x): x is Party => x !== null);
    }
  } catch {
    // plain comma-separated fallback
  }
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((addr) => ({ name: addr, addr }));
}

function initialsFor(name: string): string {
  const parts = (name || "?").trim().split(/\s+/);
  if (parts.length >= 2) return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
  return (parts[0] ?? "?").slice(0, 2).toUpperCase();
}

export function PopoutReader({ messageId }: { readonly messageId: number }) {
  const [summary, setSummary] = useState<MessageSummaryDto | null>(null);
  const [accountMeta, setAccountMeta] = useState<{ accountId: number; accountLabel: string } | null>(null);
  const [body, setBody] = useState<MessageBody | null | undefined>(undefined);
  const [imip, setImip] = useState<ImipInvite | null>(null);
  const [headerOpen, setHeaderOpen] = useState(true);
  const [notice, setNotice] = useState<string>("");
  const [mailTags] = useState<MailTag[]>(() => getMailTags());
  const [msgTagsMap, setMsgTagsMap] = useState<Record<string, string[]>>(() => getMessageTagsMap());
  const [zoomPct, setZoomPct] = useState(100);
  const [pinned, setPinned] = useState<boolean>(() => isMessagePinned(messageId));
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string>(() => getMessageNote(messageId));
  const [noteSaved, setNoteSaved] = useState<string>(() => getMessageNote(messageId));

  useEffect(() => {
    const t = new URLSearchParams(location.search).get("theme");
    if (t === "light" || t === "dark" || t === "oled") {
      document.documentElement.setAttribute("data-theme", t);
      void setWindowTheme(t);
    }
    const syncPin = () => setPinned(isMessagePinned(messageId));
    const syncTags = () => setMsgTagsMap(getMessageTagsMap());
    const syncNote = () => {
      const n = getMessageNote(messageId);
      setNoteSaved(n);
      setNoteDraft(n);
    };
    window.addEventListener("lm-pinned-msgs-changed", syncPin);
    window.addEventListener("lm-msg-tags-changed", syncTags);
    window.addEventListener("lm-msg-notes-changed", syncNote);
    const onStorage = () => {
      syncPin();
      syncTags();
      syncNote();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("lm-pinned-msgs-changed", syncPin);
      window.removeEventListener("lm-msg-tags-changed", syncTags);
      window.removeEventListener("lm-msg-notes-changed", syncNote);
      window.removeEventListener("storage", onStorage);
    };
  }, [messageId]);

  const dark =
    typeof document !== "undefined" &&
    (document.documentElement.dataset["mode"] === "dark" ||
      document.documentElement.dataset["mode"] === "oled");

  const reload = useCallback(async () => {
    const [sum, b, inv, mbs] = await Promise.all([
      getMessageSummary(messageId),
      loadBody(messageId, dark),
      loadMessageImip(messageId),
      loadMailboxes(),
    ]);
    setSummary(sum);
    if (sum?.mailboxId != null && Array.isArray(mbs)) {
      const mb = mbs.find((x) => Number(x.id) === Number(sum.mailboxId));
      setAccountMeta(
        mb ? { accountId: Number(mb.accountId), accountLabel: mb.accountName } : null,
      );
    } else {
      setAccountMeta(null);
    }
    setBody(b);
    setImip(inv);
  }, [messageId, dark]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void windowCommand("close");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const message: Message | null = summary
    ? {
        id: Number(summary.id),
        from: {
          name: summary.senderDisplay || summary.senderAddr || "Unknown",
          addr: summary.senderAddr ?? "",
        },
        initials: initialsFor(summary.senderDisplay || summary.senderAddr || "?"),
        ts: Number(summary.dateReceived),
        subject: summary.subject ?? "(No subject)",
        preview: "",
        to: parseParties(summary.toAddrs),
        cc: parseParties(summary.ccAddrs),
        date: new Date(Number(summary.dateReceived) * 1000).toLocaleString(),
        body: "",
        unread: (Number(summary.flags) & 1) === 0,
        flagged: (Number(summary.flags) & 4) !== 0,
        flagColours: Number(summary.flagColours),
        ...(accountMeta
          ? { accountId: accountMeta.accountId, accountLabel: accountMeta.accountLabel }
          : {}),
      }
    : null;

  const mailboxId = summary?.mailboxId != null ? Number(summary.mailboxId) : null;

  const openReply = (mode: "reply" | "reply_all" | "forward") => {
    const theme = document.documentElement.dataset["mode"] ?? "dark";
    void callHost("open_compose_window", { mode, replyTo: messageId, theme });
  };

  return (
    <div className="popout-reader-shell">
      <header className="popout-reader-head" data-tauri-drag-region>
        <div className="popout-reader-title" data-tauri-drag-region>
          {message?.subject ?? "Message"}
        </div>
        <div className="popout-reader-actions">
          <button type="button" className="icon-btn" title="Reply" aria-label="Reply" onClick={() => openReply("reply")}>
            <Icon name="reply" />
          </button>
          <button type="button" className="icon-btn" title="Forward" aria-label="Forward" onClick={() => openReply("forward")}>
            <Icon name="forward" />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Archive"
            aria-label="Archive"
            onClick={() => {
              void archiveMessages([messageId], mailboxId).then(() => windowCommand("close"));
            }}
          >
            <Icon name="archive" />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Delete"
            aria-label="Delete"
            onClick={() => {
              void deleteMessages([messageId], mailboxId).then(() => windowCommand("close"));
            }}
          >
            <Icon name="trash" />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={message?.flagged ? "Unflag" : "Flag"}
            aria-label={message?.flagged ? "Unflag" : "Flag"}
            onClick={() => {
              if (!message) return;
              void setMessagesFlags([messageId], mailboxId, { flagged: !message.flagged }).then(() => reload());
            }}
          >
            <Icon name="flag" />
          </button>
          <HubMoreMenu
            ariaLabel="More message actions"
            active={pinned || Boolean(noteSaved) || zoomPct !== 100}
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    togglePinnedMessage(messageId);
                    setNotice(pinned ? "Unpinned message." : "Pinned message to top.");
                  }}
                >
                  {pinned ? "Unpin Message" : "Pin to Top"}
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    setNoteOpen((v) => !v);
                  }}
                >
                  {noteSaved ? "Edit Private Note…" : "Add Private Note…"}
                </button>
                <div className="tasks-pop-div" />
                <span className="ml-pop-lbl">Text Size ({zoomPct}%)</span>
                <div className="tasks-pop-row">
                  <button
                    type="button"
                    className="qf-pill"
                    onClick={() => setZoomPct((z) => Math.max(80, z - 10))}
                  >
                    A−
                  </button>
                  <button
                    type="button"
                    className="qf-pill"
                    onClick={() => setZoomPct(100)}
                  >
                    100%
                  </button>
                  <button
                    type="button"
                    className="qf-pill"
                    onClick={() => setZoomPct((z) => Math.min(150, z + 10))}
                  >
                    A+
                  </button>
                </div>
                <div className="tasks-pop-div" />
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    void buildPrintableMessagesHtml([messageId])
                      .then((html) => printHtmlDocument(html))
                      .catch((e: unknown) => setNotice(String(e)));
                  }}
                >
                  Print Message…
                </button>
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    void exportMessageEml(messageId)
                      .then((p) => setNotice(`Exported to ${p}`))
                      .catch((e: unknown) => setNotice(String(e)));
                  }}
                >
                  Export as .eml…
                </button>
              </>
            )}
          </HubMoreMenu>
          <span className="popout-reader-sep" aria-hidden="true" />
          <WindowControls
            side="right"
            order={["minimise", "maximise", "close"]}
            onAction={(a) => void windowCommand(a)}
          />
        </div>
      </header>
      {notice && <div className="popout-reader-notice">{notice}</div>}
      {noteSaved && !noteOpen && (
        <div className="rp-pills-strip popout-note-strip" role="region" aria-label="Saved private note">
          <button
            type="button"
            className="rp-pill-btn rp-pill-note"
            title={noteSaved}
            onClick={() => setNoteOpen(true)}
          >
            Note: {noteSaved.length > 48 ? `${noteSaved.slice(0, 48)}…` : noteSaved}
          </button>
        </div>
      )}
      {noteOpen && (
        <div className="popout-note-bar" role="region" aria-label="Private note">
          <input
            type="text"
            className="popout-note-input"
            placeholder="Add a local private note for this message…"
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setMessageNote(messageId, noteDraft);
                setNoteOpen(false);
                setNotice(noteDraft.trim() ? "Saved private note." : "Cleared private note.");
              } else if (e.key === "Escape") {
                setNoteDraft(noteSaved);
                setNoteOpen(false);
              }
            }}
          />
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setMessageNote(messageId, noteDraft);
              setNoteOpen(false);
              setNotice(noteDraft.trim() ? "Saved private note." : "Cleared private note.");
            }}
          >
            Save
          </button>
          {noteSaved && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMessageNote(messageId, "");
                setNoteDraft("");
                setNoteOpen(false);
                setNotice("Cleared private note.");
              }}
            >
              Clear
            </button>
          )}
        </div>
      )}
      <div className="popout-reader-body" style={{ fontSize: `${zoomPct}%` }}>
        {message ? (
          <ReadingPane
            messages={[message]}
            selection={new Set([message.id])}
            showAddresses
            headerOpen={headerOpen}
            onToggleHeader={() => setHeaderOpen((v) => !v)}
            body={body}
            imip={imip}
            storeBacked
            onExportEml={exportMessageEml}
            mailTags={mailTags}
            activeTagIds={msgTagsMap[String(message.id)] ?? []}
            onToggleTag={(id, tagId) => setMsgTagsMap(toggleMessageTag(id, tagId))}
            onReply={() => openReply("reply")}
            onReplyAll={() => openReply("reply_all")}
            onForward={() => openReply("forward")}
            onArchive={() => {
              void archiveMessages([messageId], mailboxId).then(() => windowCommand("close"));
            }}
            onDelete={() => {
              void deleteMessages([messageId], mailboxId).then(() => windowCommand("close"));
            }}
            onToggleFlag={() => {
              void setMessagesFlags([messageId], mailboxId, { flagged: !message.flagged }).then(() => reload());
            }}
            onRespondImip={(id, partstat) => {
              void respondToImip(id, partstat)
                .then(() => {
                  setNotice(`RSVP sent: ${partstat.toLowerCase()}.`);
                  return reload();
                })
                .catch((e: unknown) => setNotice(String(e)));
            }}
            onOneClickUnsubscribe={(id) => {
              void oneClickUnsubscribe(id)
                .then(() => setNotice("Unsubscribed successfully."))
                .catch((e: unknown) => setNotice(String(e)));
            }}
            onSaveAttachment={(id, partId) => {
              void saveAttachment(id, partId)
                .then((saved) => setNotice(saved ? `Saved ${saved.filename}` : "Saved."))
                .catch((e: unknown) => setNotice(String(e)));
            }}
            onOpenAttachment={(id, partId) => {
              void openAttachment(id, partId).catch((e: unknown) => setNotice(String(e)));
            }}
          />
        ) : (
          <div className="empty-pane">Loading message…</div>
        )}
      </div>
    </div>
  );
}
