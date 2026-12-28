import { useEffect, useRef, useState } from "react";
import type { AccountStatus } from "../ipc/AccountStatus";
import type { AccountFootprint } from "../ipc/AccountFootprint";
import {
  accountFootprint,
  deleteIdentity,
  getJmapEnabled,
  jmapDiscoverMailboxes,
  listIdentities,
  reconnectAccount,
  removeAccount,
  saveIdentity,
  setAccountEnabled,
  setJmapEnabled,
  syncGoogleAccount,
  syncJmapAccount,
  syncMicrosoftGraphAccount,
  type IdentityDto,
} from "../lib/store";
import {
  getAccountAliases,
  getNamedSignatures,
  saveAccountAliases,
  type AccountAlias,
} from "../lib/prefs";
import { AddAccount } from "./AddAccount";

interface Props {
  readonly accounts: readonly AccountStatus[] | undefined;
  readonly onChanged: () => void;
  readonly onReconsent: (a: AccountStatus) => void;
  readonly microsoftGraphEnabled?: boolean;
}

/**
 * 03 §11's Accounts pane — the surface for adding, pausing and removing an
 * account after onboarding is behind you.
 *
 * # ⚠⚠ Why this had to exist at all
 *
 * `Onboarding` renders only when `setup.needsOnboarding`, which is
 * `enabled_accounts == 0`. Until this pane, that was the ONLY add-account path
 * in the application — so a second account was unreachable, and nothing could
 * disable or remove the first. `SET enabled` appeared nowhere in `crates/` or
 * `apps/`: the column had been written once at INSERT and never again since
 * 0001.
 *
 * # ⚠⚠ `enabled` IS READ FROM ITS OWN FIELD, NEVER FROM THE DOT
 *
 * `AccountStatus.state` is 03 §223's three-state dot, and `state_of` resolves
 * *disabled AND expired* in `error`'s favour on purpose — the reversible fact
 * must not hide the one needing action. Correct for the sidebar, lossy here:
 * deriving "is this off?" from `state === "offline"` would offer **Disable** on
 * an already-disabled account, and would do it for precisely the accounts whose
 * owner is in this pane trying to fix something. `enabled` is carried as its
 * own boolean for that reason.
 */
