import type { ListPage } from "../ipc/ListPage";
import type { SearchPage } from "../ipc/SearchPage";
import type { ListRow } from "../ipc/ListRow";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { AccountFootprint } from "../ipc/AccountFootprint";
import type { SetupOutcome } from "../ipc/SetupOutcome";
import type { MailboxRow } from "../ipc/MailboxRow";
import type { SmartMailbox } from "../ipc/SmartMailbox";
import type { MessageBody } from "../ipc/MessageBody";
import type { OutboxEntry } from "../ipc/OutboxEntry";
import type { SnoozedItem } from "../ipc/SnoozedItem";
import type { ThreadMember } from "../ipc/ThreadMember";
import type { SavedAttachment } from "../ipc/SavedAttachment";
import type { CalendarInfo } from "../ipc/CalendarInfo";
import type { EventOccurrence } from "../ipc/EventOccurrence";
import type { ParsedEventPreview } from "../ipc/ParsedEventPreview";
import type { ImipInvite } from "../ipc/ImipInvite";
import type { ImipRsvpResult } from "../ipc/ImipRsvpResult";
import type { ContactInfo } from "../ipc/ContactInfo";
import type { RecipientSuggestion } from "../ipc/RecipientSuggestion";
import type { PreviousRecipient } from "../ipc/PreviousRecipient";
import type { AiSettings } from "../ipc/AiSettings";
import type { AiFeatureFlags } from "../ipc/AiFeatureFlags";
import type { ProviderProfileDto } from "../ipc/ProviderProfileDto";
import type { UsageSummary } from "../ipc/UsageSummary";
import type { ThreadSummaryResult } from "../ipc/ThreadSummaryResult";
import type { DraftReplyResult } from "../ipc/DraftReplyResult";
import type { ExtractResult } from "../ipc/ExtractResult";
import type { SemanticSearchHit } from "../ipc/SemanticSearchHit";
import type { McpServerDto } from "../ipc/McpServerDto";
import type { AutomationTemplateDto } from "../ipc/AutomationTemplateDto";
import type { AutomationDto } from "../ipc/AutomationDto";
import type { AutomationRunDto } from "../ipc/AutomationRunDto";
import type { PendingApprovalDto } from "../ipc/PendingApprovalDto";
import type { AuditLogEntryDto } from "../ipc/AuditLogEntryDto";
import type { UndoRunReportDto } from "../ipc/UndoRunReportDto";
import type { TriageResultDto } from "../ipc/TriageResultDto";
import type { ScheduleProposalDto } from "../ipc/ScheduleProposalDto";
import type { ImportReportDto } from "../ipc/ImportReportDto";
import type { DesktopIntegrationStatusDto } from "../ipc/DesktopIntegrationStatusDto";
import type { UpdateCheckResultDto } from "../ipc/UpdateCheckResultDto";
import type { UpdateInstallResultDto } from "../ipc/UpdateInstallResultDto";
import type { MessageSummaryDto } from "../ipc/MessageSummaryDto";
import type { Sort } from "../ipc/Sort";
import type { Message } from "./types";

/**
 * The message list, read from the real store.
 *
 * ⚠ **The store is the default source and the fixture is only used under
 * `--selftest`.** That split is deliberate and it costs nothing that exists
 * today: the self-test asserts on the fixture's exact contents — attachment
 * presence, thread parent/child shape, row counts — and two of those the store
 * cannot yet produce. 06 §3.2 stores a flat `thread_id`, so the parent-child
 * shape does not exist; and nothing maps `message_parts` into a list row.
 * Swapping the self-test onto real data would mean weakening 74 matrix checks
 * to accommodate missing data, which is paying in evidence for a cosmetic win.
 *
 * ⚠ So the render path for real rows is NOT matrix-covered. The QUERY behind it
 * is — `IngestHealth.list_order` and `.list_slot` are asserted on all nine
 * images — but the mapping below is not, and saying so is the point of this
 * paragraph.
 */

function invoker(): ((c: string, a?: unknown) => Promise<unknown>) | undefined {
  return (
    window as unknown as {
      __TAURI__?: { core?: { invoke: (c: string, a?: unknown) => Promise<unknown> } };
    }
  ).__TAURI__?.core?.invoke;
}

/** 06 §3.2's bitfield. ⚠ Bit 0 is `\Seen`, pinned by `idx_msg_unread`. */
const SEEN = 1n;
const FLAGGED = 4n;

/** Two letters for the avatar, from whatever the row actually has. */
function initialsOf(display: string): string {
  const parts = display
    .replace(/[<>"]/g, " ")
    .split(/[\s@.]+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]![0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : "";
  return (first + second).toUpperCase();
}

/**
 * A stored row, in the shape the list renders.
 *
 * ⚠ `thread`, `parent` and `files` are deliberately absent rather than
 * defaulted. A `thread: 1` on every row would render a conversation badge on
 * mail that is not a conversation, and `files: []` would claim we know a
 * message has no attachments when what we know is that nothing has looked.
 */
export function rowToMessage(r: ListRow): Message {
  const display = r.senderDisplay || r.senderAddr || "";
  const ts = Number(r.dateReceived) * 1000;
  return {
    id: Number(r.id),
    // ⚠ Spread conditionally so a flat row has NO `threadCount` key at all,
    // rather than one holding `undefined`. `exactOptionalPropertyTypes` aside,
    // the distinction is the same one this function already makes about
    // `parent`: absent means nothing counted.
    ...(r.threadCount !== null && r.threadCount !== undefined
      ? { threadCount: Number(r.threadCount) }
      : {}),
    from: { name: r.senderName ?? display, addr: r.senderAddr ?? "" },
    initials: initialsOf(display),
    ts,
    subject: r.subject ?? "",
    preview: r.preview ?? "",
    to: [],
    date: new Date(ts).toLocaleString(),
    body: "",
    unread: (BigInt(r.flags) & SEEN) === 0n,
    flagged: (BigInt(r.flags) & FLAGGED) !== 0n,
    flagColours: Number((r as { flagColours?: bigint | number }).flagColours ?? 0),
    ...((r as { accountId?: bigint | number }).accountId !== undefined
      ? { accountId: Number((r as { accountId?: bigint | number }).accountId) }
      : {}),
  };
}

export interface Loaded {
  readonly messages: readonly Message[];
  readonly total: number;
  /** ⚠ Set when the query itself failed, which 03 §5 must not render as an
   *  empty mailbox — "nothing here" and "we could not look" are different. */
  readonly error?: string;
}

/** One page of a mailbox. Returns `undefined` outside Tauri (browser preview). */
/** 04 §6 / 03 §9's search, against the store.
 *
 * ⚠⚠ `usedIndex` is returned, not swallowed. Migrations 0005 and 0006 both
 * emptied `messages_fts`, so on a store older than 2026-08-21 a full-text query
 * finds nothing for existing mail — and that is indistinguishable from "nothing
 * matched" in the rows alone. 03 §5 already insists an empty mailbox and a
 * search that matched nothing are different situations; this is a third, and
 * the UI can only say so if it is told. */
export async function searchMessages(
  query: string,
  offset: number,
  limit: number,
): Promise<(Loaded & { usedIndex: boolean }) | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    const page = (await invoke("search_messages", { query, offset, limit })) as SearchPage;
    return {
      messages: page.rows.map(rowToMessage),
      total: Number(page.total),
      usedIndex: page.usedIndex,
    };
  } catch (e) {
    return { messages: [], total: 0, usedIndex: false, error: String(e) };
  }
}

export async function loadMessages(
  mailboxId: number,
  sort: Sort,
  offset: number,
  limit: number,
  /**
   * Ask the store for one row per THREAD — 03 §5's default view.
   *
   * ⚠ A different COMMAND, not a flag on this one: `list_threads` is served by
   * migration 0010's `mailbox_threads`, and both return the same `ListPage`, so
   * the only difference the caller sees is which rows come back.
   */
  grouped = false,
): Promise<Loaded | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    const page = (await invoke(grouped ? "list_threads" : "list_messages", {
      mailboxId,
      sort,
      offset,
      limit,
    })) as ListPage;
    return {
      messages: page.rows.map(rowToMessage),
      total: Number(page.total),
    };
  } catch (e) {
    return { messages: [], total: 0, error: String(e) };
  }
}


/**
 * Tell the core the first page of the list is on screen — NFR-1's stopwatch.
 *
 * ⚠ The core cannot observe "interactive": it is up long before a window
 * exists, and the window exists long before rows are on it. This is the one
 * moment that means what the requirement says.
 *
 * ⚠⚠ Failures are SWALLOWED but never silent: outside Tauri there is no
 * `invoke` and nothing to report to, and inside it a rejection would otherwise
 * be invisible — the exact shape that let `lm://link-clicked` sit dead. It is a
 * measurement surface, so a failure to report must never break the app.
 */
export async function reportReady(
  rows: number,
  pageMs: number,
  queryMs: number,
): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  try {
    await invoke("ui_ready", { rows, pageMs, queryMs });
  } catch (e) {
    console.warn("ui_ready failed", e);
  }
}

/** Every mailbox, for the sidebar. `undefined` outside Tauri. */
export async function loadMailboxes(): Promise<readonly MailboxRow[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_mailboxes")) as MailboxRow[];
  } catch {
    return [];
  }
}

/**
 * 03 §223's account status, for the sidebar dot. `undefined` outside Tauri.
 *
 * ⚠ A COMMAND, not a subscription. 02 §5 says the UI subscribes rather than
 * polls, and that rule is about `sync:progress` — a stream of changes.
 *
 * ⚠⚠ **THE JUSTIFICATION THAT USED TO FOLLOW WAS TRUE OF ONE FIELD AND NOT OF
 * ANOTHER, AND THE GAP COST A SESSION.** It read: "a state an account STAYS in
 * until a human acts on it, so asking once when the sidebar loads and again
 * after a re-consent is the whole of the need." That is right about
 * `Auth::Expired`. It is WRONG about `pushBroken`, which goes true on a
 * watcher's second failure and false again on its own when the watcher
 * reconnects — so under the old rule the field was always `false` at the only
 * moment anything asked, and a correct, tested, rendered indicator could never
 * appear.
 *
 * ⚠ So there is now a THIRD trigger: `App.tsx` listens for `accounts:changed`
 * and calls this again. That is an INVALIDATION, not a subscription — the
 * event carries no payload and this remains the single source of truth, so
 * there is no second copy of the state to drift. 02 §5 is still not reopened.
 * See `lm-app`'s `account_status` and `sync_engine::notify_accounts_changed`.
 */
