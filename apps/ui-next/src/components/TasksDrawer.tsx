import { useCallback, useEffect, useMemo, useState } from "react";
import { listTasks, saveTask, toggleTaskComplete, type TaskDto } from "../lib/store";
import {
  computeSnoozeDue,
  getChecklistProgress,
  parseTaskDescription,
} from "../lib/taskChecklists";
import { Icon } from "./Icon";
import { HubMoreMenu } from "./HubMoreMenu";

export interface TasksDrawerProps {
  readonly refreshTick?: number;
  readonly selectedMessage?: {
    readonly id: number;
    readonly subject: string;
    readonly from: string;
  } | null;
  readonly onClose: () => void;
  readonly onOpenFullTasks: () => void;
  readonly onOpenMessage?: (messageId: number) => void;
  readonly onTasksChanged?: () => void;
  readonly onLookupMessage?: (messageId: number) => { subject: string; from: string } | undefined;
}

function localDateIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localDateIso(d);
}

function todayDueUtc(): number {
  return Math.floor(new Date(`${localDateIso(new Date())}T00:00:00Z`).getTime() / 1000);
}

function taskDayIso(t: TaskDto): string | null {
  if (t.dueUtc === null) return null;
  const dt = new Date(t.dueUtc * 1000);
  return t.isAllDay ? dt.toISOString().slice(0, 10) : localDateIso(dt);
}

function isOverdueTask(t: TaskDto, todayIso: string, nowSec: number): boolean {
  if (t.status === "COMPLETED" || t.status === "CANCELLED" || t.dueUtc === null) return false;
  if (t.isAllDay) return new Date(t.dueUtc * 1000).toISOString().slice(0, 10) < todayIso;
  return t.dueUtc < nowSec;
}

