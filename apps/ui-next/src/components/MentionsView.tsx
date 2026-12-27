import { useCallback, useEffect, useState } from "react";
import {
  amalgativeListMentions,
  amalgativeMarkMentionRead,
  openAmalgativeUri,
  type AmalgativeMentionDto,
} from "../lib/store";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";

interface Props {
  readonly onUnreadChange?: (count: number) => void;
}

export function MentionsView({ onUnreadChange }: Props) {
  const [filter, setFilter] = useState<"unread" | "all">("unread");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<readonly AmalgativeMentionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string>("");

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

  const exportCsv = () => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = [
      ["Actor", "Kind", "Status", "Time", "Excerpt", "Link"].join(","),
      ...shownItems.map((m) =>
        [
          esc(m.actor),
          esc(m.resourceKind ?? ""),
          m.readAt ? "Read" : "Unread",
          m.createdAt > 0
            ? esc(new Date(m.createdAt > 1e12 ? m.createdAt : m.createdAt * 1000).toISOString())
            : "",
          esc(m.excerpt),
          esc(m.openUri ?? ""),
        ].join(","),
      ),
    ];
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "amalgative-mail-mentions.csv";
    a.click();
    URL.revokeObjectURL(url);
    setNote(`Exported ${shownItems.length} mention(s) to CSV.`);
  };

  const copySummary = () => {
    const text = shownItems
      .map(
        (m) =>
          `@${m.actor}${m.resourceKind ? ` (${m.resourceKind.replace("_", " ")})` : ""}: ${m.excerpt}`,
      )
      .join("\n");
    void navigator.clipboard
      ?.writeText(text)
      .then(() => setNote(`Copied ${shownItems.length} mention(s) to clipboard.`));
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
        <h2>Mentions ({shownItems.length})</h2>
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
          <HubMoreMenu ariaLabel="More mention actions">
            {(close) => (
              <>
                {unreadItems.length > 0 && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    onClick={() => {
                      close();
                      void markAllRead();
                    }}
                  >
                    Mark All Read ({unreadItems.length})
                  </button>
                )}
                {shownItems.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="rp-snooze-item"
                      onClick={() => {
                        close();
                        copySummary();
                      }}
                    >
                      Copy Summary
                    </button>
                    <button
                      type="button"
                      className="rp-snooze-item"
                      onClick={() => {
                        close();
                        exportCsv();
                      }}
                    >
                      Export CSV
                    </button>
                  </>
                )}
                <div className="tasks-pop-div" />
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    void refresh();
                  }}
                >
                  Refresh
                </button>
              </>
            )}
          </HubMoreMenu>
        </div>
      </div>

      {note && <p className="prefs-note" role="status">{note}</p>}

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
