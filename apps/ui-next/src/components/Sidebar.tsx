import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";
import { DEFAULT_SIDEBAR_W, getAccountColoursMap, setSidebarWidthPref, TAG_COLOURS, type MailTag } from "../lib/prefs";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { SyncProgress } from "../ipc/SyncProgress";
import type { SmartMailbox } from "../ipc/SmartMailbox";
import type { UnifiedKind } from "../lib/store";
import { buildAccountFolderTree, type FolderNode } from "../lib/folderTree";

interface Row {
  readonly kind: "row";
  readonly icon: IconName;
  readonly label: string;
  readonly count?: string;
  /** Mailbox contains unread VIP mail — §4 promotes the count to the accent. */
  readonly vip?: boolean;
  readonly kids?: readonly Omit<Row, "kind" | "kids">[];
}
interface Section {
  readonly kind: "sec";
  readonly label: string;
  readonly account?: string;
  readonly status?: "syncing" | "error" | "offline";
  /** 04 §2.5's watcher is broken for this account — see the store-backed
   *  branch below for why this is NOT a fourth `status`. Present in the
   *  fixture so `--selftest` exercises the rendering; the REAL branch is not
   *  matrix-covered, which App.tsx already states of every real row. */
  readonly pushBroken?: boolean;
  /** A fault on OUR side is backing this account off — see `Blocked::LocalFault`.
   *  ⚠ In the fixture for the SAME reason `pushBroken` is: the store-backed
   *  branch is not matrix-covered, and a chip with two implementations and one
   *  of them verified is exactly how §223's dot and the "No accounts" branch
   *  each shipped broken. The rig covers reachability; this covers rendering. */
  readonly localFault?: boolean;
  readonly total?: string;
}
type Item = Row | Section;

export const MAILBOXES: readonly Item[] = [
  { kind: "sec", label: "Favorites" },
  {
    kind: "row", icon: "inbox", label: "All Inboxes", count: "1,066", vip: true,
    kids: [
      { icon: "inbox", label: "Personal", count: "12", vip: true },
      { icon: "inbox", label: "Work", count: "3" },
      { icon: "inbox", label: "iCloud", count: "13" },
    ],
  },
  { kind: "row", icon: "flag", label: "Flagged", count: "243" },
  // ⚠⚠ FIXTURE DATA. These two rows are INVENTED, and this section is not the
  // one §9 point 5 fills — that one is built from `smart_mailboxes` on the
  // store-backed path below and never renders here.
  // ⚠ Left in place rather than deleted because the self-test asserts on this
  // fixture's exact shape, but grep for "Smart Mailboxes" and THIS is the first
  // hit — which reads as "the feature is built" to anyone checking that way.
  // It is not. The real one is `smart-sec` further down.
  { kind: "sec", label: "Smart Mailboxes" },
  { kind: "row", icon: "envelope", label: "Unread", count: "8" },
  { kind: "row", icon: "clock", label: "Today" },
  { kind: "sec", label: "On My Computer" },
  { kind: "row", icon: "trash", label: "Trash" },
  { kind: "sec", label: "iCloud", account: "iCloud" },
  { kind: "row", icon: "inbox", label: "Inbox", count: "13", vip: true },
  { kind: "row", icon: "compose", label: "Drafts", count: "5" },
  // ⚠ `pushBroken` on the SYNCING account on purpose, not the error one: the
  // whole claim of this indicator is that an account can be healthy and still
  // have lost live updates, and putting it on the `error` row would let a check
  // pass while the two were conflated.
  // ⚠ `localFault` rides on the SAME row, and both of those decisions matter.
  // SYNCING, because the claim is that an account can look healthy and still be
  // unable to sign in — the error dot means "the user must act", which a
  // keyring that unlocks itself does not.
  // ⚠⚠ AND ON THE ROW THAT ALREADY HAS `pushBroken`, deliberately: it is the
  // only arrangement that exercises two chips sharing one row, which is what
  // `.acct-local-fault ~ .acct-backoff` and the single `margin-inline-start:
  // auto` exist to handle.
  // ❗ The first draft put this on the `Work` row and CHANGED IT from `error` to
  // `syncing` to do so. That would have silently defanged "account status dots
  // are distinguishable", which compares distinct dot classes against distinct
  // computed looks: with both accounts syncing it compares 1 against 1 and
  // passes while measuring nothing.
  { kind: "sec", label: "Personal", account: "Personal", status: "syncing", pushBroken: true, localFault: true, total: "2,463" },
  { kind: "row", icon: "inbox", label: "Inbox", count: "12" },
  { kind: "sec", label: "Work", account: "Work", status: "error", total: "331" },
  { kind: "row", icon: "inbox", label: "Inbox", count: "3" },
];

const STATUS_TITLE = {
  syncing: "Syncing",
  error: "Sync error",
  offline: "Offline",
  /** §223's fourth state — see `.status-idle` in components.css for why the
   *  three named there were not enough once `sync:progress` existed. */
  idle: "Up to date",
} as const;

/**
 * A mailbox as the store describes it — 03 §4, backed by 06 §3.1.
 *
 * ⚠ When `boxes` is supplied the sidebar renders THESE and not the fixture.
 * The fixture path stays for `--selftest`, whose checks assert on its
 * structure: unified inboxes with per-account children, VIP accent counts, and
 * section collapsing. The store models none of that yet — 06 §3.1 has
 * `parent_id` and `role` but nothing populates a unified view — so pointing the
 * suite at real data would mean deleting checks to match missing features.
 */
export interface StoreBox {
  readonly id: number;
  readonly accountId: number;
  readonly parentId: number | null;
  readonly name: string;
  readonly path: string;
  readonly delimiter: string | null;
  readonly role: string | null;
  readonly total: number;
  readonly unread: number;
  readonly accountName: string;
}

interface Props {
  readonly selected: string;
  /** Exact store mailbox id when `boxes` is populated so accounts sharing a
   *  folder name (e.g. two INBOXes or Drafts) never highlight simultaneously. */
  readonly selectedId?: number;
  /** Store-backed mailboxes. Absent means render the fixture. */
  readonly boxes?: readonly StoreBox[];
  /** ⚠ Absent in the fixture path: the fixture's mailboxes have no store id,
   *  so selecting one could not change what the list queries. A control that
   *  looks live and does nothing is worse than one that is plainly inert. */
  readonly onSelect?: (id: number, label: string) => void;
  readonly expanded: ReadonlySet<string>;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggleDisclosure: (label: string) => void;
  readonly onToggleSection: (account: string) => void;
  /** 03 §223's status dot, keyed by the account's display name.
   *  ⚠ Absent in the fixture path — the fixture's own `status` values are
   *  demo data and must not be confused with a real account's state. */
  readonly statuses?: readonly AccountStatus[];
  /** 03 §223: "Clicking the error dot opens the account's error detail, not
   *  settings." ⚠ Absent means the dot is not clickable, which is honest —
   *  a control that looks live and does nothing is worse than an inert one. */
  readonly onOpenError?: (a: AccountStatus) => void;
  readonly onOpenConnectionDoctor?: () => void;
  /** 02 §5's `sync:progress`, keyed by `String(AccountStatus.id)`.
   *
   *  ⚠ Keyed by ACCOUNT ID and not by display name, unlike `statuses`. Two
   *  accounts may carry the same display name — nothing forbids it — and a
   *  name collision that merely renders the wrong heading is cosmetic, while
   *  one that attributes a sync to the wrong account is a lie about what the
   *  application is doing.
   *  ⚠ Absent means no event has arrived, which is also the state during the
   *  launch window `sync_engine::EMITTER` describes. The dot falls back to
   *  what `statuses` says, which is exactly the pre-2026-08-21 behaviour. */
  readonly progress?: ReadonlyMap<string, SyncProgress>;
  /** 03 §9 point 5's saved searches. Absent on the fixture path — see the
   *  ⚠⚠ on MAILBOXES' own "Smart Mailboxes" entry for why that matters. */
  readonly smart?: readonly SmartMailbox[];
  /** Opening one re-runs its predicate. ⚠ Absent means the rows render inert,
   *  which is the position `onSelect` takes for the same reason. */
  readonly onSelectSmart?: (m: SmartMailbox) => void;
  readonly onRemoveSmart?: (id: number) => void;
  readonly onCreateSmart?: (name: string, predicate: string) => Promise<string | null>;
  /** §9 point 5's transient "Search Results" item — present only while a
   *  search is actually showing. ⚠ NOT a saved mailbox and deliberately not
   *  drawn as one: it disappears when the query clears, and a row that vanishes
   *  must not look like a row the user created. */
  readonly searchResults?: { readonly label: string; readonly count: number };
  readonly onSelectSearch?: () => void;
  /** The naming row `⌘⇧S` opens. Absent means no save is in progress. */
  readonly naming?: {
    readonly value: string;
    readonly error?: string;
    readonly onChange: (v: string) => void;
    readonly onCommit: () => void;
    readonly onCancel: () => void;
  };
  /** Which smart mailbox is open, by id — `selected` keys off NAME and two
   *  saved searches may share a name with a real mailbox. */
  readonly selectedSmart?: number;
  readonly onAddAccount?: () => void;
  readonly onMoveMessages?: (ids: readonly number[], destMailboxId: number) => void;
  readonly onCreateMailbox?: (
    accountId: number,
    name: string,
    parentId?: number | null,
  ) => Promise<void> | void;
  readonly unifiedView?: UnifiedKind | null;
  readonly onSelectUnified?: (kind: UnifiedKind) => void;
  readonly onMarkAllReadMailbox?: (mailboxId: number) => void;
  readonly onRenameMailbox?: (mailboxId: number, newName: string) => Promise<void>;
  readonly onDeleteMailbox?: (mailboxId: number) => Promise<void>;
  readonly onEmptyMailbox?: (mailboxId: number) => Promise<void>;
  readonly onExportMailbox?: (mailboxId: number) => Promise<void>;
  readonly onRunRulesMailbox?: (mailboxId: number) => Promise<void>;
  readonly pinnedFolderIds?: readonly number[];
  readonly onTogglePinFolder?: (mailboxId: number) => void;
  readonly mailTags?: readonly MailTag[];
  readonly msgTagsMap?: Readonly<Record<string, readonly string[]>>;
  readonly activeTagId?: string | null;
  readonly onSelectTag?: (tagId: string | null) => void;
  readonly onCreateTag?: (name: string, colour: string) => void;
  readonly onDeleteTag?: (tagId: string) => void;
  readonly onDropMessagesOnTag?: (ids: readonly number[], tagId: string) => void;
  readonly onDropMessagesOnFavorite?: (
    ids: readonly number[],
    fav: "flagged" | "unread" | "archive" | "trash" | "junk",
  ) => void;
  readonly scheduledOpen?: boolean;
  readonly onSelectMentions?: () => void;
  readonly mentionsOpen?: boolean;
  readonly mentionsCount?: number;
  readonly scheduledCount?: number;
  readonly onSelectScheduled?: () => void;
  readonly snoozedOpen?: boolean;
  readonly snoozedCount?: number;
  readonly onSelectSnoozed?: () => void;
  readonly followUpsOpen?: boolean;
  readonly followUpsCount?: number;
  readonly onSelectFollowUps?: () => void;
  readonly subscriptionsOpen?: boolean;
  readonly onSelectSubscriptions?: () => void;
  readonly draftsOpen?: boolean;
  readonly draftsCount?: number;
  readonly onSelectDrafts?: () => void;
  readonly tasksOpen?: boolean;
  readonly tasksCount?: number;
  readonly onSelectTasks?: () => void;
  readonly attachmentsOpen?: boolean;
  readonly onSelectAttachments?: () => void;
}

