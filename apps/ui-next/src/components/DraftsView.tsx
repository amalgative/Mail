import type { SavedDraft } from "../ipc/SavedDraft";
import { Icon } from "./Icon";

export function DraftsView({
  drafts,
  onResume,
  onDiscard,
  onNewMessage,
}: {
  readonly drafts: readonly SavedDraft[];
  readonly onResume: (draft: SavedDraft) => void;
  readonly onDiscard: (draftId: number) => void;
  readonly onNewMessage: () => void;
}) {
  return (
    <div className="outbox-pane">
      <div className="outbox-head">
        <h2>Drafts ({drafts.length})</h2>
        <button type="button" className="btn primary" onClick={onNewMessage}>
          New Message
        </button>
      </div>
      {drafts.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No saved drafts</div>
          <div className="empty-sub">Drafts auto-save as you write in Compose.</div>
        </div>
      ) : (
        <div className="outbox-list">
          {drafts.map((d) => {
            const idNum = Number(d.id);
            const toText = d.to.length > 0 ? d.to.join(", ") : "(No recipient)";
            const subj = d.subject.trim() || "(No subject)";
            const snippet = d.bodyPlain.trim().slice(0, 140);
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
                  </div>
                  <div className="outbox-meta">
                    To: {toText} · Updated {updated}
                  </div>
                  {snippet && <div className="draft-snippet">{snippet}</div>}
                </div>
                <div className="outbox-acts">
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
