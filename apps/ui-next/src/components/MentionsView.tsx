import { useCallback, useEffect, useState } from "react";
import {
  amalgativeListMentions,
  amalgativeMarkMentionRead,
  openAmalgativeUri,
  type AmalgativeMentionDto,
} from "../lib/store";
import { Icon } from "./Icon";

interface Props {
  readonly onUnreadChange?: (count: number) => void;
}

export function MentionsView({ onUnreadChange }: Props) {
  const [filter, setFilter] = useState<"unread" | "all">("unread");
  const [items, setItems] = useState<readonly AmalgativeMentionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [shown, unread] = await Promise.all([
        amalgativeListMentions(filter === "unread"),
        amalgativeListMentions(true),
      ]);
      setItems(shown);
      onUnreadChange?.(unread.length);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [filter, onUnreadChange]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const markRead = async (id: string) => {
    try {
      await amalgativeMarkMentionRead(id);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const openItem = async (item: AmalgativeMentionDto) => {
    if (item.openUri) {
      try {
        await openAmalgativeUri(item.openUri);
      } catch (e) {
        setError(String(e));
      }
    }
  };

  return (
    <section className="mentions-view" aria-label="Amalgative Mentions">
      <div className="mentions-header">
        <div>
          <h2>Mentions</h2>
          <p className="shint">
            Live @mentions from Amalgative Redline, Draft, and Sequence. Kept separate from your Inbox.
          </p>
        </div>
        <div className="mentions-controls">
          <div className="segmented" role="group" aria-label="Filter mentions">
            <button
              type="button"
              className={filter === "unread" ? "active" : ""}
              onClick={() => setFilter("unread")}
            >
              Unread
            </button>
            <button
              type="button"
              className={filter === "all" ? "active" : ""}
              onClick={() => setFilter("all")}
            >
              All
            </button>
          </div>
          <button type="button" className="btn" onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <p className="onboarding-error" role="alert">
          {error}
        </p>
      )}

      {loading && <p className="shint">Loading mentions…</p>}

      {!loading && items.length === 0 && (
        <div className="mentions-empty">
          <Icon name="sparkles" size={22} />
          <p>{filter === "unread" ? "All caught up — no unread @mentions." : "No @mentions received yet."}</p>
        </div>
      )}

      <ul className="mentions-list">
        {items.map((m) => (
          <li key={m.id} className={`mention-card${m.readAt ? "" : " unread"}`}>
            <div className="mention-top">
              <strong>@{m.actor}</strong>
              {m.resourceKind && (
                <span className="mention-kind">{m.resourceKind.replace("_", " ")}</span>
              )}
              <span className="mention-time">
                {m.createdAt > 0
                  ? new Date(m.createdAt > 1e12 ? m.createdAt : m.createdAt * 1000).toLocaleString()
                  : ""}
              </span>
            </div>
            <p className="mention-excerpt">{m.excerpt}</p>
            <div className="mention-actions">
              {m.openUri && (
                <button type="button" className="btn primary" onClick={() => void openItem(m)}>
                  Open in App
                </button>
              )}
              {!m.readAt && (
                <button type="button" className="btn" onClick={() => void markRead(m.id)}>
                  Mark Read
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
