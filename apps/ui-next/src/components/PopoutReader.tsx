import { useCallback, useEffect, useState } from "react";
import { ReadingPane } from "./ReadingPane";
import { Icon } from "./Icon";
import { WindowControls } from "./WindowControls";
import { windowCommand } from "../lib/host";
import {
  archiveMessages,
  buildPrintableMessagesHtml,
  deleteMessages,
  exportMessageEml,
  getMessageSummary,
  loadBody,
  loadMessageImip,
  oneClickUnsubscribe,
  openAttachment,
  respondToImip,
  saveAttachment,
  setMessagesFlags,
  type MessageSummaryDto,
} from "../lib/store";
import { printHtmlDocument } from "../lib/printMessages";
import type { ImipInvite } from "../ipc/ImipInvite";
import type { MessageBody } from "../ipc/MessageBody";
import { getMailTags, getMessageTagsMap, toggleMessageTag, type MailTag } from "../lib/prefs";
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
  const [body, setBody] = useState<MessageBody | null | undefined>(undefined);
  const [imip, setImip] = useState<ImipInvite | null>(null);
  const [headerOpen, setHeaderOpen] = useState(true);
  const [notice, setNotice] = useState<string>("");
  const [mailTags] = useState<MailTag[]>(() => getMailTags());
  const [msgTagsMap, setMsgTagsMap] = useState<Record<string, string[]>>(() => getMessageTagsMap());
  const [zoomPct, setZoomPct] = useState(100);

  const dark =
    typeof document !== "undefined" &&
    (document.documentElement.dataset["mode"] === "dark" ||
      document.documentElement.dataset["mode"] === "oled");

  const reload = useCallback(async () => {
    const [sum, b, inv] = await Promise.all([
      getMessageSummary(messageId),
      loadBody(messageId, dark),
      loadMessageImip(messageId),
    ]);
    setSummary(sum);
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
          <button
            type="button"
            className="icon-btn"
            title="Decrease font size"
            aria-label="Decrease font size"
            onClick={() => setZoomPct((z) => Math.max(80, z - 10))}
          >
            <span style={{ fontSize: 11, fontWeight: 600 }}>A−</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Increase font size"
            aria-label="Increase font size"
            onClick={() => setZoomPct((z) => Math.min(150, z + 10))}
          >
            <span style={{ fontSize: 11, fontWeight: 600 }}>A+</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Print message"
            aria-label="Print message"
            onClick={() => {
              void buildPrintableMessagesHtml([messageId])
                .then((html) => printHtmlDocument(html))
                .catch((e: unknown) => setNotice(String(e)));
            }}
          >
            <Icon name="drafts" />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Export as .eml"
            aria-label="Export as .eml"
            onClick={() => {
              void exportMessageEml(messageId)
                .then((p) => setNotice(`Exported to ${p}`))
                .catch((e: unknown) => setNotice(String(e)));
            }}
          >
            <Icon name="download" />
          </button>
          <span className="popout-reader-sep" aria-hidden="true" />
          <WindowControls
            side="right"
            order={["minimise", "maximise", "close"]}
            onAction={(a) => void windowCommand(a)}
          />
        </div>
      </header>
      {notice && <div className="popout-reader-notice">{notice}</div>}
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
