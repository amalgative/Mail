import { useMemo, useState } from "react";
import type { SavedDraft } from "../ipc/SavedDraft";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";

type DraftSort = "newest" | "oldest" | "subject";

export function DraftsView({
  drafts,
  onResume,
  onDiscard,
  onDuplicate,
  onNewMessage,
}: {
  readonly drafts: readonly SavedDraft[];
  readonly onResume: (draft: SavedDraft) => void;
  readonly onDiscard: (draftId: number) => void;
  readonly onDuplicate?: (draft: SavedDraft) => void;
  readonly onNewMessage: () => void;
}) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<DraftSort>("newest");
  const [confirmDiscardAll, setConfirmDiscardAll] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const visibleDrafts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? drafts.filter(
          (d) =>
            d.subject.toLowerCase().includes(q) ||
            d.to.join(" ").toLowerCase().includes(q) ||
            d.bodyPlain.toLowerCase().includes(q),
        )
      : [...drafts];
    if (sortBy === "oldest") {
      filtered.sort((a, b) => Number(a.updatedAt) - Number(b.updatedAt));
    } else if (sortBy === "subject") {
      filtered.sort((a, b) =>
        (a.subject.trim() || "(No subject)").localeCompare(b.subject.trim() || "(No subject)"),
      );
    } else {
      filtered.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
    }
    return filtered;
  }, [drafts, query, sortBy]);

  return (
    <div className="outbox-pane">
      <div className="outbox-head">
        <h2>Drafts ({visibleDrafts.length}{query.trim() ? ` / ${drafts.length}` : ""})</h2>
        <div className="subs-controls">
          {drafts.length > 0 && (
            <>
              <input
                type="search"
                className="prefs-search-input"
                aria-label="Search drafts"
                placeholder="Filter drafts…"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
              <HubMoreMenu ariaLabel="More draft actions">
                {(close) => (
                  <>
                    <label className="ml-pop-lbl" htmlFor="drafts-sort-select">
                      Sort by
                    </label>
                    <select
                      id="drafts-sort-select"
                      className="tasks-select"
                      aria-label="Sort drafts"
                      value={sortBy}
                      onChange={(e) => {
                        setSortBy(e.currentTarget.value as DraftSort);
                        close();
                      }}
                    >
                      <option value="newest">Newest first</option>
                      <option value="oldest">Oldest first</option>
                      <option value="subject">Subject A–Z</option>
                    </select>
                    <div className="tasks-pop-div" />
                    {confirmDiscardAll ? (
                      <div className="tasks-pop-row">
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() => {
                            setConfirmDiscardAll(false);
                            close();
                            for (const d of drafts) onDiscard(Number(d.id));
                          }}
                        >
                          Confirm Discard All
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setConfirmDiscardAll(false)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="rp-snooze-item hub-menu-danger"
                        onClick={() => setConfirmDiscardAll(true)}
                      >
                        Discard All ({drafts.length})
                      </button>
                    )}
                  </>
                )}
              </HubMoreMenu>
            </>
          )}
          <button type="button" className="btn primary" onClick={onNewMessage}>
            New Message
          </button>
        </div>
      </div>
      {drafts.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No saved drafts</div>
          <div className="empty-sub">Drafts auto-save as you write in Compose.</div>
        </div>
      ) : visibleDrafts.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No drafts match “{query}”</div>
          <div className="empty-sub">Try clearing the filter to view all saved drafts.</div>
        </div>
      ) : (
        <div className="outbox-list">
          {visibleDrafts.map((d) => {
            const idNum = Number(d.id);
            const toText = d.to.length > 0 ? d.to.join(", ") : "(No recipient)";
            const subj = d.subject.trim() || "(No subject)";
            const snippet = d.bodyPlain.trim().slice(0, 140);
            const fullBody = d.bodyPlain.trim();
            const wordCount = fullBody ? fullBody.split(/\s+/).length : 0;
            const isExpanded = expandedId === idNum;
            const updated = new Date(Number(d.updatedAt) * 1000).toLocaleString([], {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            });
            return (
              <div key={String(d.id)} className="outbox-row">
                <div className="outbox-row-main">
                  <div className="outbox-subj">
                    <Icon name="drafts" size={14} /> {subj}
                    {wordCount > 0 && (
                      <span className="draft-wc-pill">
                        {wordCount.toLocaleString()} {wordCount === 1 ? "word" : "words"}
                      </span>
                    )}
                  </div>
                  <div className="outbox-meta">
                    To: {toText} · Updated {updated}
                  </div>
                  {fullBody && (
                    <div className={isExpanded ? "draft-preview-full" : "draft-snippet"}>
                      {isExpanded ? fullBody : snippet}
                    </div>
                  )}
                </div>
                <div className="outbox-acts">
                  {fullBody.length > 140 && (
                    <button
                      type="button"
                      className="btn"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedId(isExpanded ? null : idNum)}
                    >
                      {isExpanded ? "Hide" : "Preview"}
                    </button>
                  )}
                  {onDuplicate && (
                    <button
                      type="button"
                      className="btn"
                      title="Create a copy of this draft"
                      onClick={() => onDuplicate(d)}
                    >
                      Duplicate
                    </button>
                  )}
                  <button type="button" className="btn primary" onClick={() => onResume(d)}>
                    Resume
                  </button>
                  <button type="button" className="btn danger" onClick={() => onDiscard(idNum)}>
                    Discard
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
