import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { compareText } from "../lib/collate";
import type { MessageWindow } from "../lib/window";
import type { Message, SortKey } from "../lib/types";
import { formatListDate } from "../lib/format";
import { describe, isEmpty, matches, type Query } from "../lib/query";
import { Icon } from "./Icon";
import { FLAG_COLOURS, flagColourHex } from "../lib/flags";
import {
  DEFAULT_LIST_W,
  getAccountColour,
  getAccountColoursMap,
  getDensityPref,
  getMessageNotesMap,
  getPinnedMessageIds,
  setListWidthPref,
  setPinnedMessageIds,
  togglePinnedMessage,
  type ListDensity,
  type MailTag,
} from "../lib/prefs";
import { avatarColour, getCachedContactPhotoUrl, loadContactPhotoUrl } from "../lib/avatar";
import { recordListWork } from "../lib/frames";
import {
  classifyMessageCategory,
  INBOX_CATEGORIES,
  type ConcreteInboxCategory,
  type InboxCategory,
} from "../lib/categories";

export type ListQuickFilter = "all" | "unread" | "flagged" | "attachments";

export type RowHoverAction = "archive" | "delete" | "toggleRead" | "toggleFlag" | "snooze";

export type ContextMessageAction =
  | "reply"
  | "replyAll"
  | "forward"
  | "forwardAsAttachment"
  | "toggleRead"
  | "toggleFlag"
  | "archive"
  | "junk"
  | "notJunk"
  | "blockSender"
  | "createRule"
  | "addToTasks"
  | "muteThread"
  | "copyLink"
  | "delete";

interface Props {
  readonly messages: readonly Message[];
  readonly selection: ReadonlySet<number>;
  readonly openThreads: ReadonlySet<number>;
  readonly grouped: boolean;
  readonly sortbar: boolean;
  readonly sort: SortKey;
  readonly query: Query;
  /** Whether the last store-backed search went through `messages_fts`.
   *  `undefined` on the fixture path and when no search is active. */
  readonly searchUsedIndex?: boolean;
  readonly onSelect: (id: number, mods: { range: boolean; toggle: boolean }) => void;
  readonly onToggleThread: (id: number) => void;
  readonly onSort: (k: SortKey) => void;
  readonly onToggleGrouped: () => void;
  readonly onContextAction?: (action: ContextMessageAction) => void;
  readonly onSetFlagColour?: (colourMask: number) => void;
  readonly quickFilter?: ListQuickFilter;
  readonly onQuickFilterChange?: (f: ListQuickFilter) => void;
  readonly accountFilterOptions?: readonly { readonly id: number; readonly label: string }[];
  readonly showInboxCategories?: boolean;
  readonly inboxCategory?: InboxCategory;
  readonly onInboxCategoryChange?: (c: InboxCategory) => void;
  readonly categoryOverrides?: Readonly<Record<string, ConcreteInboxCategory>>;
  readonly onRecategorizeSender?: (addr: string, cat: ConcreteInboxCategory) => void;
  readonly emptyableLabel?: "Trash" | "Junk" | null;
  readonly onEmptyMailbox?: () => void;
  readonly onSaveSearch?: () => void;
  readonly onFilterFromSender?: (senderAddr: string) => void;
  readonly onSearchServer?: () => void;
  readonly searchServerBusy?: boolean;
  readonly searchServerNote?: string;
  readonly showResizeHandle?: boolean;
  readonly showAccountDot?: boolean;
  readonly moveTargets?: readonly { readonly id: number; readonly name: string }[];
  readonly onMoveTo?: (destMailboxId: number) => void;
  readonly mutedThreads?: ReadonlySet<number>;
  readonly mailTags?: readonly MailTag[];
  readonly msgTagsMap?: Readonly<Record<string, readonly string[]>>;
  readonly onToggleTag?: (messageId: number, tagId: string) => void;
  readonly showAvatars?: boolean;
  readonly showDateGroups?: boolean;
  readonly contactLookup?: ReadonlyMap<string, { id: number; displayName: string; isVip: boolean }>;
  readonly onOpenPopout?: (messageId: number) => void;
  readonly onBulkAction?: (
    action: "markRead" | "archive" | "move" | "tag" | "delete" | "clear" | "notJunk",
  ) => void;
  readonly onRowAction?: (messageId: number, action: RowHoverAction) => void;
  readonly onMarkIdsRead?: (ids: readonly number[]) => void;
  /**
   * 03 §5's virtualised path — the store's row count and a sparse accessor.
   *
   * ⚠⚠ USED ONLY WHEN THE STORE CAN ORDER THE WHOLE MAILBOX, i.e. flat and
   * unsearched. The three cases it is NOT used for, each because the row set
   * the user sees is not the row set the store can page:
   *   · **grouped** — 03 §5 says a threaded row shows the LATEST message with a
   *     count chevron, which is one row per THREAD. `list::page` pages
   *     messages, so collapsing threads client-side changes how many rows exist
   *     and breaks the index the virtualiser scrolls by. That needs a
   *     thread-collapsed page from the store; `threads` already carries
   *     `last_date`, `message_count` and an index on the first, so the query
   *     exists to be written. It is NOT written, and grouping is ON BY DEFAULT.
   *   · **searching** — results are their own ordered set, already server-side
   *     and already one page.
   *   · **sort = subject** — `Sort` is `dateReceived | sender`. There is no
   *     subject ordering in the store, and sorting one loaded page by subject
   *     while claiming to show a 200k list would be a lie the user cannot see.
   */
  readonly window?: MessageWindow;
}

/** 03 §5: fixed row heights per density, so scroll position math is exact. */
const ROW_H_COMFORTABLE = 72;
const ROW_H_COMPACT = 46;

const SORTS: Record<SortKey, (a: Message, b: Message) => number> = {
  date: (a, b) => b.ts - a.ts,
  from: (a, b) => compareText(a.from.name, b.from.name),
  subject: (a, b) => compareText(a.subject, b.subject),
};