export async function loadAccountStatus(): Promise<readonly AccountStatus[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("account_status")) as AccountStatus[];
  } catch {
    return [];
  }
}

/**
 * 10 §2.3's re-consent. Opens the system browser and blocks until the user
 * finishes or the listener gives up.
 *
 * ⚠ Returns the failure as a string rather than throwing: every caller has to
 * show it either way, and a rejected sign-in is an ordinary outcome — the user
 * declining on the consent screen is not an exception.
 */
export async function reconsentAccount(
  accountId: bigint,
): Promise<{ ok: boolean; detail: string }> {
  const invoke = invoker();
  if (!invoke) return { ok: false, detail: "not running in the app" };
  try {
    // ⚠⚠ The GENERATED type, not a hand-written guess at the shape. The first
    // draft matched `{ Failed: { detail } }` — serde's EXTERNALLY tagged form —
    // while `SetupOutcome` carries `#[serde(tag = "kind")]` and is INTERNALLY
    // tagged, so nothing ever matched and every refusal rendered as "the
    // sign-in did not report an outcome". `tsc` was clean, because the guess
    // was written as an inline type and an inline type cannot be wrong.
    // Caught on the rig by pressing the button and reading the screen.
    const out = (await invoke("reconsent_account", { accountId })) as SetupOutcome;
    switch (out.kind) {
      case "created":
        return { ok: true, detail: "Signed in. Syncing again." };
      case "signInRejected":
      case "failed":
        return { ok: false, detail: out.detail };
    }
  } catch (e) {
    return { ok: false, detail: String(e) };
  }
}

export async function reconnectAccount(
  accountId: bigint | number,
  password?: string,
): Promise<{ ok: boolean; detail: string; needsPassword?: boolean }> {
  const invoke = invoker();
  if (!invoke) return { ok: false, detail: "not running in the app" };
  try {
    const out = (await invoke("reconnect_account", {
      accountId: Number(accountId),
      password: password?.trim() ? password : null,
    })) as SetupOutcome;
    switch (out.kind) {
      case "created":
        return { ok: true, detail: "Reconnected and syncing." };
      case "signInRejected":
        return { ok: false, detail: out.detail, needsPassword: true };
      case "failed":
        return { ok: false, detail: out.detail };
    }
  } catch (e) {
    return { ok: false, detail: String(e) };
  }
}

/**
 * 03 §11's Accounts pane — how much local mail a removal would delete.
 *
 * ⚠ Asked when the confirmation OPENS. The user is shown the size of the thing
 * before agreeing to it, not after.
 */
export async function accountFootprint(
  accountId: bigint,
): Promise<AccountFootprint | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("account_footprint", { accountId })) as AccountFootprint;
  } catch {
    return undefined;
  }
}

/**
 * Turn one account's syncing on or off. Reversible; nothing is deleted.
 *
 * ⚠ The host restarts the sync engine as part of this call — see
 * `set_account_enabled`. Without that the column would change and the polling
 * would not, which is a switch that reports success and does nothing.
 */
export async function setAccountEnabled(
  accountId: bigint,
  enabled: boolean,
): Promise<{ ok: boolean; detail: string }> {
  const invoke = invoker();
  if (!invoke) return { ok: false, detail: "not running in the app" };
  try {
    await invoke("set_account_enabled", { accountId, enabled });
    return { ok: true, detail: "" };
  } catch (e) {
    return { ok: false, detail: String(e) };
  }
}

/**
 * Remove an account and the mail stored for it ON THIS MACHINE.
 *
 * ⚠⚠ **Nothing is deleted on the mail server.** The host issues no IMAP
 * command; re-adding the address downloads the mail again. The confirmation
 * says so to the user, and it is true because `remove_account` cannot reach the
 * network — it takes a database connection and a keyring, and neither can.
 *
 * ⚠ Returns the failure as a string rather than throwing, for
 * `reconsentAccount`'s reason: the caller has to show it either way.
 */
export async function removeAccount(
  accountId: bigint,
): Promise<{ ok: boolean; detail: string }> {
  const invoke = invoker();
  if (!invoke) return { ok: false, detail: "not running in the app" };
  try {
    await invoke("remove_account", { accountId });
    return { ok: true, detail: "" };
  } catch (e) {
    return { ok: false, detail: String(e) };
  }
}

/**
 * One message's body — 10 §4.
 *
 * ⚠⚠ **This does not return HTML, and that is the design.** The core returns a
 * `frameUrl` on the `lmmail-body:` scheme and keeps the sanitised markup on its
 * own side. If the markup came back through here, this document — the
 * application's own origin, with `__TAURI__` on its window — would be holding
 * attacker-chosen bytes and writing them into the frame itself. Layer 3's whole
 * purpose is that those bytes never touch this origin on the way in.
 *
 * ⚠ `undefined` outside Tauri. The browser preview has no store, no blobs and
 * no protocol handler, so there is no body to show and no honest way to invent
 * one.
 */
export async function loadBody(
  messageId: number,
  dark: boolean,
): Promise<MessageBody | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("message_body", { messageId, dark })) as MessageBody;
  } catch (e) {
    return {
      messageId: BigInt(messageId),
      frameUrl: "",
      sourceType: "",
      remoteImages: 0,
      droppedCids: 0,
      senderAddr: null,
      senderDisplay: "",
      remoteAllowed: false,
      error: String(e),
      attachments: [],
      unsubscribeUrl: null,
      unsubscribeMailto: null,
      unsubscribeOneClick: false,
      readReceiptTo: null,
      amalgativeBanner: null,
      senderTrust: null,
      toAddrs: null,
      ccAddrs: null,
      accountEmail: null,
      blockedTrackerCount: 0,
      trackerDomains: [],
      accountName: null,
    } as MessageBody;
  }
}

/**
 * 10 §4's "Always load from <sender>".
 *
 * ⚠ Takes the ADDRESS. The button says "Always load from Alex Rivera" because
 * that is what the user recognises, and it stores `alex@example.com`, because
 * 10 §1 T1 makes the display name a string any sender can choose.
 */
export async function allowRemoteFrom(
  address: string,
  displayName: string | null,
  messageId: number,
): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  try {
    await invoke("allow_remote_from", { address, displayName, messageId });
    return true;
  } catch {
    return false;
  }
}

/**
 * 03 §9 point 5's saved searches, for the sidebar's own section (§4, §215).
 *
 * ⚠ `undefined` outside Tauri, `[]` on failure — the same split every reader
 * here uses. The section simply does not render without a store, which is
 * honest: the fixture path has no saved searches and inventing two would put
 * demo rows in the one place §215 reserves for the user's own.
 */
export async function loadSmartMailboxes(): Promise<readonly SmartMailbox[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("smart_mailboxes")) as SmartMailbox[];
  } catch {
    return [];
  }
}

/**
 * Saves the current search — `⌘⇧S`.
 *
 * ⚠⚠ RETURNS THE REFUSAL, never throws it away. `smart::save` has three
 * distinct user-fixable refusals — no name, an empty predicate, and a duplicate
 * name — and each is a sentence written FOR the user ("a smart mailbox called
 * \"Unread\" already exists"). Collapsing them into a boolean, the way
 * `allowRemoteFrom` can afford to, would leave the naming row saying nothing
 * while the user retypes the name that will never be accepted.
 */
export async function saveSmartMailbox(
  name: string,
  predicate: string,
): Promise<{ ok: true; id: number } | { ok: false; detail: string }> {
  const invoke = invoker();
  if (!invoke) return { ok: false, detail: "not running in the app" };
  try {
    const id = (await invoke("save_smart_mailbox", { name, predicate })) as number;
    return { ok: true, id: Number(id) };
  } catch (e) {
    // ⚠ The command maps `smart::save`'s String through `StoreError`, so what
    // arrives is the sentence, not a SQLite code. Rendered as-is.
    return { ok: false, detail: String(e) };
  }
}

/** Removes a saved search. `false` when there was no host or the delete failed. */
export async function removeSmartMailbox(id: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  try {
    await invoke("remove_smart_mailbox", { id });
    return true;
  } catch {
    return false;
  }
}

export interface ActionResult {
  readonly ok: boolean;
  readonly count: number;
  readonly error?: string;
}

async function runMessageAction(
  command: "set_messages_flags" | "archive_messages" | "delete_messages",
  args: Record<string, unknown>,
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return { ok: false, count: 0 };
  try {
    const count = (await invoke(command, args)) as number;
    return { ok: true, count: Number(count) };
  } catch (e) {
    return { ok: false, count: 0, error: String(e) };
  }
}

export function setMessagesFlags(
  messageIds: readonly number[],
  mailboxId: number | null,
  opts: { seen?: boolean; flagged?: boolean },
): Promise<ActionResult> {
  return runMessageAction("set_messages_flags", {
    messageIds,
    mailboxId,
    seen: opts.seen ?? null,
    flagged: opts.flagged ?? null,
  });
}

export function archiveMessages(
  messageIds: readonly number[],
  mailboxId: number | null,
): Promise<ActionResult> {
  return runMessageAction("archive_messages", { messageIds, mailboxId });
}

export function deleteMessages(
  messageIds: readonly number[],
  mailboxId: number | null,
): Promise<ActionResult> {
  return runMessageAction("delete_messages", { messageIds, mailboxId });
}

export interface DownloadedAttachmentDto {
  readonly partId: number;
  readonly sizeBytes: number;
  readonly downloaded: boolean;
}

export async function downloadAttachment(
  messageId: number,
  partId: number,
): Promise<DownloadedAttachmentDto | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  return (await invoke("download_attachment", {
    messageId,
    partId,
  })) as DownloadedAttachmentDto;
}

export async function saveAttachment(
  messageId: number,
  partId: number,
): Promise<SavedAttachment | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  return (await invoke("save_attachment", { messageId, partId })) as SavedAttachment;
}

export async function openAttachment(
  messageId: number,
  partId: number,
): Promise<SavedAttachment | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  return (await invoke("open_attachment", { messageId, partId })) as SavedAttachment;
}

export async function openExternalUrl(url: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("open_external_url", { url });
}

export async function composeAndQueue(
  args: Record<string, unknown>,
): Promise<number | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  const tzOffsetSecs =
    typeof args.tzOffsetSecs === "number"
      ? args.tzOffsetSecs
      : -(new Date().getTimezoneOffset() * 60);
  return (await invoke("compose_and_queue", { ...args, tzOffsetSecs })) as number;
}

