import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearCompletedTasks,
  createTaskList,
  deleteTask,
  deleteTaskList,
  listTaskLists,
  listTasks,
  saveTask,
  syncAllTaskSources,
  toggleTaskComplete,
  type TaskDto,
  type TaskListDto,
} from "../lib/store";
import {
  computeSnoozeDue,
  getChecklistProgress,
  parseTaskDescription,
  serializeTaskDescription,
  snoozePresetLabel,
  type SnoozePreset,
  type TaskChecklistItem,
} from "../lib/taskChecklists";
import { Icon } from "./Icon";
import { printHtmlDocument } from "../lib/printMessages";

type SmartFilter = "today" | "scheduled" | "overdue" | "high" | "active" | "completed";
type TasksScope =
  | { readonly kind: "smart"; readonly filter: SmartFilter }
  | { readonly kind: "list"; readonly listId: number };
type TaskSort = "due" | "priority" | "title" | "updated";

interface TasksViewProps {
  readonly query?: string;
  readonly newTaskTick?: number;
  readonly onConsumedNewTask?: () => void;
  readonly showRail?: boolean;
  readonly refreshTick?: number;
  readonly onCountChange?: (activeCount: number) => void;
  readonly onOpenMessage?: (messageId: number) => void;
  readonly onScheduleTask?: (task: TaskDto) => void;
}

const LIST_COLOURS = ["#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899"] as const;

function extractLinkedMessageId(desc: string): number | null {
  return parseTaskDescription(desc).linkedMessageId;
}

function cleanTaskDescription(desc: string): string {
  return parseTaskDescription(desc).notes;
}

function priorityLabel(p: number): string {
  if (p >= 1 && p <= 4) return "High";
  if (p === 5) return "Medium";
  if (p >= 6) return "Low";
  return "";
}

function repeatLabel(rrule: string | null): string {
  if (!rrule) return "";
  const u = rrule.toUpperCase();
  if (u.includes("DAILY")) return "Daily";
  if (u.includes("WEEKLY")) return "Weekly";
  if (u.includes("MONTHLY")) return "Monthly";
  if (u.includes("YEARLY")) return "Yearly";
  return "Repeats";
}

function localTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function dueEpochToInputs(epochSecs: number | null, isAllDay: boolean): { date: string; time: string } {
  if (!epochSecs) return { date: "", time: "" };
  const d = new Date(epochSecs * 1000);
  if (isAllDay) {
    return { date: d.toISOString().slice(0, 10), time: "" };
  }
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return { date, time };
}

function inputsToDue(date: string, time: string): { dueUtc: number | null; isAllDay: boolean } {
  if (!date.trim()) return { dueUtc: null, isAllDay: false };
  if (!time.trim()) {
    return {
      dueUtc: Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 1000),
      isAllDay: true,
    };
  }
  const dt = new Date(`${date}T${time}:00`);
  if (!Number.isFinite(dt.getTime())) {
    return {
      dueUtc: Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 1000),
      isAllDay: true,
    };
  }
  return { dueUtc: Math.floor(dt.getTime() / 1000), isAllDay: false };
}

function isTaskOverdue(t: TaskDto, todayIso: string, nowSec: number): boolean {
  if (t.status === "COMPLETED" || t.status === "CANCELLED" || t.dueUtc === null) return false;
  if (t.isAllDay) {
    return new Date(t.dueUtc * 1000).toISOString().slice(0, 10) < todayIso;
  }
  return t.dueUtc < nowSec;
}