function dateGroupLabel(tsSec: number, nowMs: number): string {
  const msgDate = new Date(tsSec * 1000);
  const nowDate = new Date(nowMs);
  const startToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startMsg = new Date(msgDate.getFullYear(), msgDate.getMonth(), msgDate.getDate()).getTime();
  const diffDays = Math.round((startToday - startMsg) / 86_400_000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return "This Week";
  if (
    msgDate.getFullYear() === nowDate.getFullYear() &&
    msgDate.getMonth() === nowDate.getMonth()
  ) {
    return "This Month";
  }
  return "Older";
}

export function MessageList(p: Props) {
  // NFR-2's second budget: "a hard ceiling of 8 ms for list rendering work".
  //
  // ⚠⚠ Timed from the START of this render body to AFTER the commit's layout
  // effects, which is as close as a component can get to "what this list cost
  // this frame" without a profiling build of React.
  // ❗ `useLayoutEffect`, NOT `useEffect`: layout effects run BEFORE the browser
  // paints, so the span ends where the frame's work ends. A passive effect runs
  // after paint and would fold idle time into the number — which is exactly how
  // the `commit` phase this replaces reported 786 ms beside a 45 ms frame.
  // ⚠ `recordListWork` returns immediately unless a scroll burst is being
  // measured, so this costs one `performance.now()` in an ordinary run.
  const renderStart = performance.now();
  useLayoutEffect(() => {
    recordListWork(performance.now() - renderStart);
  });

  const searching = !isEmpty(p.query);
  const qf = p.quickFilter ?? "all";
  const icat = p.inboxCategory ?? "all";
  const [sortReversed, setSortReversed] = useState(false);
  const [unreadFirst, setUnreadFirst] = useState(false);
  const [accountFilterId, setAccountFilterId] = useState<number | null>(null);
  const [pinnedIds, setPinnedIds] = useState<Set<number>>(() => new Set(getPinnedMessageIds()));
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [confirmMarkVisible, setConfirmMarkVisible] = useState(false);
  const [filterPopOpen, setFilterPopOpen] = useState(false);
  const filterPopRef = useRef<HTMLDivElement | null>(null);
  const [, setAccountColourTick] = useState(0);
  useEffect(() => {
    setConfirmMarkVisible(false);
  }, [qf, accountFilterId, icat, pinnedOnly, p.query]);
  useEffect(() => {
    if (!filterPopOpen) return;
    const onDown = (e: PointerEvent) => {
      if (filterPopRef.current && !filterPopRef.current.contains(e.target as Node)) {
        setFilterPopOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFilterPopOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [filterPopOpen]);
  useEffect(() => {
    if (!p.accountFilterOptions || p.accountFilterOptions.length <= 1) {
      setAccountFilterId(null);
      return;
    }
    if (accountFilterId !== null && !p.accountFilterOptions.some((o) => o.id === accountFilterId)) {
      setAccountFilterId(null);
    }
  }, [p.accountFilterOptions, accountFilterId]);

  const allLoadedMessages: readonly Message[] = (() => {
    if (!p.window) return p.messages;
    const out: Message[] = [];
    for (let i = 0; i < p.window.total; i++) {
      const m = p.window.at(i);
      if (m) out.push(m);
    }
    return out.length > 0 ? out : p.messages;
  })();

  const pinnedCountInView = allLoadedMessages.reduce(
    (n, m) => n + (pinnedIds.has(m.id) ? 1 : 0),
    0,
  );
  const hasPinned = pinnedCountInView > 0;

  useEffect(() => {
    if (pinnedOnly && pinnedCountInView === 0) {
      setPinnedOnly(false);
    }
  }, [pinnedOnly, pinnedCountInView]);

  const sourcePool =
    p.window &&
    ((p.showInboxCategories && icat !== "all") ||
      qf !== "all" ||
      sortReversed ||
      unreadFirst ||
      accountFilterId !== null ||
      hasPinned ||
      pinnedOnly)
      ? allLoadedMessages
      : p.messages;

  const catUnreadCounts: Record<InboxCategory, number> = {
    all: 0,
    primary: 0,
    updates: 0,
    promotions: 0,
    social: 0,
  };
  if (p.showInboxCategories) {
    for (const m of allLoadedMessages) {
      if (!m.unread) continue;
      catUnreadCounts.all += 1;
      const addr = (m.from.addr ?? "").trim().toLowerCase();
      const isVip = Boolean(addr && p.contactLookup?.get(addr)?.isVip);
      catUnreadCounts[classifyMessageCategory(m, isVip, p.categoryOverrides)] += 1;
    }
  }

  // A child appears only under an expanded parent — but while a search is
  // active it appears on its own merits. Search that silently skips replies
  // inside collapsed threads is search that cannot be trusted.
  const visible = sourcePool.filter((m) => {
    if (!matches(m, p.query)) return false;
    if (qf === "unread" && !m.unread) return false;
    if (qf === "flagged" && !m.flagged) return false;
    if (qf === "attachments" && !m.files?.length) return false;
    if (pinnedOnly && !pinnedIds.has(m.id)) return false;
    if (accountFilterId !== null && m.accountId !== accountFilterId) return false;
    if (p.showInboxCategories && icat !== "all") {
      const addr = (m.from.addr ?? "").trim().toLowerCase();
      const isVip = Boolean(addr && p.contactLookup?.get(addr)?.isVip);
      if (classifyMessageCategory(m, isVip, p.categoryOverrides) !== icat) return false;
    }
    return searching || qf !== "all" || icat !== "all" || m.parent === undefined || p.openThreads.has(m.parent);
  });

  const sorted = [...visible].sort((a, b) => {
    const aPinned = pinnedIds.has(a.id);
    const bPinned = pinnedIds.has(b.id);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (unreadFirst && a.unread !== b.unread) {
      return a.unread ? -1 : 1;
    }
    const base = SORTS[p.sort](a, b);
    return sortReversed ? -base : base;
  });

  // Display order is computed, not assumed: children are placed under their
  // parent here rather than requiring the fixture array to be hand-sorted,
  // which would break the moment a message arrived out of order.
  const rows: Message[] = [];
  if (p.grouped && !searching) {
    const present = new Set(sorted.map((m) => m.id));
    for (const m of sorted) {
      if (m.parent !== undefined && present.has(m.parent)) continue;
      rows.push(m);
      for (const c of sorted) if (c.parent === m.id) rows.push(c);
    }
  } else {
    rows.push(...sorted);
  }

  const now = Date.now();

  // ⚠⚠ THE VIRTUALISED PATH ENGAGES ONLY WHEN THE STORE CAN ORDER THE WHOLE
  // MAILBOX — see `Props.window` for the three cases it cannot, and note that
  // one of them (grouping) is ON BY DEFAULT. The caller decides; this is a
  // second guard so the component cannot be handed a window it must not use.
  // ⚠ `!p.grouped` removed with migration 0010 — the store pages threads now,
  // so grouped is a virtualisable view like the flat one. Searching still is
  // not: results are their own ordered set.
  const virtual =
    p.window !== undefined &&
    !searching &&
    qf === "all" &&
    !sortReversed &&
    !unreadFirst &&
    accountFilterId === null &&
    !hasPinned &&
    !pinnedOnly &&
    (!p.showInboxCategories || icat === "all");
  const scroller = useRef<HTMLDivElement>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    msgId: number;
    senderAddr: string;
    unread: boolean;
    flagged: boolean;
    muted: boolean;
  } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ctxMenuRef.current;
    if (!ctxMenu || !el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(ctxMenu.x, window.innerWidth - rect.width - pad));
    let top: number;
    if (ctxMenu.y + rect.height + pad <= window.innerHeight) {
      top = ctxMenu.y;
    } else if (ctxMenu.y - rect.height >= pad) {
      top = ctxMenu.y - rect.height;
    } else {
      top = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [ctxMenu]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const onRowContextMenu = (e: React.MouseEvent, m: Message) => {
    if (!p.onContextAction) return;
    e.preventDefault();
    if (!p.selection.has(m.id)) {
      p.onSelect(m.id, { range: false, toggle: false });
    }
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      msgId: m.id,
      senderAddr: m.from.addr ?? "",
      unread: Boolean(m.unread),
      flagged: Boolean(m.flagged),
      muted: Boolean(p.mutedThreads?.has(m.parent ?? m.id)),
    });
  };
  const [density, setDensity] = useState<ListDensity>(() => getDensityPref());
  const [msgNotes, setMsgNotes] = useState<Record<string, string>>(() => getMessageNotesMap());
  useEffect(() => {
    const syncNotes = () => setMsgNotes(getMessageNotesMap());
    const syncPins = () => setPinnedIds(new Set(getPinnedMessageIds()));
    const syncColours = () => setAccountColourTick((n) => n + 1);
    window.addEventListener("lm-msg-notes-changed", syncNotes);
    window.addEventListener("lm-pinned-msgs-changed", syncPins);
    window.addEventListener("lm-account-colours-changed", syncColours);
    return () => {
      window.removeEventListener("lm-msg-notes-changed", syncNotes);
      window.removeEventListener("lm-pinned-msgs-changed", syncPins);
      window.removeEventListener("lm-account-colours-changed", syncColours);
    };
  }, []);
  useEffect(() => {
    const sync = () => setDensity(getDensityPref());
    window.addEventListener("lm-density-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("lm-density-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const rowH = density === "compact" ? ROW_H_COMPACT : ROW_H_COMFORTABLE;

  // ⚠ Hooks run on every render, so the virtualiser is constructed either way
  // and simply counts zero rows when it is not driving the list.
  const rowWindow = useVirtualizer({
    count: virtual ? p.window!.total : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowH,
    // ⚠ Eight rows either side. Enough that a fast wheel does not expose a
    // placeholder on this machine, small enough that the ~30 DOM rows 03 §5
    // promises stays true.
    overscan: 8,
  });
  useEffect(() => {
    rowWindow.measure();
  }, [rowH, rowWindow]);
  const items = rowWindow.getVirtualItems();
  // ⚠ Asking during render, not in an effect: the pages are wanted for the
  // frame being built, and `ensure` is idempotent and returns immediately for
  // pages already held or already in flight.
  if (virtual && items.length > 0) {
    p.window!.ensure(items[0]!.index, items[items.length - 1]!.index);
  }
  const singleSelectedId = p.selection.size === 1 ? [...p.selection][0] : undefined;
  useEffect(() => {
    if (!virtual || singleSelectedId === undefined || !p.window) return;
    const idx = p.window.indexOfId(singleSelectedId);
    if (idx >= 0) {
      rowWindow.scrollToIndex(idx, { align: "auto" });
    }
  }, [virtual, singleSelectedId, p.window, rowWindow]);

  return (
    <div
      className="list"
      role="grid"
      aria-label="Messages"
      // ⚠⚠ THE TRUE SET, NOT THE RENDERED WINDOW — 03 §5 §534 says so in
      // words, and this was `p.messages.length` while the store held 200,000
      // and the list held 200. A screen reader announced "row 3 of 200".
      aria-rowcount={virtual ? p.window!.total : p.messages.length}
    >
      {/* §5 said this header "appears on hover". It did, by switching from
          `display: none` to `display: flex` — so it ENTERED THE LAYOUT and
          shoved every row down ~26px the moment the pointer crossed the list,
          then back on the way out. Rows moved under the cursor, which is how a
          click lands on a message the user was not pointing at.

          It is now shown only when asked. Nothing is lost by that: every
          control in here — the three sorts and Group by Thread — is already in
          the View menu, so this bar was always a second way to reach them
          rather than the only one. */}
      <div className={`lhead${p.sortbar ? " on" : ""}`}>
        <span className="lhead-l">Sort</span>
        {(["date", "from", "subject"] as const).map((k) => (
          <span
            key={k}
            className={`lhead-o${p.sort === k ? " on" : ""}`}
            role="button"
            tabIndex={0}
            title={p.sort === k ? "Click again to flip sort order" : `Sort by ${k}`}
            onClick={() => {
              if (p.sort === k) setSortReversed((r) => !r);
              else {
                setSortReversed(false);
                p.onSort(k);
              }
            }}
          >
            {k[0]!.toUpperCase() + k.slice(1)}
            {p.sort === k ? (sortReversed ? " ↑" : " ↓") : ""}
          </span>
        ))}
        <span
          className={`lhead-o${unreadFirst ? " on" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => setUnreadFirst((v) => !v)}
        >
          Unread first
        </span>
        <span
          className={`lhead-o${p.grouped ? " on" : ""}`}
          role="button"
          tabIndex={0}
          style={{ marginInlineStart: "auto" }}
          onClick={p.onToggleGrouped}
        >
          Group by thread
        </span>
      </div>
      {searching && (p.onSaveSearch || p.onSearchServer) && (
        <div className="search-save-bar">
          <span className="search-save-desc">
            Search: {describe(p.query)}
            {p.searchServerNote ? ` · ${p.searchServerNote}` : ""}
          </span>
          <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
            {p.onSearchServer && (
              <button
                type="button"
                className="list-filter-pill"
                disabled={p.searchServerBusy}
                onClick={p.onSearchServer}
              >
                {p.searchServerBusy ? "Searching server…" : "Search on Server"}
              </button>
            )}
            {p.onSaveSearch && (
              <button type="button" className="list-filter-pill active" onClick={p.onSaveSearch}>
                Save as Smart Mailbox
              </button>
            )}
          </div>
        </div>
      )}
      {(p.onQuickFilterChange ||
        (p.accountFilterOptions && p.accountFilterOptions.length > 1) ||
        (p.showInboxCategories && p.onInboxCategoryChange)) && (() => {
        const isFilteredView =
          searching ||
          qf !== "all" ||
          accountFilterId !== null ||
          pinnedOnly ||
          (p.showInboxCategories && icat !== "all");
        const visibleUnreadIds = rows.filter((m) => m.unread).map((m) => m.id);
        const secondaryActiveCount =
          (qf === "attachments" ? 1 : 0) +
          (sortReversed ? 1 : 0) +
          (unreadFirst ? 1 : 0) +
          (accountFilterId !== null ? 1 : 0) +
          (p.showInboxCategories && icat !== "all" ? 1 : 0);
        const hasAnyActiveFilter = secondaryActiveCount > 0 || pinnedOnly || (qf !== "all" && qf !== "attachments");
        return (
          <div className="list-filter-bar ml-slim-bar">
            <div className="ml-slim-tabs" role="tablist" aria-label="Filter messages">
              {p.onQuickFilterChange &&
                (
                  [
                    ["all", "All"],
                    ["unread", "Unread"],
                    ["flagged", "Flagged"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={qf === id}
                    className={`list-filter-pill${qf === id ? " active" : ""}`}
                    onClick={() => p.onQuickFilterChange!(id)}
                  >
                    {label}
                  </button>
                ))}
              {pinnedCountInView > 0 && (
                <button
                  type="button"
                  className={`list-filter-pill${pinnedOnly ? " active" : ""}`}
                  title="Show only pinned messages in this mailbox"
                  onClick={() => setPinnedOnly((v) => !v)}
                >
                  Pinned ({pinnedCountInView})
                </button>
              )}
            </div>
            <div className="ml-slim-right">
              <span className="ml-view-count">
                {isFilteredView
                  ? `${rows.length} shown`
                  : visibleUnreadIds.length > 0
                    ? `${visibleUnreadIds.length} unread`
                    : ""}
              </span>
              <div className="ml-filter-anchor" ref={filterPopRef}>
                <button
                  type="button"
                  className={`list-filter-pill ml-filter-btn${secondaryActiveCount > 0 || filterPopOpen ? " active" : ""}`}
                  aria-expanded={filterPopOpen}
                  aria-haspopup="dialog"
                  onClick={() => setFilterPopOpen((v) => !v)}
                >
                  Filter &amp; Sort{secondaryActiveCount > 0 ? ` (${secondaryActiveCount})` : ""} ▾
                </button>
                {filterPopOpen && (
                  <div className="ml-filter-pop" role="dialog" aria-label="Filter and sort options">
                    <div className="ml-pop-sec">
                      <span className="ml-pop-lbl">Sort &amp; Order</span>
                      <div className="ml-pop-row">
                        <button
                          type="button"
                          className={`list-filter-pill${sortReversed ? " active" : ""}`}
                          title={sortReversed ? "Oldest / ascending first (click to reverse)" : "Newest / descending first (click to reverse)"}
                          onClick={() => setSortReversed((v) => !v)}
                        >
                          {sortReversed ? "↑ Oldest" : "↓ Newest"}
                        </button>
                        <button
                          type="button"
                          className={`list-filter-pill${unreadFirst ? " active" : ""}`}
                          title="Pin unread messages to the top of the list"
                          onClick={() => setUnreadFirst((v) => !v)}
                        >
                          Unread 1st
                        </button>
                        {p.onQuickFilterChange && (
                          <button
                            type="button"
                            className={`list-filter-pill${qf === "attachments" ? " active" : ""}`}
                            onClick={() =>
                              p.onQuickFilterChange!(qf === "attachments" ? "all" : "attachments")
                            }
                          >
                            Has Attachments
                          </button>
                        )}
                      </div>
                    </div>
                    {p.accountFilterOptions && p.accountFilterOptions.length > 1 && (
                      <div className="ml-pop-sec">
                        <span className="ml-pop-lbl">Account</span>
                        <div className="ml-pop-row" role="tablist" aria-label="Filter by account">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={accountFilterId === null}
                            className={`list-filter-pill${accountFilterId === null ? " active" : ""}`}
                            onClick={() => setAccountFilterId(null)}
                          >
                            All
                          </button>
                          {p.accountFilterOptions.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              role="tab"
                              aria-selected={accountFilterId === opt.id}
                              className={`list-filter-pill${accountFilterId === opt.id ? " active" : ""}`}
                              onClick={() => setAccountFilterId((cur) => (cur === opt.id ? null : opt.id))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {p.showInboxCategories && p.onInboxCategoryChange && (
                      <div className="ml-pop-sec">
                        <span className="ml-pop-lbl">Inbox Category</span>
                        <div className="ml-pop-row" role="tablist" aria-label="Inbox categories">
                          {INBOX_CATEGORIES.map((c) => {
                            const cnt = catUnreadCounts[c.id];
                            return (
                              <button
                                key={c.id}
                                type="button"
                                role="tab"
                                aria-selected={icat === c.id}
                                className={`list-filter-pill${icat === c.id ? " active" : ""}`}
                                onClick={() => p.onInboxCategoryChange!(c.id)}
                              >
                                {c.label}
                                {cnt > 0 && <span className="inbox-cat-count">{cnt}</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {(visibleUnreadIds.length > 0 || pinnedCountInView > 0 || hasAnyActiveFilter) && (
                      <div className="ml-pop-sec">
                        <span className="ml-pop-lbl">Quick Actions</span>
                        <div className="ml-pop-row">
                          {rows.some((m) => m.unread) && (
                            <button
                              type="button"
                              className="list-filter-pill"
                              title="Jump to next unread message"
                              onClick={() => {
                                const curIdx = rows.findIndex((m) => p.selection.has(m.id));
                                const after = rows.slice(curIdx + 1).find((m) => m.unread);
                                const target = after ?? rows.find((m) => m.unread);
                                if (target) p.onSelect(target.id, { range: false, toggle: false });
                                setFilterPopOpen(false);
                              }}
                            >
                              Next Unread
                            </button>
                          )}
                          {isFilteredView && visibleUnreadIds.length > 0 && p.onMarkIdsRead && (
                            confirmMarkVisible ? (
                              <>
                                <button
                                  type="button"
                                  className="list-filter-pill active"
                                  onClick={() => {
                                    p.onMarkIdsRead!(visibleUnreadIds);
                                    setConfirmMarkVisible(false);
                                    setFilterPopOpen(false);
                                  }}
                                >
                                  Confirm ({visibleUnreadIds.length})
                                </button>
                                <button
                                  type="button"
                                  className="list-filter-pill"
                                  onClick={() => setConfirmMarkVisible(false)}
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="list-filter-pill"
                                title="Mark all unread messages in this filtered view as read"
                                onClick={() => setConfirmMarkVisible(true)}
                              >
                                Mark Visible Read
                              </button>
                            )
                          )}
                          {pinnedCountInView > 0 && (
                            <button
                              type="button"
                              className="list-filter-pill"
                              title="Unpin all messages in this view"
                              onClick={() => {
                                const inView = new Set(allLoadedMessages.map((m) => m.id));
                                setPinnedMessageIds([...pinnedIds].filter((id) => !inView.has(id)));
                                setPinnedOnly(false);
                                setFilterPopOpen(false);
                              }}
                            >
                              Unpin All in View
                            </button>
                          )}
                          {hasAnyActiveFilter && (
                            <button
                              type="button"
                              className="list-filter-pill"
                              onClick={() => {
                                p.onQuickFilterChange?.("all");
                                setSortReversed(false);
                                setUnreadFirst(false);
                                setAccountFilterId(null);
                                setPinnedOnly(false);
                                p.onInboxCategoryChange?.("all");
                                setFilterPopOpen(false);
                              }}
                            >
                              Reset Filters
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
      {p.emptyableLabel && p.onEmptyMailbox && (p.messages.length > 0 || (p.window?.total ?? 0) > 0) && (
        <div className="empty-box-bar" role="region" aria-label={`Empty ${p.emptyableLabel}`}>
          {!confirmEmpty ? (
            <>
              <span>Items in {p.emptyableLabel}</span>
              <div className="empty-box-acts">
                {p.emptyableLabel === "Junk" && p.selection.size > 0 && p.onBulkAction && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => p.onBulkAction!("notJunk")}
                  >
                    Not Junk
                  </button>
                )}
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => setConfirmEmpty(true)}
                >
                  Empty {p.emptyableLabel}
                </button>
              </div>
            </>
          ) : (
            <>
              <span>Permanently clear {p.emptyableLabel}?</span>
              <div className="empty-box-acts">
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    setConfirmEmpty(false);
                    p.onEmptyMailbox!();
                  }}
                >
                  Confirm
                </button>
                <button type="button" className="btn" onClick={() => setConfirmEmpty(false)}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {p.selection.size > 1 && p.onBulkAction && (
        <div className="ml-bulk-bar" role="toolbar" aria-label="Bulk message actions">
          <span className="ml-bulk-count">{p.selection.size} selected</span>
          <div className="ml-bulk-acts">
            <button type="button" className="btn" onClick={() => p.onBulkAction!("markRead")}>
              Read
            </button>
            {p.emptyableLabel === "Junk" && (
              <button
                type="button"
                className="btn primary"
                onClick={() => p.onBulkAction!("notJunk")}
              >
                Not Junk
              </button>
            )}
            <button type="button" className="btn" onClick={() => p.onBulkAction!("archive")}>
              Archive
            </button>
            <button type="button" className="btn" onClick={() => p.onBulkAction!("move")}>
              Move
            </button>
            <button type="button" className="btn" onClick={() => p.onBulkAction!("tag")}>
              Tag
            </button>
            <button type="button" className="btn danger" onClick={() => p.onBulkAction!("delete")}>
              Delete
            </button>
            <button type="button" className="btn" onClick={() => p.onBulkAction!("clear")}>
              Clear
            </button>
          </div>
        </div>
      )}

      <div
        className={`list-scroll${p.showResizeHandle ? " has-splitter" : ""}`}
        ref={scroller}
      >
      {virtual ? (
        // 03 §5: "A 200k-row mailbox renders ~30 DOM rows."
        <div className="vrows" style={{ height: `${rowWindow.getTotalSize()}px` }}>
          {items.map((item) => {
            const m = p.window!.at(item.index);
            return (
              <div
                key={item.key}
                className="vrow"
                style={{ transform: `translateY(${item.start}px)`, height: `${rowH}px` }}
              >
                {m ? (
                  <Row m={m} index={item.index} now={now} p={p} onContextMenu={onRowContextMenu} noteText={msgNotes[String(m.id)]} pinned={pinnedIds.has(m.id)} />
                ) : (
                  // ⚠ A placeholder of the SAME HEIGHT, and it says what it is.
                  // A row that renders nothing would let the scrollbar lie
                  // about where the mail is while a page is in flight.
                  <div
                    className="msg msg-pending"
                    role="row"
                    aria-rowindex={item.index + 1}
                    aria-busy="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : rows.length === 0 ? (
        // §5: empty states are specific. "No messages" and "nothing matched a
        // search" are different situations and one string hides which.
        //
        // ⚠⚠ THE COMMENT ABOVE WAS TRUE AND THE CODE BELOW IT WAS NOT, until
        // 2026-08-19. Both cases rendered "No results / Nothing matches …",
        // which told a user with an empty mailbox that their SEARCH had failed
        // — and named a search they had not typed. It was invisible because
        // nothing could produce an empty list: the fixture always had five
        // messages, and the only way to empty it was to filter, which is the
        // other case. It appeared the moment the list started reading a real,
        // empty store.
        isEmpty(p.query) ? (() => {
          const hasLocalFilter =
            qf !== "all" ||
            accountFilterId !== null ||
            pinnedOnly ||
            (p.showInboxCategories && icat !== "all");
          return (
            <div className="empty">
              <div className="empty-title">No messages</div>
              <div className="empty-sub">
                {hasLocalFilter ? "No messages match the active filters" : "This mailbox is empty"}
              </div>
              {hasLocalFilter && (
                <button
                  type="button"
                  className="btn empty-reset-btn"
                  onClick={() => {
                    p.onQuickFilterChange?.("all");
                    setAccountFilterId(null);
                    setPinnedOnly(false);
                    p.onInboxCategoryChange?.("all");
                  }}
                >
                  Reset Filters
                </button>
              )}
            </div>
          );
        })() : (
          <div className="empty">
            <div className="empty-title">No results</div>
            <div className="empty-sub">Nothing matches {describe(p.query)}</div>
            {/* ⚠⚠ A THIRD SITUATION, AND THE HONEST WORDING IS DELIBERATE.
                Migration 0005 could not rebuild `messages_fts` without
                emptying it, so a store created before 2026-08-21 holds its
                mail and no index for it. ⚠ 0006 emptied it a second time, to
                split `to:` from `cc:` — which is why the wording names no
                version: "before this store was upgraded" stays true however
                many times the index has had to be rebuilt, and a string that
                named 0005 would have needed editing today. Zero rows from a text query therefore
                means EITHER nothing matched OR that mail was never indexed —
                and this component cannot tell which, so it says so rather than
                picking one. Claiming "your index is empty" would be wrong for
                every new store; saying only "nothing matches" is what sends a
                user hunting for mail they can see in the list. 06 §4 records
                the backfill as the named prerequisite that removes this. */}
            {p.searchUsedIndex === true && (
              <div className="empty-sub">
                Mail received before this store was upgraded is not indexed and
                cannot be found by text.
              </div>
            )}
          </div>
        )
      ) : (
        (() => {
          const useDateHeaders = p.sort === "date" && p.showDateGroups !== false;
          let lastGroup = "";
          return (
            <>
              {rows.map((m, i) => {
                const grp = useDateHeaders ? dateGroupLabel(m.ts, now) : "";
                const showHdr = useDateHeaders && grp !== lastGroup;
                if (showHdr) lastGroup = grp;
                return (
                  <div key={m.id}>
                    {showHdr && (
                      <div className="ml-date-hdr" role="separator" aria-label={grp}>
                        {grp}
                      </div>
                    )}
                    <Row m={m} index={i} now={now} p={p} onContextMenu={onRowContextMenu} noteText={msgNotes[String(m.id)]} pinned={pinnedIds.has(m.id)} />
                  </div>
                );
              })}
              {p.window &&
                p.showInboxCategories &&
                icat !== "all" &&
                allLoadedMessages.length < p.window.total && (
                  <div className="cat-load-more">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        p.window!.ensure(
                          allLoadedMessages.length,
                          Math.min(p.window!.total - 1, allLoadedMessages.length + 199),
                        );
                      }}
                    >
                      Load more messages ({allLoadedMessages.length} of {p.window.total} scanned)
                    </button>
                  </div>
                )}
            </>
          );
        })()
      )}
      </div>

      {ctxMenu && p.onContextAction && createPortal(
        <div
          ref={ctxMenuRef}
          className="dropdown ctx-menu"
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(
            [
              ["reply", "Reply"],
              ["replyAll", "Reply All"],
              ["forward", "Forward"],
              ["forwardAsAttachment", "Forward as Attachment (.eml)"],
            ] as const
          ).map(([act, label]) => (
            <button
              key={act}
              type="button"
              role="menuitem"
              className="mi ctx-item"
              onClick={() => {
                p.onContextAction!(act);
                setCtxMenu(null);
              }}
            >
              <span className="mcheck" />
              <span>{label}</span>
              <span className="maccel" />
            </button>
          ))}
          <div className="msep" />
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("copyLink");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>Copy Message Link</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("toggleRead");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>{ctxMenu.unread ? "Mark as Read" : "Mark as Unread"}</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("toggleFlag");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>{ctxMenu.flagged ? "Remove Flag" : "Flag"}</span>
            <span className="maccel" />
          </button>
          {p.onSetFlagColour && (
            <div className="flag-swatch-row" role="group" aria-label="Flag color">
              {FLAG_COLOURS.map((fc) => (
                <button
                  key={fc.mask}
                  type="button"
                  className="flag-swatch"
                  title={fc.name}
                  aria-label={`${fc.name} flag`}
                  style={{ background: fc.hex }}
                  onClick={() => {
                    p.onSetFlagColour!(fc.mask);
                    setCtxMenu(null);
                  }}
                />
              ))}
              <button
                type="button"
                className="flag-swatch clear"
                title="Clear flag"
                aria-label="Clear flag"
                onClick={() => {
                  p.onSetFlagColour!(0);
                  setCtxMenu(null);
                }}
              >
                ×
              </button>
            </div>
          )}
          <div className="msep" />
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("archive");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>Archive</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!(p.emptyableLabel === "Junk" ? "notJunk" : "junk");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>{p.emptyableLabel === "Junk" ? "Mark as Not Junk" : "Mark as Junk"}</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("blockSender");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>Block Sender</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("createRule");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>Create Rule from Sender…</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("addToTasks");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>Add to Tasks</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              togglePinnedMessage(ctxMenu.msgId);
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>{pinnedIds.has(ctxMenu.msgId) ? "Unpin Message" : "Pin to Top"}</span>
            <span className="maccel" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("muteThread");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>{ctxMenu.muted ? "Unmute Thread" : "Mute Thread"}</span>
            <span className="maccel" />
          </button>
          {p.onOpenPopout && (
            <button
              type="button"
              role="menuitem"
              className="mi ctx-item"
              onClick={() => {
                p.onOpenPopout!(ctxMenu.msgId);
                setCtxMenu(null);
              }}
            >
              <span className="mcheck" />
              <span>Open in New Window</span>
              <span className="maccel" />
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="mi ctx-item"
            onClick={() => {
              p.onContextAction!("delete");
              setCtxMenu(null);
            }}
          >
            <span className="mcheck" />
            <span>Delete</span>
            <span className="maccel" />
          </button>
          {ctxMenu.senderAddr && (
            <>
              <div className="msep" />
              {p.onFilterFromSender && (
                <button
                  type="button"
                  role="menuitem"
                  className="mi ctx-item"
                  onClick={() => {
                    p.onFilterFromSender!(ctxMenu.senderAddr);
                    setCtxMenu(null);
                  }}
                >
                  <span className="mcheck" />
                  <span>More from this sender</span>
                  <span className="maccel" />
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item"
                onClick={() => {
                  void navigator.clipboard?.writeText(ctxMenu.senderAddr);
                  setCtxMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>Copy sender email</span>
                <span className="maccel" />
              </button>
            </>
          )}
          {p.showInboxCategories && p.onRecategorizeSender && ctxMenu.senderAddr && (
            <>
              <div className="msep" />
              <div className="ctx-subhead">Move sender to category</div>
              <div className="ctx-tag-row">
                {(["primary", "updates", "promotions", "social"] as const).map((cat) => {
                  const targetMsg = allLoadedMessages.find((x) => x.id === ctxMenu.msgId);
                  const addr = ctxMenu.senderAddr.trim().toLowerCase();
                  const isVip = Boolean(addr && p.contactLookup?.get(addr)?.isVip);
                  const active =
                    (p.categoryOverrides?.[addr] ??
                      (targetMsg ? classifyMessageCategory(targetMsg, isVip, p.categoryOverrides) : "primary")) ===
                    cat;
                  const label = cat[0]!.toUpperCase() + cat.slice(1);
                  return (
                    <button
                      key={cat}
                      type="button"
                      className={`ctx-tag-chip${active ? " active" : ""}`}
                      onClick={() => {
                        p.onRecategorizeSender!(ctxMenu.senderAddr, cat);
                        setCtxMenu(null);
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {p.mailTags && p.mailTags.length > 0 && p.onToggleTag && (
            <>
              <div className="msep" />
              <div className="ctx-subhead">Tags</div>
              <div className="ctx-tag-row">
                {p.mailTags.map((tg) => {
                  const has = Boolean(p.msgTagsMap?.[String(ctxMenu.msgId)]?.includes(tg.id));
                  return (
                    <button
                      key={tg.id}
                      type="button"
                      className={`ctx-tag-chip${has ? " active" : ""}`}
                      style={{ borderColor: tg.colour, color: has ? "#fff" : tg.colour, background: has ? tg.colour : "transparent" }}
                      onClick={() => {
                        p.onToggleTag!(ctxMenu.msgId, tg.id);
                      }}
                    >
                      {tg.name}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {p.moveTargets && p.moveTargets.length > 0 && p.onMoveTo && (
            <>
              <div className="msep" />
              <div className="ctx-subhead">Move to</div>
              {p.moveTargets.slice(0, 6).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="menuitem"
                  className="mi ctx-item"
                  onClick={() => {
                    p.onMoveTo!(t.id);
                    setCtxMenu(null);
                  }}
                >
                  <span className="mcheck" />
                  <span>{t.name}</span>
                  <span className="maccel" />
                </button>
              ))}
            </>
          )}
        </div>,
        document.body,
      )}
      {p.showResizeHandle && (
        <div
          className="pane-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize message list"
          title="Drag to resize · double-click to reset"
          onDoubleClick={() => setListWidthPref(DEFAULT_LIST_W)}
          onPointerDown={(e) => {
            e.preventDefault();
            const target = e.currentTarget;
            const pid = e.pointerId;
            try {
              target.setPointerCapture(pid);
            } catch {
              // ignore if capture unavailable
            }
            const startX = e.clientX;
            const startW = target.parentElement?.getBoundingClientRect().width ?? DEFAULT_LIST_W;
            target.classList.add("dragging");
            document.body.classList.add("is-resizing-col");
            const onMove = (ev: PointerEvent) => {
              setListWidthPref(startW + (ev.clientX - startX));
            };
            const onUp = () => {
              try {
                target.releasePointerCapture(pid);
              } catch {
                // ignore
              }
              target.classList.remove("dragging");
              document.body.classList.remove("is-resizing-col");
              window.removeEventListener("pointermove", onMove);
              window.removeEventListener("pointerup", onUp);
              window.removeEventListener("pointercancel", onUp);
            };
            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
            window.addEventListener("pointercancel", onUp);
          }}
        />
      )}
    </div>
  );
}

/**
 * One row, shared by the paged and the virtualised paths.
 *
 * ⚠⚠ `index` is the row's POSITION, and `aria-rowindex` is 1-based. It used to
 * be `m.id + 1` — a message id, which is not a position and is not even
 * monotonic in display order. 03 §5 §534 wants a screen reader to announce
 * where you are in the list; a database key announces where the row was
 * inserted.
 */
const HIGHLIGHT_STOP_RE = /[^a-z0-9@._-]+/i;

function extractHighlightTerms(q: Query): string[] {
  const raw: string[] = [];
  if (q.text.trim()) {
    for (const part of q.text.trim().split(/\s+/)) {
      const cleaned = part.trim().replace(/^["']|["']$/g, "");
      if (cleaned.length >= 2) raw.push(cleaned);
    }
  }
  for (const tok of q.tokens) {
    if (
      tok.field === "from" ||
      tok.field === "to" ||
      tok.field === "cc" ||
      tok.field === "subject" ||
      tok.field === "body"
    ) {
      const cleaned = tok.value.trim().replace(/^["']|["']$/g, "");
      if (cleaned.length >= 2) raw.push(cleaned);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    const k = t.toLowerCase();
    if (seen.has(k) || !k.replace(HIGHLIGHT_STOP_RE, "")) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= 6) break;
  }
  return out;
}

function renderHighlighted(text: string, terms: readonly string[]): React.ReactNode {
  if (!text || terms.length === 0) return text;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(re);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="ml-hl">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function Row(props: {
  m: Message;
  index: number;
  now: number;
  p: Props;
  onContextMenu: (e: React.MouseEvent, m: Message) => void;
  noteText?: string | undefined;
  pinned?: boolean | undefined;
}) {
  const { m, index, now, p, onContextMenu, noteText, pinned } = props;
  const senderKey = m.from.addr?.trim().toLowerCase() ?? "";
  const contactId = senderKey ? p.contactLookup?.get(senderKey)?.id ?? null : null;
  const [photoUrl, setPhotoUrl] = useState<string | null>(() =>
    contactId ? getCachedContactPhotoUrl(contactId) ?? null : null,
  );
  useEffect(() => {
    if (!p.showAvatars || !contactId) {
      setPhotoUrl(null);
      return;
    }
    let alive = true;
    void loadContactPhotoUrl(contactId).then((url) => {
      if (alive) setPhotoUrl(url);
    });
    return () => {
      alive = false;
    };
  }, [p.showAvatars, contactId]);

  const showAv = Boolean(p.showAvatars);
  const hlTerms = extractHighlightTerms(p.query);
  const content = (
    <>
      <div className="from">
        {p.showAccountDot && m.accountId !== undefined && (
          <span
            className="acct-msg-dot"
            style={{ background: getAccountColour(m.accountId) }}
            aria-hidden="true"
          />
        )}
        <span className="from-name">{renderHighlighted(m.from.name, hlTerms)}</span>
        <span className="when">{formatListDate(m.ts, now)}</span>
      </div>
      {p.onRowAction && (
        <div
          className="msg-hover-acts"
          role="toolbar"
          aria-label="Quick message actions"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="msg-hover-btn"
            title="Archive"
            aria-label="Archive message"
            onClick={(e) => {
              e.stopPropagation();
              p.onRowAction?.(m.id, "archive");
            }}
          >
            <Icon name="archive" size={13} />
          </button>
          <button
            type="button"
            className="msg-hover-btn"
            title="Delete"
            aria-label="Delete message"
            onClick={(e) => {
              e.stopPropagation();
              p.onRowAction?.(m.id, "delete");
            }}
          >
            <Icon name="trash" size={13} />
          </button>
          <button
            type="button"
            className="msg-hover-btn"
            title={m.unread ? "Mark as Read" : "Mark as Unread"}
            aria-label={m.unread ? "Mark as Read" : "Mark as Unread"}
            onClick={(e) => {
              e.stopPropagation();
              p.onRowAction?.(m.id, "toggleRead");
            }}
          >
            <Icon name="envelope" size={13} />
          </button>
          <button
            type="button"
            className={`msg-hover-btn${m.flagged ? " is-flagged" : ""}`}
            title={m.flagged ? "Clear Flag" : "Flag"}
            aria-label={m.flagged ? "Clear Flag" : "Flag"}
            onClick={(e) => {
              e.stopPropagation();
              p.onRowAction?.(m.id, "toggleFlag");
            }}
          >
            <Icon name="flag" size={13} />
          </button>
          <button
            type="button"
            className="msg-hover-btn"
            title="Snooze until tomorrow 9:00 AM"
            aria-label="Snooze until tomorrow 9:00 AM"
            onClick={(e) => {
              e.stopPropagation();
              p.onRowAction?.(m.id, "snooze");
            }}
          >
            <Icon name="clock" size={13} />
          </button>
        </div>
      )}
      <div className="subject">
        <span className="txt">{renderHighlighted(m.subject, hlTerms)}</span>
        {/* 03 §5's count chevron. ⚠ Shown only when the STORE collapsed this
            row — `threadCount` is absent on a flat row, and `> 1` because a
            thread of one is not a conversation and a badge saying "1" on every
            message is noise the user has to learn to ignore. */}
        {m.threadCount !== undefined && m.threadCount > 1 ? (
          <span
            className="ind ind-thread"
            title={`${m.threadCount} messages in this conversation`}
            aria-label={`${m.threadCount} messages in this conversation`}
          >
            {m.threadCount}
          </span>
        ) : null}
        {p.mailTags && p.msgTagsMap && (() => {
          const ids = p.msgTagsMap[String(m.id)] ?? [];
          if (ids.length === 0) return null;
          const matched = ids
            .map((id) => p.mailTags!.find((t) => t.id === id))
            .filter((t): t is MailTag => Boolean(t));
          if (matched.length === 0) return null;
          return (
            <>
              {matched.slice(0, 2).map((tg) => (
                <span
                  key={tg.id}
                  className="ind ind-tag"
                  style={{ background: tg.colour }}
                  title={tg.name}
                >
                  {tg.name}
                </span>
              ))}
              {matched.length > 2 && (
                <span className="ind ind-muted">+{matched.length - 2}</span>
              )}
            </>
          );
        })()}
        {p.mutedThreads?.has(m.parent ?? m.id) ? (
          <span
            className="ind ind-muted"
            title="Thread muted"
            aria-label="Thread muted"
          >
            Muted
          </span>
        ) : null}
        {m.files?.length ? (
          <span className="ind ind-attach" title="Has attachment">
            <Icon name="paperclip" size={12} />
          </span>
        ) : null}
        {pinned ? (
          <span className="ind ind-pin" title="Pinned to top" aria-label="Pinned">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a6 6 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182a.5.5 0 0 1-.707-.708l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a6 6 0 0 1 1.013.16l3.134-3.133a3 3 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146" />
            </svg>
          </span>
        ) : null}
        {noteText ? (
          <span className="ind ind-note" title={`Note: ${noteText}`}>
            <Icon name="drafts" size={11} />
          </span>
        ) : null}
      </div>
      <div className="prev">
        <span className="txt">{renderHighlighted(m.preview, hlTerms)}</span>
        {(() => {
          const hex = flagColourHex(m.flagColours, m.flagged);
          return hex ? (
            <span className="ind ind-flag" title="Flagged" style={{ color: hex }}>
              <Icon name="flag" size={12} />
            </span>
          ) : null;
        })()}
        {m.thread && m.thread > 1 ? (
          <span
            className={`ind ind-thread${p.openThreads.has(m.id) ? " open" : ""}`}
            role="button"
            tabIndex={0}
            aria-expanded={p.openThreads.has(m.id)}
            aria-label={`${m.thread} messages in thread`}
            onClick={(e) => {
              // Expanding a thread is not selecting it.
              e.stopPropagation();
              p.onToggleThread(m.id);
            }}
          >
            {m.thread}
            <Icon name="chevron" size={11} />
          </span>
        ) : null}
      </div>
    </>
  );

  const customAcctColour = (() => {
    if (m.accountId === undefined) return undefined;
    const v = getAccountColoursMap()[String(m.accountId)];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  })();

  return (
    <div
      className={`msg${p.grouped && m.parent !== undefined ? " child" : ""}${showAv ? " has-avatar" : ""}`}
      style={customAcctColour ? ({ "--acct-color": customAcctColour } as React.CSSProperties) : undefined}
      data-account-colored={customAcctColour ? "true" : undefined}
      role="row"
      aria-rowindex={index + 1}
      aria-selected={p.selection.has(m.id)}
      data-i={m.id}
      draggable
      onDragStart={(e) => {
        const ids = p.selection.has(m.id) ? [...p.selection] : [m.id];
        e.dataTransfer.setData("application/x-lm-message-ids", JSON.stringify(ids));
        e.dataTransfer.effectAllowed = "move";
        try {
          const badge = document.createElement("div");
          badge.className = "ml-drag-badge";
          badge.textContent =
            ids.length === 1 ? "Moving 1 message" : `Moving ${ids.length} messages`;
          document.body.appendChild(badge);
          e.dataTransfer.setDragImage(badge, 16, 14);
          window.setTimeout(() => badge.remove(), 0);
        } catch {
          // ignore if drag image unsupported
        }
      }}
      onClick={(e) =>
        p.onSelect(m.id, { range: e.shiftKey, toggle: e.ctrlKey || e.metaKey })
      }
      onDoubleClick={() => p.onOpenPopout?.(m.id)}
      onContextMenu={(e) => onContextMenu(e, m)}
    >
      {m.unread && <div className="dot" />}
      {showAv ? (
        <>
          <span
            className="ml-avatar"
            style={
              photoUrl
                ? undefined
                : { background: avatarColour(m.from.addr || m.from.name), color: "#fff" }
            }
            aria-hidden="true"
          >
            {photoUrl ? <img src={photoUrl} alt="" className="avatar-img" /> : m.initials}
          </span>
          <div className="msg-body">{content}</div>
        </>
      ) : (
        content
      )}
    </div>
  );
}
