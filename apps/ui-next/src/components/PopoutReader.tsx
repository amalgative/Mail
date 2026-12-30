import { useCallback, useEffect, useState } from "react";
import { ReadingPane } from "./ReadingPane";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";
import { WindowControls } from "./WindowControls";
import { windowCommand } from "../lib/host";
import { isMacPlatform } from "../lib/menus";
import {
  allowRemoteFrom,
  archiveMessages,
  buildPrintableMessagesHtml,
  composeAndQueue,
  deleteMessages,
  downloadAttachment,
  exportMessageEml,
  getMessageSummary,
  loadAccountStatus,
  loadBody,
  loadMailboxes,
  loadMessageImip,
  oneClickUnsubscribe,
  openAttachment,
  previewAttachment,
  respondToImip,
  saveAttachment,
  setMessagesFlags,
  setWindowTheme,
  type AttachmentPreviewDto,
  type MessageSummaryDto,
} from "../lib/store";
import { printHtmlDocument } from "../lib/printMessages";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { ComposeSeed } from "../ipc/ComposeSeed";
import type { ImipInvite } from "../ipc/ImipInvite";
import type { MessageBody } from "../ipc/MessageBody";
import {
  getMailTags,
  getMessageNote,
  getMessageTagsMap,
  getUndoHoldSecs,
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
  const [accounts, setAccounts] = useState<readonly AccountStatus[]>([]);
  const [darkMessages, setDarkMessages] = useState<boolean>(
    () =>
      typeof document !== "undefined" &&
      (document.documentElement.dataset["mode"] === "dark" ||
        document.documentElement.dataset["mode"] === "oled"),
  );
  const [quickLook, setQuickLook] = useState<{
    messageId: number;
    partId: number;
    parts: readonly number[];
    zoom: number;
    loading: boolean;
    error: string | null;
    data: AttachmentPreviewDto | null;
    copied?: boolean;
  } | null>(null);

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
    const [sum, b, inv, mbs, accts] = await Promise.all([
      getMessageSummary(messageId),
      loadBody(messageId, darkMessages),
      loadMessageImip(messageId),
      loadMailboxes(),
      loadAccountStatus(),
    ]);
    setSummary(sum);
    if (Array.isArray(accts)) setAccounts(accts);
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
  }, [messageId, darkMessages]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (quickLook) {
          setQuickLook(null);
        } else {
          void windowCommand("close");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [quickLook]);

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
          {!isMacPlatform() && (
            <>
              <span className="popout-reader-sep" aria-hidden="true" />
              <WindowControls
                side="right"
                order={["minimise", "maximise", "close"]}
                onAction={(a) => void windowCommand(a)}
              />
            </>
          )}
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
            darkTheme={dark}
            darkMessages={darkMessages}
            onToggleDarkMessages={() => setDarkMessages((v) => !v)}
            storeBacked
            replyAccounts={accounts
              .filter((a) => a.enabled)
              .map((a) => ({
                id: Number(a.id),
                email: a.email,
                displayName: a.displayName,
              }))}
            onAllowRemote={(address, displayName) => {
              void allowRemoteFrom(address, displayName, messageId)
                .then(() => reload())
                .catch((e: unknown) => setNotice(String(e)));
            }}
            onQuickReply={async (msgId, text, replyMode, opts) => {
              const seed = await callHost<ComposeSeed | null>("prepare_compose", {
                messageId: msgId,
                mode: replyMode,
              });
              if (!seed) {
                setNotice("Could not prepare reply.");
                return;
              }
              const targetAcctId = opts?.accountId ?? Number(seed.accountId);
              const acct =
                accounts.find((a) => Number(a.id) === targetAcctId) ?? accounts[0];
              if (!acct) {
                setNotice("No account available to send from.");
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
              setNotice(replyMode === "reply_all" ? "Reply All queued." : "Reply queued.");
            }}
            onPopOutReply={(_msgId, text, replyMode) => {
              try {
                if (text.trim()) {
                  localStorage.setItem("lm-mail:compose-quick-prefix", text);
                }
              } catch {
                // ignore
              }
              openReply(replyMode);
            }}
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
            onSaveAllAttachments={async (id, partIds) => {
              for (const pid of partIds) {
                await saveAttachment(id, pid);
              }
              setNotice(`Saved ${partIds.length} attachments.`);
            }}
            onOpenAttachment={(id, partId) => {
              void openAttachment(id, partId).catch((e: unknown) => setNotice(String(e)));
            }}
            onDownloadAttachment={async (id, partId) => {
              await downloadAttachment(id, partId);
              await reload();
            }}
            onPreviewAttachment={(id, partId) => {
              const parts =
                body?.attachments?.filter((a) => a.downloaded).map((a) => Number(a.partId)) ?? [
                  partId,
                ];
              const list = parts.includes(partId) ? parts : [partId, ...parts];
              setQuickLook({
                messageId: id,
                partId,
                parts: list,
                zoom: 1,
                loading: true,
                error: null,
                data: null,
              });
              void previewAttachment(id, partId)
                .then((data) =>
                  setQuickLook((cur) =>
                    cur && cur.messageId === id && cur.partId === partId
                      ? { ...cur, loading: false, data }
                      : cur,
                  ),
                )
                .catch((e: unknown) =>
                  setQuickLook((cur) =>
                    cur && cur.messageId === id && cur.partId === partId
                      ? { ...cur, loading: false, error: String(e) }
                      : cur,
                  ),
                );
            }}
          />
        ) : (
          <div className="empty-pane">Loading message…</div>
        )}
      </div>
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
              <h2>{quickLook.data?.filename ?? "Attachment Preview"}</h2>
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
                {quickLook.data?.kind === "image" && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      title="Zoom out"
                      onClick={() =>
                        setQuickLook((cur) =>
                          cur
                            ? { ...cur, zoom: Math.max(0.5, +(cur.zoom - 0.25).toFixed(2)) }
                            : cur,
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
                          cur
                            ? { ...cur, zoom: Math.min(2, +(cur.zoom + 0.25).toFixed(2)) }
                            : cur,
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
                  onClick={() => {
                    void saveAttachment(quickLook.messageId, quickLook.partId)
                      .then((s) => setNotice(s ? `Saved ${s.filename}` : "Saved."))
                      .catch((e: unknown) => setNotice(String(e)));
                  }}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void openAttachment(quickLook.messageId, quickLook.partId).catch(
                      (e: unknown) => setNotice(String(e)),
                    );
                  }}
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
            ) : quickLook.data?.textContent !== null &&
              quickLook.data?.textContent !== undefined ? (
              <pre className="raw-source-pre ql-text">{quickLook.data.textContent}</pre>
            ) : (
              <div className="raw-source-status">
                Inline preview is not available for {quickLook.data?.mimeType ?? "this file type"}.
                Use Save or Open Externally.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