const ROLE_ICON: Record<string, IconName> = {
  inbox: "inbox",
  sent: "sent",
  drafts: "drafts",
  trash: "trash",
  junk: "junk",
  spam: "junk",
  archive: "archive",
};

function mailboxIcon(role: string | null, name: string): IconName {
  const byRole = ROLE_ICON[(role ?? "").toLowerCase()];
  if (byRole) return byRole;
  const n = name.trim().toLowerCase();
  if (n === "inbox") return "inbox";
  if (n === "sent" || n === "sent mail" || n === "sent messages") return "sent";
  if (n === "drafts" || n === "draft") return "drafts";
  if (n === "archive" || n === "all mail") return "archive";
  if (n === "junk" || n === "spam") return "junk";
  if (n === "trash" || n === "deleted" || n === "deleted items" || n === "bin") return "trash";
  return "folder";
}

/** One account header, for BOTH sidebar implementations.
 *
 * ⚠⚠ **THIS COMPONENT EXISTS BECAUSE THE SAME BUG HAPPENED THREE TIMES.** The
 * fixture path and the store-backed path each drew this row from scratch, the
 * packaged self-test renders only the fixture, and every one of these was found
 * by reading a rig screenshot after tests, `tsc` and a green matrix:
 *
 *   1. 03 §223's status dot rendered as a bare heading (session ~19)
 *   2. an account with no mailboxes rendered "No accounts" (`bee12c9`)
 *   3. the account label wrapped to two lines, because only the fixture path
 *      wrapped it in `.lbl` (`d9fd6d6`)
 *
 * Each fix made the two paths AGREE about one more detail. They still differed
 * in the dot's class list, the dot's role, whether a chevron existed and
 * whether the backoff chip existed at all — so the next divergence was a matter
 * of time. One renderer, two callers that differ only in DATA, removes the
 * class rather than the third instance.
 *
 * ⚠ It does NOT make the self-test cover the store-backed path — that path
 * still needs real data and still needs the rig. What it does is make "the
 * fixture renders correctly" a stronger statement, because there is now only
 * one thing to render correctly.
 */
