import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { absorbToken, type Field, type Query, type Scope } from "../lib/query";
import { getSavedSearches, saveSavedSearches, type SavedSearchEntry } from "../lib/prefs";
import type { SearchSuggestionGroup } from "../ipc/SearchSuggestionGroup";

interface Props {
  readonly query: Query;
  readonly onChange: (q: Query) => void;
  /** 03 §9 point 1's scope. Absent on the fixture path, where there are no real
   *  mailboxes for a scope to mean anything against — which is why §9 lists the
   *  chips as "not built, and deliberately not half-built". */
  readonly scope?: Scope;
  readonly onScope?: (s: Scope) => void;
  /** 03 §9 point 2's grouped suggestions.
   *
   * ⚠ Injected rather than called directly, so this component has no opinion
   * about where suggestions come from — the fixture path passes nothing and
   * renders no list, which is the same reason `scope` is optional. */
  readonly suggest?: (prefix: string) => Promise<SearchSuggestionGroup[]>;
  readonly onSaveSearch?: () => void;
  readonly onFocusChange?: (focused: boolean) => void;
}

const SCOPES: readonly { id: Scope; label: string }[] = [
  { id: "all", label: "All Mailboxes" },
  { id: "mailbox", label: "Current Mailbox" },
  { id: "account", label: "Current Account" },
];

const RECENT_SEARCHES_KEY = "lm-mail:recent-searches:v1";
const MAX_RECENT_SEARCHES = 10;

interface RecentSearchEntry {
  readonly label: string;
  readonly query: Query;
}

function formatQueryLabel(q: Query): string {
  const parts = q.tokens.map((t) => `${t.field}:${t.value}`);
  const txt = q.text.trim();
  if (txt) parts.push(txt);
  return parts.join(" ").trim();
}

function loadRecentSearches(): RecentSearchEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: RecentSearchEntry[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as RecentSearchEntry).label === "string" &&
        (item as RecentSearchEntry).query &&
        typeof (item as RecentSearchEntry).query === "object"
      ) {
        const q = (item as RecentSearchEntry).query;
        out.push({
          label: (item as RecentSearchEntry).label,
          query: {
            tokens: Array.isArray(q.tokens) ? q.tokens : [],
            text: typeof q.text === "string" ? q.text : "",
          },
        });
      }
    }
    return out.slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

function saveRecentSearches(entries: readonly RecentSearchEntry[]): void {
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(entries.slice(0, MAX_RECENT_SEARCHES)));
  } catch {
    // ignore storage errors
  }
}