function formatDue(
  epochSecs: number | null,
  isAllDay: boolean,
  todayIso: string,
  nowSec: number,
): { text: string; overdue: boolean } | null {
  if (!epochSecs) return null;
  const due = new Date(epochSecs * 1000);
  const dueDay = isAllDay
    ? due.toISOString().slice(0, 10)
    : `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(
        due.getDate(),
      ).padStart(2, "0")}`;
  const overdue = isAllDay ? dueDay < todayIso : epochSecs < nowSec;
  const tmrIso = addDaysIso(1);
  if (dueDay === todayIso) {
    const text = isAllDay
      ? "Today"
      : `Today, ${due.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
    return { text, overdue };
  }
  if (dueDay === tmrIso) {
    const text = isAllDay
      ? "Tomorrow"
      : `Tomorrow, ${due.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
    return { text, overdue };
  }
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

export function TasksView({
  query = "",
  newTaskTick = 0,
  onConsumedNewTask,
  showRail = true,
  refreshTick = 0,
  onCountChange,
  onOpenMessage,
  onScheduleTask,
}: TasksViewProps) {
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [lists, setLists] = useState<TaskListDto[]>([]);
  const [scope, setScope] = useState<TasksScope>({ kind: "smart", filter: "active" });
  const [sortBy, setSortBy] = useState<TaskSort>("due");
  const [viewMode, setViewMode] = useState<"list" | "board">("list");
  const [focusSecsLeft, setFocusSecsLeft] = useState<number>(25 * 60);
  const [focusRunning, setFocusRunning] = useState(false);
  useEffect(() => {
    if (!focusRunning) return;
    const t = window.setInterval(() => {
      setFocusSecsLeft((prev) => {
        if (prev <= 1) {
          setFocusRunning(false);
          setStatus("Focus session complete — take a short break!");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [focusRunning]);
  const formatFocusClock = (secs: number) =>
    `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [focusPopOpen, setFocusPopOpen] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [qaOptsOpen, setQaOptsOpen] = useState(false);
  const focusPopRef = useRef<HTMLDivElement | null>(null);
  const morePopRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!focusPopOpen && !moreActionsOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (focusPopOpen && focusPopRef.current && !focusPopRef.current.contains(target)) {
        setFocusPopOpen(false);
      }
      if (moreActionsOpen && morePopRef.current && !morePopRef.current.contains(target)) {
        setMoreActionsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFocusPopOpen(false);
        setMoreActionsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [focusPopOpen, moreActionsOpen]);
  const [deletedTaskUndo, setDeletedTaskUndo] = useState<TaskDto | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  // Quick-add state
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newDate, setNewDate] = useState("");
  const [newTime, setNewTime] = useState("");
  const [newPriority, setNewPriority] = useState(0);
  const [newRepeat, setNewRepeat] = useState("");
  const [newListId, setNewListId] = useState<string>("");
  const [adding, setAdding] = useState(false);

  // New list inline form
  const [addingList, setAddingList] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [newListColour, setNewListColour] = useState<string>(LIST_COLOURS[0]);

  // Inspector edit state
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editChecklist, setEditChecklist] = useState<TaskChecklistItem[]>([]);
  const [newSubtaskText, setNewSubtaskText] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editTime, setEditTime] = useState("");
  const [editPriority, setEditPriority] = useState(0);
  const [editRepeat, setEditRepeat] = useState("");
  const [editListId, setEditListId] = useState<string>("");
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [rows, listRows] = await Promise.all([listTasks(true), listTaskLists()]);
      setTasks(rows);
      setLists(listRows);
      onCountChange?.(
        rows.filter((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED").length,
      );
    } catch (e) {
      setError(String(e));
    }
  }, [onCountChange]);

  useEffect(() => {
    void reload();
  }, [reload, refreshTick]);

  // Focus quick-add when top-bar + button is clicked
  const lastTickRef = useRef(0);
  useEffect(() => {
    if (newTaskTick > 0 && newTaskTick !== lastTickRef.current) {
      lastTickRef.current = newTaskTick;
      quickInputRef.current?.focus();
      onConsumedNewTask?.();
    }
  }, [newTaskTick, onConsumedNewTask]);

  // Default quick-add list when switching into a custom/synced list
  useEffect(() => {
    if (scope.kind === "list") {
      setNewListId(String(scope.listId));
    }
  }, [scope]);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedId) ?? null,
    [tasks, selectedId],
  );

  // Sync inspector fields when selected task changes
  useEffect(() => {
    if (!selectedTask) return;
    const parsedDesc = parseTaskDescription(selectedTask.description);
    setEditTitle(selectedTask.summary);
    setEditDesc(parsedDesc.notes);
    setEditChecklist(parsedDesc.items);
    setNewSubtaskText("");
    const parsed = dueEpochToInputs(selectedTask.dueUtc, selectedTask.isAllDay);
    setEditDate(parsed.date);
    setEditTime(parsed.time);
    setEditPriority(selectedTask.priority);
    setEditRepeat(selectedTask.rrule ?? "");
    setEditListId(selectedTask.calendarId !== null ? String(selectedTask.calendarId) : "");
  }, [selectedTask]);

  const todayIso = localTodayIso();
  const nowSec = Math.floor(Date.now() / 1000);

  const counts = useMemo(() => {
    let today = 0;
    let scheduled = 0;
    let overdue = 0;
    let high = 0;
    let active = 0;
    let completed = 0;
    for (const t of tasks) {
      const done = t.status === "COMPLETED" || t.status === "CANCELLED";
      if (done) {
        completed += 1;
        continue;
      }
      active += 1;
      if (t.priority >= 1 && t.priority <= 4) high += 1;
      if (t.dueUtc !== null) {
        scheduled += 1;
        const dIso = t.isAllDay
          ? new Date(t.dueUtc * 1000).toISOString().slice(0, 10)
          : dueEpochToInputs(t.dueUtc, false).date;
        if (dIso <= todayIso) today += 1;
        if (isTaskOverdue(t, todayIso, nowSec)) overdue += 1;
      }
    }
    return { today, scheduled, overdue, high, active, completed };
  }, [tasks, todayIso, nowSec]);

  const listById = useMemo(() => {
    const map = new Map<number, TaskListDto>();
    for (const l of lists) map.set(l.id, l);
    return map;
  }, [lists]);

  const listsByAccount = useMemo(() => {
    const groups = new Map<string, TaskListDto[]>();
    for (const l of lists) {
      const arr = groups.get(l.accountLabel) ?? [];
      arr.push(l);
      groups.set(l.accountLabel, arr);
    }
    return [...groups.entries()];
  }, [lists]);

  const listActiveCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const t of tasks) {
      if (t.status === "COMPLETED" || t.status === "CANCELLED" || t.calendarId === null) continue;
      map.set(t.calendarId, (map.get(t.calendarId) ?? 0) + 1);
    }
    return map;
  }, [tasks]);

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = tasks.filter((t) => {
      const done = t.status === "COMPLETED" || t.status === "CANCELLED";
      if (scope.kind === "smart") {
        if (scope.filter === "active" && done) return false;
        if (scope.filter === "completed" && !done) return false;
        if (scope.filter === "scheduled" && (done || t.dueUtc === null)) return false;
        if (scope.filter === "high" && (done || !(t.priority >= 1 && t.priority <= 4))) return false;
        if (scope.filter === "overdue" && !isTaskOverdue(t, todayIso, nowSec)) return false;
        if (scope.filter === "today") {
          if (done || t.dueUtc === null) return false;
          const dIso = t.isAllDay
            ? new Date(t.dueUtc * 1000).toISOString().slice(0, 10)
            : dueEpochToInputs(t.dueUtc, false).date;
          if (dIso > todayIso) return false;
        }
      } else {
        if (t.calendarId !== scope.listId) return false;
      }
      if (q) {
        const hay = `${t.summary} ${cleanTaskDescription(t.description)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const aDone = a.status === "COMPLETED" ? 1 : 0;
      const bDone = b.status === "COMPLETED" ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      if (sortBy === "title") return a.summary.localeCompare(b.summary);
      if (sortBy === "updated") return b.updatedAt - a.updatedAt;
      if (sortBy === "priority") {
        const pa = a.priority === 0 ? 99 : a.priority;
        const pb = b.priority === 0 ? 99 : b.priority;
        if (pa !== pb) return pa - pb;
      }
      const da = a.dueUtc ?? Number.MAX_SAFE_INTEGER;
      const db = b.dueUtc ?? Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return b.id - a.id;
    });
    return list;
  }, [tasks, scope, query, sortBy, todayIso, nowSec]);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    setAdding(true);
    setError("");
    try {
      const { dueUtc, isAllDay } = inputsToDue(newDate, newTime);
      const created = await saveTask({
        id: null,
        calendarId: newListId ? Number(newListId) : null,
        summary: title,
        description: "",
        priority: newPriority,
        dueUtc,
        isAllDay,
        rrule: newRepeat || null,
      });
      setNewTitle("");
      setNewDate("");
      setNewTime("");
      setNewPriority(0);
      setNewRepeat("");
      setQaOptsOpen(false);
      setSelectedId(created.id);
      await reload();
    } catch (err) {
      setError(String(err));
    } finally {
      setAdding(false);
    }
  };

  const persistChecklist = async (nextItems: TaskChecklistItem[]) => {
    if (!selectedTask) return;
    setEditChecklist(nextItems);
    setError("");
    try {
      const linked = extractLinkedMessageId(selectedTask.description);
      const finalDesc = serializeTaskDescription(editDesc, nextItems, linked);
      await saveTask({
        id: selectedTask.id,
        calendarId: selectedTask.calendarId,
        summary: selectedTask.summary,
        description: finalDesc,
        status: selectedTask.status,
        priority: selectedTask.priority,
        dueUtc: selectedTask.dueUtc,
        isAllDay: selectedTask.isAllDay,
        rrule: selectedTask.rrule,
      });
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleQuickSnooze = async (preset: SnoozePreset) => {
    if (!selectedTask) return;
    setError("");
    try {
      const next = computeSnoozeDue(preset);
      const parsed = dueEpochToInputs(next.dueUtc, next.isAllDay);
      setEditDate(parsed.date);
      setEditTime(parsed.time);
      await saveTask({
        id: selectedTask.id,
        calendarId: editListId ? Number(editListId) : selectedTask.calendarId,
        summary: editTitle.trim() || selectedTask.summary,
        description: serializeTaskDescription(
          editDesc,
          editChecklist,
          extractLinkedMessageId(selectedTask.description),
        ),
        status: selectedTask.status,
        priority: editPriority,
        dueUtc: next.dueUtc,
        isAllDay: next.isAllDay,
        rrule: editRepeat || null,
      });
      setStatus(`Rescheduled to ${snoozePresetLabel(preset)}.`);
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSaveDetail = async () => {
    if (!selectedTask || !editTitle.trim()) return;
    setSaving(true);
    setError("");
    try {
      const { dueUtc, isAllDay } = inputsToDue(editDate, editTime);
      const linked = extractLinkedMessageId(selectedTask.description);
      const finalDesc = serializeTaskDescription(editDesc, editChecklist, linked);
      await saveTask({
        id: selectedTask.id,
        calendarId: editListId ? Number(editListId) : null,
        summary: editTitle.trim(),
        description: finalDesc,
        status: selectedTask.status,
        priority: editPriority,
        dueUtc,
        isAllDay,
        rrule: editRepeat || null,
      });
      setStatus("Task saved.");
      await reload();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (task: TaskDto) => {
    setError("");
    try {
      await toggleTaskComplete(task.id, task.status !== "COMPLETED");
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDelete = async (id: number) => {
    const deleted = tasks.find((t) => t.id === id) ?? null;
    setError("");
    try {
      await deleteTask(id);
      if (selectedId === id) setSelectedId(null);
      if (deleted) {
        setDeletedTaskUndo(deleted);
        if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = window.setTimeout(() => setDeletedTaskUndo(null), 10_000);
      }
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleUndoDelete = async () => {
    const d = deletedTaskUndo;
    if (!d) return;
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setDeletedTaskUndo(null);
    setError("");
    try {
      const restored = await saveTask({
        id: null,
        calendarId: d.calendarId,
        summary: d.summary,
        description: d.description,
        status: d.status,
        priority: d.priority,
        dueUtc: d.dueUtc,
        isAllDay: d.isAllDay,
        rrule: d.rrule,
      });
      setSelectedId(restored.id);
      setStatus("Restored task.");
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setError("");
    setStatus("Syncing tasks across CalDAV, Google & Microsoft…");
    try {
      const r = await syncAllTaskSources();
      await reload();
      if (r.errors.length > 0) setError(r.errors.join(" · "));
      setStatus(
        r.synced > 0
          ? `Synced ${r.synced} task source${r.synced === 1 ? "" : "s"}.`
          : "All local lists up to date (connect CalDAV, Google, or Microsoft to sync).",
      );
    } catch (e) {
      setError(String(e));
      setStatus("");
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newListName.trim();
    if (!name) return;
    setError("");
    try {
      const created = await createTaskList(name, newListColour);
      setNewListName("");
      setAddingList(false);
      await reload();
      setScope({ kind: "list", listId: created.id });
    } catch (err) {
      setError(String(err));
    }
  };

  const handleClearCompleted = async () => {
    setError("");
    try {
      const calId = scope.kind === "list" ? scope.listId : null;
      const n = await clearCompletedTasks(calId);
      setStatus(`Cleared ${n} completed task${n === 1 ? "" : "s"}.`);
      if (selectedTask?.status === "COMPLETED") setSelectedId(null);
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleRescheduleOverdue = async (daysFromToday: number) => {
    const overdueList = visibleTasks.filter((t) => isTaskOverdue(t, todayIso, nowSec));
    if (overdueList.length === 0) return;
    setError("");
    const targetIso = addDaysIso(daysFromToday);
    const dueUtc = Math.floor(Date.parse(`${targetIso}T00:00:00Z`) / 1000);
    try {
      for (const t of overdueList) {
        await saveTask({
          id: t.id,
          calendarId: t.calendarId,
          summary: t.summary,
          description: t.description,
          status: t.status,
          priority: t.priority,
          dueUtc,
          isAllDay: true,
          rrule: t.rrule,
        });
      }
      setStatus(
        `Moved ${overdueList.length} overdue task${overdueList.length === 1 ? "" : "s"} to ${daysFromToday === 0 ? "Today" : "Tomorrow"}.`,
      );
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleCompleteAllInList = async () => {
    const openTasks = visibleTasks.filter(
      (t) => t.status !== "COMPLETED" && t.status !== "CANCELLED",
    );
    if (openTasks.length === 0) return;
    setError("");
    try {
      for (const t of openTasks) {
        await toggleTaskComplete(t.id, true);
      }
      setStatus(`Completed ${openTasks.length} task${openTasks.length === 1 ? "" : "s"}.`);
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleMoveAllInList = async (destListId: number) => {
    if (visibleTasks.length === 0) return;
    setError("");
    try {
      for (const t of visibleTasks) {
        if (t.calendarId === destListId) continue;
        await saveTask({
          id: t.id,
          calendarId: destListId,
          summary: t.summary,
          description: t.description,
          status: t.status,
          priority: t.priority,
          dueUtc: t.dueUtc,
          isAllDay: t.isAllDay,
          rrule: t.rrule,
        });
      }
      const destName = listById.get(destListId)?.name ?? "list";
      setStatus(`Moved tasks to ${destName}.`);
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const headingTitle =
    scope.kind === "list"
      ? listById.get(scope.listId)?.name ?? "List"
      : (
          {
            today: "Today",
            scheduled: "Scheduled",
            overdue: "Overdue",
            high: "High Priority",
            active: "All Active",
            completed: "Completed",
          } as const
        )[scope.filter];

  const completedInScope = visibleTasks.filter((t) => t.status === "COMPLETED").length;

  const downloadBlob = (content: string, mime: string, filename: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportIcs = () => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const fmtUtc = (unixSec: number) => {
      const d = new Date(unixSec * 1000);
      return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    };
    const fmtDate = (unixSec: number) => {
      const d = new Date(unixSec * 1000);
      return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
    };
    const esc = (s: string) =>
      s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
    const stamp = fmtUtc(Math.floor(Date.now() / 1000));
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Amalgative Mail//Tasks//EN",
    ];
    for (const t of visibleTasks) {
      lines.push("BEGIN:VTODO");
      lines.push(`UID:lm-task-${t.id}@amalgative.local`);
      lines.push(`DTSTAMP:${stamp}`);
      lines.push(`SUMMARY:${esc(t.summary)}`);
      const parsed = parseTaskDescription(t.description);
      const descParts: string[] = [];
      if (parsed.notes.trim()) descParts.push(parsed.notes.trim());
      for (const sub of parsed.items) {
        descParts.push(`${sub.done ? "[x]" : "[ ]"} ${sub.text}`);
      }
      if (descParts.length > 0) lines.push(`DESCRIPTION:${esc(descParts.join("\n"))}`);
      lines.push(`STATUS:${t.status === "COMPLETED" ? "COMPLETED" : "NEEDS-ACTION"}`);
      if (t.priority > 0) lines.push(`PRIORITY:${t.priority}`);
      if (t.dueUtc !== null) {
        lines.push(t.isAllDay ? `DUE;VALUE=DATE:${fmtDate(t.dueUtc)}` : `DUE:${fmtUtc(t.dueUtc)}`);
      }
      if (t.rrule?.trim()) lines.push(`RRULE:${t.rrule.trim().replace(/^RRULE:/i, "")}`);
      lines.push("END:VTODO");
    }
    lines.push("END:VCALENDAR");
    const slug = headingTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "tasks";
    downloadBlob(lines.join("\r\n") + "\r\n", "text/calendar;charset=utf-8", `${slug}.ics`);
    setStatus(`Exported ${visibleTasks.length} task${visibleTasks.length === 1 ? "" : "s"} to ${slug}.ics.`);
    setMoreActionsOpen(false);
  };

  const handleExportMarkdown = () => {
    const out: string[] = [`# ${headingTitle}`, ""];
    for (const t of visibleTasks) {
      const done = t.status === "COMPLETED";
      const meta: string[] = [];
      const pl = priorityLabel(t.priority);
      if (pl) meta.push(pl);
      if (t.dueUtc !== null) {
        const d = dueEpochToInputs(t.dueUtc, t.isAllDay);
        meta.push(d.time ? `due ${d.date} ${d.time}` : `due ${d.date}`);
      }
      const rl = repeatLabel(t.rrule);
      if (rl) meta.push(rl);
      out.push(`- [${done ? "x" : " "}] ${t.summary}${meta.length > 0 ? ` (${meta.join(" · ")})` : ""}`);
      const parsed = parseTaskDescription(t.description);
      for (const sub of parsed.items) {
        out.push(`  - [${sub.done ? "x" : " "}] ${sub.text}`);
      }
      if (parsed.notes.trim()) {
        for (const ln of parsed.notes.trim().split(/\r?\n/)) {
          out.push(`  > ${ln}`);
        }
      }
    }
    const slug = headingTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "tasks";
    downloadBlob(out.join("\n") + "\n", "text/markdown;charset=utf-8", `${slug}.md`);
    setStatus(`Exported ${visibleTasks.length} task${visibleTasks.length === 1 ? "" : "s"} to ${slug}.md.`);
    setMoreActionsOpen(false);
  };

  const handlePrintTasks = () => {
    const escHtml = (s: string) =>
      s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const rows = visibleTasks
      .map((t) => {
        const done = t.status === "COMPLETED";
        const meta: string[] = [];
        const pl = priorityLabel(t.priority);
        if (pl) meta.push(pl);
        if (t.dueUtc !== null) {
          const d = dueEpochToInputs(t.dueUtc, t.isAllDay);
          meta.push(d.time ? `Due ${d.date} ${d.time}` : `Due ${d.date}`);
        }
        const parsed = parseTaskDescription(t.description);
        const subs = parsed.items
          .map(
            (s) =>
              `<li style="margin:2px 0;color:${s.done ? "#6b7280" : "#111827"};${s.done ? "text-decoration:line-through;" : ""}">${s.done ? "&#9745;" : "&#9744;"} ${escHtml(s.text)}</li>`,
          )
          .join("");
        return `<div style="padding:8px 0;border-bottom:1px solid #e5e7eb;">
          <div style="font-size:14px;font-weight:600;${done ? "text-decoration:line-through;color:#6b7280;" : ""}">${done ? "&#9745;" : "&#9744;"} ${escHtml(t.summary)}${meta.length ? ` <span style="font-weight:400;font-size:12px;color:#6b7280;">(${escHtml(meta.join(" · "))})</span>` : ""}</div>
          ${parsed.notes.trim() ? `<div style="font-size:12px;color:#374151;margin:3px 0 0 20px;white-space:pre-wrap;">${escHtml(parsed.notes.trim())}</div>` : ""}
          ${subs ? `<ul style="list-style:none;padding:0;margin:4px 0 0 20px;font-size:12px;">${subs}</ul>` : ""}
        </div>`;
      })
      .join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(headingTitle)}</title></head><body style="font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#111827;"><h1 style="font-size:20px;margin:0 0 4px;">${escHtml(headingTitle)}</h1><div style="font-size:12px;color:#6b7280;margin-bottom:16px;">${visibleTasks.length} task${visibleTasks.length === 1 ? "" : "s"} · Printed ${escHtml(new Date().toLocaleDateString())}</div>${rows || `<p style="color:#6b7280;">No tasks in this view.</p>`}</body></html>`;
    printHtmlDocument(html);
    setMoreActionsOpen(false);
  };

  const smartCards: { filter: SmartFilter; label: string; count: number; tone: string }[] = [
    { filter: "today", label: "Today", count: counts.today, tone: "today" },
    { filter: "scheduled", label: "Scheduled", count: counts.scheduled, tone: "scheduled" },
    { filter: "overdue", label: "Overdue", count: counts.overdue, tone: counts.overdue > 0 ? "overdue" : "" },
    { filter: "high", label: "High Priority", count: counts.high, tone: "high" },
    { filter: "active", label: "All Active", count: counts.active, tone: "" },
    { filter: "completed", label: "Completed", count: counts.completed, tone: "" },
  ];

  const handleDuplicateTask = async () => {
    if (!selectedTask) return;
    setError("");
    try {
      const created = await saveTask({
        id: null,
        calendarId: selectedTask.calendarId,
        summary: `${selectedTask.summary} (Copy)`,
        description: selectedTask.description,
        status: "NEEDS-ACTION",
        priority: selectedTask.priority,
        dueUtc: selectedTask.dueUtc,
        isAllDay: selectedTask.isAllDay,
        rrule: selectedTask.rrule,
      });
      setSelectedId(created.id);
      setStatus("Duplicated task.");
      await reload();
    } catch (err) {
      setError(String(err));
    }
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    const k = e.key.toLowerCase();
    if (k === "n") {
      e.preventDefault();
      quickInputRef.current?.focus();
      return;
    }
    if (visibleTasks.length === 0) return;
    const idx = visibleTasks.findIndex((t) => t.id === selectedId);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = visibleTasks[Math.min(visibleTasks.length - 1, idx + 1)];
      if (next) setSelectedId(next.id);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = visibleTasks[Math.max(0, idx <= 0 ? 0 : idx - 1)];
      if (prev) setSelectedId(prev.id);
    } else if (e.key === " " && selectedTask) {
      e.preventDefault();
      void handleToggle(selectedTask);
    } else if (e.key === "Delete" && selectedTask) {
      e.preventDefault();
      void handleDelete(selectedTask.id);
    } else if (k === "t" && selectedTask) {
      e.preventDefault();
      const dueUtc = Math.floor(Date.parse(`${localTodayIso()}T00:00:00Z`) / 1000);
      void saveTask({
        id: selectedTask.id,
        calendarId: selectedTask.calendarId,
        summary: selectedTask.summary,
        description: selectedTask.description,
        status: selectedTask.status,
        priority: selectedTask.priority,
        dueUtc,
        isAllDay: true,
        rrule: selectedTask.rrule,
      }).then(async () => {
        setStatus("Set due Today.");
        await reload();
      });
    } else if (k === "p" && selectedTask) {
      e.preventDefault();
      const cur = selectedTask.priority;
      const next = cur === 0 ? 1 : cur <= 4 ? 5 : cur === 5 ? 9 : 0;
      void saveTask({
        id: selectedTask.id,
        calendarId: selectedTask.calendarId,
        summary: selectedTask.summary,
        description: selectedTask.description,
        status: selectedTask.status,
        priority: next,
        dueUtc: selectedTask.dueUtc,
        isAllDay: selectedTask.isAllDay,
        rrule: selectedTask.rrule,
      }).then(async () => {
        setStatus(`Priority set to ${priorityLabel(next) || "None"}.`);
        await reload();
      });
    }
  };

  return (
    <div className="tasks-wrap" aria-label="Tasks workspace">
      {showRail && (
        <aside className="tasks-rail" aria-label="Task lists and smart views">
          <div className="tasks-smart-grid">
            {smartCards.map((c) => {
              const active = scope.kind === "smart" && scope.filter === c.filter;
              return (
                <button
                  key={c.filter}
                  type="button"
                  className={`tasks-smart-card${active ? " active" : ""}${c.tone ? ` tone-${c.tone}` : ""}`}
                  onClick={() => setScope({ kind: "smart", filter: c.filter })}
                >
                  <span className="tasks-smart-count">{c.count}</span>
                  <span className="tasks-smart-label">{c.label}</span>
                </button>
              );
            })}
          </div>

          <div className="tasks-lists-sec">
            <div className="tasks-sec-hdr">
              <span>My Lists</span>
              <button
                type="button"
                className="tasks-icon-btn"
                title="New Task List"
                aria-label="New Task List"
                onClick={() => setAddingList((v) => !v)}
              >
                +
              </button>
            </div>

            {addingList && (
              <form className="tasks-newlist-form" onSubmit={(e) => void handleCreateList(e)}>
                <input
                  type="text"
                  autoFocus
                  placeholder="List name…"
                  value={newListName}
                  onChange={(e) => setNewListName(e.currentTarget.value)}
                />
                <div className="tasks-colour-row">
                  {LIST_COLOURS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      className={`tasks-colour-dot${newListColour === col ? " active" : ""}`}
                      style={{ background: col }}
                      aria-label={`Color ${col}`}
                      onClick={() => setNewListColour(col)}
                    />
                  ))}
                  <button type="submit" className="btn primary" disabled={!newListName.trim()}>
                    Add
                  </button>
                </div>
              </form>
            )}

            {listsByAccount.length === 0 ? (
              <div className="tasks-empty-rail">
                Create a list above, or sync CalDAV, Google, or Microsoft to import remote lists.
              </div>
            ) : (
              listsByAccount.map(([acctLabel, acctLists]) => (
                <div key={acctLabel} className="tasks-acct-group">
                  <div className="tasks-acct-label">{acctLabel}</div>
                  {acctLists.map((l) => {
                    const active = scope.kind === "list" && scope.listId === l.id;
                    const cnt = listActiveCounts.get(l.id) ?? 0;
                    return (
                      <div key={l.id} className={`tasks-list-row${active ? " active" : ""}`}>
                        <button
                          type="button"
                          className="tasks-list-btn"
                          onClick={() => setScope({ kind: "list", listId: l.id })}
                        >
                          <span className="tasks-dot" style={{ background: l.colour }} aria-hidden="true" />
                          <span className="tasks-list-name">{l.name}</span>
                          {cnt > 0 && <span className="tasks-list-cnt">{cnt}</span>}
                        </button>
                        {l.kind === "local_tasks" && (
                          <button
                            type="button"
                            className="tasks-list-del"
                            title={`Delete list "${l.name}"`}
                            aria-label={`Delete list ${l.name}`}
                            onClick={() => {
                              void deleteTaskList(l.id).then(async () => {
                                if (scope.kind === "list" && scope.listId === l.id) {
                                  setScope({ kind: "smart", filter: "active" });
                                }
                                await reload();
                              });
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="tasks-rail-foot">
            <button
              type="button"
              className="btn"
              disabled={syncing}
              onClick={() => void handleSync()}
              title="Sync CalDAV, Google Tasks & Microsoft To Do"
            >
              {syncing ? "Syncing…" : "Sync"}
            </button>
          </div>
        </aside>
      )}

      <main className="tasks-main" tabIndex={0} onKeyDown={onListKeyDown}>
        <header className="tasks-main-hdr">
          <div className="tasks-main-title">
            <h2>{headingTitle}</h2>
            <span className="tasks-main-count">{visibleTasks.length}</span>
          </div>
          <div className="tasks-main-acts">
            <div className="tasks-view-seg" role="group" aria-label="Tasks view mode">
              <button
                type="button"
                className={`tasks-view-seg-btn${viewMode === "list" ? " active" : ""}`}
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
              >
                List
              </button>
              <button
                type="button"
                className={`tasks-view-seg-btn${viewMode === "board" ? " active" : ""}`}
                aria-pressed={viewMode === "board"}
                onClick={() => setViewMode("board")}
              >
                Board
              </button>
            </div>
            <div className="rp-pop-anchor" ref={focusPopRef}>
              <button
                type="button"
                className={`btn tasks-hdr-btn${focusRunning || focusPopOpen ? " active" : ""}`}
                aria-expanded={focusPopOpen}
                aria-label="Focus timer"
                onClick={() => {
                  setFocusPopOpen((v) => !v);
                  setMoreActionsOpen(false);
                }}
              >
                <span className={`tasks-focus-clock${focusRunning ? " is-running" : ""}`}>
                  {formatFocusClock(focusSecsLeft)}
                </span>{" "}
                ▾
              </button>
              {focusPopOpen && (
                <div className="tasks-hdr-pop" role="dialog" aria-label="Focus timer controls">
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      if (focusSecsLeft <= 0) setFocusSecsLeft(25 * 60);
                      setFocusRunning((r) => !r);
                    }}
                  >
                    {focusRunning ? "Pause Focus" : "Start Focus"}
                  </button>
                  <div className="tasks-pop-row">
                    <button
                      type="button"
                      className="qf-pill"
                      onClick={() => {
                        setFocusRunning(false);
                        setFocusSecsLeft(25 * 60);
                      }}
                    >
                      25m
                    </button>
                    <button
                      type="button"
                      className="qf-pill"
                      onClick={() => {
                        setFocusRunning(false);
                        setFocusSecsLeft(15 * 60);
                      }}
                    >
                      15m
                    </button>
                    <button
                      type="button"
                      className="qf-pill"
                      onClick={() => {
                        setFocusRunning(false);
                        setFocusSecsLeft(5 * 60);
                      }}
                    >
                      5m
                    </button>
                    <button
                      type="button"
                      className="qf-pill"
                      onClick={() => {
                        setFocusRunning(false);
                        setFocusSecsLeft(25 * 60);
                      }}
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="rp-pop-anchor" ref={morePopRef}>
              <button
                type="button"
                className={`btn tasks-hdr-btn tasks-more-btn${moreActionsOpen ? " active" : ""}`}
                aria-label="More task actions"
                aria-expanded={moreActionsOpen}
                onClick={() => {
                  setMoreActionsOpen((v) => !v);
                  setFocusPopOpen(false);
                }}
              >
                •••
              </button>
              {moreActionsOpen && (
                <div className="tasks-hdr-pop tasks-more-pop" role="menu" aria-label="More task actions">
                  <label className="ml-pop-lbl" htmlFor="tasks-sort-select">
                    Sort by
                  </label>
                  <select
                    id="tasks-sort-select"
                    className="tasks-select"
                    aria-label="Sort tasks"
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(e.currentTarget.value as TaskSort);
                      setMoreActionsOpen(false);
                    }}
                  >
                    <option value="due">Due Date</option>
                    <option value="priority">Priority</option>
                    <option value="title">Title</option>
                    <option value="updated">Recently Updated</option>
                  </select>
                  <div className="tasks-pop-div" />
                  <span className="ml-pop-lbl">Export / Print</span>
                  <button
                    type="button"
                    className="rp-snooze-item"
                    disabled={visibleTasks.length === 0}
                    onClick={handleExportIcs}
                  >
                    Export .ics (VTODO)
                  </button>
                  <button
                    type="button"
                    className="rp-snooze-item"
                    disabled={visibleTasks.length === 0}
                    onClick={handleExportMarkdown}
                  >
                    Export Markdown (.md)
                  </button>
                  <button
                    type="button"
                    className="rp-snooze-item"
                    disabled={visibleTasks.length === 0}
                    onClick={handlePrintTasks}
                  >
                    Print Task Sheet…
                  </button>
                  {((scope.kind === "smart" && scope.filter === "overdue" && visibleTasks.length > 0) ||
                    (scope.kind === "list" &&
                      visibleTasks.some((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED")) ||
                    (scope.kind === "list" && visibleTasks.length > 0 && lists.length > 1) ||
                    completedInScope > 0) && (
                    <>
                      <div className="tasks-pop-div" />
                      <span className="ml-pop-lbl">Bulk Actions</span>
                      {scope.kind === "smart" && scope.filter === "overdue" && visibleTasks.length > 0 && (
                        <>
                          <button
                            type="button"
                            className="rp-snooze-item"
                            onClick={() => {
                              setMoreActionsOpen(false);
                              void handleRescheduleOverdue(0);
                            }}
                          >
                            Move Overdue → Today
                          </button>
                          <button
                            type="button"
                            className="rp-snooze-item"
                            onClick={() => {
                              setMoreActionsOpen(false);
                              void handleRescheduleOverdue(1);
                            }}
                          >
                            Move Overdue → Tomorrow
                          </button>
                        </>
                      )}
                      {scope.kind === "list" &&
                        visibleTasks.some((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED") && (
                          <button
                            type="button"
                            className="rp-snooze-item"
                            onClick={() => {
                              setMoreActionsOpen(false);
                              void handleCompleteAllInList();
                            }}
                          >
                            Complete All in List
                          </button>
                        )}
                      {scope.kind === "list" && visibleTasks.length > 0 && lists.length > 1 && (
                        <select
                          className="tasks-select"
                          aria-label="Move all tasks to list"
                          defaultValue=""
                          onChange={(e) => {
                            const v = e.currentTarget.value;
                            e.currentTarget.value = "";
                            setMoreActionsOpen(false);
                            if (v) void handleMoveAllInList(Number(v));
                          }}
                        >
                          <option value="">Move All to…</option>
                          {lists
                            .filter((l) => l.id !== scope.listId)
                            .map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.name}
                              </option>
                            ))}
                        </select>
                      )}
                      {completedInScope > 0 && (
                        <button
                          type="button"
                          className="rp-snooze-item"
                          onClick={() => {
                            setMoreActionsOpen(false);
                            void handleClearCompleted();
                          }}
                        >
                          Clear Completed
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        <form className="tasks-quickadd" onSubmit={(e) => void handleQuickAdd(e)}>
          <div className="tasks-qa-top">
            <input
              ref={quickInputRef}
              type="text"
              className="tasks-qa-input"
              placeholder="New reminder… (press Enter to add)"
              aria-label="New task title"
              value={newTitle}
              onFocus={() => setQaOptsOpen(true)}
              onChange={(e) => setNewTitle(e.currentTarget.value)}
            />
            <button
              type="button"
              className={`btn tasks-qa-opt-btn${
                qaOptsOpen || Boolean(newDate) || newPriority > 0 || Boolean(newRepeat) || Boolean(newListId)
                  ? " active"
                  : ""
              }`}
              aria-expanded={qaOptsOpen}
              onClick={() => setQaOptsOpen((v) => !v)}
            >
              Options
            </button>
            <button type="submit" className="btn primary" disabled={adding || !newTitle.trim()}>
              {adding ? "Adding…" : "Add"}
            </button>
          </div>
          {(qaOptsOpen || Boolean(newDate) || newPriority > 0 || Boolean(newRepeat) || Boolean(newListId)) && (
          <div className="tasks-qa-opts">
            <button type="button" className="qf-pill" onClick={() => setNewDate(addDaysIso(0))}>
              Today
            </button>
            <button type="button" className="qf-pill" onClick={() => setNewDate(addDaysIso(1))}>
              Tomorrow
            </button>
            <button type="button" className="qf-pill" onClick={() => setNewDate(addDaysIso(7))}>
              Next Week
            </button>
            <input
              type="date"
              className="tasks-input-sm"
              aria-label="Due date"
              value={newDate}
              onChange={(e) => setNewDate(e.currentTarget.value)}
            />
            {newDate && (
              <input
                type="time"
                className="tasks-input-sm"
                aria-label="Due time"
                value={newTime}
                onChange={(e) => setNewTime(e.currentTarget.value)}
              />
            )}
            <select
              className="tasks-select"
              aria-label="Priority"
              value={newPriority}
              onChange={(e) => setNewPriority(Number(e.currentTarget.value))}
            >
              <option value={0}>No priority</option>
              <option value={1}>High</option>
              <option value={5}>Medium</option>
              <option value={9}>Low</option>
            </select>
            <select
              className="tasks-select"
              aria-label="Repeat"
              value={newRepeat}
              onChange={(e) => setNewRepeat(e.currentTarget.value)}
            >
              <option value="">No repeat</option>
              <option value="FREQ=DAILY">Daily</option>
              <option value="FREQ=WEEKLY">Weekly</option>
              <option value="FREQ=MONTHLY">Monthly</option>
            </select>
            {lists.length > 0 && (
              <select
                className="tasks-select"
                aria-label="Target list"
                value={newListId}
                onChange={(e) => setNewListId(e.currentTarget.value)}
              >
                <option value="">Local (Default)</option>
                {lists.map((l) => (
                  <option key={l.id} value={String(l.id)}>
                    {l.name} ({l.accountLabel})
                  </option>
                ))}
              </select>
            )}
          </div>
          )}
        </form>

        {deletedTaskUndo && (
          <div className="tasks-undo-bar" role="status">
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              Deleted “{deletedTaskUndo.summary}”
            </span>
            <button type="button" className="btn primary" onClick={() => void handleUndoDelete()}>
              Undo
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Dismiss undo"
              onClick={() => {
                if (undoTimerRef.current !== null) {
                  window.clearTimeout(undoTimerRef.current);
                  undoTimerRef.current = null;
                }
                setDeletedTaskUndo(null);
              }}
            >
              ×
            </button>
          </div>
        )}

        {status && !error && (
          <div className="tasks-status" role="status">
            {status}
          </div>
        )}
        {error && (
          <div className="tasks-error" role="alert">
            {error}
          </div>
        )}

        {viewMode === "board" ? (
          <div className="tasks-board" role="region" aria-label="Tasks board">
            {(() => {
              const buckets: { id: string; title: string; items: TaskDto[] }[] = [
                { id: "overdue", title: "Overdue", items: [] },
                { id: "today", title: "Today", items: [] },
                { id: "upcoming", title: "Upcoming", items: [] },
                { id: "later", title: "No Date", items: [] },
                { id: "done", title: "Done", items: [] },
              ];
              const byId = new Map(buckets.map((b) => [b.id, b]));
              for (const task of visibleTasks) {
                if (task.status === "COMPLETED" || task.status === "CANCELLED") {
                  byId.get("done")!.items.push(task);
                } else if (isTaskOverdue(task, todayIso, nowSec)) {
                  byId.get("overdue")!.items.push(task);
                } else if (task.dueUtc === null) {
                  byId.get("later")!.items.push(task);
                } else {
                  const dIso = new Date(task.dueUtc * 1000).toISOString().slice(0, 10);
                  if (dIso <= todayIso) byId.get("today")!.items.push(task);
                  else byId.get("upcoming")!.items.push(task);
                }
              }
              return buckets.map((b) => (
                <section key={b.id} className="tasks-board-col" aria-label={b.title}>
                  <header className="tasks-board-hdr">
                    <span>{b.title}</span>
                    <span className="tasks-main-count">{b.items.length}</span>
                  </header>
                  <div className="tasks-board-cards">
                    {b.items.length === 0 ? (
                      <div className="tasks-board-empty">None</div>
                    ) : (
                      b.items.map((task) => {
                        const done = task.status === "COMPLETED";
                        const isSel = task.id === selectedId;
                        const due = formatDue(task.dueUtc, task.isAllDay, todayIso, nowSec);
                        const prio = priorityLabel(task.priority);
                        return (
                          <div
                            key={task.id}
                            className={`tasks-board-card${isSel ? " active" : ""}${done ? " is-done" : ""}`}
                            onClick={() => setSelectedId(task.id)}
                          >
                            <div className="tasks-board-card-top">
                              <button
                                type="button"
                                className={`task-check${done ? " checked" : ""}${
                                  !done && task.priority >= 1 && task.priority <= 4 ? " high" : ""
                                }`}
                                aria-label={`Mark "${task.summary}" ${done ? "incomplete" : "complete"}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggle(task);
                                }}
                              >
                                {done && (
                                  <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M2.5 6.2L5 8.7L9.5 3.5" />
                                  </svg>
                                )}
                              </button>
                              <span className="task-row-title">{task.summary}</span>
                            </div>
                            {(due || prio) && (
                              <div className="task-row-meta" style={{ marginTop: 4 }}>
                                {due && (
                                  <span className={`task-pill${!done && due.overdue ? " is-overdue" : ""}`}>
                                    {due.text}
                                  </span>
                                )}
                                {prio && (
                                  <span className={`task-pill${prio === "High" ? " is-high" : ""}`}>
                                    {prio}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              ));
            })()}
          </div>
        ) : (
        <div className="tasks-list" role="listbox" aria-label="Tasks">
          {visibleTasks.length === 0 ? (
            <div className="empty">
              <div className="empty-title">No tasks here</div>
              <div className="empty-sub">
                {query.trim()
                  ? "No tasks match your search."
                  : "Add a task above, or right-click any email → Add to Tasks."}
              </div>
            </div>
          ) : (
            visibleTasks.map((task) => {
              const done = task.status === "COMPLETED";
              const isSel = task.id === selectedId;
              const due = formatDue(task.dueUtc, task.isAllDay, todayIso, nowSec);
              const prio = priorityLabel(task.priority);
              const rep = repeatLabel(task.rrule);
              const linked = extractLinkedMessageId(task.description);
              const cleanDesc = cleanTaskDescription(task.description);
              const progress = getChecklistProgress(task.description);
              const listInfo = task.calendarId !== null ? listById.get(task.calendarId) : undefined;
              return (
                <div
                  key={task.id}
                  role="option"
                  aria-selected={isSel}
                  className={`task-row${isSel ? " active" : ""}${done ? " is-done" : ""}`}
                  onClick={() => setSelectedId(task.id)}
                >
                  <button
                    type="button"
                    className={`task-check${done ? " checked" : ""}${
                      !done && task.priority >= 1 && task.priority <= 4 ? " high" : ""
                    }`}
                    aria-label={`Mark "${task.summary}" ${done ? "incomplete" : "complete"}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleToggle(task);
                    }}
                  >
                    {done && (
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2.5 6.2L5 8.7L9.5 3.5" />
                      </svg>
                    )}
                  </button>
                  <div className="task-row-body">
                    <div className="task-row-title">{task.summary}</div>
                    {cleanDesc && <div className="task-row-desc">{cleanDesc}</div>}
                    <div className="task-row-meta">
                      {due && (
                        <span className={`task-pill${!done && due.overdue ? " is-overdue" : ""}`}>
                          {due.text}
                        </span>
                      )}
                      {prio && (
                        <span className={`task-pill${prio === "High" ? " is-high" : ""}`}>
                          {prio}
                        </span>
                      )}
                      {rep && <span className="task-pill">{rep}</span>}
                      {progress.total > 0 && (
                        <span
                          className={`task-pill${progress.done === progress.total ? " is-complete" : ""}`}
                          title={`${progress.done} of ${progress.total} subtasks complete`}
                        >
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="2" y="2.5" width="12" height="11" rx="2" />
                            <path d="M5 8l2 2 4-4" />
                          </svg>
                          <span>{progress.done}/{progress.total}</span>
                        </span>
                      )}
                      {listInfo && (
                        <span className="task-pill">
                          <span className="tasks-dot" style={{ background: listInfo.colour }} />
                          {listInfo.name}
                        </span>
                      )}
                      {linked !== null && onOpenMessage && (
                        <button
                          type="button"
                          className="task-pill task-pill-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenMessage(linked);
                          }}
                        >
                          <Icon name="envelope" size={11} />
                          <span>Open Email</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
        )}
      </main>

      <aside className="tasks-inspector" aria-label="Task details">
        {!selectedTask ? (
          <div className="empty">
            <div className="empty-title">No task selected</div>
            <div className="empty-sub">Select a task to edit due date, time, repeat, notes, or list.</div>
          </div>
        ) : (
          <div className="tasks-insp-card">
            <div className="tasks-insp-hdr">
              <h3>Task Details</h3>
              <button
                type="button"
                className="btn"
                onClick={() => void handleToggle(selectedTask)}
              >
                {selectedTask.status === "COMPLETED" ? "Reopen" : "Complete"}
              </button>
            </div>

            <label className="tasks-field">
              <span>Title</span>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.currentTarget.value)}
              />
            </label>

            <label className="tasks-field">
              <span>Notes</span>
              <textarea
                rows={3}
                placeholder="Add notes…"
                value={editDesc}
                onChange={(e) => setEditDesc(e.currentTarget.value)}
              />
            </label>

            <div className="tasks-checklist-box" aria-label="Subtasks">
              <div className="tasks-checklist-hdr">
                <span>Subtasks</span>
                {editChecklist.length > 0 && (
                  <span className="tasks-checklist-count">
                    {editChecklist.filter((i) => i.done).length}/{editChecklist.length}
                  </span>
                )}
              </div>
              {editChecklist.length > 0 && (
                <ul className="tasks-checklist-list">
                  {editChecklist.map((item, idx) => (
                    <li key={`${item.id}-${idx}`} className={`tasks-checklist-item${item.done ? " is-done" : ""}`}>
                      <input
                        type="checkbox"
                        checked={item.done}
                        aria-label={`Mark subtask "${item.text}" ${item.done ? "incomplete" : "complete"}`}
                        onChange={() => {
                          const next = editChecklist.map((it, i) =>
                            i === idx ? { ...it, done: !it.done } : it,
                          );
                          void persistChecklist(next);
                        }}
                      />
                      <span className="tasks-checklist-text">{item.text}</span>
                      <button
                        type="button"
                        className="tasks-checklist-del"
                        aria-label={`Remove subtask "${item.text}"`}
                        onClick={() => {
                          const next = editChecklist.filter((_, i) => i !== idx);
                          void persistChecklist(next);
                        }}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="tasks-checklist-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  const text = newSubtaskText.trim();
                  if (!text) return;
                  const next: TaskChecklistItem[] = [
                    ...editChecklist,
                    { id: `cl-${Date.now()}`, text, done: false },
                  ];
                  setNewSubtaskText("");
                  void persistChecklist(next);
                }}
              >
                <input
                  type="text"
                  placeholder="+ Add subtask…"
                  value={newSubtaskText}
                  onChange={(e) => setNewSubtaskText(e.currentTarget.value)}
                />
              </form>
            </div>

            <div className="tasks-field-row">
              <label className="tasks-field">
                <span>Due Date</span>
                <input
                  type="date"
                  value={editDate}
                  onChange={(e) => setEditDate(e.currentTarget.value)}
                />
              </label>
              <label className="tasks-field">
                <span>Time</span>
                <input
                  type="time"
                  disabled={!editDate}
                  value={editTime}
                  onChange={(e) => setEditTime(e.currentTarget.value)}
                />
              </label>
            </div>
            {editDate && (
              <button
                type="button"
                className="tasks-link-btn"
                onClick={() => {
                  setEditDate("");
                  setEditTime("");
                }}
              >
                Clear due date
              </button>
            )}
            {selectedTask.status !== "COMPLETED" && (
              <div className="tasks-snooze-row" aria-label="Quick reschedule">
                <span className="tasks-snooze-lbl">Reschedule</span>
                {(["1h", "tonight", "tomorrow", "next_week"] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="tasks-chip"
                    onClick={() => void handleQuickSnooze(preset)}
                  >
                    {snoozePresetLabel(preset)}
                  </button>
                ))}
              </div>
            )}

            <div className="tasks-field-row">
              <label className="tasks-field">
                <span>Priority</span>
                <select
                  value={editPriority}
                  onChange={(e) => setEditPriority(Number(e.currentTarget.value))}
                >
                  <option value={0}>None</option>
                  <option value={1}>High</option>
                  <option value={5}>Medium</option>
                  <option value={9}>Low</option>
                </select>
              </label>
              <label className="tasks-field">
                <span>Repeat</span>
                <select
                  value={editRepeat}
                  onChange={(e) => setEditRepeat(e.currentTarget.value)}
                >
                  <option value="">Never</option>
                  <option value="FREQ=DAILY">Daily</option>
                  <option value="FREQ=WEEKLY">Weekly</option>
                  <option value="FREQ=MONTHLY">Monthly</option>
                  <option value="FREQ=YEARLY">Yearly</option>
                </select>
              </label>
            </div>

            <label className="tasks-field">
              <span>List</span>
              <select
                value={editListId}
                onChange={(e) => setEditListId(e.currentTarget.value)}
              >
                <option value="">Local (On My Computer)</option>
                {lists.map((l) => (
                  <option key={l.id} value={String(l.id)}>
                    {l.name} ({l.accountLabel})
                  </option>
                ))}
              </select>
            </label>

            {extractLinkedMessageId(selectedTask.description) !== null && onOpenMessage && (
              <div className="tasks-linked-email">
                <span>Linked to an email</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onOpenMessage(extractLinkedMessageId(selectedTask.description)!)}
                >
                  <Icon name="envelope" size={13} />
                  <span>Open Email</span>
                </button>
              </div>
            )}

            <div className="tasks-insp-foot">
              <button
                type="button"
                className="btn danger"
                onClick={() => void handleDelete(selectedTask.id)}
              >
                Delete
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void handleDuplicateTask()}
              >
                Duplicate
              </button>
              {onScheduleTask && (
                <button
                  type="button"
                  className="btn"
                  title="Time-block this task on Calendar"
                  onClick={() => onScheduleTask(selectedTask)}
                >
                  Schedule
                </button>
              )}
              <button
                type="button"
                className="btn primary"
                disabled={saving || !editTitle.trim()}
                onClick={() => void handleSaveDetail()}
              >
                {saving ? "Saving…" : "Save Changes"}
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

export default TasksView;