export function Accounts({ accounts, onChanged, onReconsent, microsoftGraphEnabled = false }: Props) {
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<AccountStatus | undefined>();
  const [busyId, setBusyId] = useState<bigint | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [aliasOpenId, setAliasOpenId] = useState<string | null>(null);
  const [aliasName, setAliasName] = useState("");
  const [aliasEmail, setAliasEmail] = useState("");
  const [aliasReplyTo, setAliasReplyTo] = useState("");
  const [aliasSigId, setAliasSigId] = useState("");
  const [aliasDefault, setAliasDefault] = useState(false);
  const [aliasTick, setAliasTick] = useState(0);
  const [pwOpenId, setPwOpenId] = useState<string | null>(null);
  const [pwValue, setPwValue] = useState("");
  const [dbIdentities, setDbIdentities] = useState<readonly IdentityDto[]>([]);
  const [jmapEnabledMap, setJmapEnabledMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    void listIdentities().then((list) => setDbIdentities(list));
  }, [aliasTick, accounts]);

  useEffect(() => {
    if (!accounts) return;
    let live = true;
    void Promise.all(
      accounts.map(async (a) => [String(a.id), await getJmapEnabled(Number(a.id))] as const),
    ).then((pairs) => {
      if (!live) return;
      const next: Record<string, boolean> = {};
      for (const [k, v] of pairs) next[k] = v;
      setJmapEnabledMap(next);
    });
    return () => {
      live = false;
    };
  }, [accounts]);

  const toggle = async (a: AccountStatus) => {
    setBusyId(a.id);
    setError(undefined);
    const res = await setAccountEnabled(a.id, !a.enabled);
    setBusyId(undefined);
    if (!res.ok) setError(res.detail);
    onChanged();
  };

  return (
    <section className="accounts">
      <h2 className="sheet-title">Accounts</h2>

      {/* ⚠ `undefined` is "not asked yet" and is NOT the same as "none" — the
          empty state below would otherwise flash on every open. The shell draws
          the same distinction for onboarding and for the same reason. */}
      {accounts === undefined && <p className="shint">Loading accounts…</p>}

      {accounts?.length === 0 && (
        <p className="shint">
          No accounts yet. Add one below and your mail will start arriving.
        </p>
      )}

      <ul className="account-list">
        {(accounts ?? []).map((a) => (
          <li key={String(a.id)} className="account-row" data-enabled={a.enabled}>
            {/* ⚠ The SIDEBAR's dot classes, not a second set. `status-*` is
                where 03 §223's three colours are defined, and a parallel
                `.dot` rule here would be free to drift from the one the user
                learns in the sidebar. */}
            <span className={`status status-${a.state}`} aria-hidden="true" />
            <span className="account-id">
              <strong>{a.displayName}</strong>
              <span className="account-email">{a.email}</span>
            </span>

            <span className="account-state">
              {/* ⚠ The word the user reads comes from `enabled`, not the dot.
                  See the header. */}
              {!a.enabled
                ? "Paused"
                : a.needsReconsent
                  ? "Needs you to sign in again"
                  : a.pushBroken
                    ? "Syncing on a timer — push is not working"
                    : "Syncing"}
            </span>

            <span className="account-actions">
              {a.needsReconsent ? (
                <button type="button" onClick={() => onReconsent(a)}>
                  Sign in again
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyId === a.id}
                  title="Verify connection, refresh tokens, and restart sync"
                  onClick={() => {
                    setBusyId(a.id);
                    setError(undefined);
                    setNotice(undefined);
                    void reconnectAccount(a.id)
                      .then((r) => {
                        if (r.ok) {
                          setNotice(`${a.displayName}: ${r.detail}`);
                        } else {
                          setError(`${a.displayName}: ${r.detail}`);
                          if (r.needsPassword) {
                            setPwOpenId(String(a.id));
                            setPwValue("");
                          }
                        }
                        onChanged();
                      })
                      .finally(() => setBusyId(undefined));
                  }}
                >
                  Reconnect
                </button>
              )}
              <button
                type="button"
                disabled={busyId === a.id}
                title="Update saved password or App Password and reconnect"
                onClick={() => {
                  const key = String(a.id);
                  setPwOpenId((prev) => (prev === key ? null : key));
                  setPwValue("");
                }}
              >
                Password
              </button>
              {microsoftGraphEnabled && (
                <button
                  type="button"
                  disabled={busyId === a.id}
                  title="Sync Exchange / Microsoft 365 Mail, Calendar & Contacts via Microsoft Graph (post-EWS)"
                  onClick={() => {
                    setBusyId(a.id);
                    setError(undefined);
                    setNotice(undefined);
                    void syncMicrosoftGraphAccount(Number(a.id))
                      .then((r) => {
                        setNotice(r.detail);
                        onChanged();
                      })
                      .catch((e) => setError(String(e)))
                      .finally(() => setBusyId(undefined));
                  }}
                >
                  Sync Graph
                </button>
              )}
              {a.email.toLowerCase().endsWith("@gmail.com") && (
                <button
                  type="button"
                  disabled={busyId === a.id}
                  title="Sync Google Calendar & Google Contacts (requires Google OAuth)"
                  onClick={() => {
                    setBusyId(a.id);
                    setError(undefined);
                    setNotice(undefined);
                    void syncGoogleAccount(Number(a.id))
                      .then((r) => {
                        setNotice(r.detail);
                        onChanged();
                      })
                      .catch((e) => setError(String(e)))
                      .finally(() => setBusyId(undefined));
                  }}
                >
                  Sync Google
                </button>
              )}
              {!a.email.toLowerCase().endsWith("@gmail.com") &&
                !a.email.toLowerCase().endsWith("@icloud.com") &&
                !a.email.toLowerCase().endsWith("@me.com") &&
                !a.email.toLowerCase().endsWith("@mac.com") &&
                !a.email.toLowerCase().endsWith("@outlook.com") &&
                !a.email.toLowerCase().endsWith("@hotmail.com") && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      title="Probe native JMAP (RFC 8620/8621) session & mailboxes"
                      onClick={() => {
                        setBusyId(a.id);
                        setError(undefined);
                        setNotice(undefined);
                        void jmapDiscoverMailboxes(Number(a.id))
                          .then((r) => {
                            setNotice(
                              `JMAP ready (${r.supportsMail ? "mail" : "core"}): ${r.mailboxes.length} mailbox(es) discovered.`,
                            );
                          })
                          .catch((e) => setError(String(e)))
                          .finally(() => setBusyId(undefined));
                      }}
                    >
                      Test JMAP
                    </button>
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      title="Toggle native JMAP mail sync & send for this account"
                      onClick={() => {
                        const key = String(a.id);
                        const next = !jmapEnabledMap[key];
                        setBusyId(a.id);
                        setError(undefined);
                        setNotice(undefined);
                        void setJmapEnabled(Number(a.id), next)
                          .then((enabled) => {
                            setJmapEnabledMap((prev) => ({ ...prev, [key]: enabled }));
                            setNotice(
                              enabled
                                ? "Native JMAP sync & send enabled."
                                : "Native JMAP disabled (using IMAP/SMTP).",
                            );
                          })
                          .catch((e) => setError(String(e)))
                          .finally(() => setBusyId(undefined));
                      }}
                    >
                      {jmapEnabledMap[String(a.id)] ? "JMAP: On" : "Enable JMAP"}
                    </button>
                    {jmapEnabledMap[String(a.id)] && (
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        title="Sync mailboxes & recent messages via native JMAP"
                        onClick={() => {
                          setBusyId(a.id);
                          setError(undefined);
                          setNotice(undefined);
                          void syncJmapAccount(Number(a.id))
                            .then((r) => {
                              setNotice(r.detail);
                              onChanged();
                            })
                            .catch((e) => setError(String(e)))
                            .finally(() => setBusyId(undefined));
                        }}
                      >
                        Sync JMAP
                      </button>
                    )}
                  </>
                )}
              <button
                type="button"
                onClick={() => {
                  const key = String(a.id);
                  setAliasOpenId((prev) => (prev === key ? null : key));
                  setAliasName("");
                  setAliasEmail("");
                  setAliasReplyTo("");
                  setAliasSigId("");
                  setAliasDefault(false);
                }}
              >
                Aliases
              </button>
              <button
                type="button"
                disabled={busyId === a.id}
                onClick={() => void toggle(a)}
              >
                {a.enabled ? "Pause" : "Resume"}
              </button>
              <button
                type="button"
                className="danger"
                disabled={busyId === a.id}
                onClick={() => setConfirming(a)}
              >
                Remove…
              </button>
            </span>
            {pwOpenId === String(a.id) && (
              <form
                className="account-aliases-panel acct-pw-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!pwValue.trim()) return;
                  setBusyId(a.id);
                  setError(undefined);
                  setNotice(undefined);
                  void reconnectAccount(a.id, pwValue)
                    .then((r) => {
                      if (r.ok) {
                        setNotice(`${a.displayName}: ${r.detail}`);
                        setPwOpenId(null);
                        setPwValue("");
                      } else {
                        setError(`${a.displayName}: ${r.detail}`);
                      }
                      onChanged();
                    })
                    .finally(() => setBusyId(undefined));
                }}
              >
                <input
                  type="password"
                  aria-label={`New password or App Password for ${a.displayName}`}
                  placeholder="Enter new password or App Password"
                  value={pwValue}
                  onChange={(e) => setPwValue(e.currentTarget.value)}
                  disabled={busyId === a.id}
                />
                <button
                  type="submit"
                  className="btn primary"
                  disabled={busyId === a.id || !pwValue.trim()}
                >
                  Verify &amp; Reconnect
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setPwOpenId(null);
                    setPwValue("");
                  }}
                >
                  Cancel
                </button>
              </form>
            )}
            {aliasOpenId === String(a.id) && (() => {
              const key = String(a.id);
              const aidNum = Number(a.id);
              const legacyAliases: AccountAlias[] = aliasTick >= 0 ? getAccountAliases(key) : [];
              const acctIds = dbIdentities.filter((x) => x.accountId === aidNum);
              const sigs = getNamedSignatures(key);
              return (
                <div className="account-aliases-panel">
                  <div className="account-aliases-title">Send As Aliases &amp; Identities</div>
                  {(acctIds.length > 0 || legacyAliases.length > 0) && (
                    <div className="account-aliases-list">
                      {acctIds.map((idRow) => (
                        <div key={`db-${idRow.id}`} className="account-alias-item">
                          <span>
                            <strong>{idRow.displayName || a.displayName}</strong> &lt;{idRow.email}&gt;
                            {idRow.replyTo ? ` · Reply-To: ${idRow.replyTo}` : ""}
                            {idRow.isDefault ? " · Default" : ""}
                          </span>
                          <button
                            type="button"
                            className="linklike"
                            onClick={() => {
                              void deleteIdentity(idRow.id).then(() => {
                                setAliasTick((t) => t + 1);
                                onChanged();
                              });
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                      {legacyAliases.map((al) => (
                        <div key={al.id} className="account-alias-item">
                          <span>
                            <strong>{al.name || a.displayName}</strong> &lt;{al.email}&gt;
                          </span>
                          <button
                            type="button"
                            className="linklike"
                            onClick={() => {
                              saveAccountAliases(
                                key,
                                legacyAliases.filter((x) => x.id !== al.id),
                              );
                              setAliasTick((t) => t + 1);
                              onChanged();
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="account-alias-form">
                    <input
                      type="text"
                      placeholder="Display name"
                      value={aliasName}
                      onChange={(e) => setAliasName(e.currentTarget.value)}
                    />
                    <input
                      type="email"
                      placeholder="alias@domain.com"
                      value={aliasEmail}
                      onChange={(e) => setAliasEmail(e.currentTarget.value)}
                    />
                    <input
                      type="email"
                      placeholder="Reply-To (optional)"
                      value={aliasReplyTo}
                      onChange={(e) => setAliasReplyTo(e.currentTarget.value)}
                    />
                    {sigs.length > 0 && (
                      <select
                        aria-label="Alias signature"
                        value={aliasSigId}
                        onChange={(e) => setAliasSigId(e.currentTarget.value)}
                      >
                        <option value="">Default signature</option>
                        {sigs.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <label className="prefs-check" style={{ fontSize: "0.75rem" }}>
                      <input
                        type="checkbox"
                        checked={aliasDefault}
                        onChange={(e) => setAliasDefault(e.currentTarget.checked)}
                      />
                      <span>Default</span>
                    </label>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!aliasEmail.trim().includes("@")}
                      onClick={() => {
                        const email = aliasEmail.trim();
                        if (!email.includes("@")) return;
                        const pickedSig = aliasSigId
                          ? sigs.find((s) => s.id === aliasSigId)
                          : undefined;
                        void saveIdentity({
                          id: null,
                          accountId: aidNum,
                          displayName: aliasName.trim() || a.displayName,
                          email,
                          replyTo: aliasReplyTo.trim() || null,
                          signatureText: pickedSig?.text ?? null,
                          isDefault: aliasDefault,
                        })
                          .then(() => {
                            setAliasName("");
                            setAliasEmail("");
                            setAliasReplyTo("");
                            setAliasSigId("");
                            setAliasDefault(false);
                            setAliasTick((t) => t + 1);
                            onChanged();
                          })
                          .catch((e) => setError(String(e)));
                      }}
                    >
                      Add
                    </button>
                  </div>
                </div>
              );
            })()}
          </li>
        ))}
      </ul>

      {/* ⚠⚠ "Pause", not "Disable", and it says what it does rather than what
          the column is called. The mechanism is `enabled = 0`, and the driver
          stops polling because `Account::load_all` filters on it — but the
          promise being made to the user is "stop, and nothing is lost", which
          is the word that carries it. */}
      {/* ⚠ The BUTTON comes before the explanatory hint, and the order is
          deliberate. With the hint first, "Add another account" sat exactly at
          the sheet's scroll fold — reachable, but photographed half-hidden
          behind the sticky actions bar, which reads as a rendering fault. An
          action belongs above the paragraph that explains the rows above it. */}
      {!adding && (
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          Add another account
        </button>
      )}

      <p className="shint">
        Pausing stops an account syncing. Nothing is deleted and you can resume
        it at any time.
      </p>

      {notice && (
        <p className="shint" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="onboarding-error" role="alert">
          {error}
        </p>
      )}


      {adding && (
        <div className="account-add">
          <AddAccount
            idPrefix="acct"
            onAdded={() => {
              setAdding(false);
              onChanged();
            }}
          />
          <button type="button" className="linklike" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </div>
      )}

      {confirming && (
        <ConfirmRemove
          account={confirming}
          onCancel={() => setConfirming(undefined)}
          onDone={() => {
            setConfirming(undefined);
            onChanged();
          }}
        />
      )}
    </section>
  );
}

/**
 * The removal confirmation — 03 §11.
 *
 * # ⚠⚠ IT NAMES THE BLAST RADIUS, AND IT NAMES WHAT SURVIVES
 *
 * Two sentences, and both are load-bearing. The first says how many messages
 * and mailboxes leave THIS COMPUTER, counted rather than estimated — a number
 * that is "about right" inside a sentence about irreversible deletion is worse
 * than no number. The second says the mail on the server is untouched, which is
 * the fact that decides whether this is a scary button or an ordinary one.
 *
 * ⚠⚠ **And the second sentence is a promise the UI cannot keep by itself.** It
 * is true because `lm_sync::setup::remove_account` takes a connection and a
 * credential store and can reach no network — not because this text says so. If
 * that ever stops being true, this paragraph is the thing that became a lie.
 *
 * ⚠ The count is fetched when the dialog opens rather than up front for every
 * row: it is two `COUNT(*)`s over `messages`, and 200k-row mailboxes are the
 * case this project measures against.
 */
function ConfirmRemove({
  account,
  onCancel,
  onDone,
}: {
  readonly account: AccountStatus;
  readonly onCancel: () => void;
  readonly onDone: () => void;
}) {
  const [footprint, setFootprint] = useState<AccountFootprint | undefined>();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const sheet = useRef<HTMLDivElement | null>(null);
  const returnTo = useRef<Element | null>(null);

  // ⚠⚠ THE SAME FOCUS CONTRACT `Settings` KEEPS, AND FOR A SHARPER REASON.
  // *"A modal that keeps focus behind it is a keyboard trap in the other
  // direction"* is written four files away — and this dialog is the one whose
  // confirm button deletes mail. A keyboard user left outside it can reach the
  // sheet behind, including the other rows' `Remove…` buttons, while a dialog
  // sits over them saying something is about to be deleted.
  //
  // ⚠ Focus lands on CANCEL, not on the destructive button. The dialog opens on
  // a keystroke or a click and the next key pressed must not be the one that
  // removes the account — `querySelector("button")` gets the first in DOM order,
  // which is why Cancel is written first in the markup.
  //
  // ⚠⚠ ESCAPE IS TAKEN IN THE **CAPTURE** PHASE WITH `stopImmediatePropagation`,
  // AND THE OBVIOUS VERSION OF THIS WAS WRONG. The first attempt used a plain
  // bubble listener and `stopPropagation`, with a comment claiming it kept the
  // Settings sheet from closing too. **It did not, and the screenshot showed
  // both gone.** Two reasons, and either alone is enough:
  //   · `stopPropagation` stops an event reaching OTHER NODES. Both handlers are
  //     on `document`, so it never applied — that needs
  //     `stopImmediatePropagation`.
  //   · and even then, order would have beaten it: `Settings` mounts first, so
  //     its listener is registered first and fires first. Nothing a later
  //     listener does can un-run it.
  // A capture listener on `document` runs in the capture phase, BEFORE any
  // bubble listener on the same node — so this one goes first by phase rather
  // than by luck, and `stopImmediatePropagation` then stops the sheet's.
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    returnTo.current = document.activeElement;
    sheet.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      // ⚠ Not while the removal is in flight. Escape cannot un-delete an
      // account, and closing the dialog over a running command would leave the
      // user with no report of how it ended.
      // ⚠ The event is swallowed either way — including while busy — so Escape
      // during a removal dismisses NOTHING rather than falling through and
      // closing the sheet behind the dialog.
      if (!busyRef.current) onCancelRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      (returnTo.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  useEffect(() => {
    let live = true;
    void accountFootprint(account.id).then((f) => {
      if (!live) return;
      if (f) setFootprint(f);
      setAsked(true);
    });
    return () => {
      live = false;
    };
  }, [account.id]);

  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    const res = await removeAccount(account.id);
    setBusy(false);
    if (!res.ok) {
      setError(res.detail);
      return;
    }
    onDone();
  };

  return (
    <div className="sheet-scrim" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="sheet" id="confirm-remove" ref={sheet} role="dialog" aria-modal="true"
           aria-label={`Remove ${account.email}`}>
        <h2 className="sheet-title">Remove {account.email}?</h2>

        {/* ⚠⚠ NOT RENDERED UNTIL THE COUNT HAS BEEN ASKED FOR. A dialog that
            shows "0 messages" while the query is still in flight tells the user
            the account is empty at the exact moment they decide to delete it. */}
        {!asked && <p className="shint">Checking what is stored…</p>}

        {asked && (
          <p>
            {footprint
              ? `This deletes ${footprint.messages.toLocaleString()} message${footprint.messages === 1n ? "" : "s"} and ${footprint.mailboxes.toLocaleString()} mailbox${footprint.mailboxes === 1n ? "" : "es"} stored on this computer.`
              : // ⚠ The count failed. Say that, rather than printing a zero:
                // "we could not check" and "there is nothing there" are
                // different, and only one of them makes this safe to click.
                "The number of messages stored here could not be checked."}
          </p>
        )}

        {/* ⚠⚠ THE SENTENCE THE WHOLE FEATURE TURNS ON. */}
        <p>
          <strong>Nothing is deleted from the mail server.</strong> Your mail
          stays where it is, and adding this address again downloads it back.
        </p>

        {error && (
          <p className="onboarding-error" role="alert">
            The account was not removed. {error}
          </p>
        )}

        <div className="sheet-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          {/* ⚠ Disabled until the count has been ASKED for — not until it
              succeeded. A failed count still lets the user proceed, because
              refusing to remove an account because we could not count it would
              trap someone whose store is damaged in exactly the state they are
              trying to leave. */}
          <button type="button" className="btn danger" onClick={() => void confirm()}
                  disabled={busy || !asked}>
            {busy ? "Removing…" : "Remove account"}
          </button>
        </div>
      </div>
    </div>
  );
}