export async function emptyMailbox(mailboxId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number(await invoke("empty_mailbox", { mailboxId }));
}

export async function takeLaunchAction(): Promise<string | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    const res = (await invoke("take_launch_action")) as string | null;
    return res ?? null;
  } catch {
    return null;
  }
}

export async function listSnoozed(): Promise<readonly SnoozedItem[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_snoozed")) as SnoozedItem[];
  } catch {
    return [];
  }
}

export async function loadThreadMessages(
  messageId: number,
): Promise<readonly ThreadMember[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_thread_messages", { messageId })) as ThreadMember[];
  } catch {
    return [];
  }
}

export function setMessageFlagColour(
  messageIds: readonly number[],
  mailboxId: number | null,
  colourMask: number,
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return Promise.resolve({ ok: false, count: 0 });
  return invoke("set_message_flag_colour", { messageIds, mailboxId, colourMask })
    .then((count) => ({ ok: true, count: Number(count) }))
    .catch((e) => ({ ok: false, count: 0, error: String(e) }));
}

export function snoozeMessages(
  messageIds: readonly number[],
  untilUtc: number,
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return Promise.resolve({ ok: false, count: 0 });
  return invoke("snooze_messages", { messageIds, untilUtc })
    .then((count) => ({ ok: true, count: Number(count) }))
    .catch((e) => ({ ok: false, count: 0, error: String(e) }));
}

export function unsnoozeMessages(
  messageIds: readonly number[],
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return Promise.resolve({ ok: false, count: 0 });
  return invoke("unsnooze_messages", { messageIds })
    .then((count) => ({ ok: true, count: Number(count) }))
    .catch((e) => ({ ok: false, count: 0, error: String(e) }));
}

export async function loadOutbox(): Promise<readonly OutboxEntry[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_outbox")) as OutboxEntry[];
  } catch {
    return [];
  }
}

export async function retrySubmission(opId: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("retry_submission", { opId }));
}

export async function discardSubmission(opId: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("discard_submission", { opId }));
}

export async function cancelSubmission(opId: number, saveAsDraft = false): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("cancel_submission", { opId, saveAsDraft }));
}

export async function sendSubmissionNow(opId: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("send_submission_now", { opId }));
}

export async function rescheduleSubmission(opId: number, sendAt: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("reschedule_submission", { opId, sendAt }));
}

export function markMessagesJunk(
  messageIds: readonly number[],
  mailboxId: number | null,
  isJunk: boolean,
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return Promise.resolve({ ok: false, count: 0 });
  return invoke("mark_messages_junk", { messageIds, mailboxId, isJunk })
    .then((count) => ({ ok: true, count: Number(count) }))
    .catch((e) => ({ ok: false, count: 0, error: String(e) }));
}

export function runRulesOnMessages(
  messageIds: readonly number[],
  mailboxId: number,
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return Promise.resolve({ ok: false, count: 0 });
  return invoke("run_rules_on_messages", { messageIds, mailboxId })
    .then((count) => ({ ok: true, count: Number(count) }))
    .catch((e) => ({ ok: false, count: 0, error: String(e) }));
}

export interface EventDraftInput {
  readonly id: number | null;
  readonly calendarId: number;
  readonly summary: string;
  readonly description: string | null;
  readonly location: string | null;
  readonly startUtc: number;
  readonly endUtc: number;
  readonly tzid: string | null;
  readonly isAllDay: boolean;
  readonly rrule: string | null;
  readonly alarmOffsetSecs?: number | null;
  readonly attendees?: readonly string[];
}

export interface ContactDraftInput {
  readonly id: number | null;
  readonly displayName: string;
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly organization: string | null;
  readonly title: string | null;
  readonly birthday: string | null;
  readonly isVip: boolean;
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly groups?: readonly string[];
}

export async function loadCalendars(): Promise<readonly CalendarInfo[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_calendars")) as CalendarInfo[];
  } catch {
    return [];
  }
}

export async function setCalendarVisible(calendarId: number, visible: boolean): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("set_calendar_visible", { calendarId, visible });
}

export async function loadOccurrences(
  startUtc: number,
  endUtc: number,
): Promise<readonly EventOccurrence[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_occurrences", { startUtc, endUtc })) as EventOccurrence[];
  } catch {
    return [];
  }
}

export async function saveCalendarEvent(input: EventDraftInput): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  const id = (await invoke("save_event", { input })) as number | bigint;
  return Number(id);
}

export async function deleteCalendarEvent(eventId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("delete_event", { eventId });
}

export async function sendEventInvites(eventId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("send_event_invites", { eventId })) as number | bigint);
}

export async function deleteEventOccurrence(eventId: number, occStartUtc: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_event_occurrence", { eventId, occStartUtc });
}

export async function editEventOccurrence(
  masterEventId: number,
  origStartUtc: number,
  input: EventDraftInput,
): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number(
    (await invoke("edit_event_occurrence", { masterEventId, origStartUtc, input })) as
      | number
      | bigint,
  );
}

export interface ExportMboxReportDto {
  readonly path: string;
  readonly mailboxName: string;
  readonly exported: number | bigint;
  readonly bytes: number | bigint;
}

export async function exportMailboxMbox(
  mailboxId: number,
  path: string | null = null,
): Promise<ExportMboxReportDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("export_mailbox_mbox", { mailboxId, path })) as ExportMboxReportDto;
}

export async function mergeContacts(
  primaryId: number,
  duplicateIds: readonly number[],
): Promise<ContactInfo> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("merge_contacts", { primaryId, duplicateIds })) as ContactInfo;
}

export async function sendReadReceipt(messageId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("send_read_receipt", { messageId })) as number | bigint);
}

export async function exportCalendarIcs(calendarId: number): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("export_calendar_ics", { calendarId })) as string);
}

export interface RuleMailboxRunDto {
  readonly mailboxName: string;
  readonly scanned: number | bigint;
  readonly matched: number | bigint;
}

export async function runRulesOnMailbox(mailboxId: number): Promise<RuleMailboxRunDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("run_rules_on_mailbox", { mailboxId })) as RuleMailboxRunDto;
}

export async function parseNaturalEventText(
  text: string,
  tzName?: string | null,
): Promise<ParsedEventPreview | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("parse_natural_event", {
      text,
      tzName: tzName ?? null,
    })) as ParsedEventPreview | null;
  } catch {
    return null;
  }
}

export async function loadMessageImip(messageId: number): Promise<ImipInvite | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("message_imip", { messageId })) as ImipInvite | null;
  } catch {
    return null;
  }
}

export async function respondToImip(
  messageId: number,
  partstat: "ACCEPTED" | "TENTATIVE" | "DECLINED",
): Promise<ImipRsvpResult | null> {
  const invoke = invoker();
  if (!invoke) return null;
  return (await invoke("respond_imip", { messageId, partstat })) as ImipRsvpResult;
}

export async function loadContacts(): Promise<readonly ContactInfo[] | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    return (await invoke("list_contacts")) as ContactInfo[];
  } catch {
    return [];
  }
}

export async function saveContactEntry(input: ContactDraftInput): Promise<ContactInfo> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("save_contact", { input })) as ContactInfo;
}

export async function deleteContactEntry(contactId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("delete_contact", { contactId });
}

export async function suggestRecipients(
  query: string,
  threadId?: number | null,
  limit = 8,
): Promise<readonly RecipientSuggestion[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("suggest_recipients", {
      query,
      threadId: threadId ?? null,
      limit,
    })) as RecipientSuggestion[];
  } catch {
    return [];
  }
}

export async function loadPreviousRecipients(): Promise<readonly PreviousRecipient[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_previous_recipients")) as PreviousRecipient[];
  } catch {
    return [];
  }
}

export async function clearPreviousRecipients(addr?: string | null): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  try {
    return Number((await invoke("clear_previous_recipients", { addr: addr ?? null })) as number);
  } catch {
    return 0;
  }
}

export interface AiSettingsDraft {
  readonly enabled: boolean;
  readonly egressMode: string;
  readonly monthlyCapMicros: number | null;
  readonly features: AiFeatureFlags;
}

export interface ProviderProfileDraft {
  readonly id: number | null;
  readonly name: string;
  readonly kind: string;
  readonly model: string;
  readonly baseUrl: string | null;
  readonly secretHandle: string | null;
  readonly isDefault: boolean;
}

export interface McpServerDraft {
  readonly id: number | null;
  readonly name: string;
  readonly transport: string;
  readonly configJson: string;
  readonly enabled: boolean;
}

export async function loadAiSettings(): Promise<AiSettings | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("get_ai_settings")) as AiSettings;
  } catch {
    return null;
  }
}

export async function saveAiSettings(settings: AiSettingsDraft): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("save_ai_settings", { settings });
}

export async function loadProviderProfiles(): Promise<readonly ProviderProfileDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_provider_profiles")) as ProviderProfileDto[];
  } catch {
    return [];
  }
}

export async function saveProviderProfile(input: ProviderProfileDraft): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("save_provider_profile", { input })) as number);
}

export async function deleteProviderProfile(profileId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("delete_provider_profile", { profileId });
}

export async function loadAiUsage(): Promise<UsageSummary | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("get_ai_usage")) as UsageSummary;
  } catch {
    return null;
  }
}

export async function aiSummariseThread(messageId: number): Promise<ThreadSummaryResult> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("ai_summarise_thread", { messageId })) as ThreadSummaryResult;
}

export async function aiDraftReply(messageId: number, intent: string): Promise<DraftReplyResult> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("ai_draft_reply", { messageId, intent })) as DraftReplyResult;
}

export async function aiExtractItems(messageId: number): Promise<ExtractResult> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("ai_extract_items", { messageId })) as ExtractResult;
}

export async function semanticSearchMessages(
  query: string,
  limit = 20,
): Promise<readonly SemanticSearchHit[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("semantic_search_messages", { query, limit })) as SemanticSearchHit[];
  } catch {
    return [];
  }
}

export async function loadMcpServers(): Promise<readonly McpServerDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_mcp_servers")) as McpServerDto[];
  } catch {
    return [];
  }
}

export async function saveMcpServer(input: McpServerDraft): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("save_mcp_server", { input })) as number);
}

export async function deleteMcpServer(serverId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("delete_mcp_server", { serverId });
}