function formatDrawerDue(t: TaskDto, todayIso: string): string {
  if (t.dueUtc === null) return "";
  const dt = new Date(t.dueUtc * 1000);
  const dIso = taskDayIso(t);
  if (dIso === todayIso) {
    return t.isAllDay
      ? "Today"
      : `Today ${dt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  }
  return t.isAllDay
    ? dt.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
    : dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function TasksDrawer({
  refreshTick = 0,
  selectedMessage,
  onClose,
  onOpenFullTasks,
  onOpenMessage,
  onTasksChanged,
  onLookupMessage,
}: TasksDrawerProps) {
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [drawerFilter, setDrawerFilter] = useState<"all" | "today" | "overdue">("all");
  const [drawerSearch, setDrawerSearch] = useState("");
  const [newDue, setNewDue] = useState<"today" | "tomorrow" | "none">("today");
  const [newHighPri, setNewHighPri] = useState(false);
  const [qaFocused, setQaFocused] = useState(false);

  const reload = useCallback(async () => {
    try {
      const rows = await listTasks(false);
      setTasks(rows);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, refreshTick]);

  const todayIso = localDateIso(new Date());
  const nextWeekIso = addDaysIso(7);
  const nowSec = Math.floor(Date.now() / 1000);

  const { overdue, today, upcoming } = useMemo(() => {
    const ov: TaskDto[] = [];
    const td: TaskDto[] = [];
    const up: TaskDto[] = [];
    const q = drawerSearch.trim().toLowerCase();
    for (const t of tasks) {
      if (t.status === "COMPLETED" || t.status === "CANCELLED") continue;
      if (
        q &&
        !t.summary.toLowerCase().includes(q) &&
        !(t.description ?? "").toLowerCase().includes(q)
      ) {
        continue;
      }
      const dIso = taskDayIso(t);
      if (isOverdueTask(t, todayIso, nowSec)) {
        ov.push(t);
      } else if (dIso === todayIso) {
        td.push(t);
      } else if (dIso !== null && dIso > todayIso && dIso <= nextWeekIso) {
        up.push(t);
      }
    }
    const byDue = (a: TaskDto, b: TaskDto) =>
      (a.dueUtc ?? Number.MAX_SAFE_INTEGER) - (b.dueUtc ?? Number.MAX_SAFE_INTEGER);
    ov.sort(byDue);
    td.sort(byDue);
    up.sort(byDue);
    return { overdue: ov, today: td, upcoming: up };
  }, [tasks, todayIso, nextWeekIso, nowSec, drawerSearch]);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    setError("");
    const dueUtc =
      newDue === "today"
        ? todayDueUtc()
        : newDue === "tomorrow"
          ? computeSnoozeDue("tomorrow").dueUtc
          : null;
    try {
      await saveTask({
        id: null,
        calendarId: null,
        summary: title,
        description: "",
        priority: newHighPri ? 1 : 0,
        dueUtc,
        isAllDay: newDue !== "none",
        rrule: null,
      });
      setNewTitle("");
      setNewHighPri(false);
      await reload();
      onTasksChanged?.();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddFromMessage = useCallback(
    async (msg: { id: number; subject: string; from: string }) => {
      setError("");
      try {
        await saveTask({
          id: null,
          calendarId: null,
          summary: (msg.subject || "").trim() || "(No subject)",
          description: `From: ${msg.from}\n[msg:${msg.id}]`,
          priority: 0,
          dueUtc: todayDueUtc(),
          isAllDay: true,
          rrule: null,
        });
        setNotice("Added email to Today's tasks.");
        window.setTimeout(() => setNotice(""), 2400);
        await reload();
        onTasksChanged?.();
      } catch (err) {
        setError(String(err));
      }
    },
    [reload, onTasksChanged],
  );

  const handleToggle = async (task: TaskDto) => {
    setError("");
    try {
      await toggleTaskComplete(task.id, task.status !== "COMPLETED");
      await reload();
      onTasksChanged?.();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSnoozeTomorrow = async (task: TaskDto) => {
    setError("");
    try {
      const next = computeSnoozeDue("tomorrow");
      await saveTask({
        id: task.id,
        calendarId: task.calendarId,
        summary: task.summary,
        description: task.description,
        status: task.status,
        priority: task.priority,
        dueUtc: next.dueUtc,
        isAllDay: next.isAllDay,
        rrule: task.rrule,
      });
      setNotice("Moved to Tomorrow.");
      window.setTimeout(() => setNotice(""), 2200);
      await reload();
      onTasksChanged?.();
    } catch (err) {
      setError(String(err));
    }
  };

  const renderRow = (t: TaskDto, isOverdue: boolean) => {
    const { linkedMessageId } = parseTaskDescription(t.description);
    const progress = getChecklistProgress(t.description);
    const dueLabel = formatDrawerDue(t, todayIso);
    return (
      <div key={t.id} className="tasks-drawer-row">
        <button
          type="button"
          className={`task-check${t.priority >= 1 && t.priority <= 4 ? " high" : ""}`}
          aria-label={`Mark "${t.summary}" complete`}
          onClick={() => void handleToggle(t)}
        />
        <div className="tasks-drawer-row-body">
          <div className="tasks-drawer-row-title">{t.summary}</div>
          <div className="tasks-drawer-row-meta">
            {dueLabel && (
              <span className={`task-pill${isOverdue ? " is-overdue" : ""}`}>{dueLabel}</span>
            )}
            {progress.total > 0 && (
              <span className="task-pill">
                {progress.done}/{progress.total}
              </span>
            )}
            {isOverdue && (
              <button
                type="button"
                className="task-pill task-pill-btn"
                title="Reschedule to tomorrow"
                onClick={() => void handleSnoozeTomorrow(t)}
              >
                → Tomorrow
              </button>
            )}
            {linkedMessageId !== null && onOpenMessage && (
              <button
                type="button"
                className="task-pill task-pill-btn"
                onClick={() => onOpenMessage(linkedMessageId)}
              >
                <Icon name="envelope" size={10} />
                <span>Email</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const focusCount = overdue.length + today.length;

  return (
    <aside
      className={`tasks-drawer${dragOver ? " is-drop-target" : ""}`}
      aria-label="Today & Tasks Drawer"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("application/x-lm-message-ids")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        setDragOver(false);
        const raw = e.dataTransfer.getData("application/x-lm-message-ids");
        if (!raw) return;
        e.preventDefault();
        try {
          const ids = JSON.parse(raw) as unknown;
          if (!Array.isArray(ids)) return;
          const validIds = ids.map(Number).filter((n) => Number.isFinite(n) && n > 0);
          void (async () => {
            let added = 0;
            for (const mid of validIds) {
              const info = onLookupMessage?.(mid);
              await saveTask({
                id: null,
                calendarId: null,
                summary: info?.subject?.trim() || "(No subject)",
                description: `${info?.from ? `From: ${info.from}\n` : ""}[msg:${mid}]`,
                priority: 0,
                dueUtc: todayDueUtc(),
                isAllDay: true,
                rrule: null,
              });
              added += 1;
            }
            if (added > 0) {
              setNotice(`Added ${added} email${added === 1 ? "" : "s"} to Today.`);
              window.setTimeout(() => setNotice(""), 2400);
              await reload();
              onTasksChanged?.();
            }
          })();
        } catch {
          // ignore malformed drag payload
        }
      }}
    >
      <div className="tasks-drawer-hdr">
        <div className="tasks-drawer-title">
          <span>Today &amp; Tasks</span>
          {focusCount > 0 && <span className="tasks-drawer-badge">{focusCount}</span>}
        </div>
        <div className="tasks-drawer-hdr-actions">
          <HubMoreMenu ariaLabel="Tasks drawer actions">
            {(close) => (
              <>
                <button
                  type="button"
                  className="rp-snooze-item"
                  onClick={() => {
                    close();
                    onOpenFullTasks();
                  }}
                >
                  Open Full Tasks View
                </button>
                {overdue.length > 0 && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    onClick={() => {
                      close();
                      void (async () => {
                        const dueToday = todayDueUtc();
                        for (const t of overdue) {
                          await saveTask({
                            id: t.id,
                            calendarId: t.calendarId,
                            summary: t.summary,
                            description: t.description,
                            priority: t.priority,
                            dueUtc: dueToday,
                            isAllDay: true,
                            rrule: t.rrule,
                          });
                        }
                        setNotice(`Moved ${overdue.length} overdue task(s) to today.`);
                        window.setTimeout(() => setNotice(""), 2400);
                        await reload();
                        onTasksChanged?.();
                      })();
                    }}
                  >
                    Move Overdue → Today ({overdue.length})
                  </button>
                )}
                {(overdue.length > 0 || today.length > 0) && (
                  <button
                    type="button"
                    className="rp-snooze-item"
                    onClick={() => {
                      close();
                      const lines = [
                        `# Tasks — ${todayIso}`,
                        ...[...overdue, ...today].map((t) => `- [ ] ${t.summary}`),
                      ];
                      void navigator.clipboard?.writeText(lines.join("\n")).then(() => {
                        setNotice("Copied today's checklist (.md).");
                        window.setTimeout(() => setNotice(""), 2400);
                      });
                    }}
                  >
                    Copy Today (.md)
                  </button>
                )}
              </>
            )}
          </HubMoreMenu>
          <button
            type="button"
            className="tasks-drawer-close"
            aria-label="Close Tasks Drawer"
            onClick={onClose}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      </div>

      <form className="tasks-drawer-add" onSubmit={(e) => { setQaFocused(false); void handleQuickAdd(e); }}>
        <input
          type="text"
          placeholder={
            newDue === "today"
              ? "+ Add task for today…"
              : newDue === "tomorrow"
                ? "+ Add task for tomorrow…"
                : "+ Add undated task…"
          }
          value={newTitle}
          onFocus={() => setQaFocused(true)}
          onChange={(e) => setNewTitle(e.currentTarget.value)}
        />
        {(qaFocused || newTitle.length > 0 || newDue !== "today" || newHighPri) && (
        <div className="tasks-drawer-add-opts" role="group" aria-label="Quick-add options">
          {(
            [
              ["today", "Today"],
              ["tomorrow", "Tomorrow"],
              ["none", "No date"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`qf-pill${newDue === id ? " active" : ""}`}
              onClick={() => setNewDue(id)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`qf-pill${newHighPri ? " active" : ""}`}
            title="Mark as high priority"
            aria-pressed={newHighPri}
            onClick={() => setNewHighPri((v) => !v)}
          >
            !
          </button>
        </div>
        )}
      </form>

      <div className="tasks-drawer-filters">
        <div role="tablist" aria-label="Filter drawer tasks" style={{ display: "flex", gap: 4 }}>
          {(
            [
              ["all", "All"],
              ["today", "Today"],
              ["overdue", "Overdue"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={drawerFilter === id}
              className={`qf-pill${drawerFilter === id ? " active" : ""}`}
              onClick={() => setDrawerFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="tasks-drawer-search"
          aria-label="Search tasks"
          placeholder="Search…"
          value={drawerSearch}
          onChange={(e) => setDrawerSearch(e.currentTarget.value)}
        />
      </div>

      {selectedMessage && (
        <button
          type="button"
          className="tasks-drawer-email-btn"
          onClick={() => void handleAddFromMessage(selectedMessage)}
        >
          <Icon name="envelope" size={12} />
          <span>+ Task from current email</span>
        </button>
      )}

      {notice && (
        <div className="tasks-drawer-notice" role="status">
          {notice}
        </div>
      )}
      {error && (
        <div className="tasks-drawer-error" role="alert">
          {error}
        </div>
      )}

      <div className="tasks-drawer-scroll">
        {(drawerFilter === "all" || drawerFilter === "overdue") && (
          drawerFilter === "overdue" && overdue.length === 0 ? (
            <section className="tasks-drawer-sec">
              <h4 className="tasks-drawer-sec-hdr">Overdue (0)</h4>
              <div className="tasks-drawer-empty">No overdue tasks.</div>
            </section>
          ) : overdue.length > 0 ? (
            <section className="tasks-drawer-sec">
              <h4 className="tasks-drawer-sec-hdr is-overdue">
                Overdue ({overdue.length})
              </h4>
              {overdue.map((t) => renderRow(t, true))}
            </section>
          ) : null
        )}

        {(drawerFilter === "all" || drawerFilter === "today") && (
          <section className="tasks-drawer-sec">
            <h4 className="tasks-drawer-sec-hdr">Today ({today.length})</h4>
            {today.length === 0 ? (
              <div className="tasks-drawer-empty">
                Nothing due today. Add a task above or drag an email here.
              </div>
            ) : (
              today.map((t) => renderRow(t, false))
            )}
          </section>
        )}

        {drawerFilter === "all" && upcoming.length > 0 && (
          <section className="tasks-drawer-sec">
            <button
              type="button"
              className="tasks-drawer-sec-toggle"
              aria-expanded={upcomingOpen}
              onClick={() => setUpcomingOpen((v) => !v)}
            >
              <span>{upcomingOpen ? "▾" : "▸"} Upcoming (next 7 days)</span>
              <span>{upcoming.length}</span>
            </button>
            {upcomingOpen && upcoming.map((t) => renderRow(t, false))}
          </section>
        )}
      </div>
    </aside>
  );
}