export function SearchField({
  query,
  onChange,
  scope,
  onScope,
  suggest,
  onSaveSearch,
  onFocusChange,
}: Props) {
  const [raw, setRaw] = useState("");
  const [recent, setRecent] = useState<RecentSearchEntry[]>(() => loadRecentSearches());
  const [saved, setSaved] = useState<SavedSearchEntry[]>(() => getSavedSearches());
  const [saveName, setSaveName] = useState("");
  useEffect(() => {
    const sync = () => setSaved(getSavedSearches());
    window.addEventListener("lm-saved-searches-changed", sync);
    return () => window.removeEventListener("lm-saved-searches-changed", sync);
  }, []);
  const [groups, setGroups] = useState<readonly SearchSuggestionGroup[]>([]);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [bFrom, setBFrom] = useState("");
  const [bSubject, setBSubject] = useState("");
  const [bHasAttach, setBHasAttach] = useState(false);
  const [bUnread, setBUnread] = useState(false);
  const [bFlagged, setBFlagged] = useState(false);
  const [bAfter, setBAfter] = useState("");
  const [bBefore, setBBefore] = useState("");
  const searchRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  // ⚠ A FLAT index over the grouped list. §9 groups for reading; the keyboard
  // moves through one sequence, because a user pressing ↓ is walking the list
  // they can see, not descending a tree.
  const [active, setActive] = useState(0);
  // ⚠⚠ Guards against an out-of-order response overwriting a newer one. Typing
  // is faster than a round trip, so without this the list can settle on the
  // answer to a prefix the user has already moved past — visible only as
  // suggestions that do not match what is in the field.
  const seq = useRef(0);
  // §9 point 1: the chips appear ON FOCUS, not permanently — the field is a
  // search box first and a scope control only while it is being used.
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!suggest) return;
    const mine = ++seq.current;
    let live = true;
    void suggest(raw).then((g) => {
      if (!live || mine !== seq.current) return;
      setGroups(g);
      setActive(0);
    });
    return () => {
      live = false;
    };
  }, [raw, suggest]);

  const flat = groups.flatMap((g) => g.items);
  const recordRecent = (q: Query) => {
    const label = formatQueryLabel(q);
    if (!label) return;
    setRecent((prev) => {
      const next = [{ label, query: q }, ...prev.filter((r) => r.label.toLowerCase() !== label.toLowerCase())].slice(
        0,
        MAX_RECENT_SEARCHES,
      );
      saveRecentSearches(next);
      return next;
    });
  };
  const clearRecent = () => {
    setRecent([]);
    saveRecentSearches([]);
  };
  const hasQuery = query.tokens.length > 0 || query.text.trim().length > 0;
  const saveCurrentSearch = (customLabel?: string) => {
    if (!hasQuery) return;
    const label = (customLabel ?? "").trim() || formatQueryLabel(query);
    if (!label) return;
    const entry: SavedSearchEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: label,
      tokens: query.tokens.map((t) => ({ field: t.field, value: t.value })),
      text: query.text,
    };
    const next = [entry, ...saved.filter((s) => s.name.toLowerCase() !== label.toLowerCase())];
    saveSavedSearches(next);
    setSaveName("");
  };
  const deleteSavedSearch = (id: string) => {
    saveSavedSearches(saved.filter((s) => s.id !== id));
  };
  const showSaved = focused && raw === "" && (saved.length > 0 || hasQuery);
  const showRecent = focused && raw === "" && query.tokens.length === 0 && recent.length > 0;
  // ⚠ The list is only offered while the field has focus, for the reason the
  // scope chips are: it is a search box first.
  const open = focused && (flat.length > 0 || showRecent || showSaved);

  function choose(i: number) {
    const s = flat[i];
    if (!s) return;
    // §9 point 3: a selected suggestion becomes a token pill.
    const nextQ: Query = { ...query, tokens: [...query.tokens, { field: s.field as Field, value: s.value }] };
    onChange(nextQ);
    recordRecent(nextQ);
    setRaw("");
    setGroups([]);
  }

  useEffect(() => {
    if (!builderOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!searchRef.current?.contains(e.target as Node)) setBuilderOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBuilderOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [builderOpen]);

  const applyBuilder = () => {
    const nextTokens: { field: Field; value: string }[] = [];
    if (bFrom.trim()) nextTokens.push({ field: "from", value: bFrom.trim() });
    if (bSubject.trim()) nextTokens.push({ field: "subject", value: bSubject.trim() });
    if (bHasAttach) nextTokens.push({ field: "has", value: "attachment" });
    if (bUnread) nextTokens.push({ field: "is", value: "unread" });
    if (bFlagged) nextTokens.push({ field: "is", value: "flagged" });
    if (bAfter.trim()) nextTokens.push({ field: "after", value: bAfter.trim() });
    if (bBefore.trim()) nextTokens.push({ field: "before", value: bBefore.trim() });
    const nextQ: Query = { tokens: nextTokens, text: query.text };
    onChange(nextQ);
    recordRecent(nextQ);
    setBuilderOpen(false);
  };

  const daysAgoIso = (days: number) => {
    const d = new Date(Date.now() - days * 86400 * 1000);
    return d.toISOString().slice(0, 10);
  };

  const quickChips: readonly { label: string; field: Field; value: string }[] = [
    { label: "Unread", field: "is", value: "unread" },
    { label: "Flagged", field: "is", value: "flagged" },
    { label: "Attachment", field: "has", value: "attachment" },
    { label: "PDF", field: "has", value: "pdf" },
    { label: "Image", field: "has", value: "image" },
    { label: "Last 7d", field: "after", value: daysAgoIso(7) },
    { label: "Last 30d", field: "after", value: daysAgoIso(30) },
  ];

  const toggleChip = (field: Field, value: string) => {
    const exists = query.tokens.some((t) => t.field === field && t.value === value);
    if (exists) {
      onChange({
        ...query,
        tokens: query.tokens.filter((t) => !(t.field === field && t.value === value)),
      });
    } else {
      onChange({
        ...query,
        tokens: [...query.tokens, { field, value }],
      });
      recordRecent({
        ...query,
        tokens: [...query.tokens, { field, value }],
      });
    }
  };

  const clearBuilder = () => {
    setBFrom("");
    setBSubject("");
    setBHasAttach(false);
    setBUnread(false);
    setBFlagged(false);
    setBAfter("");
    setBBefore("");
    setRaw("");
    onChange({ tokens: [], text: "" });
    setBuilderOpen(false);
  };

  return (
    <div className="search" id="search" ref={searchRef}>
      <Icon name="search" size={13} />
      {scope && onScope && focused && (
        <span id="search-scopes" role="radiogroup" aria-label="Search scope">
          {SCOPES.map((sc) => (
            <span
              key={sc.id}
              className={`scope${scope === sc.id ? " on" : ""}`}
              role="radio"
              aria-checked={scope === sc.id}
              tabIndex={0}
              data-scope={sc.id}
              // ⚠ `onMouseDown`, not `onClick`: a click blurs the input first,
              // which hides the chips before the handler runs and makes them
              // unclickable. The bug is invisible in a DOM check — the chip is
              // present and correct right up until a human tries to press it.
              onMouseDown={(e) => {
                e.preventDefault();
                onScope(sc.id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onScope(sc.id);
                }
              }}
            >
              {sc.label}
            </span>
          ))}
        </span>
      )}
      <span id="search-pills">
        {query.tokens.map((t, i) => (
          <span className="pill" key={`${t.field}:${t.value}:${i}`}>
            <span className="pill-f">{t.field}:</span> {t.value}
            <span
              className="pill-x"
              role="button"
              tabIndex={0}
              aria-label={`Remove ${t.field}: ${t.value}`}
              onClick={() =>
                onChange({ ...query, tokens: query.tokens.filter((_, n) => n !== i) })
              }
            >
              <Icon name="close" size={9} />
            </span>
          </span>
        ))}
      </span>
      <input
        id="search-input"
        ref={(el) => {
          searchInputRef.current = el;
        }}
        type="search"
        aria-label="Search mail"
        placeholder="Search"
        value={raw}
        onFocus={() => {
          setFocused(true);
          onFocusChange?.(true);
        }}
        onBlur={() => {
          setFocused(false);
          onFocusChange?.(false);
        }}
        onChange={(e) => {
          const next = absorbToken(query, e.target.value);
          setRaw(next.rest);
          onChange(next.query);
        }}
        role="combobox"
        aria-expanded={open}
        aria-controls="search-suggestions"
        aria-activedescendant={open ? `sugg-${active}` : undefined}
        onKeyDown={(e) => {
          if (open && flat.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            // ⚠ Wraps. A list short enough to see all of makes wrapping the
            // obvious behaviour, and stopping at the end reads as a stuck key.
            const n = flat.length;
            setActive((a) => (e.key === "ArrowDown" ? (a + 1) % n : (a - 1 + n) % n));
            return;
          }
          if (open && flat.length > 0 && e.key === "Enter") {
            e.preventDefault();
            choose(active);
            return;
          }
          if (e.key === "Enter") {
            recordRecent(query);
            return;
          }
          // Backspace at the start removes the last pill — the behaviour every
          // token field has, and the only one that feels right.
          if (e.key === "Backspace" && raw === "" && query.tokens.length) {
            onChange({ ...query, tokens: query.tokens.slice(0, -1) });
          } else if (e.key === "Escape") {
            // ⚠ Escape closes the LIST first and clears the query only when
            // there is no list. Clearing everything while a suggestion list is
            // open throws away work the user was in the middle of choosing.
            if (open) {
              setGroups([]);
              return;
            }
            setRaw("");
            onChange({ tokens: [], text: "" });
          }
        }}
      />
      {(hasQuery || raw.length > 0) && (
        <button
          type="button"
          className="search-clear-btn"
          aria-label="Clear search"
          title="Clear search"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setRaw("");
            setGroups([]);
            onChange({ tokens: [], text: "" });
            searchInputRef.current?.focus();
          }}
        >
          <Icon name="close" size={10} />
        </button>
      )}
      <button
        type="button"
        className={`search-filter-btn${builderOpen ? " on" : ""}`}
        aria-label="Search filters"
        aria-expanded={builderOpen}
        title="Visual search filters"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setBuilderOpen((v) => !v)}
      >
        <Icon name="sliders" size={12} />
      </button>
      {builderOpen && (
        <div className="search-builder" role="dialog" aria-label="Search filter builder">
          <div className="sb-title">Filter Mail</div>
          <label className="sb-row">
            <span>From</span>
            <input
              type="text"
              placeholder="sender or domain"
              value={bFrom}
              onChange={(e) => setBFrom(e.currentTarget.value)}
            />
          </label>
          <label className="sb-row">
            <span>Subject</span>
            <input
              type="text"
              placeholder="contains…"
              value={bSubject}
              onChange={(e) => setBSubject(e.currentTarget.value)}
            />
          </label>
          <div className="sb-checks">
            <label>
              <input
                type="checkbox"
                checked={bHasAttach}
                onChange={(e) => setBHasAttach(e.currentTarget.checked)}
              />
              Has attachment
            </label>
            <label>
              <input
                type="checkbox"
                checked={bUnread}
                onChange={(e) => setBUnread(e.currentTarget.checked)}
              />
              Unread
            </label>
            <label>
              <input
                type="checkbox"
                checked={bFlagged}
                onChange={(e) => setBFlagged(e.currentTarget.checked)}
              />
              Flagged
            </label>
          </div>
          <div className="sb-dates">
            <label>
              <span>After</span>
              <input
                type="date"
                value={bAfter}
                onChange={(e) => setBAfter(e.currentTarget.value)}
              />
            </label>
            <label>
              <span>Before</span>
              <input
                type="date"
                value={bBefore}
                onChange={(e) => setBBefore(e.currentTarget.value)}
              />
            </label>
          </div>
          <div className="search-quick-chips" role="group" aria-label="Quick filters">
            {quickChips.map((chip) => {
              const activeChip = query.tokens.some(
                (t) => t.field === chip.field && t.value === chip.value,
              );
              return (
                <button
                  key={`${chip.field}:${chip.value}`}
                  type="button"
                  className={`search-chip${activeChip ? " is-active" : ""}`}
                  onClick={() => toggleChip(chip.field, chip.value)}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
          <div className="sb-actions">
            <button type="button" className="btn" onClick={clearBuilder}>
              Clear
            </button>
            {hasQuery && (
              <div className="sb-save-inline">
                <input
                  type="text"
                  className="sb-save-input"
                  placeholder="Label (optional)"
                  aria-label="Saved search label"
                  value={saveName}
                  onChange={(e) => setSaveName(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      saveCurrentSearch(saveName);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => saveCurrentSearch(saveName)}
                >
                  Save Search
                </button>
              </div>
            )}
            {onSaveSearch && hasQuery && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setBuilderOpen(false);
                  onSaveSearch();
                }}
              >
                Save Smart Mailbox
              </button>
            )}
            <button type="button" className="btn primary" onClick={applyBuilder}>
              Apply
            </button>
          </div>
        </div>
      )}
      {open && (
        <div id="search-suggestions" role="listbox" aria-label="Search suggestions">
          <div className="search-quick-chips" aria-hidden="true">
            {quickChips.map((chip) => {
              const activeChip = query.tokens.some(
                (t) => t.field === chip.field && t.value === chip.value,
              );
              return (
                <button
                  key={`${chip.field}:${chip.value}`}
                  type="button"
                  className={`search-chip${activeChip ? " is-active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    toggleChip(chip.field, chip.value);
                  }}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
          <div className="search-op-chips" aria-hidden="true">
            <span className="search-op-lbl">Operators:</span>
            {(["from:", "to:", "subject:", "after:"] as const).map((op) => (
              <button
                key={op}
                type="button"
                className="search-chip search-op-chip"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setRaw((cur) => (cur.endsWith(" ") || cur === "" ? `${cur}${op}` : `${cur} ${op}`));
                  searchInputRef.current?.focus();
                }}
              >
                {op}
              </button>
            ))}
          </div>
          {showSaved && (
            <div className="search-saved-section" aria-hidden="true">
              <div className="search-recent-hdr">
                <span>Saved Searches</span>
                {hasQuery && (
                  <button
                    type="button"
                    className="search-recent-clear"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      saveCurrentSearch();
                    }}
                  >
                    Save current
                  </button>
                )}
              </div>
              {saved.length > 0 && (
                <div className="search-recent-chips">
                  {saved.map((s) => (
                    <span key={s.id} className="search-saved-chip">
                      <button
                        type="button"
                        className="search-chip"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const nextQ: Query = {
                            tokens: s.tokens.map((t) => ({ field: t.field as Field, value: t.value })),
                            text: s.text,
                          };
                          onChange(nextQ);
                          recordRecent(nextQ);
                        }}
                      >
                        {s.name}
                      </button>
                      <button
                        type="button"
                        className="search-saved-x"
                        title={`Remove saved search “${s.name}”`}
                        aria-label={`Remove saved search ${s.name}`}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          deleteSavedSearch(s.id);
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {showRecent && (
            <div className="search-recent-section" aria-hidden="true">
              <div className="search-recent-hdr">
                <span>Recent Searches</span>
                <button
                  type="button"
                  className="search-recent-clear"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    clearRecent();
                  }}
                >
                  Clear History
                </button>
              </div>
              <div className="search-recent-chips">
                {recent.map((r) => (
                  <button
                    key={r.label}
                    type="button"
                    className="search-chip"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onChange(r.query);
                      recordRecent(r.query);
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {groups.map((g) => {
            const before = groups
              .slice(0, groups.indexOf(g))
              .reduce((n, x) => n + x.items.length, 0);
            return (
              <div className="sugg-group" key={g.kind}>
                {/* ⚠ `aria-hidden`: the heading is structure for the eye. A
                    screen reader walking the listbox must hear options, and a
                    non-option child of a listbox is a role violation. */}
                <div className="sugg-kind" aria-hidden="true">
                  {g.kind}
                </div>
                {g.items.map((s, j) => {
                  const i = before + j;
                  return (
                    <div
                      key={`${s.field}:${s.value}`}
                      id={`sugg-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={`sugg${i === active ? " on" : ""}`}
                      // ⚠ `onMouseDown`, not `onClick` — the same trap the
                      // scope chips hit: a click blurs the input first, which
                      // closes the list before the handler runs.
                      onMouseDown={(e) => {
                        e.preventDefault();
                        choose(i);
                      }}
                      onMouseEnter={() => setActive(i)}
                    >
                      <span className="sugg-f">{s.field}:</span>
                      <span className="sugg-l">{s.label}</span>
                      {s.detail && <span className="sugg-d">{s.detail}</span>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
