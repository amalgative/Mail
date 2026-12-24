import { useCallback, useEffect, useMemo, useState } from "react";
import {
  deleteTask,
  listTasks,
  saveTask,
  syncAllDavSources,
  toggleTaskComplete,
  type TaskDto,
} from "../lib/store";

type TaskFilter = "active" | "today" | "scheduled" | "completed" | "all";

interface TasksViewProps {
  readonly onCountChange?: (activeCount: number) => void;
  readonly onClose?: () => void;
  readonly onOpenMessage?: (messageId: number) => void;
}

const MSG_LINK_RE = /\[msg:(\d+)\]/;

function extractLinkedMessageId(desc: string): number | null {
  const m = MSG_LINK_RE.exec(desc);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function cleanTaskDescription(desc: string): string {
  return desc.replace(/\n?\[msg:\d+\]/g, "").trim();
}

function priorityLabel(p: number): string {
  if (p >= 1 && p <= 4) return "High";
  if (p === 5) return "Medium";
  if (p >= 6) return "Low";
  return "";
}

function formatDue(
  epochSecs: number | null,
  isAllDay: boolean,
): { text: string; overdue: boolean } | null {
  if (!epochSecs) return null;
  const due = new Date(epochSecs * 1000);
  const now = new Date();
  const overdue = isAllDay
    ? due.toISOString().slice(0, 10) < now.toISOString().slice(0, 10)
    : due.getTime() < now.getTime();
  const text = isAllDay
    ? due.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
    : due.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
  return { text, overdue };
}

export function TasksView({ onCountChange, onClose, onOpenMessage }: TasksViewProps) {
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [filter, setFilter] = useState<TaskFilter>("active");
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<number>(0);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingMsgLink, setEditingMsgLink] = useState<number | null>(null);
  const [error, setError] = useState<string>("");
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const reload = useCallback(async () => {
    try {
      const rows = await listTasks(true);
      setTasks(rows);
      onCountChange?.(
        rows.filter((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED").length,
      );
    } catch (e) {
      setError(String(e));
    }
  }, [onCountChange]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handleSync = async () => {
    setSyncing(true);
    setError("");
    setStatus("Syncing CalDAV tasks…");
    try {
      const r = await syncAllDavSources("caldav");
      await reload();
      if (r.errors.length > 0) {
        setError(r.errors.join(" · "));
      }
      setStatus(
        r.synced > 0
          ? `Synced ${r.synced} CalDAV source${r.synced === 1 ? "" : "s"}.`
          : "No enabled CalDAV sources.",
      );
    } catch (e) {
      setError(String(e));
      setStatus("");
    } finally {
      setSyncing(false);
    }
  };

  const filtered = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    return tasks.filter((t) => {
      const done = t.status === "COMPLETED" || t.status === "CANCELLED";
      if (filter === "active") return !done;
      if (filter === "completed") return done;
      if (filter === "scheduled") return !done && t.dueUtc !== null;
      if (filter === "today") {
        if (done || t.dueUtc === null) return false;
        const dIso = new Date(t.dueUtc * 1000).toISOString().slice(0, 10);
        return dIso <= todayIso;
      }
      return true;
    });
  }, [tasks, filter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = summary.trim();
    if (!title) return;
    setBusy(true);
    setError("");
    try {
      const dueUtc = dueDate
        ? Math.floor(new Date(`${dueDate}T00:00:00Z`).getTime() / 1000)
        : null;
      const baseDesc = description.trim();
      const finalDesc =
        editingMsgLink !== null
          ? baseDesc
            ? `${baseDesc}\n[msg:${editingMsgLink}]`
            : `[msg:${editingMsgLink}]`
          : baseDesc;
      await saveTask({
        id: editingId,
        summary: title,
        description: finalDesc,
        priority,
        dueUtc,
        isAllDay: Boolean(dueDate),
      });
      setSummary("");
      setDescription("");
      setDueDate("");
      setPriority(0);
      setEditingId(null);
      setEditingMsgLink(null);
      await reload();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (task: TaskDto) => {
    const nextDone = task.status !== "COMPLETED";
    setError("");
    try {
      await toggleTaskComplete(task.id, nextDone);
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDelete = async (id: number) => {
    setError("");
    try {
      await deleteTask(id);
      if (editingId === id) {
        setEditingId(null);
        setEditingMsgLink(null);
        setSummary("");
        setDescription("");
        setDueDate("");
        setPriority(0);
      }
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const startEdit = (task: TaskDto) => {
    setEditingId(task.id);
    setEditingMsgLink(extractLinkedMessageId(task.description));
    setSummary(task.summary);
    setDescription(cleanTaskDescription(task.description));
    setPriority(task.priority);
    setDueDate(
      task.dueUtc ? new Date(task.dueUtc * 1000).toISOString().slice(0, 10) : "",
    );
  };

  const activeCount = tasks.filter(
    (t) => t.status !== "COMPLETED" && t.status !== "CANCELLED",
  ).length;
  const completedCount = tasks.filter((t) => t.status === "COMPLETED").length;

  return (
    <section
      className="tasks-view"
      aria-label="Tasks and reminders"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        padding: "16px 20px",
        gap: 14,
        overflow: "hidden",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="M8 12l3 3 5-6" />
          </svg>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Tasks &amp; Reminders</h2>
          <span style={{ fontSize: 12, opacity: 0.7 }}>
            {activeCount} active · {completedCount} done
          </span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            title="Sync CalDAV VTODO tasks"
          >
            {syncing ? "Syncing…" : "Sync"}
          </button>
          {onClose && (
            <button type="button" onClick={onClose} title="Return to Mail">
              Back to Mail
            </button>
          )}
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Task filters"
        style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
      >
        {(
          [
            ["active", "Active"],
            ["today", "Today & Overdue"],
            ["scheduled", "Scheduled"],
            ["completed", "Completed"],
            ["all", "All"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={filter === id ? "chip active" : "chip"}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 8,
          padding: 12,
          borderRadius: 8,
          border: "1px solid var(--border)",
          background: "var(--surface)",
        }}
      >
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="text"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={editingId ? "Edit task title…" : "Add a task or reminder (VTODO)…"}
            aria-label="Task title"
            style={{ flex: "1 1 220px", minWidth: 160 }}
          />
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            aria-label="Due date"
            title="Due date"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(Number(e.target.value))}
            aria-label="Priority"
            title="Priority"
          >
            <option value={0}>No priority</option>
            <option value={1}>High priority</option>
            <option value={5}>Medium priority</option>
            <option value={9}>Low priority</option>
          </select>
          <button type="submit" className="primary" disabled={busy || !summary.trim()}>
            {editingId ? "Save Task" : "Add Task"}
          </button>
          {editingId !== null && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setEditingMsgLink(null);
                setSummary("");
                setDescription("");
                setDueDate("");
                setPriority(0);
              }}
            >
              Cancel
            </button>
          )}
        </div>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional notes…"
          aria-label="Task notes"
        />
      </form>

      {status && !error && (
        <div role="status" style={{ fontSize: 12, opacity: 0.78 }}>
          {status}
        </div>
      )}
      {error && (
        <div role="alert" style={{ color: "var(--danger, #e5534b)", fontSize: 12 }}>
          {error}
        </div>
      )}

      <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
        {filtered.length === 0 ? (
          <div style={{ opacity: 0.65, fontSize: 13, padding: "24px 8px", textAlign: "center" }}>
            No tasks in this view.
          </div>
        ) : (
          filtered.map((task) => {
            const done = task.status === "COMPLETED";
            const due = formatDue(task.dueUtc, task.isAllDay);
            const prio = priorityLabel(task.priority);
            const linkedMsgId = extractLinkedMessageId(task.description);
            const cleanDesc = cleanTaskDescription(task.description);
            return (
              <div
                key={task.id}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--surface)",
                  opacity: done ? 0.65 : 1,
                }}
              >
                <input
                  type="checkbox"
                  checked={done}
                  onChange={() => void handleToggle(task)}
                  aria-label={`Mark "${task.summary}" ${done ? "incomplete" : "complete"}`}
                  style={{ marginTop: 3 }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 500,
                      fontSize: 13.5,
                      textDecoration: done ? "line-through" : "none",
                      wordBreak: "break-word",
                    }}
                  >
                    {task.summary}
                  </div>
                  {cleanDesc && (
                    <div
                      style={{
                        fontSize: 12,
                        opacity: 0.78,
                        marginTop: 2,
                        wordBreak: "break-word",
                      }}
                    >
                      {cleanDesc}
                    </div>
                  )}
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      marginTop: 4,
                      fontSize: 11.5,
                      flexWrap: "wrap",
                    }}
                  >
                    {due && (
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border)",
                          color: !done && due.overdue ? "var(--danger, #e5534b)" : "inherit",
                        }}
                      >
                        Due {due.text}
                        {!done && due.overdue ? " (Overdue)" : ""}
                      </span>
                    )}
                    {prio && (
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border)",
                        }}
                      >
                        {prio}
                      </span>
                    )}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {linkedMsgId !== null && onOpenMessage && (
                    <button
                      type="button"
                      onClick={() => onOpenMessage(linkedMsgId)}
                      title="Open linked email"
                    >
                      Open Email
                    </button>
                  )}
                  <button type="button" onClick={() => startEdit(task)} title="Edit task">
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(task.id)}
                    title="Delete task"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
export default TasksView;
