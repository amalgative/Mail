import { useMemo, useState } from "react";
import { fmtKeyCombo, isMacPlatform, modLabel } from "../lib/menus";
import { getShortcutPrefs } from "../lib/prefs";
import { resolveSingleKeyMap, SINGLE_KEY_LABELS } from "../lib/shortcuts";
import { printHtmlDocument } from "../lib/printMessages";

interface ShortcutRow {
  readonly group: string;
  readonly keys: string;
  readonly desc: string;
}

export function ShortcutsModal({
  modifier,
  onClose,
  onOpenSettings,
}: {
  readonly modifier: "ctrl" | "super";
  readonly onClose: () => void;
  readonly onOpenSettings?: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [copiedNote, setCopiedNote] = useState("");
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
      { group: "Navigation & Search", keys: `${mod}+5`, desc: "Switch to Calls & Chat" },
      { group: "Navigation & Search", keys: `${mod}+Shift+M`, desc: "Toggle Calls & Chat drawer" },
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
      { group: "Mail", keys: `${mod}+Shift+P`, desc: "Pin / unpin message to top" },
      { group: "Mail", keys: `${mod}+Shift+J`, desc: "Mark Junk / Not Junk" },
      { group: "Mail", keys: `${mod}+Shift+T`, desc: "Set 3-day follow-up reminder" },
      {
        group: "Mail",
        keys: isMacPlatform()
          ? "⌃⌘A"
          : modifier === "ctrl"
            ? "Ctrl+Alt+A"
            : "Ctrl+Super+A",
        desc: "Archive selected message(s)",
      },
      { group: "Mail", keys: `${mod}+Backspace`, desc: "Delete selected message(s)" },
      { group: "Mail", keys: "V", desc: "Quick-move selected message(s) to folder" },
      { group: "Mail", keys: "L", desc: "Quick-tag selected message(s)" },
      { group: "Mail", keys: fmtKeyCombo("Mod+Enter", modifier), desc: "Send quick inline reply" },

      { group: "Compose", keys: `${mod}+Shift+D`, desc: "Send message" },
      { group: "Compose", keys: `${mod}+B`, desc: "Bold text" },
      { group: "Compose", keys: `${mod}+I`, desc: "Italic text" },
      { group: "Compose", keys: `${mod}+U`, desc: "Underline text" },
      { group: "Compose", keys: `${mod}+V`, desc: "Paste screenshot or file attachment" },
      { group: "Compose", keys: `${mod}+Shift+V`, desc: "Paste as plain text (unformatted)" },
      { group: "Compose", keys: `${mod}+F / ${mod}+H`, desc: "Find & replace in draft" },
      { group: "Compose", keys: "Esc", desc: "Close open popover" },

      { group: "Calendar", keys: "T / G", desc: "Jump to Today / Go to Date" },
      { group: "Calendar", keys: "D / W / M / Y / A", desc: "Switch Day / Week / Month / Year / Agenda" },
      { group: "Calendar", keys: "← / → or H / L", desc: "Previous / next period" },
      { group: "Calendar", keys: "N", desc: "New calendar event" },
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
          <div className="tpl-io-actions">
            {onOpenSettings && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
              >
                Customize…
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                const md = grouped
                  .map(
                    ([group, items]) =>
                      `## ${group}\n\n` +
                      items.map((it) => `- \`${it.keys}\` — ${it.desc}`).join("\n"),
                  )
                  .join("\n\n");
                void navigator.clipboard?.writeText(`# Keyboard Shortcuts\n\n${md}\n`).then(
                  () => setCopiedNote("Copied as Markdown."),
                  () => setCopiedNote("Clipboard unavailable."),
                );
              }}
            >
              Copy .md
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const esc = (s: string) =>
                  s
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;");
                const body = grouped
                  .map(
                    ([group, items]) =>
                      `<h2 style="font-size:14px;margin:16px 0 6px;border-bottom:1px solid #d1d5db;padding-bottom:2px;">${esc(group)}</h2>` +
                      items
                        .map(
                          (it) =>
                            `<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:12px;"><span>${esc(it.desc)}</span><kbd style="font-family:monospace;padding:1px 5px;border:1px solid #d1d5db;border-radius:3px;">${esc(it.keys)}</kbd></div>`,
                        )
                        .join(""),
                  )
                  .join("");
                printHtmlDocument(
                  `<!doctype html><html><head><meta charset="utf-8"><title>Amalgative Mail — Keyboard Shortcuts</title></head><body style="font-family:system-ui,-apple-system,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#111827;"><h1 style="font-size:18px;margin:0 0 8px;">Amalgative Mail — Keyboard Shortcuts</h1>${body}</body></html>`,
                );
              }}
            >
              Print
            </button>
            <span className="sheet-close" role="button" tabIndex={0} onClick={onClose}>
              Done
            </span>
          </div>
        </div>
        <div className="shortcuts-body">
          {copiedNote && <p className="prefs-note" style={{ marginBottom: 6 }}>{copiedNote}</p>}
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
