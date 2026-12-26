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
  const [query, setQuery] = useState("");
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

  const unreadItems = items.filter((m) => !m.readAt);
  const shownItems = query.trim()
    ? items.filter((m) => {
        const q = query.trim().toLowerCase();
        return (
          m.actor.toLowerCase().includes(q) ||
          m.excerpt.toLowerCase().includes(q) ||
          (m.resourceKind ?? "").toLowerCase().includes(q)
        );
      })
    : items;

  const markAllRead = async () => {
    if (unreadItems.length === 0) return;
    setError(null);
    try {
      await Promise.all(unreadItems.map((m) => amalgativeMarkMentionRead(m.id)));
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
          <input
            type="search"
            className="prefs-search-input"
            aria-label="Filter mentions"
            placeholder="Filter mentions…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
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
          {unreadItems.length > 0 && (
            <button type="button" className="btn" onClick={() => void markAllRead()}>
              Mark All Read
            </button>
          )}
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

      {!loading && shownItems.length === 0 && (
        <div className="mentions-empty">
          <Icon name="sparkles" size={22} />
          <p>
            {query.trim()
              ? `No mentions match “${query}”.`
              : filter === "unread"
                ? "All caught up — no unread @mentions."
                : "No @mentions received yet."}
          </p>
        </div>
      )}

      <ul className="mentions-list">
        {shownItems.map((m) => (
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