export interface AutomationDraft {
  readonly id: number | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly triggerJson: string;
  readonly objective: string;
  readonly allowedTools: readonly string[];
  readonly maxSteps: number;
  readonly providerProfile: string | null;
  readonly approvalMode: string;
  readonly templateId: string | null;
}

export async function loadAutomationTemplates(): Promise<readonly AutomationTemplateDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_automation_templates")) as AutomationTemplateDto[];
  } catch {
    return [];
  }
}

export async function loadAutomations(): Promise<readonly AutomationDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_automations")) as AutomationDto[];
  } catch {
    return [];
  }
}

export async function saveAutomation(input: AutomationDraft): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("save_automation", { input })) as number);
}

export async function deleteAutomation(automationId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("delete_automation", { automationId });
}

export async function installAutomationTemplate(templateId: string): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("install_automation_template", { templateId })) as number);
}

export async function runAutomationNow(
  automationId: number,
  triggerKind: string,
  messageIds: readonly number[],
  dryRunOverride: boolean | null,
): Promise<AutomationRunDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("run_automation_now", {
    automationId,
    triggerKind,
    messageIds,
    dryRunOverride,
  })) as AutomationRunDto;
}

export async function loadAutomationRuns(
  automationId: number | null = null,
  limit = 50,
): Promise<readonly AutomationRunDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_automation_runs", { automationId, limit })) as AutomationRunDto[];
  } catch {
    return [];
  }
}

export async function loadPendingApprovals(): Promise<readonly PendingApprovalDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_pending_approvals")) as PendingApprovalDto[];
  } catch {
    return [];
  }
}

export async function decideApproval(
  approvalId: string,
  decision: "deny" | "approve" | "always_allow",
): Promise<AutomationRunDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("decide_approval", { approvalId, decision })) as AutomationRunDto;
}

export async function loadAuditLog(
  runId: number | null = null,
  actorFilter: string | null = null,
  limit = 200,
): Promise<readonly AuditLogEntryDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_audit_log", { runId, actorFilter, limit })) as AuditLogEntryDto[];
  } catch {
    return [];
  }
}

export async function exportAuditLog(format: "jsonl" | "csv"): Promise<string> {
  const invoke = invoker();
  if (!invoke) return "";
  return (await invoke("export_audit_log", { format })) as string;
}

export async function undoAutomationRun(runId: number): Promise<UndoRunReportDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("undo_automation_run", { runId })) as UndoRunReportDto;
}

export async function aiTriageMessages(messageIds: readonly number[]): Promise<TriageResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("ai_triage_messages", { messageIds })) as TriageResultDto;
}

export async function aiProposeMeeting(
  threadId: number,
  durationMins = 30,
  daysAhead = 5,
): Promise<ScheduleProposalDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("ai_propose_meeting", { threadId, durationMins, daysAhead })) as ScheduleProposalDto;
}

export async function importMboxPath(
  path: string,
  mailboxName: string | null = null,
): Promise<ImportReportDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("import_mbox_path", { path, mailboxName })) as ImportReportDto;
}

export async function importThunderbirdProfile(profileDir: string): Promise<ImportReportDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("import_thunderbird_profile", { profileDir })) as ImportReportDto;
}

export async function exportContactsVcard(): Promise<string> {
  const invoke = invoker();
  if (!invoke) return "";
  return (await invoke("export_contacts_vcard")) as string;
}

export async function importContactsVcard(vcardText: string): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("import_contacts_vcard", { vcardText })) as number);
}

export async function loadDesktopIntegrationStatus(): Promise<DesktopIntegrationStatusDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("get_desktop_integration_status")) as DesktopIntegrationStatusDto;
  } catch {
    return null;
  }
}

export async function installDesktopIntegration(): Promise<DesktopIntegrationStatusDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("install_desktop_integration")) as DesktopIntegrationStatusDto;
}

export async function checkForUpdates(): Promise<UpdateCheckResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("check_for_updates")) as UpdateCheckResultDto;
}

export async function syncNow(): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number((await invoke("sync_now")) as number);
}

export async function syncMailboxNow(mailboxId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number((await invoke("sync_mailbox_now", { mailboxId })) as number);
}

export async function markAllRead(mailboxId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number((await invoke("mark_all_read", { mailboxId })) as number);
}

export async function pickLocalPath(
  mode: "file" | "dir",
  title: string,
): Promise<string | null> {
  const invoke = invoker();
  if (!invoke) return null;
  return (await invoke("pick_local_path", { mode, title })) as string | null;
}

export async function notifyDesktop(
  title: string,
  body: string,
  actionPayload?: string,
): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(
    (await invoke("notify_desktop", {
      title,
      body,
      actionPayload: actionPayload ?? null,
    })) as boolean,
  );
}

export async function moveMessages(
  messageIds: readonly number[],
  mailboxId: number | null,
  destMailboxId: number,
): Promise<ActionResult> {
  const invoke = invoker();
  if (!invoke) return { ok: false, count: 0 };
  try {
    const count = (await invoke("move_messages", {
      messageIds,
      mailboxId,
      destMailboxId,
    })) as number;
    return { ok: true, count: Number(count) };
  } catch (e) {
    return { ok: false, count: 0, error: String(e) };
  }
}

export async function createMailbox(
  accountId: number,
  name: string,
  parentId?: number | null,
): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number(
    (await invoke("create_mailbox", {
      accountId,
      name,
      parentId: parentId ?? null,
    })) as number,
  );
}

export async function createCalendar(name: string, colour: string): Promise<CalendarInfo> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("create_calendar", { name, colour })) as CalendarInfo;
}

export async function getAutostart(): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  try {
    return Boolean((await invoke("get_autostart")) as boolean);
  } catch {
    return false;
  }
}

export async function setAutostart(enabled: boolean): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean((await invoke("set_autostart", { enabled })) as boolean);
}

export type UnifiedKind = "all_inboxes" | "flagged" | "unread" | "vip";

export async function loadUnifiedMessages(
  kind: UnifiedKind,
  sort: Sort,
  offset: number,
  limit: number,
): Promise<Loaded | undefined> {
  const invoke = invoker();
  if (!invoke) return undefined;
  try {
    const page = (await invoke("list_unified_messages", {
      kind,
      sort,
      offset,
      limit,
    })) as ListPage;
    return {
      messages: page.rows.map((r) => rowToMessage(r)),
      total: Number(page.total),
    };
  } catch (e) {
    return { messages: [], total: 0, error: String(e) };
  }
}

export async function renameMailbox(mailboxId: number, newName: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("rename_mailbox", { mailboxId, newName });
}

export async function deleteMailbox(mailboxId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_mailbox", { mailboxId });
}

export async function syncCaldavSource(
  url: string,
  username: string,
  password: string,
): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("sync_caldav_source", { url, username, password })) as string);
}

export async function syncCarddavSource(
  url: string,
  username: string,
  password: string,
): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("sync_carddav_source", { url, username, password })) as string);
}

export async function exportMessageEml(messageId: number): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("export_message_eml", { messageId })) as string);
}

export interface BatchExportResultDto {
  readonly exported: number;
  readonly skipped: number;
  readonly path: string;
}

export interface SenderCleanupFolderCountDto {
  readonly mailboxId: number;
  readonly mailboxName: string;
  readonly count: number;
}

export interface SenderCleanupPreviewDto {
  readonly pattern: string;
  readonly matchDomain: boolean;
  readonly count: number;
  readonly folders: readonly SenderCleanupFolderCountDto[];
  readonly sampleSubjects: readonly string[];
  readonly messageIds: readonly number[];
}

export async function exportMessagesEml(messageIds: readonly number[]): Promise<BatchExportResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("export_messages_eml", { messageIds })) as BatchExportResultDto;
}

export async function exportMessagesMbox(messageIds: readonly number[]): Promise<BatchExportResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("export_messages_mbox", { messageIds })) as BatchExportResultDto;
}

export async function exportMessagesPrintHtml(
  messageIds: readonly number[],
): Promise<BatchExportResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("export_messages_print_html", { messageIds })) as BatchExportResultDto;
}

export async function buildPrintableMessagesHtml(messageIds: readonly number[]): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("build_printable_messages_html", { messageIds })) as string);
}

export async function previewSenderCleanup(
  senderAddr: string,
  matchDomain: boolean,
): Promise<SenderCleanupPreviewDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("preview_sender_cleanup", {
    senderAddr,
    matchDomain,
  })) as SenderCleanupPreviewDto;
}

export interface MailInsightsSenderDto {
  readonly senderAddr: string;
  readonly senderName: string;
  readonly count: number;
  readonly unreadCount: number;
}

export interface MailInsightsFolderDto {
  readonly mailboxId: number;
  readonly mailboxName: string;
  readonly accountEmail: string;
  readonly count: number;
  readonly unreadCount: number;
}

export interface MailInsightsDto {
  readonly totalMessages: number;
  readonly totalUnread: number;
  readonly totalFlagged: number;
  readonly oldestUnreadTs: number | null;
  readonly attachmentBytes: number;
  readonly attachmentCount: number;
  readonly topSenders: readonly MailInsightsSenderDto[];
  readonly folders: readonly MailInsightsFolderDto[];
}

export async function getMailInsights(): Promise<MailInsightsDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_mail_insights")) as MailInsightsDto;
}

export async function fetchMessageRawSource(messageId: number): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("message_raw_source", { messageId })) as string);
}

export async function updateCalendar(
  calendarId: number,
  name: string,
  colour: string,
): Promise<CalendarInfo> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("update_calendar", { calendarId, name, colour })) as CalendarInfo;
}

export async function deleteCalendar(calendarId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_calendar", { calendarId });
}

export async function importCalendarIcs(calendarId: number, path: string): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("import_calendar_ics", { calendarId, path })) as number);
}

export type { UpdateInstallResultDto, MessageSummaryDto };

export async function applyAppimageUpdate(version: string): Promise<UpdateInstallResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("apply_appimage_update", { version })) as UpdateInstallResultDto;
}

export async function readEmlFilePreview(path: string): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("read_eml_file_preview", { path })) as string;
}

export async function restartIntoUpdate(newPath: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("restart_into_update", { newPath });
}

export async function oneClickUnsubscribe(messageId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number((await invoke("one_click_unsubscribe", { messageId })) as number);
}

export async function openMessageWindow(messageId: number, theme?: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("open_message_window", { messageId, theme: theme ?? null });
}

