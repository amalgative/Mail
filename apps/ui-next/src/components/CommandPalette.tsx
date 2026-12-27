import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";

export interface PaletteItem {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly hint?: string;
  readonly run: () => void;
}

const RECENT_CMDS_KEY = "lm-mail:recent-commands:v1";
const MAX_RECENT_CMDS = 6;

function loadRecentCmdIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_CMDS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(0, MAX_RECENT_CMDS)
      : [];
  } catch {
    return [];
  }
}

function recordRecentCmdId(id: string): void {
  try {
    const prev = loadRecentCmdIds();
    const next = [id, ...prev.filter((x) => x !== id)].slice(0, MAX_RECENT_CMDS);
    localStorage.setItem(RECENT_CMDS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function CommandPalette({
  items,
  onClose,
}: {
  readonly items: readonly PaletteItem[];
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentCmdIds());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const clearRecents = () => {
    setRecentIds([]);
    try {
      localStorage.removeItem(RECENT_CMDS_KEY);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      if (recentIds.length === 0) return items;
      const byId = new Map(items.map((it) => [it.id, it]));
      const recents: PaletteItem[] = [];
      const seen = new Set<string>();
      for (const id of recentIds) {
        const found = byId.get(id);
        if (found) {
          recents.push({ ...found, group: `Recent · ${found.group}` });
          seen.add(id);
        }
      }
      return [...recents, ...items.filter((it) => !seen.has(it.id))];
    }
    const words = q.split(/\s+/).filter(Boolean);
    const score = (it: PaletteItem): number => {
      const lbl = it.label.toLowerCase();
      const grp = it.group.toLowerCase();
      const hint = (it.hint ?? "").toLowerCase();
      const hay = `${grp} ${lbl} ${hint}`;
      if (lbl === q) return 0;
      if (lbl.startsWith(q)) return 1;
      if (lbl.includes(` ${q}`)) return 2;
      if (lbl.includes(q)) return 3;
      if (grp.startsWith(q) || hint.startsWith(q)) return 4;
      if (grp.includes(q) || hint.includes(q)) return 5;
      if (words.length > 1 && words.every((w) => hay.includes(w))) {
        const allInLabel = words.every((w) => lbl.includes(w));
        return allInLabel ? 6 : 7;
      }
      // Subsequence fuzzy fallback (e.g. "stdrk" -> "switch to dark")
      let pos = 0;
      for (const ch of q) {
        const hit = hay.indexOf(ch, pos);
        if (hit < 0) return -1;
        pos = hit + 1;
      }
      return 8;
    };
    return items
      .map((it) => ({ it, s: score(it) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => a.s - b.s)
      .map((x) => x.it);
  }, [items, query, recentIds]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    itemRefs.current[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    recordRecentCmdId(item.id);
    onClose();
    item.run();
  };

  return (
    <div
      className="sheet-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmd-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            if (filtered.length > 0) setActive((i) => (i + 1) % filtered.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (filtered.length > 0) setActive((i) => (i - 1 + filtered.length) % filtered.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            runItem(filtered[active]);
          }
        }}
      >
        <div className="cmd-palette-head">
          <Icon name="search" size={14} />
          <input
            ref={inputRef}
            type="text"
            className="cmd-palette-input"
            aria-label="Search commands"
            placeholder="Jump to mailbox, workspace, or action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="cmd-palette-esc" onClick={onClose}>
            Esc
          </button>
        </div>
        {!query.trim() && recentIds.length > 0 && (
          <div className="cmd-palette-meta">
            <span>Recent ({Math.min(recentIds.length, filtered.length)})</span>
            <button type="button" className="tasks-link-btn" onClick={clearRecents}>
              Clear
            </button>
          </div>
        )}
        {query.trim() && filtered.length > 0 && (
          <div className="cmd-palette-meta">
            <span>
              {filtered.length} matching {filtered.length === 1 ? "command" : "commands"}
            </span>
          </div>
        )}
        <div className="cmd-palette-list" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <div className="cmd-palette-empty">No matching commands</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={idx === active}
                className={`cmd-palette-item${idx === active ? " is-active" : ""}`}
                onMouseEnter={() => setActive(idx)}
                onClick={() => runItem(item)}
              >
                <span className="cmd-palette-group">{item.group}</span>
                <span className="cmd-palette-label">{item.label}</span>
                {item.hint && <span className="cmd-palette-hint">{item.hint}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