function AccountSection(a: {
  label: string;
  /** Absent means no dot at all — a plain section heading like "Favourites". */
  dot?: keyof typeof STATUS_TITLE;
  /** Extra props for the dot. The store-backed path makes it a button (03
   *  §223's way in to the error detail); the fixture path cannot. */
  dotProps?: Record<string, unknown>;
  chevron?: { open: boolean };
  pushBroken?: { title: string; data?: string };
  localFault?: { title: string; data?: string; onClick?: () => void };
  backoff?: { step: number; title?: string; onClick?: () => void };
  count?: React.ReactNode;
  accountColour?: string;
  sectionProps?: Record<string, unknown>;
  /** ⚠ EXPLICIT, not inferred from `dot`/`chevron`. The first draft derived it
   *  and silently dropped `.sec-acct` — and with it the padding and the hover
   *  affordance — from a store-backed account that had no status row yet, which
   *  is exactly the state a brand-new account is in. Inferring a class from
   *  adjacent data is how the two implementations drifted apart in the first
   *  place. */
  isAccount?: boolean;
}) {
  // ⚠⚠ The faults go on a SECOND LINE, and the reason is measured rather than
  // aesthetic. The sidebar is 220px (`--sidebar-width`), about 200px usable. A
  // dot, a push mark and the "Can't sign in" chip take roughly 115px of it,
  // which left about nine characters for the account name — observed on the rig
  // as `RIG ACCOU…`. A status message that eats the identity of the thing it is
  // describing is a poor trade.
  const notes = a.pushBroken || a.localFault || a.backoff;
  return (
    <div className={`sec${a.isAccount ? " sec-acct" : ""}`} {...(a.sectionProps ?? {})}>
      <div className="sec-main">
        {a.chevron && (
          <span className={`chev${a.chevron.open ? " open" : ""}`}>
            <Icon name="chevron" size={10} />
          </span>
        )}
        {a.accountColour && (
          <span
            className="acct-hdr-dot"
            style={{ background: a.accountColour }}
            aria-hidden="true"
          />
        )}
        <span className="lbl">{a.label}</span>
        {a.dot !== undefined && (
          <span
            className={`status status-${a.dot}`}
            {...(a.dotProps ?? {
              role: "img",
              "aria-label": `${a.label}: ${STATUS_TITLE[a.dot]}`,
              title: STATUS_TITLE[a.dot],
            })}
          />
        )}
        {a.count}
      </div>
      {notes && (
        <div className="sec-notes">
          {/*
            ⚠⚠ 04 §2.5's IDLE watcher is broken for this account — and this is
            DELIBERATELY NOT THE DOT. The account is still polling on its
            interval, so the dot's `syncing` is true; only push is gone. Making
            it `error` would claim the user must act, which is the one state
            03 §223 reserves for exactly that, and crying wolf there is how a
            user learns to ignore it.
            ⚠ Rendered from `pushBroken`, false until a watcher has failed
            TWICE — a single blip must not put a mark in the sidebar.
          */}
          {a.pushBroken && (
            <span
              className="acct-push-broken"
              role="img"
              aria-label={`${a.label}: live updates unavailable`}
              title={a.pushBroken.title}
              {...(a.pushBroken.data ? { "data-account-push-broken": a.pushBroken.data } : {})}
            />
          )}
          {/* A fault on OUR side — `Blocked::LocalFault`. ⚠ Gated on the local
              breaker being OPEN, not on a failed phase: the same anti-flap rule
              `pushBroken` uses. */}
          {a.localFault &&
            (a.localFault.onClick ? (
              <button
                type="button"
                className="acct-local-fault acct-local-fault-btn"
                aria-label={`${a.label}: cannot sign in, click to reconnect`}
                title={a.localFault.title}
                {...(a.localFault.data ? { "data-account-local-fault": a.localFault.data } : {})}
                onClick={(e) => {
                  e.stopPropagation();
                  a.localFault!.onClick!();
                }}
              >
                Can&rsquo;t sign in
              </button>
            ) : (
              <span
                className="acct-local-fault"
                aria-label={`${a.label}: cannot sign in, retrying`}
                title={a.localFault.title}
                {...(a.localFault.data ? { "data-account-local-fault": a.localFault.data } : {})}
              >
                Can&rsquo;t sign in
              </span>
            ))}
          {/* 02 §8's breaker, surfaced rather than hidden. ⚠ The STEP, not a
              duration: the ladder lives in `lm_sync::schedule` and a copy here
              would be a second place for it to be wrong. */}
          {a.backoff &&
            (a.backoff.onClick ? (
              <button
                type="button"
                className="acct-backoff acct-backoff-btn"
                data-account-backoff={String(a.backoff.step)}
                title={
                  a.backoff.title ??
                  `Repeated failures — waiting before the next attempt (step ${a.backoff.step + 1} of 02 §8's ladder)`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  a.backoff!.onClick!();
                }}
              >
                Retrying
              </button>
            ) : (
              <span
                className="acct-backoff"
                data-account-backoff={String(a.backoff.step)}
                title={
                  a.backoff.title ??
                  `Repeated failures — waiting before the next attempt (step ${a.backoff.step + 1} of 02 §8's ladder)`
                }
              >
                Retrying
              </span>
            ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar(p: Props) {
  const [dropTargetId, setDropTargetId] = useState<number | null>(null);
  const [dropTargetTagId, setDropTargetTagId] = useState<string | null>(null);
  const [addingSmart, setAddingSmart] = useState(false);
  const [newSmartName, setNewSmartName] = useState("");
  const [newSmartQuery, setNewSmartQuery] = useState("");
  const [newSmartErr, setNewSmartErr] = useState<string | null>(null);
  const [addingFolderAcct, setAddingFolderAcct] = useState<number | null>(null);
  const [folderQuery, setFolderQuery] = useState("");
  const [folderSearchOpen, setFolderSearchOpen] = useState(false);
  const [unreadFoldersOnly, setUnreadFoldersOnly] = useState(false);
  const [showAllFavs, setShowAllFavs] = useState<boolean>(() => {
    try {
      return localStorage.getItem("lm-sb-show-all-favs") === "1";
    } catch {
      return false;
    }
  });
  const toggleShowAllFavs = () => {
    setShowAllFavs((v) => {
      const next = !v;
      try {
        localStorage.setItem("lm-sb-show-all-favs", next ? "1" : "0");
      } catch {
        // ignore storage failures
      }
      return next;
    });
  };
  const [addingSubfolderParent, setAddingSubfolderParent] = useState<{
    accountId: number;
    parentId: number;
    parentKey: string;
  } | null>(null);
  const [addingTag, setAddingTag] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [newTagColour, setNewTagColour] = useState<string>(TAG_COLOURS[0]);
  const [acctColours, setAcctColours] = useState<Record<string, string>>(() => getAccountColoursMap());
  useEffect(() => {
    const sync = () => setAcctColours(getAccountColoursMap());
    window.addEventListener("lm-account-colours-changed", sync);
    return () => window.removeEventListener("lm-account-colours-changed", sync);
  }, []);
  const customAcctColour = (accountId: number): string | undefined => {
    const v = acctColours[String(accountId)];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const [newFolderName, setNewFolderName] = useState("");
  const [newSubfolderName, setNewSubfolderName] = useState("");
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [mbMenu, setMbMenu] = useState<{
    id: number;
    accountId: number;
    name: string;
    role: string | null;
    x: number;
    y: number;
  } | null>(null);
  const mbMenuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = mbMenuRef.current;
    if (!mbMenu || !el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(mbMenu.x, window.innerWidth - rect.width - pad));
    let top: number;
    if (mbMenu.y + rect.height + pad <= window.innerHeight) {
      top = mbMenu.y;
    } else if (mbMenu.y - rect.height >= pad) {
      top = mbMenu.y - rect.height;
    } else {
      top = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [mbMenu]);
  useEffect(() => {
    if (!mbMenu) return;
    const close = () => setMbMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [mbMenu]);
  const out: React.ReactNode[] = [];
  let hidden = false;

  // Store-backed: one section per account, then its mailboxes.
  function SidebarSplitter() {
    return (
      <div
        className="pane-splitter"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        title="Drag to resize · double-click to reset"
        onDoubleClick={() => setSidebarWidthPref(DEFAULT_SIDEBAR_W)}
        onPointerDown={(e) => {
          e.preventDefault();
          const target = e.currentTarget;
          const startX = e.clientX;
          const startW = target.parentElement?.getBoundingClientRect().width ?? DEFAULT_SIDEBAR_W;
          target.classList.add("dragging");
          document.body.classList.add("is-resizing-col");
          const onMove = (ev: PointerEvent) => {
            setSidebarWidthPref(startW + (ev.clientX - startX));
          };
          const onUp = () => {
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
    );
  }

  function mailboxTrashOrJunk(role: string | null | undefined, name: string): "Trash" | "Junk" | null {
    const r = (role ?? "").toLowerCase();
    if (r === "trash") return "Trash";
    if (r === "junk" || r === "spam") return "Junk";
    const n = name.trim().toLowerCase();
    if (["trash", "deleted", "deleted items", "bin"].includes(n)) return "Trash";
    if (["junk", "spam"].includes(n)) return "Junk";
    return null;
  }

  if (p.boxes) {
    const isMailboxSelected = (b: StoreBox) =>
      !p.unifiedView &&
      !p.scheduledOpen &&
      !p.snoozedOpen &&
      !p.followUpsOpen &&
      !p.subscriptionsOpen &&
      !p.draftsOpen &&
      !p.tasksOpen &&
      !p.attachmentsOpen &&
      !p.mentionsOpen &&
      p.selectedSmart === undefined &&
      !p.searchResults &&
      (p.selectedId !== undefined ? p.selectedId === b.id : p.selected === b.name);
    const byAccount = new Map<string, StoreBox[]>();
    // ⚠⚠ SEEDED FROM `statuses` FIRST, AND THAT IS THE FIX FOR A REAL DEFECT.
    // This map used to be built from `boxes` ALONE, so an account with no
    // mailbox rows produced `byAccount.size === 0` and the whole branch
    // returned "No accounts" — while an account existed.
    //
    // ❗ Found on the rig 2026-08-27 by driving the real app against a scratch
    // store holding one enabled account and zero mailboxes: the sidebar said
    // NO ACCOUNTS. Mailboxes are discovered by the first sync's `LIST`, so
    // EVERY account looks like this until one succeeds — which means 03 §223's
    // status dot was unreachable for exactly the account most likely to need
    // it: a new one that cannot connect. The error dot, the re-consent entry
    // point behind it, and the push indicator were all invisible together.
    //
    // ⚠ Nothing caught it: the unit tests assert the DATA (which was right),
    // and the packaged self-test renders the FIXTURE, whose accounts all have
    // mailboxes. Same shape as the §223 dot bug this file already records.
    for (const a of p.statuses ?? []) {
      byAccount.set(a.displayName, []);
    }
    for (const b of p.boxes) {
      const list = byAccount.get(b.accountName) ?? [];
      list.push(b);
      byAccount.set(b.accountName, list);
    }
    if (byAccount.size === 0) {
      // ⚠ Named, not blank. §4 has no empty state written down, and "no
      // mailboxes" and "the sidebar failed to load" look identical when both
      // render nothing.
      // ⚠ Now reached only when there are NO ACCOUNTS AT ALL, which is what it
      // has always claimed. Before the seeding above it also fired for an
      // account whose first sync had not landed — a confidently wrong sentence
      // about a store that did have one.
      return (
        <aside className="sidebar">
          <div className="sidebar-empty">
            <div className="sec">No accounts</div>
            <p className="sidebar-empty-copy">
              Connect an email account to start reading messages.
            </p>
            {p.onAddAccount && (
              <button type="button" className="btn primary" onClick={p.onAddAccount}>
                Add Mail Account…
              </button>
            )}
          </div>
        </aside>
      );
    }
    // ── 03 §9 point 5 / §215: Smart Mailboxes ────────────────────────────
    //
    // ⚠⚠ ABOVE THE ACCOUNTS, because §215 fixes the order: Favourites, Smart
    // Mailboxes, then one section per account. Appending them after the loop
    // renders identically when there is ONE account and wrongly with two, which
    // is the shape of bug that ships.
    //
    // ⚠ The whole section is omitted when there is nothing in it — no saved
    // search, no search running, no name being typed. An empty "Smart
    // Mailboxes" heading over blank space reads as a feature that failed to
    // load rather than one the user has not used yet.
    if (p.onSelectUnified) {
      const inboxes = p.boxes.filter(
        (b) => b.role === "inbox" || b.name.toLowerCase() === "inbox",
      );
      const totalInboxUnread = inboxes.reduce((sum, b) => sum + b.unread, 0);
      const favOpen = p.expanded.has("All Inboxes");
      const favSecCollapsed = p.collapsed.has("sec:favourites");
      out.push(
        <AccountSection
          key="fav-sec"
          label="Favorites"
          isAccount
          chevron={{ open: !favSecCollapsed }}
          sectionProps={{
            role: "button",
            tabIndex: 0,
            "aria-expanded": !favSecCollapsed,
            title: favSecCollapsed ? "Expand Favorites" : "Collapse Favorites",
            onClick: () => p.onToggleSection("sec:favourites"),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onToggleSection("sec:favourites");
              }
            },
          }}
          {...(favSecCollapsed && totalInboxUnread > 0
            ? { count: <span className="sec-count">{totalInboxUnread}</span> }
            : {})}
        />,
      );
      if (!favSecCollapsed) {
      out.push(
        <div
          key="fav-all-inboxes"
          className="row"
          role="button"
          tabIndex={0}
          aria-selected={!p.scheduledOpen && !p.snoozedOpen && p.unifiedView === "all_inboxes"}
          onClick={() => p.onSelectUnified!("all_inboxes")}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              p.onSelectUnified!("all_inboxes");
            }
          }}
        >
          {inboxes.length > 1 && (
            <span
              className={`chev${favOpen ? " open" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                p.onToggleDisclosure("All Inboxes");
              }}
            >
              <Icon name="chevron" size={10} />
            </span>
          )}
          <Icon name="inbox" />
          <span className="lbl">All Inboxes</span>
          <span className="count">{totalInboxUnread > 0 ? totalInboxUnread : ""}</span>
        </div>,
      );
      if (favOpen && inboxes.length > 1) {
        for (const ib of inboxes) {
          const ac = customAcctColour(ib.accountId);
          out.push(
            <div
              key={`fav-ib-${ib.id}`}
              className="row kid"
              style={ac ? ({ "--acct-color": ac } as React.CSSProperties) : undefined}
              data-account-colored={ac ? "true" : undefined}
              role="button"
              tabIndex={0}
              aria-selected={isMailboxSelected(ib)}
              onClick={() => p.onSelect?.(ib.id, ib.name)}
            >
              <Icon name="inbox" />
              <span className="lbl">{ib.accountName}</span>
              <span className="count">{ib.unread > 0 ? ib.unread : ""}</span>
            </div>,
          );
        }
      }
      out.push(
        <div
          key="fav-vip"
          className="row"
          role="button"
          tabIndex={0}
          aria-selected={!p.scheduledOpen && !p.snoozedOpen && p.unifiedView === "vip"}
          onClick={() => p.onSelectUnified!("vip")}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              p.onSelectUnified!("vip");
            }
          }}
        >
          <Icon name="sparkles" />
          <span className="lbl">VIP</span>
        </div>,
        <div
          key="fav-flagged"
          className={`row${dropTargetId === -1001 ? " drop-target" : ""}`}
          role="button"
          tabIndex={0}
          aria-selected={!p.scheduledOpen && !p.snoozedOpen && p.unifiedView === "flagged"}
          onClick={() => p.onSelectUnified!("flagged")}
          onDragOver={(e) => {
            if (!p.onDropMessagesOnFavorite) return;
            if (e.dataTransfer.types.includes("application/x-lm-message-ids")) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dropTargetId !== -1001) setDropTargetId(-1001);
            }
          }}
          onDragLeave={() => {
            if (dropTargetId === -1001) setDropTargetId(null);
          }}
          onDrop={(e) => {
            setDropTargetId(null);
            if (!p.onDropMessagesOnFavorite) return;
            const raw = e.dataTransfer.getData("application/x-lm-message-ids");
            if (!raw) return;
            e.preventDefault();
            try {
              const ids = JSON.parse(raw) as number[];
              if (Array.isArray(ids) && ids.length > 0) {
                p.onDropMessagesOnFavorite(ids, "flagged");
              }
            } catch {
              // ignore malformed payload
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              p.onSelectUnified!("flagged");
            }
          }}
        >
          <Icon name="flag" />
          <span className="lbl">Flagged</span>
        </div>,
        <div
          key="fav-unread"
          className={`row${dropTargetId === -1002 ? " drop-target" : ""}`}
          role="button"
          tabIndex={0}
          aria-selected={!p.scheduledOpen && !p.snoozedOpen && p.unifiedView === "unread"}
          onClick={() => p.onSelectUnified!("unread")}
          onDragOver={(e) => {
            if (!p.onDropMessagesOnFavorite) return;
            if (e.dataTransfer.types.includes("application/x-lm-message-ids")) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dropTargetId !== -1002) setDropTargetId(-1002);
            }
          }}
          onDragLeave={() => {
            if (dropTargetId === -1002) setDropTargetId(null);
          }}
          onDrop={(e) => {
            setDropTargetId(null);
            if (!p.onDropMessagesOnFavorite) return;
            const raw = e.dataTransfer.getData("application/x-lm-message-ids");
            if (!raw) return;
            e.preventDefault();
            try {
              const ids = JSON.parse(raw) as number[];
              if (Array.isArray(ids) && ids.length > 0) {
                p.onDropMessagesOnFavorite(ids, "unread");
              }
            } catch {
              // ignore malformed payload
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              p.onSelectUnified!("unread");
            }
          }}
        >
          <Icon name="envelope" />
          <span className="lbl">Unread</span>
        </div>,
      );
      const secondaryFavs: {
        key: string;
        showDirect: boolean;
        node: React.ReactNode;
      }[] = [];
      if (p.onSelectScheduled) {
        secondaryFavs.push({
          key: "fav-scheduled",
          showDirect: Boolean(p.scheduledOpen) || (p.scheduledCount ?? 0) > 0,
          node: (
            <div
              key="fav-scheduled"
              className="row"
              role="button"
              tabIndex={0}
              aria-selected={Boolean(p.scheduledOpen)}
              onClick={() => p.onSelectScheduled!()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectScheduled!();
                }
              }}
            >
              <Icon name="clock" />
              <span className="lbl">Scheduled</span>
              {(p.scheduledCount ?? 0) > 0 && (
                <span className="count">{p.scheduledCount}</span>
              )}
            </div>
          ),
        });
      }
      if (p.onSelectMentions) {
        secondaryFavs.push({
          key: "fav-mentions",
          showDirect: Boolean(p.mentionsOpen) || (p.mentionsCount ?? 0) > 0,
          node: (
            <div
              key="fav-mentions"
              className="row"
              role="button"
              tabIndex={0}
              aria-selected={Boolean(p.mentionsOpen)}
              onClick={() => p.onSelectMentions!()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectMentions!();
                }
              }}
            >
              <Icon name="sparkles" />
              <span className="lbl">Mentions</span>
              {(p.mentionsCount ?? 0) > 0 && (
                <span className="count">{p.mentionsCount}</span>
              )}
            </div>
          ),
        });
      }
      if (p.onSelectSnoozed) {
        secondaryFavs.push({
          key: "fav-snoozed",
          showDirect: Boolean(p.snoozedOpen) || (p.snoozedCount ?? 0) > 0,
          node: (
            <div
              key="fav-snoozed"
              className="row"
              role="button"
              tabIndex={0}
              aria-selected={Boolean(p.snoozedOpen)}
              onClick={() => p.onSelectSnoozed!()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectSnoozed!();
                }
              }}
            >
              <Icon name="clock" />
              <span className="lbl">Snoozed</span>
              {(p.snoozedCount ?? 0) > 0 && (
                <span className="count">{p.snoozedCount}</span>
              )}
            </div>
          ),
        });
      }
      if (p.onSelectFollowUps) {
        secondaryFavs.push({
          key: "fav-followups",
          showDirect: Boolean(p.followUpsOpen) || (p.followUpsCount ?? 0) > 0,
          node: (
            <div
              key="fav-followups"
              className="row"
              role="button"
              tabIndex={0}
              aria-selected={Boolean(p.followUpsOpen)}
              onClick={() => p.onSelectFollowUps!()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectFollowUps!();
                }
              }}
            >
              <Icon name="clock" />
              <span className="lbl">Follow-Ups</span>
              {(p.followUpsCount ?? 0) > 0 && (
                <span className="count">{p.followUpsCount}</span>
              )}
            </div>
          ),
        });
      }
      if (p.onSelectSubscriptions) {
        secondaryFavs.push({
          key: "fav-subscriptions",
          showDirect: Boolean(p.subscriptionsOpen),
          node: (
            <div
              key="fav-subscriptions"
              className="row"
              role="button"
              tabIndex={0}
              aria-selected={Boolean(p.subscriptionsOpen)}
              onClick={() => p.onSelectSubscriptions!()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectSubscriptions!();
                }
              }}
            >
              <Icon name="envelope" />
              <span className="lbl">Subscriptions</span>
            </div>
          ),
        });
      }
      if (p.onSelectDrafts) {
        out.push(
          <div
            key="fav-drafts"
            className="row"
            role="button"
            tabIndex={0}
            aria-selected={Boolean(p.draftsOpen)}
            onClick={() => p.onSelectDrafts!()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onSelectDrafts!();
              }
            }}
          >
            <Icon name="drafts" />
            <span className="lbl">Drafts</span>
            {(p.draftsCount ?? 0) > 0 && (
              <span className="count">{p.draftsCount}</span>
            )}
          </div>,
        );
      }
      if (p.onSelectTasks) {
        out.push(
          <div
            key="fav-tasks"
            className="row"
            role="button"
            tabIndex={0}
            aria-selected={Boolean(p.tasksOpen)}
            onClick={() => p.onSelectTasks!()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onSelectTasks!();
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M8 12l3 3 5-6" />
            </svg>
            <span className="lbl">Tasks</span>
            {(p.tasksCount ?? 0) > 0 && (
              <span className="count">{p.tasksCount}</span>
            )}
          </div>,
        );
      }
      if (p.onSelectAttachments) {
        secondaryFavs.push({
          key: "fav-attachments",
          showDirect: Boolean(p.attachmentsOpen),
          node: (
            <div
              key="fav-attachments"
              className="row"
              role="button"
              tabIndex={0}
              aria-selected={Boolean(p.attachmentsOpen)}
              onClick={() => p.onSelectAttachments!()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectAttachments!();
                }
              }}
            >
              <Icon name="paperclip" />
              <span className="lbl">Attachments</span>
            </div>
          ),
        });
      }
      const hiddenSecondaryCount = secondaryFavs.filter((item) => !item.showDirect).length;
      for (const item of secondaryFavs) {
        if (item.showDirect || showAllFavs) {
          out.push(item.node);
        }
      }
      if (hiddenSecondaryCount > 0) {
        out.push(
          <div
            key="fav-more-toggle"
            className="row sb-more-row"
            role="button"
            tabIndex={0}
            aria-expanded={showAllFavs}
            onClick={toggleShowAllFavs}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleShowAllFavs();
              }
            }}
          >
            <span className="lbl">
              {showAllFavs ? "Less ▾" : `More (${hiddenSecondaryCount}) ▸`}
            </span>
          </div>,
        );
      }
      if (p.pinnedFolderIds && p.pinnedFolderIds.length > 0) {
        for (const pid of p.pinnedFolderIds) {
          const b = p.boxes.find((x) => x.id === pid);
          if (!b) continue;
          out.push(
            <div
              key={`pin-mb-${b.id}`}
              className={`row${dropTargetId === b.id ? " drop-target" : ""}`}
              role="button"
              tabIndex={0}
              title={`${b.accountName}: ${b.name}`}
              aria-selected={isMailboxSelected(b)}
              onClick={() => p.onSelect?.(b.id, b.name)}
              onDragOver={(e) => {
                if (!p.onMoveMessages) return;
                if (e.dataTransfer.types.includes("application/x-lm-message-ids")) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dropTargetId !== b.id) setDropTargetId(b.id);
                }
              }}
              onDragLeave={() => {
                if (dropTargetId === b.id) setDropTargetId(null);
              }}
              onDrop={(e) => {
                setDropTargetId(null);
                if (!p.onMoveMessages) return;
                const raw = e.dataTransfer.getData("application/x-lm-message-ids");
                if (!raw) return;
                e.preventDefault();
                try {
                  const ids = JSON.parse(raw) as number[];
                  if (Array.isArray(ids) && ids.length > 0) {
                    p.onMoveMessages(ids, b.id);
                  }
                } catch {
                  // ignore malformed payload
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMbMenu({
                  id: b.id,
                  accountId: b.accountId,
                  name: b.name,
                  role: b.role,
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelect?.(b.id, b.name);
                }
              }}
            >
              <Icon name={mailboxIcon(b.role, b.name)} />
              <span className="lbl">{b.name}</span>
              <span className="count">{b.unread > 0 ? b.unread : ""}</span>
            </div>,
          );
        }
      }
      }
    }
    const smartRows = p.smart ?? [];
    if (smartRows.length > 0 || p.searchResults || p.naming || addingSmart || p.onCreateSmart) {
      const smartCollapsed =
        p.collapsed.has("sec:smart") && !addingSmart && !p.naming && !p.searchResults;
      out.push(
        <AccountSection
          key="smart-sec"
          label="Smart Mailboxes"
          isAccount
          chevron={{ open: !smartCollapsed }}
          sectionProps={{
            "data-smart-sec": "",
            role: "button",
            tabIndex: 0,
            "aria-expanded": !smartCollapsed,
            onClick: () => p.onToggleSection("sec:smart"),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onToggleSection("sec:smart");
              }
            },
          }}
          {...(p.onCreateSmart
            ? {
                count: (
                  <button
                    type="button"
                    className="mb-add-btn"
                    title="New smart mailbox"
                    aria-label="New smart mailbox"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (smartCollapsed) p.onToggleSection("sec:smart");
                      setAddingSmart((v) => !v);
                      setNewSmartName("");
                      setNewSmartQuery("");
                      setNewSmartErr(null);
                    }}
                  >
                    +
                  </button>
                ),
              }
            : {})}
        />,
      );

      if (addingSmart && p.onCreateSmart) {
        const submitSmart = () => {
          const nm = newSmartName.trim();
          const pr = newSmartQuery.trim();
          if (!nm) {
            setNewSmartErr("Enter a name");
            return;
          }
          if (!pr) {
            setNewSmartErr("Enter a search query (e.g. is:unread has:attachment)");
            return;
          }
          void p.onCreateSmart!(nm, pr).then((err) => {
            if (err) {
              setNewSmartErr(err);
            } else {
              setNewSmartName("");
              setNewSmartQuery("");
              setNewSmartErr(null);
              setAddingSmart(false);
            }
          });
        };
        out.push(
          <div key="smart-new-form" className="sb-tag-form">
            <input
              type="text"
              autoFocus
              placeholder="Mailbox name"
              aria-label="New smart mailbox name"
              value={newSmartName}
              onChange={(e) => {
                setNewSmartName(e.currentTarget.value);
                setNewSmartErr(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") setAddingSmart(false);
                else if (e.key === "Enter") {
                  e.preventDefault();
                  submitSmart();
                }
              }}
            />
            <input
              type="text"
              placeholder="Query (e.g. is:unread has:attachment)"
              aria-label="New smart mailbox query"
              value={newSmartQuery}
              onChange={(e) => {
                setNewSmartQuery(e.currentTarget.value);
                setNewSmartErr(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") setAddingSmart(false);
                else if (e.key === "Enter") {
                  e.preventDefault();
                  submitSmart();
                }
              }}
            />
            {newSmartErr && <div className="row-naming-error">{newSmartErr}</div>}
            <div className="sb-smart-actions">
              <button type="button" className="btn" onClick={() => setAddingSmart(false)}>
                Cancel
              </button>
              <button type="button" className="btn primary" onClick={submitSmart}>
                Save
              </button>
            </div>
          </div>,
        );
      }

      // §9 point 5's transient item. ⚠ FIRST, and marked `smart-transient`
      // rather than given a normal row id: `⌘⇧S` turns THIS into a saved row,
      // so it belongs where its saved form will appear. It carries no delete
      // affordance — clearing the search is how it goes away.
      if (p.searchResults) {
        out.push(
          <div
            key="smart-search"
            className="row row-transient"
            role="button"
            tabIndex={0}
            data-smart-transient=""
            aria-selected={p.selectedSmart === undefined}
            title={`Showing results for ${p.searchResults.label}`}
            onClick={() => p.onSelectSearch?.()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onSelectSearch?.();
              }
            }}
          >
            <Icon name="search" />
            <span className="lbl">Search Results</span>
            <span className="count">{p.searchResults.count || ""}</span>
          </div>,
        );
      }

      // The naming row `⌘⇧S` opens. ⚠ INLINE, not a modal — 03 §8 refuses a
      // modal for editing an event and the same argument holds here: naming a
      // search must not stop the user reading the results they are naming. It
      // renders where the saved row will appear, so the control is in the place
      // its effect will show up.
      if (p.naming) {
        out.push(
          <div key="smart-naming" className="row row-naming">
            <Icon name="search" />
            <input
              className="smart-name"
              data-smart-name=""
              autoFocus
              aria-label="Name for this smart mailbox"
              value={p.naming.value}
              onChange={(e) => p.naming!.onChange(e.currentTarget.value)}
              onKeyDown={(e) => {
                // ⚠ `stopPropagation`, or the window-level shortcut handler
                // sees every keystroke typed in here. It already ignores text
                // fields, but this input is created BY a shortcut and the first
                // draft let `⌘⇧S` re-fire while the row was open.
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  p.naming!.onCommit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  p.naming!.onCancel();
                }
              }}
              onBlur={() => p.naming!.onCancel()}
            />
          </div>,
        );
        // ⚠ The backend's own sentence, rendered verbatim. `smart::save`
        // refuses a duplicate name with "a smart mailbox called X already
        // exists"; paraphrasing it here would be a second copy of a rule that
        // lives in one place.
        if (p.naming.error) {
          out.push(
            <div key="smart-naming-err" className="row-naming-error" data-smart-error="">
              {p.naming.error}
            </div>,
          );
        }
      }

      if (!smartCollapsed) {
      for (const m of smartRows) {
        const id = Number(m.id);
        out.push(
          <div
            key={`smart-${id}`}
            className="row"
            role="button"
            tabIndex={0}
            data-smart={id}
            aria-selected={p.selectedSmart === id}
            // ⚠ The predicate, on hover. A saved search's NAME is whatever the
            // user typed and need not describe what it matches; this is the
            // only place the app says what the row will actually do.
            title={m.predicate}
            onClick={() => p.onSelectSmart?.(m)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onSelectSmart?.(m);
              }
            }}
          >
            <Icon name="search" />
            <span className="lbl">{m.name}</span>
            <span className="count">
              {Number(m.unreadCount) > 0 ? Number(m.unreadCount) : ""}
            </span>
            {p.onRemoveSmart && (
              <span
                className="smart-remove"
                role="button"
                tabIndex={0}
                data-smart-remove={id}
                aria-label={`Remove smart mailbox ${m.name}`}
                title="Remove"
                // ⚠⚠ `stopPropagation` on BOTH handlers. Without it the click
                // bubbles to the row and the app opens the mailbox it has just
                // been told to delete — which, with the delete succeeding, is a
                // search run against a row that no longer exists.
                onClick={(e) => {
                  e.stopPropagation();
                  p.onRemoveSmart?.(id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    p.onRemoveSmart?.(id);
                  }
                }}
              >
                <Icon name="close" size={10} />
              </span>
            )}
          </div>,
        );
      }
      }
    }

    const fq = folderQuery.trim().toLowerCase();
    const filteringFolders = fq.length > 0 || unreadFoldersOnly;
    const accountKeys = [...byAccount.keys()].map((account) => {
      const st = p.statuses?.find((a) => a.displayName === account);
      return st ? `acct:${st.id}` : `acct:${account}`;
    });
    const allAccountsCollapsed =
      accountKeys.length > 0 && accountKeys.every((k) => p.collapsed.has(k));
    if (byAccount.size > 0) {
      out.push(
        <div key="sb-accounts-bar" className="sb-accounts-bar">
          <span className="sb-accounts-lbl">Accounts</span>
          <div className="sb-accounts-acts">
            <button
              type="button"
              className={`sb-unread-pill${folderSearchOpen || folderQuery.length > 0 ? " active" : ""}`}
              title="Filter folders by name"
              aria-label="Filter folders by name"
              aria-pressed={folderSearchOpen || folderQuery.length > 0}
              onClick={() => {
                setFolderSearchOpen((v) => {
                  if (v) setFolderQuery("");
                  return !v;
                });
              }}
            >
              <Icon name="search" size={11} />
            </button>
            <button
              type="button"
              className={`sb-unread-pill${unreadFoldersOnly ? " active" : ""}`}
              title="Show only folders with unread messages"
              aria-pressed={unreadFoldersOnly}
              onClick={() => setUnreadFoldersOnly((v) => !v)}
            >
              Unread
            </button>
            {accountKeys.length > 1 && (
              <button
                type="button"
                className="sb-unread-pill"
                title={allAccountsCollapsed ? "Expand all accounts" : "Collapse all accounts"}
                aria-label={allAccountsCollapsed ? "Expand all accounts" : "Collapse all accounts"}
                onClick={() => {
                  for (const k of accountKeys) {
                    if (allAccountsCollapsed ? p.collapsed.has(k) : !p.collapsed.has(k)) {
                      p.onToggleSection(k);
                    }
                  }
                }}
              >
                {allAccountsCollapsed ? "▸+" : "▾−"}
              </button>
            )}
          </div>
        </div>,
      );
      if (folderSearchOpen || folderQuery.length > 0) {
        out.push(
          <div key="sb-folder-filter" className="sb-folder-filter">
            <input
              type="search"
              autoFocus
              className="sb-folder-input"
              aria-label="Filter folders"
              placeholder="Filter folders…"
              value={folderQuery}
              onChange={(e) => setFolderQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setFolderQuery("");
                  setFolderSearchOpen(false);
                }
              }}
            />
          </div>,
        );
      }
    }

    for (const [account, list] of byAccount) {
      // ⚠⚠ 03 §223's dot, on the STORE-BACKED path. It has existed in the
      // fixture below — and in `components.css` — since the shell was built,
      // and the branch a user with a real account actually sees rendered a
      // bare heading. `tsc` was clean and the matrix 74/74 the whole time.
      const st = p.statuses?.find((a) => a.displayName === account);
      const clickable = st?.state === "error" && !!p.onOpenError;
      // 02 §5's event, for this account.
      const pr = st ? p.progress?.get(String(st.id)) : undefined;
      // ⚠⚠ THE STORE-BACKED STATE WINS FOR `error` AND `offline`. Those are
      // durable facts about the account — a revoked credential, a disabled
      // account — and a pass being in flight does not make either untrue. Only
      // the healthy case is refined by progress, which is the only case where
      // "right now" adds anything.
      const dot: keyof typeof STATUS_TITLE =
        st === undefined || st.state === "error" || st.state === "offline"
          ? (st?.state ?? "idle")
          : pr?.phase.kind === "started"
            ? "syncing"
            : "idle";
      // 02 §8, surfaced rather than hidden.
      // ⚠ The STEP, not a duration. `BACKOFF` lives in `lm_sync::schedule` and
      // a copy of the ladder here would be a second place for it to be wrong;
      // a remaining time would also be stale before it rendered, since nothing
      // re-emits while the loop is asleep.
      const backoff = pr?.breaker.kind === "backoff" ? pr.breaker.step : undefined;
      // The LOCAL breaker — a fault on OUR side, not the server's.
      //
      // ⚠⚠ NOT FOLDED INTO `backoff`, and the reason is the whole point of the
      // second breaker existing: "the server is refusing us" and "we could not
      // sign in" send a user to two different places, and only one of them is
      // somewhere they can do anything.
      // ⚠ Gated on the breaker being OPEN rather than on a failed phase, which
      // is the anti-flap rule this file already applies twice — `pushBroken`
      // needs two watcher failures and 02 §8's breaker needs three passes. A
      // chip that appeared on every blip is one a user learns to ignore, and
      // 03 §223 spends its only "act now" signal on the red dot.
      const localFault = pr?.local.kind === "backoff" ? pr.local.step : undefined;
      // ⚠ `Phase::Failed`'s detail, which was carried to the UI on every
      // failure since 2026-08-21 and read by NOTHING until now. It is OUR
      // wording, so it must not borrow `AccountError.tsx`'s "Reported by the
      // provider" phrasing — a keyring that would not open is not something the
      // provider reported.
      const failDetail = pr?.phase.kind === "failed" ? pr.phase.detail : undefined;
      const acctId = st ? Number(st.id) : null;
      const acctCollapseKey = st ? `acct:${st.id}` : `acct:${account}`;
      const isCollapsed = !filteringFolders && p.collapsed.has(acctCollapseKey);
      const acctUnread = list.reduce((sum, b) => sum + b.unread, 0);
      const nodeMatchesFilter = (node: FolderNode): boolean => {
        const selfUnreadOk = !unreadFoldersOnly || (node.box !== null && node.box.unread > 0);
        const selfNameOk =
          !fq ||
          node.name.toLowerCase().includes(fq) ||
          node.fullLabel.toLowerCase().includes(fq);
        if (selfUnreadOk && selfNameOk && node.box !== null) return true;
        return node.children.some((c) => nodeMatchesFilter(c));
      };
      const acctMatches =
        !filteringFolders ||
        list.some(
          (b) =>
            (!unreadFoldersOnly || b.unread > 0) &&
            (!fq || b.name.toLowerCase().includes(fq)),
        );
      if (!acctMatches) continue;
      out.push(
        <AccountSection
          key={`sec-${account}`}
          label={account}
          isAccount
          {...(acctId !== null && customAcctColour(acctId)
            ? { accountColour: customAcctColour(acctId) }
            : {})}
          chevron={{ open: !isCollapsed }}
          sectionProps={{
            "data-sec": account,
            role: "button",
            tabIndex: 0,
            "aria-expanded": !isCollapsed,
            title: isCollapsed ? `Expand ${account} folders` : `Collapse ${account} folders`,
            onClick: () => p.onToggleSection(acctCollapseKey),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onToggleSection(acctCollapseKey);
              }
            },
          }}
          {...(acctId !== null && p.onCreateMailbox
            ? {
                count: (
                  <>
                    {isCollapsed && acctUnread > 0 && (
                      <span className="sec-count">{acctUnread}</span>
                    )}
                    <button
                      type="button"
                      className="mb-add-btn"
                      title={`New folder in ${account}`}
                      aria-label={`New folder in ${account}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isCollapsed) p.onToggleSection(acctCollapseKey);
                        setAddingFolderAcct((prev) => (prev === acctId ? null : acctId));
                        setNewFolderName("");
                      }}
                    >
                      +
                    </button>
                  </>
                ),
              }
            : isCollapsed && acctUnread > 0
              ? { count: <span className="sec-count">{acctUnread}</span> }
              : {})}
          {...(st ? { dot } : {})}
          {...(st
            ? {
                dotProps: clickable
                  ? {
                      role: "button",
                      tabIndex: 0,
                      "aria-label": `${account}: sync error`,
                      title: `${STATUS_TITLE[st.state]} — click for details`,
                      "data-account-error": String(st.id),
                      onClick: (e: React.MouseEvent) => {
                        e.stopPropagation();
                        p.onOpenError?.(st);
                      },
                      onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          p.onOpenError?.(st);
                        }
                      },
                    }
                  : {
                      role: "img",
                      title: STATUS_TITLE[dot],
                      "aria-label": `${account}: ${STATUS_TITLE[dot]}`,
                    },
              }
            : {})}
          {...(st?.pushBroken
            ? {
                pushBroken: {
                  data: String(st.id),
                  title: st.pushDetail
                    ? `Live updates unavailable — still checking on schedule. Last error: ${st.pushDetail}`
                    : "Live updates unavailable — still checking on schedule.",
                },
              }
            : {})}
          {...(localFault !== undefined
            ? {
                localFault: {
                  data: String(localFault),
                  title: failDetail
                    ? `Can't sign in to this account — click to reconnect. Last error: ${failDetail}`
                    : "Can't sign in to this account — click to reconnect.",
                  ...(st && p.onOpenError
                    ? { onClick: () => p.onOpenError!(st) }
                    : p.onOpenConnectionDoctor
                      ? { onClick: p.onOpenConnectionDoctor }
                      : {}),
                },
              }
            : {})}
          {...(backoff !== undefined
            ? {
                backoff: {
                  step: backoff,
                  title: failDetail
                    ? `Sync paused after repeated errors — retrying automatically. Last error: ${failDetail}`
                    : "Sync paused after repeated errors — retrying automatically. Click to view Connection Doctor.",
                  ...(p.onOpenConnectionDoctor ? { onClick: p.onOpenConnectionDoctor } : {}),
                },
              }
            : {})}
        />,
      );
      if (isCollapsed) {
        continue;
      }
      if (acctId !== null && addingFolderAcct === acctId && p.onCreateMailbox) {
        out.push(
          <div key={`add-mb-${acctId}`} className="row row-naming">
            <Icon name="inbox" />
            <input
              className="smart-name"
              autoFocus
              placeholder="New folder name"
              aria-label="New folder name"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.currentTarget.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && newFolderName.trim()) {
                  e.preventDefault();
                  const name = newFolderName.trim();
                  setAddingFolderAcct(null);
                  setNewFolderName("");
                  void p.onCreateMailbox!(acctId, name);
                } else if (e.key === "Escape") {
                  setAddingFolderAcct(null);
                }
              }}
              onBlur={() => setAddingFolderAcct(null)}
            />
          </div>,
        );
      }
      const renderFolderNode = (node: FolderNode) => {
        if (filteringFolders && !nodeMatchesFilter(node)) return;
        const hasKids = node.children.length > 0;
        const collapseKey = `folder:${node.key}`;
        const folderCollapsed = !filteringFolders && hasKids && p.collapsed.has(collapseKey);
        const indentPx = node.depth > 0 ? 8 + Math.min(node.depth, 6) * 14 : undefined;
        const rowStyle = indentPx !== undefined ? { paddingInlineStart: `${indentPx}px` } : undefined;

        if (node.box === null) {
          out.push(
            <div
              key={node.key}
              className="row sb-folder-virtual"
              style={rowStyle}
              role="button"
              tabIndex={0}
              aria-expanded={!folderCollapsed}
              title={node.fullLabel}
              onClick={() => p.onToggleSection(collapseKey)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onToggleSection(collapseKey);
                } else if (e.key === "ArrowRight" && folderCollapsed) {
                  e.preventDefault();
                  p.onToggleSection(collapseKey);
                } else if (e.key === "ArrowLeft" && !folderCollapsed) {
                  e.preventDefault();
                  p.onToggleSection(collapseKey);
                }
              }}
            >
              <span
                className={`chev${!folderCollapsed ? " open" : ""}`}
                aria-hidden="true"
              >
                <Icon name="chevron" size={10} />
              </span>
              <Icon name="folder" />
              <span className="lbl">{node.name}</span>
              <span className="count subtree">
                {folderCollapsed && node.subtreeUnread > 0 ? node.subtreeUnread : ""}
              </span>
            </div>,
          );
          if (!folderCollapsed) {
            for (const child of node.children) renderFolderNode(child);
          }
          return;
        }

        const b = node.box;
        if (renamingId === b.id && p.onRenameMailbox) {
          out.push(
            <div key={`ren-mb-${b.id}`} className="row row-naming" style={rowStyle}>
              <Icon name={mailboxIcon(b.role, b.name)} />
              <input
                className="smart-name"
                autoFocus
                aria-label="Rename folder"
                value={renameVal}
                onChange={(e) => setRenameVal(e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && renameVal.trim()) {
                    e.preventDefault();
                    const nm = renameVal.trim();
                    setRenamingId(null);
                    void p.onRenameMailbox!(b.id, nm);
                  } else if (e.key === "Escape") {
                    setRenamingId(null);
                  }
                }}
                onBlur={() => setRenamingId(null)}
              />
            </div>,
          );
        } else {
          const showRolledUp = folderCollapsed && node.subtreeUnread > b.unread;
          const displayUnread = showRolledUp ? node.subtreeUnread : b.unread;
          const unreadTitle = showRolledUp
            ? `${b.unread} unread here, ${node.subtreeUnread} including subfolders`
            : undefined;
          const ac = customAcctColour(b.accountId);
          const mbStyle = ac
            ? ({ ...(rowStyle ?? {}), "--acct-color": ac } as React.CSSProperties)
            : rowStyle;
          out.push(
            <div
              key={`mb-${b.id}`}
              className={`row${dropTargetId === b.id ? " drop-target" : ""}`}
              style={mbStyle}
              data-account-colored={ac ? "true" : undefined}
              role="button"
              tabIndex={0}
              aria-selected={isMailboxSelected(b)}
              aria-expanded={hasKids ? !folderCollapsed : undefined}
              data-mailbox={b.id}
              title={node.depth > 0 ? node.fullLabel : undefined}
              onClick={() => p.onSelect?.(b.id, b.name)}
              onContextMenu={(e) => {
                if (!p.onCreateMailbox && !p.onMarkAllReadMailbox && !p.onRenameMailbox && !p.onDeleteMailbox && !p.onEmptyMailbox && !p.onExportMailbox && !p.onRunRulesMailbox) return;
                e.preventDefault();
                setMbMenu({
                  id: b.id,
                  accountId: b.accountId,
                  name: b.name,
                  role: b.role,
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
              onDragOver={(e) => {
                if (!p.onMoveMessages) return;
                if (e.dataTransfer.types.includes("application/x-lm-message-ids")) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dropTargetId !== b.id) setDropTargetId(b.id);
                }
              }}
              onDragLeave={() => {
                if (dropTargetId === b.id) setDropTargetId(null);
              }}
              onDrop={(e) => {
                setDropTargetId(null);
                if (!p.onMoveMessages) return;
                const raw = e.dataTransfer.getData("application/x-lm-message-ids");
                if (!raw) return;
                e.preventDefault();
                try {
                  const ids = JSON.parse(raw) as number[];
                  if (Array.isArray(ids) && ids.length > 0) {
                    p.onMoveMessages(ids, b.id);
                  }
                } catch {
                  // ignore malformed drag payload
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelect?.(b.id, b.name);
                } else if (e.key === "ArrowRight" && hasKids && folderCollapsed) {
                  e.preventDefault();
                  p.onToggleSection(collapseKey);
                } else if (e.key === "ArrowLeft" && hasKids && !folderCollapsed) {
                  e.preventDefault();
                  p.onToggleSection(collapseKey);
                }
              }}
            >
              {hasKids && (
                <span
                  className={`chev${!folderCollapsed ? " open" : ""}`}
                  role="button"
                  tabIndex={-1}
                  aria-label={`${folderCollapsed ? "Expand" : "Collapse"} ${b.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    p.onToggleSection(collapseKey);
                  }}
                >
                  <Icon name="chevron" size={10} />
                </span>
              )}
              <Icon name={mailboxIcon(b.role, b.name)} />
              <span className="lbl">{b.name}</span>
              <span
                className={`count${showRolledUp ? " subtree" : ""}`}
                title={unreadTitle}
              >
                {displayUnread > 0 ? displayUnread : ""}
              </span>
            </div>,
          );
        }

        if (addingSubfolderParent?.parentId === b.id && p.onCreateMailbox) {
          const subIndent = 8 + Math.min(node.depth + 1, 6) * 14;
          out.push(
            <div
              key={`add-sub-${b.id}`}
              className="row row-naming"
              style={{ paddingInlineStart: `${subIndent}px` }}
            >
              <Icon name="folder" />
              <input
                className="smart-name"
                autoFocus
                placeholder={`New subfolder in ${b.name}`}
                aria-label={`New subfolder in ${b.name}`}
                value={newSubfolderName}
                onChange={(e) => setNewSubfolderName(e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && newSubfolderName.trim()) {
                    e.preventDefault();
                    const nm = newSubfolderName.trim();
                    const pid = addingSubfolderParent.parentId;
                    const aid = addingSubfolderParent.accountId;
                    setAddingSubfolderParent(null);
                    setNewSubfolderName("");
                    void p.onCreateMailbox!(aid, nm, pid);
                  } else if (e.key === "Escape") {
                    setAddingSubfolderParent(null);
                    setNewSubfolderName("");
                  }
                }}
                onBlur={() => {
                  setAddingSubfolderParent(null);
                  setNewSubfolderName("");
                }}
              />
            </div>,
          );
        }

        if (!folderCollapsed) {
          for (const child of node.children) renderFolderNode(child);
        }
      };

      const folderTree = buildAccountFolderTree(list);
      for (const node of folderTree) {
        renderFolderNode(node);
      }
    }
    if (p.mailTags && p.onSelectTag) {
      const tagsCollapsed = p.collapsed.has("TAGS");
      out.push(
        <AccountSection
          key="sec-tags"
          label="Tags"
          isAccount
          sectionProps={{
            role: "button",
            tabIndex: 0,
            "aria-expanded": !tagsCollapsed,
            onClick: () => p.onToggleSection("TAGS"),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onToggleSection("TAGS");
              }
            },
          }}
          {...(p.onCreateTag
            ? {
                count: (
                  <button
                    type="button"
                    className="mb-add-btn"
                    title="New tag"
                    aria-label="New tag"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAddingTag((v) => !v);
                      setNewTagName("");
                    }}
                  >
                    +
                  </button>
                ),
              }
            : {})}
        />,
      );
      if (!tagsCollapsed) {
        if (addingTag && p.onCreateTag) {
          out.push(
            <div key="tag-new-form" className="sb-tag-form">
              <input
                type="text"
                autoFocus
                placeholder="Tag name"
                aria-label="New tag name"
                value={newTagName}
                onChange={(e) => setNewTagName(e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && newTagName.trim()) {
                    e.preventDefault();
                    p.onCreateTag!(newTagName.trim(), newTagColour);
                    setNewTagName("");
                    setAddingTag(false);
                  } else if (e.key === "Escape") {
                    setAddingTag(false);
                  }
                }}
              />
              <div className="sb-tag-colours">
                {TAG_COLOURS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={hex}
                    className={`cal-colour-dot${newTagColour === hex ? " active" : ""}`}
                    style={{ background: hex }}
                    onClick={() => setNewTagColour(hex)}
                  />
                ))}
              </div>
            </div>,
          );
        }
        for (const tg of p.mailTags) {
          const count = p.msgTagsMap
            ? Object.values(p.msgTagsMap).filter((arr) => arr.includes(tg.id)).length
            : 0;
          out.push(
            <div
              key={`tag-${tg.id}`}
              className={`row sb-tag-row${dropTargetTagId === tg.id ? " drop-target" : ""}`}
              role="button"
              tabIndex={0}
              aria-selected={p.activeTagId === tg.id}
              onClick={() => p.onSelectTag!(p.activeTagId === tg.id ? null : tg.id)}
              onDragOver={(e) => {
                if (!p.onDropMessagesOnTag) return;
                if (e.dataTransfer.types.includes("application/x-lm-message-ids")) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  if (dropTargetTagId !== tg.id) setDropTargetTagId(tg.id);
                }
              }}
              onDragLeave={() => {
                if (dropTargetTagId === tg.id) setDropTargetTagId(null);
              }}
              onDrop={(e) => {
                setDropTargetTagId(null);
                if (!p.onDropMessagesOnTag) return;
                const raw = e.dataTransfer.getData("application/x-lm-message-ids");
                if (!raw) return;
                e.preventDefault();
                try {
                  const ids = JSON.parse(raw) as number[];
                  if (Array.isArray(ids) && ids.length > 0) {
                    p.onDropMessagesOnTag(ids, tg.id);
                  }
                } catch {
                  // ignore malformed drag payload
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  p.onSelectTag!(p.activeTagId === tg.id ? null : tg.id);
                }
              }}
            >
              <span className="tag-dot" style={{ background: tg.colour }} />
              <span className="lbl">{tg.name}</span>
              <span className="count">{count > 0 ? count : ""}</span>
              {p.onDeleteTag && (
                <button
                  type="button"
                  className="sb-tag-del"
                  title={`Delete tag ${tg.name}`}
                  aria-label={`Delete tag ${tg.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    p.onDeleteTag!(tg.id);
                  }}
                >
                  ×
                </button>
              )}
            </div>,
          );
        }
      }
    }
    return (
      <aside className="sidebar">
        <div className="sidebar-scroll">
          {out}
        </div>
        {mbMenu && createPortal(
          <div
            ref={mbMenuRef}
            className="dropdown ctx-menu"
            role="menu"
            style={{ left: mbMenu.x, top: mbMenu.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {p.onTogglePinFolder && (
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item"
                onClick={() => {
                  p.onTogglePinFolder!(mbMenu.id);
                  setMbMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>
                  {p.pinnedFolderIds?.includes(mbMenu.id)
                    ? "Unpin from Favorites"
                    : "Pin to Favorites"}
                </span>
                <span className="maccel" />
              </button>
            )}
            {p.onMarkAllReadMailbox && (
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item"
                onClick={() => {
                  p.onMarkAllReadMailbox!(mbMenu.id);
                  setMbMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>Mark All as Read</span>
                <span className="maccel" />
              </button>
            )}
            {p.onRunRulesMailbox && (
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item"
                onClick={() => {
                  void p.onRunRulesMailbox!(mbMenu.id);
                  setMbMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>Run Rules on Folder</span>
                <span className="maccel" />
              </button>
            )}
            {p.onExportMailbox && (
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item"
                onClick={() => {
                  void p.onExportMailbox!(mbMenu.id);
                  setMbMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>Export Mailbox (.mbox)…</span>
                <span className="maccel" />
              </button>
            )}
            {p.onEmptyMailbox && mailboxTrashOrJunk(mbMenu.role, mbMenu.name) && (
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item danger"
                onClick={() => {
                  void p.onEmptyMailbox!(mbMenu.id);
                  setMbMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>Empty {mailboxTrashOrJunk(mbMenu.role, mbMenu.name)}</span>
                <span className="maccel" />
              </button>
            )}
            {p.onCreateMailbox && (
              <button
                type="button"
                role="menuitem"
                className="mi ctx-item"
                onClick={() => {
                  const key = `folder:mb:${mbMenu.id}`;
                  if (p.collapsed.has(key)) {
                    p.onToggleSection(key);
                  }
                  setAddingSubfolderParent({
                    accountId: mbMenu.accountId,
                    parentId: mbMenu.id,
                    parentKey: key,
                  });
                  setNewSubfolderName("");
                  setMbMenu(null);
                }}
              >
                <span className="mcheck" />
                <span>New Subfolder…</span>
                <span className="maccel" />
              </button>
            )}
            {!["inbox", "sent", "drafts", "archive", "junk", "trash"].includes(
              mbMenu.role ?? "",
            ) && (
              <>
                {p.onRenameMailbox && (
                  <button
                    type="button"
                    role="menuitem"
                    className="mi ctx-item"
                    onClick={() => {
                      setRenameVal(mbMenu.name);
                      setRenamingId(mbMenu.id);
                      setMbMenu(null);
                    }}
                  >
                    <span className="mcheck" />
                    <span>Rename Folder…</span>
                    <span className="maccel" />
                  </button>
                )}
                {p.onDeleteMailbox && (
                  <button
                    type="button"
                    role="menuitem"
                    className="mi ctx-item danger"
                    onClick={() => {
                      void p.onDeleteMailbox!(mbMenu.id);
                      setMbMenu(null);
                    }}
                  >
                    <span className="mcheck" />
                    <span>Delete Folder</span>
                    <span className="maccel" />
                  </button>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
        <SidebarSplitter />
      </aside>
    );
  }

  for (const [i, item] of MAILBOXES.entries()) {
    if (item.kind === "sec") {
      const isCollapsed = !!item.account && p.collapsed.has(item.account);
      hidden = isCollapsed;
      out.push(
        <AccountSection
          key={`sec-${i}`}
          label={item.label}
          {...(item.account ? { isAccount: true, chevron: { open: !isCollapsed } } : {})}
          {...(item.status ? { dot: item.status } : {})}
          {...(item.pushBroken
            ? { pushBroken: { title: "Live updates unavailable — still checking on schedule." } }
            : {})}
          {...(item.localFault
            ? { localFault: { title: "Can't sign in to this account — retrying on a longer delay." } }
            : {})}
          {...(item.account
            ? {
                sectionProps: {
                  "data-sec": item.account,
                  role: "button",
                  tabIndex: 0,
                  "aria-expanded": !isCollapsed,
                  onClick: () => p.onToggleSection(item.account!),
                },
              }
            : {})}
          {...(isCollapsed && item.total
            ? {
                // A collapsed account still says how much is behind it, or
                // collapsing hides the one number that would say to reopen it.
                count: <span className="sec-count">{item.total}</span>,
              }
            : {})}
        />,
      );
      continue;
    }
    if (hidden) continue;

    const isOpen = p.expanded.has(item.label);
    const rowEl = (label: string, r: Omit<Row, "kind" | "kids">, depth: number) => (
      <div
        key={`${label}-${depth}`}
        className={`row${depth ? " kid" : ""}`}
        aria-selected={depth === 0 && p.selected === r.label}
      >
        {/* §4: the triangle does not occupy space when absent, so leaf labels
            sit where the eye expects them. */}
        {depth === 0 && item.kids?.length ? (
          <span
            className={`chev${isOpen ? " open" : ""}`}
            data-disc={r.label}
            role="button"
            tabIndex={0}
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "Collapse" : "Expand"} ${r.label}`}
            onClick={() => p.onToggleDisclosure(r.label)}
          >
            <Icon name="chevron" size={10} />
          </span>
        ) : null}
        <Icon name={r.icon} />
        <span className="lbl">{r.label}</span>
        <span className={`count${r.vip && r.count ? " vip" : ""}`}>{r.count ?? ""}</span>
      </div>
    );

    out.push(rowEl(`row-${i}`, item, 0));
    if (isOpen && item.kids) {
      item.kids.forEach((k, n) => out.push(rowEl(`kid-${i}-${n}`, k, 1)));
    }
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-scroll">{out}</div>
      <SidebarSplitter />
    </aside>
  );
}
