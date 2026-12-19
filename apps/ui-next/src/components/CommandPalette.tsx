import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";

export interface PaletteItem {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly hint?: string;
  readonly run: () => void;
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
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q) ||
        (it.hint ?? "").toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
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
        <div className="cmd-palette-list" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <div className="cmd-palette-empty">No matching commands</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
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