export async function getMessageSummary(messageId: number): Promise<MessageSummaryDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  return (await invoke("get_message_summary", { messageId })) as MessageSummaryDto | null;
}

export async function saveContactPhoto(contactId: number, bytes: number[]): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("save_contact_photo", { contactId, bytes });
}

export async function getContactPhoto(contactId: number): Promise<number[] | null> {
  const invoke = invoker();
  if (!invoke) return null;
  return (await invoke("get_contact_photo", { contactId })) as number[] | null;
}

export async function deleteContactPhoto(contactId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_contact_photo", { contactId });
}

export interface AttachmentPreviewDto {
  readonly kind: "image" | "pdf" | "text" | "unsupported";
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly textContent: string | null;
  readonly previewUrl: string | null;
}

export interface DavSourceDto {
  readonly id: number;
  readonly kind: "caldav" | "carddav";
  readonly name: string;
  readonly url: string;
  readonly username: string;
  readonly hasPassword: boolean;
  readonly intervalSecs: number;
  readonly enabled: boolean;
  readonly lastSyncAt: number | null;
  readonly lastStatus: string | null;
  readonly lastError: string | null;
}

export interface DavSourceInput {
  readonly id: number | null;
  readonly kind: "caldav" | "carddav";
  readonly name: string;
  readonly url: string;
  readonly username: string;
  readonly password: string | null;
  readonly intervalSecs: number;
  readonly enabled: boolean;
}

export interface CryptoKeyInfo {
  readonly protocol: string;
  readonly keyId: string;
  readonly fingerprint: string;
  readonly userId: string;
  readonly email: string | null;
}

export interface CryptoStatusDto {
  readonly gpgAvailable: boolean;
  readonly gpgsmAvailable: boolean;
  readonly opensslAvailable: boolean;
  readonly keys: readonly CryptoKeyInfo[];
}

export interface CryptoVerifyResult {
  readonly status: string;
  readonly protocol: string | null;
  readonly signer: string | null;
  readonly keyId: string | null;
  readonly detail: string;
}

export interface CryptoDecryptResult {
  readonly protocol: string;
  readonly plaintext: string;
  readonly signature: CryptoVerifyResult | null;
}

export async function previewAttachment(
  messageId: number,
  partId: number,
): Promise<AttachmentPreviewDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("preview_attachment", { messageId, partId })) as AttachmentPreviewDto;
}

export type DavDiscoveredCollectionDto = {
  kind: string;
  name: string;
  url: string;
  colour: string | null;
  readOnly: boolean;
};

export async function discoverDavCollections(
  baseUrl: string,
  kind: "caldav" | "carddav" | "both",
  username: string,
  password: string,
): Promise<DavDiscoveredCollectionDto[]> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("discover_dav_collections", {
    baseUrl,
    kind,
    username,
    password,
  })) as DavDiscoveredCollectionDto[];
}

export async function listDavSources(): Promise<readonly DavSourceDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("list_dav_sources")) as DavSourceDto[];
}

export async function saveDavSource(input: DavSourceInput): Promise<DavSourceDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("save_dav_source", { input })) as DavSourceDto;
}

export async function deleteDavSource(sourceId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_dav_source", { sourceId });
}

export async function syncDavSourceNow(sourceId: number): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("sync_dav_source_now", { sourceId })) as string);
}

export async function syncAllDavSources(
  kindFilter?: "caldav" | "carddav",
): Promise<{ synced: number; errors: string[] }> {
  const sources = await listDavSources();
  const targets = sources.filter((s) => s.enabled && (!kindFilter || s.kind === kindFilter));
  let synced = 0;
  const errors: string[] = [];
  for (const s of targets) {
    try {
      await syncDavSourceNow(Number(s.id));
      synced += 1;
    } catch (e) {
      errors.push(`${s.name}: ${String(e)}`);
    }
  }
  try {
    const gResults = await syncAllGoogleAccounts();
    synced += gResults.length;
  } catch (e) {
    errors.push(`Google: ${String(e)}`);
  }
  return { synced, errors };
}

export async function syncAllGoogleAccounts(): Promise<readonly GoogleSyncResultDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("sync_all_google_accounts")) as GoogleSyncResultDto[];
}

export interface ProfileInfo {
  readonly name: string;
  readonly isDefault: boolean;
  readonly isActive: boolean;
  readonly path: string;
}

export interface ProfileList {
  readonly active: string;
  readonly profiles: readonly ProfileInfo[];
}

export async function listProfiles(): Promise<ProfileList | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("list_profiles")) as ProfileList;
  } catch {
    return null;
  }
}

export async function launchProfile(name: string): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String((await invoke("launch_profile", { name })) as string);
}

export async function deleteProfile(name: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_profile", { name });
}

export async function loadAllAttachments(
  category: string | null,
  query: string | null,
  limit = 200,
): Promise<readonly import("../ipc/AttachmentBrowserItem").AttachmentBrowserItem[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("list_all_attachments", {
    category,
    query,
    limit,
  })) as import("../ipc/AttachmentBrowserItem").AttachmentBrowserItem[];
}

export async function loadCryptoStatus(): Promise<CryptoStatusDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("crypto_status")) as CryptoStatusDto;
  } catch {
    return null;
  }
}

export async function verifyMessageCrypto(messageId: number): Promise<CryptoVerifyResult | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("verify_message_crypto", { messageId })) as CryptoVerifyResult;
  } catch {
    return null;
  }
}

export async function decryptMessageCrypto(messageId: number): Promise<CryptoDecryptResult> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("decrypt_message_crypto", { messageId })) as CryptoDecryptResult;
}

export async function listSavedDrafts(accountId: number | null = null): Promise<readonly import("../ipc/SavedDraft").SavedDraft[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_drafts", { accountId })) as import("../ipc/SavedDraft").SavedDraft[];
  } catch {
    return [];
  }
}

export async function removeSavedDraft(draftId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("delete_draft", { draftId });
}

// ── OAuth Provider Config & Microsoft Graph (Exchange / M365) ────────────────

export type OAuthProviderConfigDto = {
  googleClientId: string;
  hasGoogleClientSecret: boolean;
  microsoftClientId: string;
  microsoftTenantId: string;
  microsoftGraphEnabled: boolean;
  googleConfiguredVia: string;
  microsoftConfiguredVia: string;
};

export type OAuthProviderConfigInput = {
  googleClientId: string;
  googleClientSecret: string | null;
  microsoftClientId: string;
  microsoftTenantId: string;
  microsoftGraphEnabled: boolean;
};

export type GraphSyncResultDto = {
  accountId: number;
  foldersSynced: number;
  messagesSynced: number;
  eventsSynced: number;
  contactsSynced: number;
  inboxChecked: boolean;
  inboxMessagesSeen: number;
  detail: string;
};

export type GraphSendMailRequest = {
  accountId: number;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  isHtml?: boolean;
};

export type GraphCreateEventRequest = {
  accountId: number;
  summary: string;
  description?: string;
  location?: string;
  dtstartUtc: number;
  dtendUtc: number;
  isAllDay?: boolean;
};

export type GraphCreateContactRequest = {
  accountId: number;
  displayName: string;
  givenName?: string | null;
  familyName?: string | null;
  email?: string | null;
  phone?: string | null;
  organization?: string | null;
};

export type VaultStatusDto = {
  nativeKeyringAvailable: boolean;
  vaultExists: boolean;
  vaultUnlocked: boolean;
  vaultPath: string;
};

export async function getLocalVaultStatus(): Promise<VaultStatusDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("get_local_vault_status")) as VaultStatusDto;
  } catch {
    return null;
  }
}

export async function unlockLocalVault(
  passphrase: string,
  createIfMissing: boolean,
): Promise<VaultStatusDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("unlock_local_vault", { passphrase, createIfMissing })) as VaultStatusDto;
}

export async function lockLocalVault(): Promise<VaultStatusDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  return (await invoke("lock_local_vault")) as VaultStatusDto;
}

export async function changeLocalVaultPassphrase(
  currentPassphrase: string,
  newPassphrase: string,
): Promise<VaultStatusDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("change_local_vault_passphrase", {
    currentPassphrase,
    newPassphrase,
  })) as VaultStatusDto;
}

export async function getOAuthProviderConfig(): Promise<OAuthProviderConfigDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("get_oauth_provider_config")) as OAuthProviderConfigDto;
  } catch {
    return null;
  }
}

export async function saveOAuthProviderConfig(input: OAuthProviderConfigInput): Promise<OAuthProviderConfigDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("save_oauth_provider_config", { input })) as OAuthProviderConfigDto;
}

export type AmalgativeMailLinkTarget = {
  found: boolean;
  messageId: number | null;
  threadId: number | null;
  searchQuery: string | null;
};

export async function resolveAmalgativeMailLink(uri: string): Promise<AmalgativeMailLinkTarget> {
  const invoke = invoker();
  if (!invoke) return { found: false, messageId: null, threadId: null, searchQuery: null };
  return (await invoke("resolve_amalgative_mail_link", { uri })) as AmalgativeMailLinkTarget;
}

export type FollowUpItemDto = {
  messageId: number;
  threadId: number | null;
  subject: string;
  senderDisplay: string;
  toAddrs: string | null;
  remindAt: number;
  status: string;
  note: string | null;
  isDue: boolean;
  createdAt: number;
};

export type SubscriptionSenderDto = {
  senderAddr: string;
  senderName: string;
  listId: string | null;
  messageCount: number;
  unreadCount: number;
  latestDate: number;
  latestMessageId: number;
  unsubscribeUrl: string | null;
  unsubscribeMailto: string | null;
  oneClick: boolean;
};

export type ConnectionDoctorItemDto = {
  kind: string;
  label: string;
  detail: string;
  status: string;
  lastSyncAt: number | null;
  pendingOps: number;
  accountId: number | null;
  needsReconsent: boolean;
};

export type ConnectionDoctorReportDto = {
  checkedAt: number;
  totalPendingOps: number;
  totalFailedOps: number;
  items: ConnectionDoctorItemDto[];
};

export async function getConnectionDoctor(): Promise<ConnectionDoctorReportDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("get_connection_doctor")) as ConnectionDoctorReportDto;
  } catch {
    return null;
  }
}

export async function retryFailedOperations(): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number(await invoke("retry_failed_operations"));
}

export async function listSubscriptions(): Promise<SubscriptionSenderDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_subscriptions")) as SubscriptionSenderDto[];
  } catch {
    return [];
  }
}

