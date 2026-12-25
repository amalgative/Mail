import { useMemo, useState } from "react";
import { modLabel } from "../lib/menus";
import { getShortcutPrefs } from "../lib/prefs";
import { resolveSingleKeyMap, SINGLE_KEY_LABELS } from "../lib/shortcuts";

interface ShortcutRow {
  readonly group: string;
  readonly keys: string;
  readonly desc: string;
}

export function ShortcutsModal({
  modifier,
  onClose,
}: {
  readonly modifier: "ctrl" | "super";
  readonly onClose: () => void;
}) {
  const [filter, setFilter] = useState("");
  const mod = modLabel(modifier);
  const shortcutPrefs = getShortcutPrefs();
  const singleMap = resolveSingleKeyMap(shortcutPrefs.preset, shortcutPrefs.overrides);

  const rows = useMemo<readonly ShortcutRow[]>(
    () => [
      { group: "Navigation & Search", keys: `${mod}+K`, desc: "Open Command Palette" },
      { group: "Navigation & Search", keys: `${mod}+1`, desc: "Switch to Mail" },
      { group: "Navigation & Search", keys: `${mod}+2`, desc: "Switch to Calendar" },
      { group: "Navigation & Search", keys: `${mod}+3`, desc: "Switch to Contacts" },
      { group: "Navigation & Search", keys: `${mod}+4`, desc: "Switch to Tasks" },
      { group: "Navigation & Search", keys: `${mod}+F`, desc: "Focus search bar" },
      { group: "Navigation & Search", keys: `${mod}+P`, desc: "Print selected message(s)" },
      { group: "Navigation & Search", keys: `${mod}+Shift+S`, desc: "Save search as Smart Mailbox" },
      { group: "Navigation & Search", keys: `${mod}+Alt+S`, desc: "Show or hide sidebar" },
      { group: "Navigation & Search", keys: "J / K or ↓ / ↑", desc: "Next / previous message" },
      { group: "Navigation & Search", keys: "?", desc: "Open Keyboard Shortcuts" },
      ...(shortcutPrefs.preset !== "default"
        ? SINGLE_KEY_LABELS.filter((item) => Boolean(singleMap[item.action])).map((item) => ({
            group: `Preset (${shortcutPrefs.preset === "gmail" ? "Gmail" : "Custom"})`,
            keys: singleMap[item.action]!,
            desc: item.desc,
          }))
        : []),

      { group: "Mail", keys: `${mod}+N`, desc: "New message" },
      { group: "Mail", keys: `${mod}+Shift+N`, desc: "Get new mail (sync now)" },
      { group: "Mail", keys: `${mod}+R`, desc: "Reply to selected message" },
      { group: "Mail", keys: `${mod}+Shift+R`, desc: "Reply All" },
      { group: "Mail", keys: `${mod}+Shift+F`, desc: "Forward" },
      { group: "Mail", keys: `${mod}+Shift+U`, desc: "Toggle read / unread" },
      { group: "Mail", keys: `${mod}+Shift+L`, desc: "Toggle flag" },
      {
        group: "Mail",
        keys: modifier === "ctrl" ? "Ctrl+Alt+A" : "Ctrl+Super+A",
        desc: "Archive selected message(s)",
      },
      { group: "Mail", keys: `${mod}+Backspace`, desc: "Delete selected message(s)" },
      { group: "Mail", keys: "V", desc: "Quick-move selected message(s) to folder" },
      { group: "Mail", keys: "L", desc: "Quick-tag selected message(s)" },
      { group: "Mail", keys: `${mod}+Enter`, desc: "Send quick inline reply" },

      { group: "Compose", keys: `${mod}+Shift+D`, desc: "Send message" },
      { group: "Compose", keys: `${mod}+B`, desc: "Bold text" },
      { group: "Compose", keys: `${mod}+I`, desc: "Italic text" },
      { group: "Compose", keys: `${mod}+U`, desc: "Underline text" },
      { group: "Compose", keys: `${mod}+V`, desc: "Paste screenshot or file attachment" },
      { group: "Compose", keys: "Esc", desc: "Close open popover" },

      { group: "Calendar", keys: "Enter", desc: "Save event (in New/Edit Event popup)" },
      { group: "Calendar", keys: "Esc", desc: "Close New/Edit Event popup" },

      { group: "Window", keys: `${mod}+,`, desc: "Open Settings" },
      { group: "Window", keys: `${mod}+M`, desc: "Minimise window" },
      { group: "Window", keys: `${mod}+W`, desc: "Close window" },
      { group: "Window", keys: `${mod}+Q`, desc: "Quit Amalgative Mail" },
    ],
    [mod, modifier],
  );

  const grouped = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const visible = q
      ? rows.filter(
          (r) =>
            r.group.toLowerCase().includes(q) ||
            r.keys.toLowerCase().includes(q) ||
            r.desc.toLowerCase().includes(q),
        )
      : rows;
    const map = new Map<string, ShortcutRow[]>();
    for (const r of visible) {
      const list = map.get(r.group) ?? [];
      list.push(r);
      map.set(r.group, list);
    }
    return [...map.entries()];
  }, [rows, filter]);

  return (
    <div
      className="sheet-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet shortcuts-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
      >
        <div className="sheet-head">
          <h2>Keyboard Shortcuts</h2>
          <span className="sheet-close" role="button" tabIndex={0} onClick={onClose}>
            Done
          </span>
        </div>
        <div className="shortcuts-body">
          <input
            type="search"
            className="shortcuts-search"
            aria-label="Filter shortcuts"
            placeholder="Filter shortcuts…"
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {grouped.length === 0 ? (
            <div className="cmd-palette-empty">No shortcuts match “{filter}”</div>
          ) : (
            grouped.map(([group, items]) => (
              <section key={group} className="shortcuts-group">
                <h3>{group}</h3>
                {items.map((item) => (
                  <div key={`${group}-${item.keys}-${item.desc}`} className="shortcuts-row">
                    <span>{item.desc}</span>
                    <kbd>{item.keys}</kbd>
                  </div>
                ))}
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