export async function archiveSubscriptionSender(senderAddr: string): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number(await invoke("archive_subscription_sender", { senderAddr }));
}

export async function autoArchiveSubscriptionSender(
  senderAddr: string,
  senderName: string,
): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Number(await invoke("auto_archive_subscription_sender", { senderAddr, senderName }));
}

export async function setFollowUp(
  messageId: number,
  remindAt: number,
  note?: string | null,
): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("set_follow_up", { messageId, remindAt, note: note ?? null });
}

export async function listFollowUps(): Promise<FollowUpItemDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("list_follow_ups")) as FollowUpItemDto[];
  } catch {
    return [];
  }
}

export async function dismissFollowUp(messageId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("dismiss_follow_up", { messageId });
}

export async function snoozeFollowUp(messageId: number, remindAt: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("snooze_follow_up", { messageId, remindAt });
}

export async function syncMicrosoftGraphAccount(accountId: number): Promise<GraphSyncResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("sync_microsoft_graph_account", { accountId })) as GraphSyncResultDto;
}

export async function sendMicrosoftGraphMail(input: GraphSendMailRequest): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("send_microsoft_graph_mail", { input });
}

export async function createMicrosoftGraphEvent(input: GraphCreateEventRequest): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("create_microsoft_graph_event", { input })) as string;
}

export async function createMicrosoftGraphContact(input: GraphCreateContactRequest): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("create_microsoft_graph_contact", { input })) as string;
}

// ── Amalgative Server (OSS) & Amalgative Cloud Integration ───────────────────

export type AmalgativeConfigDto = {
  serverUrl: string;
  cloudUrl: string;
  identity: string;
  orgId: string;
  displayName: string;
  hasToken: boolean;
  hasSyncPassphrase: boolean;
  caldavEnabled: boolean;
  carddavEnabled: boolean;
  mcpEnabled: boolean;
  mentionsSseEnabled: boolean;
  e2eeSyncEnabled: boolean;
  autoE2eeSync: boolean;
  lastSyncAt: number | null;
  lastSyncRev: number;
  connected: boolean;
};

export type AmalgativeConfigInput = {
  serverUrl: string;
  cloudUrl: string;
  sessionToken: string | null;
  caldavEnabled: boolean;
  carddavEnabled: boolean;
  mcpEnabled: boolean;
  mentionsSseEnabled: boolean;
  e2eeSyncEnabled: boolean;
  autoE2eeSync?: boolean;
};

export type AmalgativeConnectionTestDto = {
  ok: boolean;
  serverOk: boolean;
  cloudOk: boolean;
  identity: string;
  orgId: string;
  planTier: string;
  detail: string;
};

export type AmalgativeSpaceDto = { id: string; name: string; role: string };
export type AmalgativeDestinationsDto = {
  identity: string;
  planrooms: readonly AmalgativeSpaceDto[];
  draftSpaces: readonly AmalgativeSpaceDto[];
};

export type AmalgativeOffloadResultDto = {
  shareId: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  downloadUrl: string;
  openUrl: string;
  expiresAt: number | null;
};

export type AmalgativeSaveResultDto = {
  ok: boolean;
  label: string;
  openUrl: string | null;
};

export type AmalgativeMcpToolDto = {
  name: string;
  description: string;
  requiresApproval: boolean;
};

export type AmalgativeMcpCallResultDto = {
  requiresApproval: boolean;
  summary: string;
  outputJson: string | null;
  error: string | null;
};

export type AmalgativeProjectDto = { id: string; name: string };
export type AmalgativeFiledThreadDto = {
  id: number;
  messageId: number | null;
  threadId: number | null;
  projectId: string;
  projectName: string;
  resourceId: string;
  mode: string;
  filedAt: number;
};

export type AmalgativeMentionDto = {
  id: string;
  projectId: string | null;
  resourceKind: string | null;
  resourceId: string | null;
  actor: string;
  excerpt: string;
  openUri: string | null;
  webOpenUrl: string | null;
  createdAt: number;
  readAt: number | null;
};

export type AmalgativeConfigSyncResultDto = {
  ok: boolean;
  conflict: boolean;
  remoteRevision: number | null;
  revision: number;
  updatedAt: number;
  uiPrefsJson: string | null;
  rulesMerged: number;
  smartMailboxesMerged: number;
  detail: string;
};

export async function openAmalgativeUri(uri: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("open_amalgative_uri", { uri });
}

export async function amalgativeGetConfig(): Promise<AmalgativeConfigDto | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("amalgative_get_config")) as AmalgativeConfigDto;
  } catch {
    return null;
  }
}

export async function amalgativeSaveConfig(input: AmalgativeConfigInput): Promise<AmalgativeConfigDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_save_config", { input })) as AmalgativeConfigDto;
}

export async function amalgativeDisconnect(): Promise<AmalgativeConfigDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_disconnect")) as AmalgativeConfigDto;
}

export async function amalgativeAuthStartEmail(serverUrl: string, email: string): Promise<string> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return String(await invoke("amalgative_auth_start_email", { serverUrl, email }));
}

export async function amalgativeAuthVerifyEmail(
  serverUrl: string,
  email: string,
  code: string,
): Promise<AmalgativeConfigDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_auth_verify_email", { serverUrl, email, code })) as AmalgativeConfigDto;
}

export async function amalgativeTestConnection(): Promise<AmalgativeConnectionTestDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_test_connection")) as AmalgativeConnectionTestDto;
}

export async function amalgativeListDestinations(): Promise<AmalgativeDestinationsDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_list_destinations")) as AmalgativeDestinationsDto;
}

export async function amalgativeOffloadAttachment(opts: {
  filePath?: string | null;
  filename?: string | null;
  contentType?: string | null;
  contentBase64?: string | null;
  targetKind: string;
  targetId: string;
}): Promise<AmalgativeOffloadResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_offload_attachment", {
    filePath: opts.filePath ?? null,
    filename: opts.filename ?? null,
    contentType: opts.contentType ?? null,
    contentBase64: opts.contentBase64 ?? null,
    targetKind: opts.targetKind,
    targetId: opts.targetId,
  })) as AmalgativeOffloadResultDto;
}

export async function amalgativeSaveAttachment(
  messageId: number,
  partId: number,
  targetKind: string,
  targetId: string,
  signingTitle: string | null,
  signerEmails: readonly string[],
): Promise<AmalgativeSaveResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_save_attachment", {
    messageId,
    partId,
    targetKind,
    targetId,
    signingTitle,
    signerEmails,
  })) as AmalgativeSaveResultDto;
}

export async function amalgativeMcpListTools(): Promise<readonly AmalgativeMcpToolDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("amalgative_mcp_list_tools")) as AmalgativeMcpToolDto[];
}

export async function amalgativeMcpCallTool(
  toolName: string,
  argumentsJson: string,
  approved: boolean,
): Promise<AmalgativeMcpCallResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_mcp_call_tool", { toolName, argumentsJson, approved })) as AmalgativeMcpCallResultDto;
}

export async function amalgativeListCloudProjects(): Promise<readonly AmalgativeProjectDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("amalgative_list_cloud_projects")) as AmalgativeProjectDto[];
}

export async function amalgativeFileToProject(
  messageId: number,
  projectId: string,
  projectName: string,
  mode: "link" | "snapshot",
): Promise<AmalgativeFiledThreadDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_file_to_project", {
    messageId,
    projectId,
    projectName,
    mode,
  })) as AmalgativeFiledThreadDto;
}

export async function amalgativeListFiledForMessage(
  messageId: number,
  threadId: number | null,
): Promise<readonly AmalgativeFiledThreadDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("amalgative_list_filed_for_message", { messageId, threadId })) as AmalgativeFiledThreadDto[];
  } catch {
    return [];
  }
}

export async function amalgativeSetSyncPassphrase(passphrase: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("amalgative_set_sync_passphrase", { passphrase });
}

export async function amalgativeConfigSyncPush(
  uiPrefsJson: string,
  force = false,
): Promise<AmalgativeConfigSyncResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_config_sync_push", { uiPrefsJson, force })) as AmalgativeConfigSyncResultDto;
}

export async function amalgativeConfigSyncPull(): Promise<AmalgativeConfigSyncResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("amalgative_config_sync_pull")) as AmalgativeConfigSyncResultDto;
}

export async function amalgativeListMentions(unreadOnly: boolean): Promise<readonly AmalgativeMentionDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  try {
    return (await invoke("amalgative_list_mentions", { unreadOnly })) as AmalgativeMentionDto[];
  } catch {
    return [];
  }
}

export async function amalgativeMarkMentionRead(id: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("amalgative_mark_mention_read", { id });
}

export interface MatrixConfigDto {
  readonly homeserverUrl: string;
  readonly userId: string;
  readonly connected: boolean;
}

export interface PassthroughRoomDto {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly webUrl: string | null;
}

export interface PassthroughMessageDto {
  readonly id: string;
  readonly roomId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly body: string;
  readonly createdAt: number;
  readonly threadEmailRef: string | null;
}

export interface PassthroughMemberDto {
  readonly id: string;
  readonly displayName: string;
  readonly email: string | null;
}

export interface PassthroughRoomFeedDto {
  readonly messages: readonly PassthroughMessageDto[];
  readonly members: readonly PassthroughMemberDto[];
}

export interface TeamsChatListDto {
  readonly scopeMissing: boolean;
  readonly detail: string | null;
  readonly chats: readonly PassthroughRoomDto[];
}

export interface WebhookChannelDto {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly openUrl: string | null;
}

export interface ChatShareTargetDto {
  readonly targetId: string;
  readonly label: string;
  readonly kind: string;
}

export async function chatMatrixGetConfig(): Promise<MatrixConfigDto> {
  const invoke = invoker();
  if (!invoke) return { homeserverUrl: "", userId: "", connected: false };
  return (await invoke("chat_matrix_get_config")) as MatrixConfigDto;
}

export async function chatMatrixConnect(
  homeserverUrl: string,
  usernameOrToken: string,
  password?: string | null,
): Promise<MatrixConfigDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("chat_matrix_connect", {
    homeserverUrl,
    usernameOrToken,
    password: password ?? null,
  })) as MatrixConfigDto;
}

export async function chatMatrixDisconnect(): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("chat_matrix_disconnect");
}

export async function chatMatrixListRooms(): Promise<readonly PassthroughRoomDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("chat_matrix_list_rooms")) as PassthroughRoomDto[];
}

export async function chatMatrixRoomFeed(
  roomId: string,
  limit = 40,
): Promise<PassthroughRoomFeedDto> {
  const invoke = invoker();
  if (!invoke) return { messages: [], members: [] };
  return (await invoke("chat_matrix_room_feed", {
    roomId,
    limit,
  })) as PassthroughRoomFeedDto;
}

export async function chatMatrixSendMessage(
  roomId: string,
  body: string,
  threadEmailRef?: string | null,
): Promise<PassthroughMessageDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("chat_matrix_send_message", {
    roomId,
    body,
    threadEmailRef: threadEmailRef ?? null,
  })) as PassthroughMessageDto;
}

export async function chatTeamsListChats(accountId: number): Promise<TeamsChatListDto> {
  const invoke = invoker();
  if (!invoke) return { scopeMissing: false, detail: null, chats: [] };
  return (await invoke("chat_teams_list_chats", { accountId })) as TeamsChatListDto;
}

export async function chatTeamsChatFeed(
  accountId: number,
  chatId: string,
): Promise<PassthroughRoomFeedDto> {
  const invoke = invoker();
  if (!invoke) return { messages: [], members: [] };
  return (await invoke("chat_teams_chat_feed", {
    accountId,
    chatId,
  })) as PassthroughRoomFeedDto;
}

export async function chatTeamsSendMessage(
  accountId: number,
  chatId: string,
  body: string,
  threadEmailRef?: string | null,
): Promise<PassthroughMessageDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("chat_teams_send_message", {
    accountId,
    chatId,
    body,
    threadEmailRef: threadEmailRef ?? null,
  })) as PassthroughMessageDto;
}

export async function chatWebhookList(): Promise<readonly WebhookChannelDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("chat_webhook_list")) as WebhookChannelDto[];
}

export async function chatWebhookSave(
  name: string,
  kind: string,
  webhookUrl: string,
  openUrl?: string | null,
): Promise<WebhookChannelDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("chat_webhook_save", {
    name,
    kind,
    webhookUrl,
    openUrl: openUrl ?? null,
  })) as WebhookChannelDto;
}

export async function chatWebhookDelete(id: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  await invoke("chat_webhook_delete", { id });
}

export async function chatWebhookSend(
  id: string,
  body: string,
  threadEmailRef?: string | null,
): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("chat_webhook_send", {
    id,
    body,
    threadEmailRef: threadEmailRef ?? null,
  });
}

export async function chatListShareTargets(): Promise<readonly ChatShareTargetDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("chat_list_share_targets")) as ChatShareTargetDto[];
}

export async function chatPostShareTarget(
  targetId: string,
  body: string,
  threadEmailRef?: string | null,
): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("chat_post_share_target", {
    targetId,
    body,
    threadEmailRef: threadEmailRef ?? null,
  });
}

export interface FindInMessageResult {
  readonly count: number;
  readonly activeIndex: number;
  readonly frameUrl: string;
}

export async function findInMessage(
  messageId: number,
  query: string,
  matchIndex: number,
  dark: boolean,
): Promise<FindInMessageResult | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    return (await invoke("find_in_message", {
      messageId,
      query,
      matchIndex,
      dark,
    })) as FindInMessageResult;
  } catch {
    return null;
  }
}

export interface CalendarSearchHit {
  readonly eventId: bigint;
  readonly calendarId: bigint;
  readonly calendarName: string;
  readonly calendarColour: string;
  readonly summary: string;
  readonly location: string | null;
  readonly description: string | null;
  readonly startUtc: bigint;
  readonly endUtc: bigint;
  readonly isAllDay: boolean;
  readonly isRecurring: boolean;
}

export async function searchCalendarEvents(
  query: string,
  limit = 30,
): Promise<readonly CalendarSearchHit[]> {
  const invoke = invoker();
  if (!invoke) return [];
  const trimmed = query.trim();
  if (!trimmed) return [];
  try {
    return (await invoke("search_calendar_events", {
      query: trimmed,
      limit,
    })) as CalendarSearchHit[];
  } catch {
    return [];
  }
}

export interface GraphAutoRepliesDto {
  readonly status: "disabled" | "alwaysEnabled" | "scheduled" | string;
  readonly externalAudience: "none" | "contactsOnly" | "all" | string;
  readonly scheduledStartIso: string | null;
  readonly scheduledEndIso: string | null;
  readonly internalReplyMessage: string;
  readonly externalReplyMessage: string;
}

export async function getMicrosoftGraphAutoReplies(
  accountId: number,
): Promise<GraphAutoRepliesDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_microsoft_graph_auto_replies", {
    accountId,
  })) as GraphAutoRepliesDto;
}

export async function setMicrosoftGraphAutoReplies(
  accountId: number,
  config: GraphAutoRepliesDto,
): Promise<GraphAutoRepliesDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("set_microsoft_graph_auto_replies", {
    accountId,
    config,
  })) as GraphAutoRepliesDto;
}

export interface AutoReplyCapabilitiesDto {
  readonly accountId: number;
  readonly email: string;
  readonly providerKind: string;
  readonly supportsExchange: boolean;
  readonly supportsGmailVacation: boolean;
  readonly supportsJmapVacation: boolean;
  readonly supportsAmalgativeServer: boolean;
  readonly amalgativeServerUrl: string;
  readonly defaultJmapUrl: string;
  readonly defaultSieveHost: string;
  readonly defaultSievePort: number;
  readonly supportsClientAutoReply: boolean;
}

export interface GmailVacationDto {
  readonly enableAutoReply: boolean;
  readonly responseSubject: string;
  readonly responseBodyPlainText: string;
  readonly restrictToContacts: boolean;
  readonly restrictToDomain: boolean;
  readonly startTimeMs: number | null;
  readonly endTimeMs: number | null;
}

export interface JmapVacationDto {
  readonly sessionUrl: string;
  readonly isEnabled: boolean;
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly subject: string;
  readonly textBody: string;
}

export interface SieveVacationDto {
  readonly host: string;
  readonly port: number;
  readonly enabled: boolean;
  readonly days: number;
  readonly subject: string;
  readonly body: string;
  readonly scriptName: string;
}

export interface AmalgativeServerAutoReplyDto {
  readonly configured: boolean;
  readonly email: string;
  readonly enabled: boolean;
  readonly startUtc: number | null;
  readonly endUtc: number | null;
  readonly subject: string;
  readonly body: string;
  readonly cooldownDays: number;
  readonly contactsOnly: boolean;
  readonly hasCredentials: boolean;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly repliedCount: number;
  readonly lastPollAt: number | null;
  readonly lastError: string | null;
  readonly updatedAt: number | null;
}

export interface AmalgativeServerAutoReplyInput {
  readonly accountId: number;
  readonly enabled: boolean;
  readonly startUtc: number | null;
  readonly endUtc: number | null;
  readonly subject: string;
  readonly body: string;
  readonly cooldownDays: number;
  readonly contactsOnly: boolean;
  readonly syncCredentials: boolean;
}

export interface ClientAutoReplyDto {
  readonly accountId: number;
  readonly enabled: boolean;
  readonly enabledAt: number;
  readonly startUtc: number | null;
  readonly endUtc: number | null;
  readonly subject: string;
  readonly body: string;
  readonly cooldownDays: number;
  readonly contactsOnly: boolean;
  readonly repliedCount: number;
}

export async function getAutoReplyCapabilities(
  accountId: number,
): Promise<AutoReplyCapabilitiesDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_auto_reply_capabilities", {
    accountId,
  })) as AutoReplyCapabilitiesDto;
}

export async function getGmailVacation(accountId: number): Promise<GmailVacationDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_gmail_vacation", { accountId })) as GmailVacationDto;
}

export async function setGmailVacation(
  accountId: number,
  config: GmailVacationDto,
): Promise<GmailVacationDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("set_gmail_vacation", {
    accountId,
    config,
  })) as GmailVacationDto;
}

export async function getJmapVacation(
  accountId: number,
  sessionUrl?: string,
): Promise<JmapVacationDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_jmap_vacation", {
    accountId,
    sessionUrl: sessionUrl ?? null,
  })) as JmapVacationDto;
}

export async function setJmapVacation(
  accountId: number,
  config: JmapVacationDto,
): Promise<JmapVacationDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("set_jmap_vacation", {
    accountId,
    config,
  })) as JmapVacationDto;
}

export async function getSieveVacation(
  accountId: number,
  host?: string,
  port?: number,
  scriptName?: string,
): Promise<SieveVacationDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_sieve_vacation", {
    accountId,
    host: host ?? null,
    port: port ?? null,
    scriptName: scriptName ?? null,
  })) as SieveVacationDto;
}

export async function setSieveVacation(
  accountId: number,
  config: SieveVacationDto,
): Promise<SieveVacationDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("set_sieve_vacation", {
    accountId,
    config,
  })) as SieveVacationDto;
}

export async function getAmalgativeServerAutoReply(
  accountId: number,
): Promise<AmalgativeServerAutoReplyDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_amalgative_server_auto_reply", {
    accountId,
  })) as AmalgativeServerAutoReplyDto;
}

export async function setAmalgativeServerAutoReply(
  input: AmalgativeServerAutoReplyInput,
): Promise<AmalgativeServerAutoReplyDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("set_amalgative_server_auto_reply", {
    input,
  })) as AmalgativeServerAutoReplyDto;
}

export async function deleteAmalgativeServerAutoReply(accountId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_amalgative_server_auto_reply", { accountId });
}

export async function resetAmalgativeServerAutoReplyLog(accountId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("reset_amalgative_server_auto_reply_log", {
    accountId,
  })) as number;
}

export async function getClientAutoReply(accountId: number): Promise<ClientAutoReplyDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_client_auto_reply", {
    accountId,
  })) as ClientAutoReplyDto;
}

export async function setClientAutoReply(
  config: ClientAutoReplyDto,
): Promise<ClientAutoReplyDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("set_client_auto_reply", {
    config,
  })) as ClientAutoReplyDto;
}

export async function clearClientAutoReplyLog(accountId: number): Promise<number> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("clear_client_auto_reply_log", {
    accountId,
  })) as number;
}

export interface GoogleSyncResultDto {
  readonly accountId: number;
  readonly calendarsSynced: number;
  readonly eventsSynced: number;
  readonly contactsSynced: number;
  readonly detail: string;
}

export async function syncGoogleAccount(accountId: number): Promise<GoogleSyncResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("sync_google_account", { accountId })) as GoogleSyncResultDto;
}

export interface IdentityDto {
  readonly id: number;
  readonly accountId: number;
  readonly displayName: string;
  readonly email: string;
  readonly replyTo: string | null;
  readonly signatureText: string | null;
  readonly isDefault: boolean;
}

export interface IdentityInput {
  readonly id: number | null;
  readonly accountId: number;
  readonly displayName: string;
  readonly email: string;
  readonly replyTo: string | null;
  readonly signatureText: string | null;
  readonly isDefault: boolean;
}

export async function listIdentities(accountId?: number): Promise<IdentityDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("list_identities", {
    accountId: accountId ?? null,
  })) as IdentityDto[];
}

export async function saveIdentity(input: IdentityInput): Promise<IdentityDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("save_identity", { input })) as IdentityDto;
}

export async function deleteIdentity(id: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("delete_identity", { id })) as boolean;
}

export interface RemoteSearchResultDto {
  readonly rows: readonly unknown[];
  readonly total: number;
  readonly matchedRemote: number;
  readonly newlyFetched: number;
  readonly detail: string;
}

export async function searchImapServer(
  accountId: number,
  mailboxId: number,
  query: string,
  limit = 25,
): Promise<RemoteSearchResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("search_imap_server", {
    accountId,
    mailboxId,
    query,
    limit,
  })) as RemoteSearchResultDto;
}

export async function setWindowTitle(title: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  try {
    await invoke("set_window_title", { title });
  } catch {
    // ignore in non-tauri / headless contexts
  }
}

export async function setWindowTheme(theme: "light" | "dark" | "oled"): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  try {
    await invoke("set_window_theme", { theme });
  } catch {
    // ignore in non-tauri / headless contexts
  }
}

export async function isAppStoreBuild(): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  try {
    return (await invoke("is_app_store_build")) === true;
  } catch {
    return false;
  }
}

export async function setBadgeCount(count: number | null): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  try {
    await invoke("set_badge_count", { count });
  } catch {
    // ignore on platforms / headless contexts that do not support dock badges
  }
}

export interface AccountStorageDto {
  readonly accountId: number;
  readonly displayName: string;
  readonly email: string;
  readonly messageCount: number;
  readonly attachmentBytes: number;
}

export interface StorageBreakdownDto {
  readonly dbBytes: number;
  readonly walBytes: number;
  readonly blobBytes: number;
  readonly blobFiles: number;
  readonly totalBytes: number;
  readonly messageCount: number;
  readonly attachmentCount: number;
  readonly eventCount: number;
  readonly contactCount: number;
  readonly accounts: readonly AccountStorageDto[];
}

export interface StorageMaintenanceResultDto {
  readonly action: string;
  readonly bytesFreed: number;
  readonly blobsRemoved: number;
  readonly detail: string;
}

export async function getStorageBreakdown(): Promise<StorageBreakdownDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_storage_breakdown")) as StorageBreakdownDto;
}

export async function compactStorageDb(): Promise<StorageMaintenanceResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("compact_storage_db")) as StorageMaintenanceResultDto;
}

export async function sweepOrphanBlobs(): Promise<StorageMaintenanceResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("sweep_orphan_blobs")) as StorageMaintenanceResultDto;
}

export interface EmlAttachmentDto {
  readonly subject: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytesB64: string;
  readonly sizeBytes: number;
}

export async function getMessageEmlAttachment(messageId: number): Promise<EmlAttachmentDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("get_message_eml_attachment", { messageId })) as EmlAttachmentDto;
}

export interface TaskDto {
  readonly id: number;
  readonly calendarId: number | null;
  readonly uid: string;
  readonly summary: string;
  readonly description: string;
  readonly status: string;
  readonly priority: number;
  readonly dueUtc: number | null;
  readonly completedUtc: number | null;
  readonly isAllDay: boolean;
  readonly rrule: string | null;
  readonly updatedAt: number;
}

export interface TaskInput {
  readonly id?: number | null;
  readonly calendarId?: number | null;
  readonly summary: string;
  readonly description: string;
  readonly status?: string | null;
  readonly priority: number;
  readonly dueUtc?: number | null;
  readonly isAllDay: boolean;
  readonly rrule?: string | null;
}

export async function listTasks(includeCompleted = true): Promise<TaskDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("list_tasks", { includeCompleted })) as TaskDto[];
}

export async function saveTask(input: TaskInput): Promise<TaskDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("save_task", { input })) as TaskDto;
}

export async function toggleTaskComplete(taskId: number, completed: boolean): Promise<TaskDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("toggle_task_complete", { taskId, completed })) as TaskDto;
}

export interface TaskListDto {
  readonly id: number;
  readonly name: string;
  readonly colour: string;
  readonly kind: string;
  readonly accountId: number | null;
  readonly accountLabel: string;
  readonly readOnly: boolean;
}

export async function listTaskLists(): Promise<TaskListDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  return (await invoke("list_task_lists")) as TaskListDto[];
}

export async function createTaskList(name: string, colour: string): Promise<TaskListDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("create_task_list", { name, colour })) as TaskListDto;
}

export async function deleteTaskList(listId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_task_list", { listId });
}

export async function clearCompletedTasks(calendarId?: number | null): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number(await invoke("clear_completed_tasks", { calendarId: calendarId ?? null }));
}

export async function syncAllTaskSources(): Promise<{ synced: number; errors: string[] }> {
  const cal = await syncAllDavSources("caldav");
  let synced = cal.synced;
  const errors = [...cal.errors];
  try {
    const accounts = await loadAccountStatus();
    for (const a of accounts ?? []) {
      const em = a.email.toLowerCase();
      if (
        em.endsWith("@outlook.com") ||
        em.endsWith("@hotmail.com") ||
        em.endsWith("@live.com") ||
        em.endsWith("@office365.com")
      ) {
        try {
          await syncMicrosoftGraphAccount(Number(a.id));
          synced += 1;
        } catch {
          // account may not use Graph Tasks yet
        }
      }
    }
  } catch (e) {
    errors.push(String(e));
  }
  return { synced, errors };
}

export async function deleteTask(taskId: number): Promise<void> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  await invoke("delete_task", { taskId });
}

export interface JmapMailboxDto {
  readonly id: string;
  readonly name: string;
  readonly role: string | null;
  readonly totalEmails: number;
  readonly unreadEmails: number;
}

export interface JmapDiscoveryDto {
  readonly accountId: number;
  readonly jmapAccountId: string;
  readonly apiUrl: string;
  readonly supportsMail: boolean;
  readonly mailboxes: readonly JmapMailboxDto[];
}

export interface RulePreviewDto {
  readonly scanned: number;
  readonly matched: number;
  readonly sampleSubjects: readonly string[];
}

export async function previewRuleMatches(
  rule: {
    id: number | null;
    name: string;
    enabled: boolean;
    sortOrder: number;
    matchMode: "all" | "any";
    conditions: readonly Record<string, unknown>[];
    actions: readonly Record<string, unknown>[];
  },
  mailboxId?: number | null,
  limit = 200,
): Promise<RulePreviewDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("preview_rule_matches", {
    rule,
    mailboxId: mailboxId ?? null,
    limit,
  })) as RulePreviewDto;
}

export async function jmapDiscoverMailboxes(
  accountId: number,
  sessionUrlOverride?: string,
): Promise<JmapDiscoveryDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("jmap_discover_mailboxes", {
    accountId,
    sessionUrlOverride: sessionUrlOverride ?? null,
  })) as JmapDiscoveryDto;
}

export interface JmapSyncResultDto {
  readonly accountId: number;
  readonly mailboxesSynced: number;
  readonly messagesSynced: number;
  readonly detail: string;
}

export interface JmapSendAttachment {
  readonly filename: string;
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly contentId?: string;
}

export interface JmapSendRequest {
  readonly accountId: number;
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody?: string | null;
  readonly inReplyTo?: string | null;
  readonly attachments?: readonly JmapSendAttachment[];
}

export interface JmapSendResultDto {
  readonly accountId: number;
  readonly emailId: string;
  readonly submissionId: string;
  readonly detail: string;
}

export async function getJmapEnabled(accountId: number): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("get_jmap_enabled", { accountId }));
}

export async function setJmapEnabled(
  accountId: number,
  enabled: boolean,
  sessionUrl?: string | null,
): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return Boolean(
    await invoke("set_jmap_enabled", {
      accountId,
      enabled,
      sessionUrl: sessionUrl ?? null,
    }),
  );
}

export async function syncJmapAccount(
  accountId: number,
  sessionUrl?: string | null,
): Promise<JmapSyncResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("sync_jmap_account", {
    accountId,
    sessionUrl: sessionUrl ?? null,
  })) as JmapSyncResultDto;
}

export async function sendJmapMail(input: JmapSendRequest): Promise<JmapSendResultDto> {
  const invoke = invoker();
  if (!invoke) throw new Error("not running in the app");
  return (await invoke("send_jmap_mail", {
    input: {
      accountId: input.accountId,
      to: input.to,
      cc: input.cc ?? [],
      bcc: input.bcc ?? [],
      subject: input.subject,
      textBody: input.textBody,
      htmlBody: input.htmlBody ?? null,
      inReplyTo: input.inReplyTo ?? null,
      attachments: input.attachments ?? [],
    },
  })) as JmapSendResultDto;
}

export interface RemoteAllowEntryDto {
  readonly address: string;
  readonly displayName: string | null;
  readonly grantedAt: number;
}

export async function listRemoteAllowlist(): Promise<RemoteAllowEntryDto[]> {
  const invoke = invoker();
  if (!invoke) return [];
  const rows = (await invoke("list_remote_allowlist")) as Array<{
    address: string;
    displayName: string | null;
    grantedAt: number | string | bigint;
  }>;
  return rows.map((r) => ({
    address: r.address,
    displayName: r.displayName ?? null,
    grantedAt: Number(r.grantedAt),
  }));
}

export async function revokeRemoteAllowlist(address: string): Promise<boolean> {
  const invoke = invoker();
  if (!invoke) return false;
  return Boolean(await invoke("revoke_remote_allowlist", { address }));
}

export async function clearRemoteAllowlist(): Promise<number> {
  const invoke = invoker();
  if (!invoke) return 0;
  return Number(await invoke("clear_remote_allowlist"));
}
