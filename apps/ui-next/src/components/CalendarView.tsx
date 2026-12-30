import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalendarInfo } from "../ipc/CalendarInfo";
import type { EventOccurrence } from "../ipc/EventOccurrence";
import type { ParsedEventPreview } from "../ipc/ParsedEventPreview";
import {
  amalgativeGetConfig,
  amalgativeListChatRooms,
  amalgativePostChatMessage,
  createCalendar,
  createMicrosoftGraphEvent,
  deleteCalendar,
  deleteCalendarEvent,
  deleteEventOccurrence,
  editEventOccurrence,
  exportCalendarIcs,
  importCalendarIcs,
  listTasks,
  loadCalendars,
  loadOccurrences,
  openExternalUrl,
  parseNaturalEventText,
  pickLocalPath,
  saveCalendarEvent,
  saveDavSource,
  saveTask,
  sendEventInvites,
  setCalendarVisible,
  suggestRecipients,
  syncAllDavSources,
  syncDavSourceNow,
  toggleTaskComplete,
  updateCalendar,
  type AmalgativeChatRoomDto,
  type TaskDto,
} from "../lib/store";
import { buildVideoCallUrl, extractMeetingUrl, getVideoProviderPref } from "../lib/videoCall";
import {
  COMMON_TIMEZONES,
  getCalendarEventTemplatesPref,
  getSecondaryTzPref,
  getShowCalendarTasksPref,
  getWorkingHoursPref,
  type WorkingHoursPref,
  getWeekStartDayPref,
  type WeekStartDay,
  getHideWeekendsPref,
  setHideWeekendsPref,
  setCalendarEventTemplatesPref,
  setSecondaryTzPref,
  setShowCalendarTasksPref,
  type CalendarEventTemplate,
} from "../lib/prefs";
import type { RecipientSuggestion } from "../ipc/RecipientSuggestion";
import { Icon } from "./Icon";

const CAL_COLOURS = ["#3478F6", "#AF52DE", "#FF2D55", "#FF9500", "#28CD41"] as const;
const HOUR_START = 0;
const HOUR_COUNT = 24; // full 00:00 .. 23:00 scrollable day
const HOUR_PX = 44;

export type CalendarSpan = "day" | "week" | "month" | "year" | "agenda";

export interface CalendarEventSeed {
  readonly summary: string;
  readonly description: string;
  readonly attendees: readonly string[];
  readonly startUtc?: number;
  readonly endUtc?: number;
}

interface EventDraft {
  id: number | null;
  calendarId: number;
  summary: string;
  location: string;
  description: string;
  startLocal: string;
  endLocal: string;
  isAllDay: boolean;
  rrule: string;
  alarmOffsetSecs: number | null;
  readOnly: boolean;
  attendees: string[];
  sendInvites: boolean;
  isRecurringSeries: boolean;
  isOverride: boolean;
  origStartUtc: number;
  tzid: string;
}

function toLocalInputValue(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInputValue(val: string): number {
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function effectiveRangeSec(o: EventOccurrence): [number, number] {
  const rawStart = Number(o.startUtc);
  const rawEnd = Number(o.endUtc);
  if (!o.isAllDay) return [rawStart, rawEnd];
  const s = new Date(rawStart * 1000);
  const e = new Date(rawEnd * 1000);
  const localStart = new Date(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate());
  const candidateEnd = new Date(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate());
  const localEnd = candidateEnd.getTime() > localStart.getTime() ? candidateEnd : addDays(localStart, 1);
  return [Math.floor(localStart.getTime() / 1000), Math.floor(localEnd.getTime() / 1000)];
}

function effectiveStartDate(o: EventOccurrence): Date {
  return new Date(effectiveRangeSec(o)[0] * 1000);
}

function addDays(d: Date, n: number): Date {
  const copy = new Date(d.getTime());
  copy.setDate(copy.getDate() + n);
  return copy;
}

function dayOffset(dow: number, weekStart: WeekStartDay): number {
  return (dow - weekStart + 7) % 7;
}

function computeWindow(
  anchor: Date,
  span: CalendarSpan,
  weekStart: WeekStartDay = 0,
): { start: Date; end: Date } {
  const base = startOfDay(anchor);
  if (span === "day") {
    return { start: base, end: addDays(base, 1) };
  }
  if (span === "week") {
    const start = addDays(base, -dayOffset(base.getDay(), weekStart));
    return { start, end: addDays(start, 7) };
  }
  if (span === "month") {
    const first = new Date(base.getFullYear(), base.getMonth(), 1);
    const start = addDays(first, -dayOffset(first.getDay(), weekStart));
    return { start, end: addDays(start, 42) };
  }
  if (span === "agenda") {
    return { start: addDays(base, -14), end: addDays(base, 90) };
  }
  const yStart = new Date(base.getFullYear(), 0, 1);
  const yEnd = new Date(base.getFullYear() + 1, 0, 1);
  return { start: yStart, end: yEnd };
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatTimeShort(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

interface PositionedEvent {
  readonly occ: EventOccurrence;
  readonly startMins: number;
  readonly endMins: number;
  readonly col: number;
  colCount: number;
}

function layoutDayEvents(timedOccs: readonly EventOccurrence[]): PositionedEvent[] {
  const items: PositionedEvent[] = timedOccs.map((o) => {
    const sd = new Date(Number(o.startUtc) * 1000);
    const ed = new Date(Number(o.endUtc) * 1000);
    const startMins = sd.getHours() * 60 + sd.getMinutes();
    const rawEndMins = ed.getHours() * 60 + ed.getMinutes();
    const endMins =
      Number(o.endUtc) > Number(o.startUtc) && rawEndMins > startMins
        ? rawEndMins
        : startMins + 60;
    const clampedStart = Math.max(
      HOUR_START * 60,
      Math.min((HOUR_START + HOUR_COUNT) * 60 - 30, startMins),
    );
    const clampedEnd = Math.min(
      (HOUR_START + HOUR_COUNT) * 60,
      Math.max(clampedStart + 30, endMins),
    );
    return { occ: o, startMins: clampedStart, endMins: clampedEnd, col: 0, colCount: 1 };
  });
  items.sort((a, b) => a.startMins - b.startMins || b.endMins - a.endMins);

  let cluster: PositionedEvent[] = [];
  let clusterEnd = -1;
  const colEnds: number[] = [];

  const flushCluster = () => {
    const maxCols = Math.max(1, colEnds.length);
    for (const c of cluster) c.colCount = maxCols;
    cluster = [];
    colEnds.length = 0;
  };

  for (const item of items) {
    if (cluster.length > 0 && item.startMins >= clusterEnd) {
      flushCluster();
    }
    let assigned = colEnds.findIndex((end) => end <= item.startMins);
    if (assigned === -1) {
      assigned = colEnds.length;
      colEnds.push(item.endMins);
    } else {
      colEnds[assigned] = item.endMins;
    }
    (item as { col: number }).col = assigned;
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMins);
  }
  if (cluster.length > 0) flushCluster();
  return items;
}

function buildEventIcs(draft: EventDraft): string {
  const fmt = (unixSec: number): string => {
    const d = new Date(unixSec * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return (
      `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
      `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`
    );
  };
  const esc = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  const startUtc = fromLocalInputValue(draft.startLocal);
  const endUtc = Math.max(startUtc + 1800, fromLocalInputValue(draft.endLocal));
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Amalgative Mail//Calendar//EN",
    "BEGIN:VEVENT",
    `UID:lm-ev-${draft.id ?? Date.now()}@amalgative.local`,
    `DTSTAMP:${fmt(Math.floor(Date.now() / 1000))}`,
    `DTSTART:${fmt(startUtc)}`,
    `DTEND:${fmt(endUtc)}`,
    `SUMMARY:${esc(draft.summary.trim() || "Event")}`,
    ...(draft.location.trim() ? [`LOCATION:${esc(draft.location.trim())}`] : []),
    ...(draft.description.trim() ? [`DESCRIPTION:${esc(draft.description.trim())}`] : []),
    ...(draft.rrule.trim() ? [`RRULE:${draft.rrule.trim().replace(/^RRULE:/i, "")}`] : []),
    ...(draft.alarmOffsetSecs !== null
      ? [
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "DESCRIPTION:Reminder",
          `TRIGGER:-PT${Math.max(0, Math.round(draft.alarmOffsetSecs / 60))}M`,
          "END:VALARM",
        ]
      : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.join("\r\n") + "\r\n";
}

export function CalendarView({
  span,
  onSpanChange,
  anchor,
  onAnchorChange,
  searchQuery = "",
  newEventTick = 0,
  onConsumedNewEvent,
  pendingImportIcsPath = null,
  onConsumedImportIcs,
  pendingEventSeed = null,
  onConsumedEventSeed,
  pendingFocusEventId = null,
  onConsumedFocusEvent,
  showRail = true,
  onOpenContacts,
  onOpenTasks,
  onEmailEvent,
  onTasksChanged,
  refreshTick,
}: {
  readonly span: CalendarSpan;
  readonly onSpanChange: (span: CalendarSpan) => void;
  readonly anchor: Date;
  readonly onAnchorChange: (d: Date) => void;
  readonly searchQuery?: string;
  readonly newEventTick?: number;
  readonly onConsumedNewEvent?: () => void;
  readonly pendingImportIcsPath?: string | null;
  readonly onConsumedImportIcs?: () => void;
  readonly pendingEventSeed?: CalendarEventSeed | null;
  readonly onConsumedEventSeed?: () => void;
  readonly pendingFocusEventId?: number | null;
  readonly onConsumedFocusEvent?: () => void;
  readonly showRail?: boolean;
  readonly onOpenContacts?: () => void;
  readonly onOpenTasks?: () => void;
  readonly onEmailEvent?: (opts: {
    readonly to: readonly string[];
    readonly subject: string;
    readonly body: string;
  }) => void;
  readonly onTasksChanged?: () => void;
  readonly refreshTick?: number;
}) {
  const setSpan = onSpanChange;
  const setAnchor = onAnchorChange;
  const [amConnected, setAmConnected] = useState(false);
  const [calChatOpen, setCalChatOpen] = useState(false);
  const [calChatRooms, setCalChatRooms] = useState<readonly AmalgativeChatRoomDto[]>([]);
  const [calChatRoomId, setCalChatRoomId] = useState("");
  const [calChatBusy, setCalChatBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void amalgativeGetConfig()
      .then((c) => {
        if (live) setAmConnected(Boolean(c?.connected));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [refreshTick]);
  const [calendars, setCalendars] = useState<readonly CalendarInfo[]>([]);
  const [collapsedCalGroups, setCollapsedCalGroups] = useState<ReadonlySet<string>>(() => {
    try {
      const raw = localStorage.getItem("lm-mail:cal-collapsed-groups");
      const arr = raw ? (JSON.parse(raw) as unknown) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  });
  const toggleCalGroupCollapsed = useCallback((label: string) => {
    setCollapsedCalGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      try {
        localStorage.setItem("lm-mail:cal-collapsed-groups", JSON.stringify([...next]));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const calendarGroups = useMemo(() => {
    const map = new Map<string, CalendarInfo[]>();
    for (const c of calendars) {
      const key = (c.accountLabel || "On My Computer").trim() || "On My Computer";
      const list = map.get(key) ?? [];
      list.push(c);
      map.set(key, list);
    }
    const rank = (label: string) => {
      if (label === "On My Computer") return 1;
      if (label === "Subscriptions") return 2;
      return 0;
    };
    return [...map.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
      .map(([label, items]) => ({ label, items }));
  }, [calendars]);
  const [occurrences, setOccurrences] = useState<readonly EventOccurrence[]>([]);
  const [calTasks, setCalTasks] = useState<readonly TaskDto[]>([]);
  const [showCalTasks, setShowCalTasks] = useState<boolean>(() => getShowCalendarTasksPref());
  const [agendaDays, setAgendaDays] = useState<7 | 30 | 90>(30);
  const [nowTick, setNowTick] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Math.floor(Date.now() / 1000)), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [workHours, setWorkHours] = useState<WorkingHoursPref>(() => getWorkingHoursPref());
  const [weekStart, setWeekStart] = useState<WeekStartDay>(() => getWeekStartDayPref());
  const [hideWeekends, setHideWeekends] = useState<boolean>(() => getHideWeekendsPref());
  useEffect(() => {
    const sync = () => setWorkHours(getWorkingHoursPref());
    const syncWs = () => setWeekStart(getWeekStartDayPref());
    const syncHw = () => setHideWeekends(getHideWeekendsPref());
    window.addEventListener("lm-working-hours-changed", sync);
    window.addEventListener("lm-week-start-changed", syncWs);
    window.addEventListener("lm-hide-weekends-changed", syncHw);
    return () => {
      window.removeEventListener("lm-working-hours-changed", sync);
      window.removeEventListener("lm-week-start-changed", syncWs);
      window.removeEventListener("lm-hide-weekends-changed", syncHw);
    };
  }, []);
  const [addingCal, setAddingCal] = useState(false);
  const [subscribingCal, setSubscribingCal] = useState(false);
  const [subCalUrl, setSubCalUrl] = useState("");
  const [subCalName, setSubCalName] = useState("");
  const [subCalBusy, setSubCalBusy] = useState(false);
  const [copyCalId, setCopyCalId] = useState("");
  const [goDateOpen, setGoDateOpen] = useState(false);
  const [goDateValue, setGoDateValue] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const goDateInputRef = useRef<HTMLInputElement | null>(null);
  const [calTemplates, setCalTemplates] = useState<CalendarEventTemplate[]>(() =>
    getCalendarEventTemplatesPref(),
  );
  const [manageTplsOpen, setManageTplsOpen] = useState(false);
  const [newCalName, setNewCalName] = useState("");
  const [newCalColour, setNewCalColour] = useState<string>(CAL_COLOURS[0]);
  const [editingCalId, setEditingCalId] = useState<number | null>(null);
  const [editCalName, setEditCalName] = useState("");
  const [editCalColour, setEditCalColour] = useState<string>(CAL_COLOURS[0]);
  const [confirmDeleteCalId, setConfirmDeleteCalId] = useState<number | null>(null);
  const [calNotice, setCalNotice] = useState<string | null>(null);
  const [nlText, setNlText] = useState("");
  const [nlPreview, setNlPreview] = useState<ParsedEventPreview | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [busyBarOpen, setBusyBarOpen] = useState(false);
  const [tzPlannerOpen, setTzPlannerOpen] = useState(false);
  const quickAddInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (quickAddOpen) {
      window.setTimeout(() => quickAddInputRef.current?.focus(), 0);
    }
  }, [quickAddOpen]);
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [eventModalState, setEventModalState] = useState<"normal" | "minimised" | "maximised">(
    "normal",
  );
  const [inviteInput, setInviteInput] = useState("");
  const [inviteSuggestions, setInviteSuggestions] = useState<readonly RecipientSuggestion[]>([]);
  const [seriesScope, setSeriesScope] = useState<"this" | "all">("this");
  const [confirmRecurringDelete, setConfirmRecurringDelete] = useState(false);
  const [secondaryTz, setSecondaryTz] = useState<string>(() => getSecondaryTzPref());
  const [statusError, setStatusError] = useState<string | null>(null);
  const dragOccRef = useRef<EventOccurrence | null>(null);
  const dragTaskRef = useRef<TaskDto | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [upcomingOccs, setUpcomingOccs] = useState<readonly EventOccurrence[]>([]);
  const [miniMonthOccs, setMiniMonthOccs] = useState<readonly EventOccurrence[]>([]);
  const timeScrollRef = useRef<HTMLDivElement | null>(null);
  const wheelLockRef = useRef(0);
  const [resizingState, setResizingState] = useState<{
    key: string;
    occ: EventOccurrence;
    startY: number;
    origEndUtc: number;
    previewEndUtc: number;
  } | null>(null);
  const [dragCreate, setDragCreate] = useState<{
    day: Date;
    dayKey: string;
    startY: number;
    anchorMins: number;
    currentMins: number;
    moved: boolean;
  } | null>(null);
  const dragCreateRef = useRef(dragCreate);
  dragCreateRef.current = dragCreate;

  const win = useMemo(() => computeWindow(anchor, span, weekStart), [anchor, span, weekStart]);
  const miniYear = anchor.getFullYear();
  const miniMonth = anchor.getMonth();
  const miniWin = useMemo(() => {
    const first = new Date(miniYear, miniMonth, 1);
    const start = addDays(first, -dayOffset(first.getDay(), weekStart));
    return { start, end: addDays(start, 42) };
  }, [miniYear, miniMonth, weekStart]);

  const reload = useCallback(async () => {
    const startSec = Math.floor(win.start.getTime() / 1000);
    const endSec = Math.floor(win.end.getTime() / 1000);
    const miniStartSec = Math.floor(miniWin.start.getTime() / 1000);
    const miniEndSec = Math.floor(miniWin.end.getTime() / 1000);
    const sameAsMonth = startSec === miniStartSec && endSec === miniEndSec;
    const upStart = Math.floor(startOfDay(new Date()).getTime() / 1000);
    const upEnd = Math.floor(addDays(startOfDay(new Date()), 14).getTime() / 1000);
    const [cals, occs, miniOccs, up, taskRows] = await Promise.all([
      loadCalendars(),
      loadOccurrences(startSec, endSec),
      sameAsMonth ? Promise.resolve(null) : loadOccurrences(miniStartSec, miniEndSec),
      loadOccurrences(upStart, upEnd),
      listTasks(true).catch(() => null),
    ]);
    if (cals) setCalendars(cals);
    if (occs) setOccurrences(occs);
    if (sameAsMonth && occs) setMiniMonthOccs(occs);
    else if (miniOccs) setMiniMonthOccs(miniOccs);
    if (up) setUpcomingOccs(up);
    if (taskRows) setCalTasks(taskRows);
  }, [win, miniWin]);

  const scheduledTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return calTasks.filter((t) => {
      if (t.dueUtc === null) return false;
      if (q && !t.summary.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [calTasks, searchQuery]);

  const scheduledActiveTaskCount = useMemo(
    () =>
      calTasks.filter(
        (t) => t.dueUtc !== null && t.status !== "COMPLETED" && t.status !== "CANCELLED",
      ).length,
    [calTasks],
  );

  const tasksForDay = useCallback(
    (d: Date): TaskDto[] => {
      if (!showCalTasks) return [];
      const dayIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate(),
      ).padStart(2, "0")}`;
      return scheduledTasks.filter((t) => {
        if (t.dueUtc === null) return false;
        const dt = new Date(t.dueUtc * 1000);
        const taskIso = t.isAllDay
          ? dt.toISOString().slice(0, 10)
          : `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
              dt.getDate(),
            ).padStart(2, "0")}`;
        return taskIso === dayIso;
      });
    },
    [showCalTasks, scheduledTasks],
  );

  const rescheduleTask = useCallback(
    async (task: TaskDto, targetDay: Date, targetHour: number | null) => {
      setStatusError(null);
      let dueUtc: number;
      let isAllDay: boolean;
      if (targetHour !== null) {
        const dt = new Date(
          targetDay.getFullYear(),
          targetDay.getMonth(),
          targetDay.getDate(),
          targetHour,
          0,
          0,
        );
        dueUtc = Math.floor(dt.getTime() / 1000);
        isAllDay = false;
      } else if (task.isAllDay || task.dueUtc === null) {
        const iso = `${targetDay.getFullYear()}-${String(targetDay.getMonth() + 1).padStart(
          2,
          "0",
        )}-${String(targetDay.getDate()).padStart(2, "0")}`;
        dueUtc = Math.floor(new Date(`${iso}T00:00:00Z`).getTime() / 1000);
        isAllDay = true;
      } else {
        const orig = new Date(task.dueUtc * 1000);
        const dt = new Date(
          targetDay.getFullYear(),
          targetDay.getMonth(),
          targetDay.getDate(),
          orig.getHours(),
          orig.getMinutes(),
          0,
        );
        dueUtc = Math.floor(dt.getTime() / 1000);
        isAllDay = false;
      }
      try {
        await saveTask({
          id: task.id,
          calendarId: task.calendarId,
          summary: task.summary,
          description: task.description,
          status: task.status,
          priority: task.priority,
          dueUtc,
          isAllDay,
          rrule: task.rrule,
        });
        setCalNotice(`Moved task "${task.summary}".`);
        await reload();
        onTasksChanged?.();
      } catch (e) {
        setStatusError(String(e));
      }
    },
    [reload, onTasksChanged],
  );

  const handleToggleCalTask = useCallback(
    async (task: TaskDto) => {
      setStatusError(null);
      try {
        await toggleTaskComplete(task.id, task.status !== "COMPLETED");
        await reload();
        onTasksChanged?.();
      } catch (e) {
        setStatusError(String(e));
      }
    },
    [reload, onTasksChanged],
  );

  useEffect(() => {
    if (span !== "day" && span !== "week") return;
    const el = timeScrollRef.current;
    if (!el) return;
    const now = new Date();
    const targetHour = Math.max(0, Math.min(18, now.getHours() >= 7 ? now.getHours() - 1 : 8));
    el.scrollTop = targetHour * HOUR_PX;
  }, [span]);

  useEffect(() => {
    if (!resizingState) return;
    const onMove = (e: PointerEvent) => {
      const dy = e.clientY - resizingState.startY;
      const deltaSteps = Math.round(dy / (HOUR_PX / 4)); // 15-minute snaps
      const minEnd = Number(resizingState.occ.startUtc) + 15 * 60;
      const dayStart = startOfDay(new Date(Number(resizingState.occ.startUtc) * 1000));
      const maxEnd = Math.floor(addDays(dayStart, 1).getTime() / 1000);
      const nextEnd = Math.max(minEnd, Math.min(maxEnd, resizingState.origEndUtc + deltaSteps * 15 * 60));
      setResizingState((prev) => (prev ? { ...prev, previewEndUtc: nextEnd } : null));
    };
    const onUp = () => {
      const current = resizingState;
      setResizingState(null);
      if (current.previewEndUtc !== current.origEndUtc) {
        void saveCalendarEvent({
          id: Number(current.occ.eventId),
          calendarId: Number(current.occ.calendarId),
          summary: current.occ.summary,
          location: current.occ.location,
          description: current.occ.description,
          startUtc: Number(current.occ.startUtc),
          endUtc: current.previewEndUtc,
          tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
          isAllDay: current.occ.isAllDay,
          rrule: current.occ.rrule,
          alarmOffsetSecs:
            current.occ.alarmOffsetSecs !== null && current.occ.alarmOffsetSecs !== undefined
              ? Number(current.occ.alarmOffsetSecs)
              : null,
        })
          .then(reload)
          .catch((e) => setStatusError(String(e)));
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [resizingState, reload]);

  useEffect(() => {
    void reload();
  }, [reload, refreshTick]);

  useEffect(() => {
    const q = nlText.trim();
    if (!q) {
      setNlPreview(null);
      return;
    }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const t = setTimeout(() => {
      void parseNaturalEventText(q, tz).then((p) => setNlPreview(p));
    }, 180);
    return () => clearTimeout(t);
  }, [nlText]);

  const defaultWritableCalId = useMemo(
    () => Number(calendars.find((c) => !c.readOnly)?.id ?? calendars[0]?.id ?? 1),
    [calendars],
  );

  const visibleOccurrences = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return occurrences;
    const calNameById = new Map(calendars.map((c) => [Number(c.id), c.name.toLowerCase()]));
    return occurrences.filter(
      (o) =>
        o.summary.toLowerCase().includes(q) ||
        (o.location ?? "").toLowerCase().includes(q) ||
        (calNameById.get(Number(o.calendarId)) ?? "").includes(q),
    );
  }, [occurrences, calendars, searchQuery]);

  const yearDayEvents = useMemo(() => {
    const map = new Map<string, { colours: string[]; titles: string[] }>();
    if (span !== "year") return map;
    const yr = anchor.getFullYear();
    for (const o of visibleOccurrences) {
      const [sSec, eSec] = effectiveRangeSec(o);
      const s = new Date(sSec * 1000);
      const rawEnd = new Date(eSec * 1000);
      const startDay = startOfDay(s);
      const endDay = o.isAllDay
        ? addDays(rawEnd, -1)
        : startOfDay(rawEnd);
      const lastDay = endDay.getTime() >= startDay.getTime() ? endDay : startDay;
      for (
        let cur = new Date(Math.max(startDay.getTime(), new Date(yr, 0, 1).getTime()));
        cur.getTime() <= Math.min(lastDay.getTime(), new Date(yr, 11, 31).getTime());
        cur = addDays(cur, 1)
      ) {
        const key = `${cur.getFullYear()}-${cur.getMonth()}-${cur.getDate()}`;
        let entry = map.get(key);
        if (!entry) {
          entry = { colours: [], titles: [] };
          map.set(key, entry);
        }
        if (!entry.colours.includes(o.calendarColour) && entry.colours.length < 3) {
          entry.colours.push(o.calendarColour);
        }
        entry.titles.push(o.summary);
      }
    }
    return map;
  }, [visibleOccurrences, span, anchor]);

  const createFromNl = useCallback(async () => {
    if (!nlPreview) return;
    setStatusError(null);
    try {
      await saveCalendarEvent({
        id: null,
        calendarId: defaultWritableCalId,
        summary: nlPreview.title,
        description: null,
        location: nlPreview.location,
        startUtc: Number(nlPreview.startUtc),
        endUtc: Number(nlPreview.endUtc),
        tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        isAllDay: nlPreview.isAllDay,
        rrule: nlPreview.rrule,
        alarmOffsetSecs: nlPreview.alarmOffsetSecs !== null ? Number(nlPreview.alarmOffsetSecs) : 900,
      });
      setNlText("");
      setNlPreview(null);
      await reload();
    } catch (e) {
      setStatusError(String(e));
    }
  }, [nlPreview, defaultWritableCalId, reload]);

  const openNewEvent = useCallback(
    (day?: Date, hour = 9) => {
      const base = day ?? anchor;
      const startSec = Math.floor(
        new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, 0, 0).getTime() / 1000,
      );
      setEventDraft({
        id: null,
        calendarId: defaultWritableCalId,
        summary: "",
        location: "",
        description: "",
        startLocal: toLocalInputValue(startSec),
        endLocal: toLocalInputValue(startSec + 3600),
        isAllDay: false,
        rrule: "",
        alarmOffsetSecs: 900,
        readOnly: false,
        attendees: [],
        sendInvites: true,
        isRecurringSeries: false,
        isOverride: false,
        origStartUtc: startSec,
        tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      });
      setInviteInput("");
      setInviteSuggestions([]);
      setSeriesScope("all");
      setConfirmRecurringDelete(false);
    },
    [anchor, defaultWritableCalId],
  );

  useEffect(() => {
    if (!dragCreate) return;
    const onMove = (e: PointerEvent) => {
      setDragCreate((cur) => {
        if (!cur) return cur;
        const deltaPx = e.clientY - cur.startY;
        const moved = cur.moved || Math.abs(deltaPx) >= 8;
        const deltaSteps = Math.round((deltaPx / HOUR_PX) * 4);
        const nextMins = Math.max(0, Math.min(24 * 60, cur.anchorMins + deltaSteps * 15));
        return { ...cur, currentMins: nextMins, moved };
      });
    };
    const onUp = () => {
      const cur = dragCreateRef.current;
      setDragCreate(null);
      if (!cur) return;
      const base = startOfDay(cur.day);
      let startMins = Math.min(cur.anchorMins, cur.currentMins);
      let endMins = Math.max(cur.anchorMins, cur.currentMins);
      if (!cur.moved || endMins - startMins < 15) {
        startMins = Math.floor(cur.anchorMins / 60) * 60;
        endMins = Math.min(24 * 60, startMins + 60);
      }
      const startSec = Math.floor(base.getTime() / 1000) + startMins * 60;
      const endSec = Math.floor(base.getTime() / 1000) + endMins * 60;
      setNlText("");
      setNlPreview(null);
      setEventModalState("normal");
      setEventDraft({
        id: null,
        calendarId: defaultWritableCalId,
        summary: "",
        location: "",
        description: "",
        startLocal: toLocalInputValue(startSec),
        endLocal: toLocalInputValue(endSec),
        isAllDay: false,
        rrule: "",
        alarmOffsetSecs: 900,
        readOnly: false,
        attendees: [],
        sendInvites: true,
        isRecurringSeries: false,
        isOverride: false,
        origStartUtc: startSec,
        tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      });
      setInviteInput("");
      setInviteSuggestions([]);
      setSeriesScope("all");
      setConfirmRecurringDelete(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [Boolean(dragCreate), defaultWritableCalId]);

  const openOccurrence = useCallback(
    (occ: EventOccurrence) => {
      if (occ.contactId !== null) {
        onOpenContacts?.();
        return;
      }
      const [effStart, effEnd] = effectiveRangeSec(occ);
      setEventDraft({
        id: Number(occ.eventId),
        calendarId: Number(occ.calendarId),
        summary: occ.summary,
        location: occ.location ?? "",
        description: occ.description ?? "",
        startLocal: toLocalInputValue(effStart),
        endLocal: toLocalInputValue(effEnd),
        isAllDay: occ.isAllDay,
        rrule: occ.rrule ?? "",
        alarmOffsetSecs:
          occ.alarmOffsetSecs !== null && occ.alarmOffsetSecs !== undefined
            ? Number(occ.alarmOffsetSecs)
            : null,
        readOnly: occ.readOnly,
        attendees: [...(occ.attendees ?? [])],
        sendInvites: false,
        isRecurringSeries: Boolean(occ.isRecurring && !occ.isOverride),
        isOverride: Boolean(occ.isOverride),
        origStartUtc: Number(occ.startUtc),
        tzid: occ.tzid ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
      });
      setInviteInput("");
      setInviteSuggestions([]);
      setSeriesScope(occ.isRecurring && !occ.isOverride ? "this" : "all");
      setConfirmRecurringDelete(false);
    },
    [onOpenContacts],
  );

  useEffect(() => {
    const q = inviteInput.trim();
    if (!q || !eventDraft) {
      setInviteSuggestions([]);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      void suggestRecipients(q, null, 6).then((list) => {
        if (live) setInviteSuggestions(list ?? []);
      });
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [inviteInput, eventDraft]);

  const addInvitee = useCallback((raw: string) => {
    const email = raw.trim().toLowerCase();
    if (!email || !email.includes("@")) return;
    setEventDraft((prev) => {
      if (!prev || prev.attendees.includes(email)) return prev;
      return { ...prev, attendees: [...prev.attendees, email] };
    });
    setInviteInput("");
    setInviteSuggestions([]);
  }, []);

  const commitEventDraft = useCallback(async () => {
    if (!eventDraft || eventDraft.readOnly) return;
    setStatusError(null);
    const pendingEmail = inviteInput.trim().toLowerCase();
    const mergedAttendees =
      pendingEmail && pendingEmail.includes("@") && !eventDraft.attendees.includes(pendingEmail)
        ? [...eventDraft.attendees, pendingEmail]
        : eventDraft.attendees;
    const startLocalSec = fromLocalInputValue(eventDraft.startLocal);
    const endLocalSec = fromLocalInputValue(eventDraft.endLocal);
    let payloadStartUtc = startLocalSec;
    let payloadEndUtc = endLocalSec;
    if (eventDraft.isAllDay) {
      const sd = new Date(startLocalSec * 1000);
      const ed = new Date(endLocalSec * 1000);
      payloadStartUtc = Math.floor(Date.UTC(sd.getFullYear(), sd.getMonth(), sd.getDate()) / 1000);
      const candidateEnd = Math.floor(Date.UTC(ed.getFullYear(), ed.getMonth(), ed.getDate()) / 1000);
      payloadEndUtc = Math.max(payloadStartUtc + 86_400, candidateEnd);
    }
    const payload = {
      id: eventDraft.id,
      calendarId: eventDraft.calendarId,
      summary: eventDraft.summary,
      description: eventDraft.description.trim() || null,
      location: eventDraft.location.trim() || null,
      startUtc: payloadStartUtc,
      endUtc: payloadEndUtc,
      tzid: eventDraft.tzid || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      isAllDay: eventDraft.isAllDay,
      rrule: eventDraft.rrule.trim() || null,
      alarmOffsetSecs: eventDraft.alarmOffsetSecs,
      attendees: mergedAttendees,
    };
    try {
      const targetCal = calendars.find((c) => Number(c.id) === Number(payload.calendarId));
      const graphMatch = targetCal?.uuid?.match(/^msgraph-cal-(\d+)$/);
      if (eventDraft.id === null && graphMatch) {
        await createMicrosoftGraphEvent({
          accountId: Number(graphMatch[1]),
          summary: payload.summary,
          description: payload.description ?? "",
          location: payload.location ?? "",
          dtstartUtc: payload.startUtc,
          dtendUtc: payload.endUtc,
          isAllDay: payload.isAllDay,
        });
        setCalNotice("Created event in Exchange via Microsoft Graph.");
        setInviteInput("");
        setEventDraft(null);
        setConfirmRecurringDelete(false);
        await reload();
        return;
      }
      const savedId =
        eventDraft.id !== null && eventDraft.isRecurringSeries && seriesScope === "this"
          ? await editEventOccurrence(eventDraft.id, eventDraft.origStartUtc, {
              ...payload,
              id: null,
              rrule: null,
            })
          : await saveCalendarEvent(payload);
      if (eventDraft.sendInvites && mergedAttendees.length > 0) {
        const count = await sendEventInvites(savedId);
        setCalNotice(`Queued ${String(count)} calendar invite(s).`);
      }
      setInviteInput("");
      setEventDraft(null);
      setConfirmRecurringDelete(false);
      await reload();
    } catch (e) {
      setStatusError(String(e));
    }
  }, [eventDraft, inviteInput, seriesScope, calendars, reload]);

  const removeEventDraft = useCallback(
    async (scope: "this" | "all" = "all") => {
      if (!eventDraft?.id || eventDraft.readOnly) return;
      setStatusError(null);
      try {
        if (eventDraft.isRecurringSeries && scope === "this") {
          await deleteEventOccurrence(eventDraft.id, eventDraft.origStartUtc);
        } else {
          await deleteCalendarEvent(eventDraft.id);
        }
        setEventDraft(null);
        setConfirmRecurringDelete(false);
        await reload();
      } catch (e) {
        setStatusError(String(e));
      }
    },
    [eventDraft, reload],
  );

  const rescheduleOccurrence = useCallback(
    async (occ: EventOccurrence, targetDay: Date, targetHour: number | null) => {
      if (occ.readOnly || occ.contactId !== null) return;
      const oldStartSec = Number(occ.startUtc);
      const oldEndSec = Number(occ.endUtc);
      const durationSec = Math.max(1800, oldEndSec > oldStartSec ? oldEndSec - oldStartSec : 3600);
      const oldStart = new Date(oldStartSec * 1000);
      let newStart: Date;
      if (occ.isAllDay) {
        newStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, 0, 0);
      } else if (targetHour !== null) {
        newStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), targetHour, 0, 0);
      } else {
        newStart = new Date(
          targetDay.getFullYear(),
          targetDay.getMonth(),
          targetDay.getDate(),
          oldStart.getHours(),
          oldStart.getMinutes(),
          0,
        );
      }
      const newStartUtc = Math.floor(newStart.getTime() / 1000);
      if (newStartUtc === oldStartSec) return;
      setStatusError(null);
      try {
        await saveCalendarEvent({
          id: Number(occ.eventId),
          calendarId: Number(occ.calendarId),
          summary: occ.summary,
          description: occ.description ?? null,
          location: occ.location ?? null,
          startUtc: newStartUtc,
          endUtc: newStartUtc + durationSec,
          tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          isAllDay: occ.isAllDay,
          rrule: occ.rrule ?? null,
          alarmOffsetSecs:
            occ.alarmOffsetSecs !== null && occ.alarmOffsetSecs !== undefined
              ? Number(occ.alarmOffsetSecs)
              : null,
        });
        await reload();
      } catch (e) {
        setStatusError(String(e));
      }
    },
    [reload],
  );

  const createNewCalendar = useCallback(async () => {
    const trimmed = newCalName.trim();
    if (!trimmed) return;
    setStatusError(null);
    try {
      await createCalendar(trimmed, newCalColour);
      setNewCalName("");
      setAddingCal(false);
      await reload();
    } catch (e) {
      setStatusError(String(e));
    }
  }, [newCalName, newCalColour, reload]);

  const applyNlPreview = useCallback(() => {
    if (!nlPreview || !eventDraft) return;
    setEventDraft({
      ...eventDraft,
      summary: nlPreview.title,
      location: nlPreview.location ?? "",
      startLocal: toLocalInputValue(Number(nlPreview.startUtc)),
      endLocal: toLocalInputValue(Number(nlPreview.endUtc)),
      isAllDay: nlPreview.isAllDay,
      rrule: nlPreview.rrule ?? "",
    });
    setNlText("");
    setNlPreview(null);
  }, [nlPreview, eventDraft]);

  const exportVisibleRangeIcs = useCallback(() => {
    const fmtUtc = (unixSec: number): string => {
      const d = new Date(unixSec * 1000);
      const pad = (n: number) => String(n).padStart(2, "0");
      return (
        `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
        `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
      );
    };
    const fmtDate = (unixSec: number): string => {
      const d = new Date(unixSec * 1000);
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
    };
    const esc = (s: string) =>
      s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
    const stamp = fmtUtc(Math.floor(Date.now() / 1000));
    const lines: string[] = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Amalgative Mail//Calendar//EN",
    ];
    for (const o of visibleOccurrences) {
      const startSec = Number(o.startUtc);
      const endSec = Number(o.endUtc);
      lines.push("BEGIN:VEVENT");
      lines.push(`UID:${esc(o.uid || `lm-ev-${o.eventId}-${startSec}@amalgative.local`)}`);
      lines.push(`DTSTAMP:${stamp}`);
      if (o.isAllDay) {
        lines.push(`DTSTART;VALUE=DATE:${fmtDate(startSec)}`);
        lines.push(`DTEND;VALUE=DATE:${fmtDate(Math.max(endSec, startSec + 86400))}`);
      } else {
        lines.push(`DTSTART:${fmtUtc(startSec)}`);
        lines.push(`DTEND:${fmtUtc(Math.max(endSec, startSec + 1800))}`);
      }
      lines.push(`SUMMARY:${esc(o.summary || "Event")}`);
      if (o.location?.trim()) lines.push(`LOCATION:${esc(o.location.trim())}`);
      if (o.description?.trim()) lines.push(`DESCRIPTION:${esc(o.description.trim())}`);
      if (o.rrule?.trim()) lines.push(`RRULE:${o.rrule.trim().replace(/^RRULE:/i, "")}`);
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const startIso = win.start.toISOString().slice(0, 10);
    const endIso = win.end.toISOString().slice(0, 10);
    a.href = url;
    a.download = `calendar-${span}-${startIso}-to-${endIso}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCalNotice(`Exported ${visibleOccurrences.length} event${visibleOccurrences.length === 1 ? "" : "s"}.`);
  }, [visibleOccurrences, span, win]);

  const localWritableCount = useMemo(
    () => calendars.filter((c) => c.kind === "local" && !c.readOnly).length,
    [calendars],
  );

  const importIcsFromPath = useCallback(
    async (filePath: string) => {
      setStatusError(null);
      setCalNotice(null);
      try {
        const count = await importCalendarIcs(defaultWritableCalId, filePath);
        setCalNotice(`Imported ${count} event${count === 1 ? "" : "s"}.`);
        await reload();
      } catch (e) {
        setStatusError(String(e));
      }
    },
    [defaultWritableCalId, reload],
  );

  const onClickImportIcs = useCallback(async () => {
    try {
      const picked = await pickLocalPath("file", "Import calendar (.ics)");
      if (!picked) return;
      await importIcsFromPath(picked);
    } catch (e) {
      setStatusError(String(e));
    }
  }, [importIcsFromPath]);

  const consumedIcsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingImportIcsPath) {
      consumedIcsRef.current = null;
      return;
    }
    if (consumedIcsRef.current === pendingImportIcsPath) return;
    if (calendars.length === 0) return;
    consumedIcsRef.current = pendingImportIcsPath;
    void importIcsFromPath(pendingImportIcsPath).finally(() => {
      onConsumedImportIcs?.();
    });
  }, [pendingImportIcsPath, calendars.length, importIcsFromPath, onConsumedImportIcs]);

  const saveCalEdit = useCallback(async () => {
    if (editingCalId === null) return;
    const trimmed = editCalName.trim();
    if (!trimmed) return;
    setStatusError(null);
    try {
      await updateCalendar(editingCalId, trimmed, editCalColour);
      setEditingCalId(null);
      setConfirmDeleteCalId(null);
      await reload();
    } catch (e) {
      setStatusError(String(e));
    }
  }, [editingCalId, editCalName, editCalColour, reload]);

  const removeLocalCal = useCallback(
    async (calId: number) => {
      setStatusError(null);
      try {
        await deleteCalendar(calId);
        setEditingCalId(null);
        setConfirmDeleteCalId(null);
        await reload();
      } catch (e) {
        setStatusError(String(e));
      }
    },
    [reload],
  );

  const lastNewEventTickRef = useRef(0);
  const openNewEventRef = useRef(openNewEvent);
  openNewEventRef.current = openNewEvent;

  useEffect(() => {
    const stepPeriod = (dir: -1 | 1) => {
      if (span === "day") {
        setAnchor(addDays(anchor, dir));
      } else if (span === "week") {
        setAnchor(addDays(anchor, dir * 7));
      } else if (span === "month" || span === "agenda") {
        setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1));
      } else if (span === "year") {
        setAnchor(new Date(anchor.getFullYear() + dir, anchor.getMonth(), 1));
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable) return;
      if (eventDraft) return;
      const k = e.key.toLowerCase();
      if (k === "g") {
        e.preventDefault();
        setGoDateValue(
          `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, "0")}-${String(
            anchor.getDate(),
          ).padStart(2, "0")}`,
        );
        setGoDateOpen(true);
        requestAnimationFrame(() => goDateInputRef.current?.focus());
      } else if (k === "t") {
        e.preventDefault();
        setAnchor(startOfDay(new Date()));
      } else if (k === "d") {
        e.preventDefault();
        setSpan("day");
      } else if (k === "w") {
        e.preventDefault();
        setSpan("week");
      } else if (k === "m") {
        e.preventDefault();
        setSpan("month");
      } else if (k === "y") {
        e.preventDefault();
        setSpan("year");
      } else if (k === "a") {
        e.preventDefault();
        setSpan("agenda");
      } else if (k === "n") {
        e.preventDefault();
        openNewEventRef.current();
      } else if (e.key === "ArrowLeft" || k === "h") {
        e.preventDefault();
        stepPeriod(-1);
      } else if (e.key === "ArrowRight" || k === "l") {
        e.preventDefault();
        stepPeriod(1);
      } else if (e.key === "Escape" && goDateOpen) {
        setGoDateOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anchor, span, eventDraft, goDateOpen, setAnchor, setSpan]);

  useEffect(() => {
    if (newEventTick > 0 && newEventTick !== lastNewEventTickRef.current) {
      lastNewEventTickRef.current = newEventTick;
      setNlText("");
      setNlPreview(null);
      setEventModalState("normal");
      openNewEventRef.current();
      onConsumedNewEvent?.();
    } else if (newEventTick === 0) {
      lastNewEventTickRef.current = 0;
    }
  }, [newEventTick, onConsumedNewEvent]);

  useEffect(() => {
    if (!eventDraft) setEventModalState("normal");
  }, [eventDraft]);

  useEffect(() => {
    if (!pendingEventSeed) return;
    const now = new Date();
    const fallbackStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      now.getHours() + 1,
      0,
      0,
    );
    const startSec = pendingEventSeed.startUtc ?? Math.floor(fallbackStart.getTime() / 1000);
    const endSec = pendingEventSeed.endUtc ?? startSec + 3600;
    setNlText("");
    setNlPreview(null);
    setEventModalState("normal");
    setEventDraft({
      id: null,
      calendarId: defaultWritableCalId,
      summary: pendingEventSeed.summary,
      location: "",
      description: pendingEventSeed.description,
      startLocal: toLocalInputValue(startSec),
      endLocal: toLocalInputValue(endSec),
      isAllDay: false,
      rrule: "",
      alarmOffsetSecs: 900,
      readOnly: false,
      attendees: [...pendingEventSeed.attendees],
      sendInvites: pendingEventSeed.attendees.length > 0,
      isRecurringSeries: false,
      isOverride: false,
      origStartUtc: startSec,
      tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    });
    setInviteInput("");
    setInviteSuggestions([]);
    setSeriesScope("all");
    setConfirmRecurringDelete(false);
    onConsumedEventSeed?.();
  }, [pendingEventSeed, defaultWritableCalId, onConsumedEventSeed]);

  useEffect(() => {
    if (pendingFocusEventId === null) return;
    const hit = occurrences.find((o) => Number(o.eventId) === pendingFocusEventId);
    if (!hit) return;
    openOccurrence(hit);
    onConsumedFocusEvent?.();
  }, [pendingFocusEventId, occurrences, openOccurrence, onConsumedFocusEvent]);

  const occsForDay = useCallback(
    (day: Date) => {
      const dStart = Math.floor(startOfDay(day).getTime() / 1000);
      const dEnd = Math.floor(addDays(startOfDay(day), 1).getTime() / 1000);
      return visibleOccurrences.filter((o) => {
        const [s, e] = effectiveRangeSec(o);
        return s < dEnd && e > dStart;
      });
    },
    [visibleOccurrences],
  );

  const weekDays = useMemo(() => {
    const start = addDays(startOfDay(anchor), -dayOffset(anchor.getDay(), weekStart));
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }, [anchor, weekStart]);

  const monthDays = useMemo(() => {
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const gridStart = addDays(first, -dayOffset(first.getDay(), weekStart));
    return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  }, [anchor, weekStart]);

  const miniDayDots = useMemo(() => {
    const map = new Map<string, string[]>();
    const seen = new Set<string>();
    const q = searchQuery.trim().toLowerCase();
    const calNameById = q
      ? new Map(calendars.map((c) => [Number(c.id), c.name.toLowerCase()]))
      : null;
    const minMs = miniWin.start.getTime();
    const maxMs = addDays(miniWin.end, -1).getTime();
    const source = miniMonthOccs.length > 0 ? miniMonthOccs : visibleOccurrences;
    for (const o of source) {
      if (
        q &&
        !o.summary.toLowerCase().includes(q) &&
        !(o.location ?? "").toLowerCase().includes(q) &&
        !(calNameById?.get(Number(o.calendarId)) ?? "").includes(q)
      ) {
        continue;
      }
      const uniq = `${o.eventId}:${o.startUtc}`;
      if (seen.has(uniq)) continue;
      seen.add(uniq);
      const [sSec, eSec] = effectiveRangeSec(o);
      const startDay = startOfDay(new Date(sSec * 1000));
      const rawEnd = new Date(eSec * 1000);
      const endDay = o.isAllDay ? addDays(rawEnd, -1) : startOfDay(rawEnd);
      const lastDay = endDay.getTime() >= startDay.getTime() ? endDay : startDay;
      for (
        let cur = new Date(Math.max(startDay.getTime(), minMs));
        cur.getTime() <= Math.min(lastDay.getTime(), maxMs);
        cur = addDays(cur, 1)
      ) {
        const key = `${cur.getFullYear()}-${cur.getMonth()}-${cur.getDate()}`;
        const list = map.get(key) ?? [];
        if (list.length < 3 && !list.includes(o.calendarColour)) {
          list.push(o.calendarColour);
          map.set(key, list);
        }
      }
    }
    return map;
  }, [miniMonthOccs, visibleOccurrences, miniWin, searchQuery, calendars]);

  return (
    <div className="cal-shell">
      {showRail && (
      <aside className="cal-rail">
        <div className="cal-mini">
          <div className="cal-mini-head cal-mini-head-nav">
            <button
              type="button"
              className="cal-mini-nav-btn"
              aria-label="Previous month"
              title="Previous month"
              onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1))}
            >
              ‹
            </button>
            <button
              type="button"
              className="cal-mini-title-btn"
              title="Jump to Today"
              onClick={() => setAnchor(startOfDay(new Date()))}
            >
              {anchor.toLocaleDateString([], { month: "short", year: "numeric" })}
            </button>
            <button
              type="button"
              className="cal-mini-nav-btn"
              aria-label="Next month"
              title="Next month"
              onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1))}
            >
              ›
            </button>
          </div>
          <div className="cal-mini-grid">
            {(weekStart === 1
              ? ["M", "T", "W", "T", "F", "S", "S"]
              : ["S", "M", "T", "W", "T", "F", "S"]
            ).map((w, i) => (
              <span key={i} className="cal-mini-w">
                {w}
              </span>
            ))}
            {monthDays.map((d, i) => {
              const dots = miniDayDots.get(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
              return (
                <button
                  key={i}
                  type="button"
                  className={`cal-mini-day${sameDay(d, anchor) ? " sel" : ""}${
                    sameDay(d, new Date()) ? " today" : ""
                  }${d.getMonth() !== anchor.getMonth() ? " dim" : ""}`}
                  onClick={() => setAnchor(d)}
                >
                  <span className="cal-mini-num">{d.getDate()}</span>
                  <span className="cal-mini-dots" aria-hidden="true">
                    {(dots ?? []).map((col, idx) => (
                      <span key={idx} className="cal-mini-dot" style={{ background: col }} />
                    ))}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="cal-list-section">
          <div className="cal-list-head">
            <div className="s-label">Calendars</div>
            <button
              type="button"
              className="cal-add-btn"
              title="New Calendar"
              aria-label="New Calendar"
              onClick={() => setAddingCal((v) => !v)}
            >
              +
            </button>
          </div>
          <div className="cal-list-tools">
            <button
              type="button"
              className="cal-import-btn"
              title="Sync CalDAV calendars now"
              onClick={() => {
                setCalNotice("Syncing calendars…");
                void syncAllDavSources("caldav")
                  .then(async (r) => {
                    if (r.errors.length > 0) {
                      setCalNotice(`Sync warning: ${r.errors[0]}`);
                    } else {
                      setCalNotice(
                        r.synced > 0
                          ? `Synced ${r.synced} source${r.synced === 1 ? "" : "s"}.`
                          : "No enabled CalDAV sources.",
                      );
                    }
                    await reload();
                  })
                  .catch((e) => setCalNotice(String(e)));
              }}
            >
              Sync
            </button>
            <button
              type="button"
              className="cal-import-btn"
              title="Subscribe to a webcal:// or .ics calendar feed URL"
              onClick={() => {
                setAddingCal(false);
                setSubscribingCal((v) => !v);
              }}
            >
              Subscribe
            </button>
            <button
              type="button"
              className="cal-import-btn"
              title="Import .ics calendar file"
              onClick={() => void onClickImportIcs()}
            >
              Import
            </button>
          </div>
          {calNotice && <div className="cal-notice">{calNotice}</div>}
          {subscribingCal && (
            <form
              className="cal-new-form"
              onSubmit={(e) => {
                e.preventDefault();
                const url = subCalUrl.trim();
                if (!url) return;
                if (!/^(https?|webcal):\/\//i.test(url)) {
                  setStatusError("Enter a valid https://, http://, or webcal:// URL.");
                  return;
                }
                setSubCalBusy(true);
                setStatusError(null);
                setCalNotice("Subscribing & syncing feed…");
                void saveDavSource({
                  id: null,
                  kind: "caldav",
                  name: subCalName.trim() || "Subscribed Calendar",
                  url,
                  username: "",
                  password: null,
                  intervalSecs: 3600,
                  enabled: true,
                })
                  .then(async (src) => {
                    await syncDavSourceNow(Number(src.id));
                    setSubCalUrl("");
                    setSubCalName("");
                    setSubscribingCal(false);
                    setCalNotice("Subscribed to calendar feed.");
                    await reload();
                  })
                  .catch((err) => setStatusError(String(err)))
                  .finally(() => setSubCalBusy(false));
              }}
            >
              <input
                type="url"
                placeholder="webcal:// or https://…/cal.ics"
                aria-label="Subscription calendar URL"
                autoFocus
                value={subCalUrl}
                onChange={(e) => setSubCalUrl(e.currentTarget.value)}
              />
              <input
                type="text"
                placeholder="Name (optional)"
                aria-label="Subscription calendar name"
                value={subCalName}
                onChange={(e) => setSubCalName(e.currentTarget.value)}
              />
              <div className="cal-new-actions">
                <button type="button" className="btn" onClick={() => setSubscribingCal(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn primary" disabled={subCalBusy || !subCalUrl.trim()}>
                  {subCalBusy ? "Adding…" : "Subscribe"}
                </button>
              </div>
            </form>
          )}
          {addingCal && (
            <div className="cal-new-form">
              <input
                type="text"
                placeholder="Calendar name"
                aria-label="New calendar name"
                autoFocus
                value={newCalName}
                onChange={(e) => setNewCalName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void createNewCalendar();
                  } else if (e.key === "Escape") {
                    setAddingCal(false);
                  }
                }}
              />
              <div className="cal-colour-row">
                {CAL_COLOURS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={hex}
                    className={`cal-colour-dot${newCalColour === hex ? " active" : ""}`}
                    style={{ background: hex }}
                    onClick={() => setNewCalColour(hex)}
                  />
                ))}
              </div>
              <div className="cal-new-actions">
                <button type="button" className="btn" onClick={() => setAddingCal(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!newCalName.trim()}
                  onClick={() => void createNewCalendar()}
                >
                  Add
                </button>
              </div>
            </div>
          )}
          {calendarGroups.map((group) => {
            const collapsed = collapsedCalGroups.has(group.label);
            const visCount = group.items.filter((c) => c.visible).length;
            const allVisible = visCount === group.items.length;
            const someVisible = visCount > 0 && !allVisible;
            return (
              <div key={group.label} className="cal-group">
                <div className="cal-group-hdr">
                  <button
                    type="button"
                    className="cal-group-toggle"
                    aria-expanded={!collapsed}
                    onClick={() => toggleCalGroupCollapsed(group.label)}
                    title={collapsed ? `Expand ${group.label}` : `Collapse ${group.label}`}
                  >
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      style={{
                        flexShrink: 0,
                        transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)",
                        transition: "transform 120ms ease",
                      }}
                    >
                      <path d="M2.5 4.5 6 8l3.5-3.5" />
                    </svg>
                    <span className="cal-group-title">{group.label}</span>
                  </button>
                  <input
                    type="checkbox"
                    className="cal-group-chk"
                    checked={allVisible}
                    ref={(el) => {
                      if (el) el.indeterminate = someVisible;
                    }}
                    title={allVisible ? `Hide all ${group.label} calendars` : `Show all ${group.label} calendars`}
                    aria-label={allVisible ? `Hide all ${group.label} calendars` : `Show all ${group.label} calendars`}
                    onChange={() => {
                      const targetVisible = !allVisible;
                      void Promise.all(
                        group.items.map((c) => setCalendarVisible(Number(c.id), targetVisible)),
                      ).then(reload);
                    }}
                  />
                </div>
                {!collapsed && (
                  <div className="cal-group-items">
                    {group.items.map((c) => {
                      const idNum = Number(c.id);
                      const editable = c.kind === "local" && !c.readOnly;
                      const isEditing = editingCalId === idNum;
                      return (
                        <div key={String(c.id)} className="cal-item-wrap">
                          <div className="cal-item-row">
                            <label className="cal-item">
                              <input
                                type="checkbox"
                                checked={c.visible}
                                onChange={(e) => {
                                  void setCalendarVisible(idNum, e.target.checked).then(reload);
                                }}
                              />
                              <span className="cal-dot" style={{ background: c.colour }} />
                              <span className="cal-name">{c.name}</span>
                            </label>
                            {editable && (
                              <button
                                type="button"
                                className="cal-edit-btn"
                                title={`Edit ${c.name}`}
                                aria-label={`Edit ${c.name}`}
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingCalId(null);
                                    setConfirmDeleteCalId(null);
                                  } else {
                                    setEditingCalId(idNum);
                                    setEditCalName(c.name);
                                    setEditCalColour(c.colour);
                                    setConfirmDeleteCalId(null);
                                  }
                                }}
                              >
                                <Icon name="gear" size={11} />
                              </button>
                            )}
                          </div>
                          {isEditing && (
                            <div className="cal-new-form cal-edit-form">
                              <input
                                type="text"
                                aria-label="Edit calendar name"
                                value={editCalName}
                                onChange={(e) => setEditCalName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void saveCalEdit();
                                  } else if (e.key === "Escape") {
                                    setEditingCalId(null);
                                    setConfirmDeleteCalId(null);
                                  }
                                }}
                              />
                              <div className="cal-colour-row">
                                {CAL_COLOURS.map((hex) => (
                                  <button
                                    key={hex}
                                    type="button"
                                    aria-label={hex}
                                    className={`cal-colour-dot${editCalColour === hex ? " active" : ""}`}
                                    style={{ background: hex }}
                                    onClick={() => setEditCalColour(hex)}
                                  />
                                ))}
                              </div>
                              <div className="cal-new-actions">
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => {
                                    void exportCalendarIcs(idNum)
                                      .then((ics) => {
                                        const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
                                        const url = URL.createObjectURL(blob);
                                        const a = document.createElement("a");
                                        const slug = c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                                        a.href = url;
                                        a.download = `${slug || "calendar"}.ics`;
                                        a.click();
                                        URL.revokeObjectURL(url);
                                        setCalNotice(`Exported ${c.name}.ics`);
                                      })
                                      .catch((e) => setStatusError(String(e)));
                                  }}
                                >
                                  Export .ics
                                </button>
                                {localWritableCount > 1 &&
                                  (confirmDeleteCalId === idNum ? (
                                    <button
                                      type="button"
                                      className="btn danger"
                                      onClick={() => void removeLocalCal(idNum)}
                                    >
                                      Confirm delete
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn danger"
                                      onClick={() => setConfirmDeleteCalId(idNum)}
                                    >
                                      Delete
                                    </button>
                                  ))}
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => {
                                    setEditingCalId(null);
                                    setConfirmDeleteCalId(null);
                                  }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="btn primary"
                                  disabled={!editCalName.trim()}
                                  onClick={() => void saveCalEdit()}
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="cal-tasks-toggle-row">
          <label className="cal-tasks-toggle">
            <input
              type="checkbox"
              checked={showCalTasks}
              onChange={(e) => {
                const next = e.currentTarget.checked;
                setShowCalTasks(next);
                setShowCalendarTasksPref(next);
              }}
            />
            <span>Show Tasks</span>
            {scheduledActiveTaskCount > 0 && (
              <span className="cal-tasks-count">{scheduledActiveTaskCount}</span>
            )}
          </label>
          {onOpenTasks && (
            <button
              type="button"
              className="cal-tasks-open-btn"
              title="Open Tasks workspace"
              onClick={onOpenTasks}
            >
              Open
            </button>
          )}
        </div>
        <div className="cal-sec-tz-row">
          <label className="cal-sec-tz-lbl" htmlFor="cal-sec-tz">
            2nd TZ
          </label>
          <select
            id="cal-sec-tz"
            className="cal-sec-tz-select"
            value={secondaryTz}
            onChange={(e) => {
              const next = e.currentTarget.value;
              setSecondaryTz(next);
              setSecondaryTzPref(next);
            }}
          >
            <option value="">Off</option>
            {COMMON_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <div className="cal-sidebar-actions">
          <button
            type="button"
            className="btn cal-print-btn"
            title="Print calendar view"
            onClick={() => window.print()}
          >
            Print
          </button>
          <button
            type="button"
            className="btn cal-print-btn"
            title="Export visible range as .ics"
            onClick={exportVisibleRangeIcs}
          >
            Export .ics
          </button>
          <button
            type="button"
            className="btn cal-print-btn"
            title="Go to date (G)"
            onClick={() => {
              setGoDateValue(
                `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, "0")}-${String(
                  anchor.getDate(),
                ).padStart(2, "0")}`,
              );
              setGoDateOpen((v) => !v);
              requestAnimationFrame(() => goDateInputRef.current?.focus());
            }}
          >
            Go…
          </button>
          <button
            type="button"
            className={`btn cal-print-btn${hideWeekends ? " primary" : ""}`}
            aria-pressed={hideWeekends}
            title="Hide Saturday and Sunday in Week & Month views"
            onClick={() => {
              const next = !hideWeekends;
              setHideWeekends(next);
              setHideWeekendsPref(next);
            }}
          >
            Mon–Fri
          </button>
        </div>
        {goDateOpen && (
          <form
            className="cal-godate-pop"
            aria-label="Go to date"
            onSubmit={(e) => {
              e.preventDefault();
              const [y, m, d] = goDateValue.split("-").map(Number);
              if (y && m && d) {
                setAnchor(new Date(y, m - 1, d));
                setGoDateOpen(false);
              }
            }}
          >
            <input
              ref={goDateInputRef}
              type="date"
              className="cal-godate-input"
              aria-label="Jump to date"
              value={goDateValue}
              onChange={(e) => setGoDateValue(e.currentTarget.value)}
            />
            <button type="submit" className="btn primary">
              Jump
            </button>
            <button type="button" className="btn" onClick={() => setGoDateOpen(false)}>
              ×
            </button>
          </form>
        )}
        <div className="cal-upcoming-section">
          {(() => {
            const list = upcomingOccs
              .filter((o) => effectiveRangeSec(o)[1] >= nowTick)
              .sort((a, b) => effectiveRangeSec(a)[0] - effectiveRangeSec(b)[0]);
            const nextEv = list.find((o) => !o.isAllDay) ?? list[0] ?? null;
            let countdown = "";
            if (nextEv) {
              const sSec = effectiveRangeSec(nextEv)[0];
              if (sSec <= nowTick) countdown = "Now";
              else {
                const mins = Math.max(1, Math.round((sSec - nowTick) / 60));
                countdown =
                  mins < 60
                    ? `In ${mins}m`
                    : mins < 1440
                      ? `In ${Math.floor(mins / 60)}h ${mins % 60}m`
                      : `In ${Math.floor(mins / 1440)}d`;
              }
            }
            return (
              <div className="cal-upcoming-hdr">
                <div className="s-label">Upcoming</div>
                {nextEv && countdown && (
                  <button
                    type="button"
                    className="cal-next-pill"
                    title={nextEv.summary}
                    onClick={() => {
                      setAnchor(startOfDay(effectiveStartDate(nextEv)));
                      openOccurrence(nextEv);
                    }}
                  >
                    {countdown}
                  </button>
                )}
              </div>
            );
          })()}
          <div className="cal-upcoming-scroll">
            {(() => {
              const nowSec = Math.floor(Date.now() / 1000);
              const list = upcomingOccs
                .filter((o) => effectiveRangeSec(o)[1] >= nowSec)
                .sort((a, b) => effectiveRangeSec(a)[0] - effectiveRangeSec(b)[0])
                .slice(0, 25);
              if (list.length === 0) {
                return <div className="cal-upcoming-empty">No upcoming events</div>;
              }
              return list.map((o) => {
                const startD = effectiveStartDate(o);
                const meeting = extractMeetingUrl(o.location, o.description);
                return (
                  <div key={`up-${o.eventId}:${o.startUtc}`} className="cal-upcoming-row">
                    <button
                      type="button"
                      className="cal-upcoming-item"
                      onClick={() => {
                        setAnchor(startOfDay(startD));
                        openOccurrence(o);
                      }}
                    >
                      <span className="cal-dot" style={{ background: o.calendarColour }} />
                      <span className="cal-upcoming-body">
                        <span className="cal-upcoming-title">{o.summary}</span>
                        <span className="cal-upcoming-when">
                          {startD.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}
                          {o.isAllDay ? " · All day" : ` · ${formatTimeShort(Number(o.startUtc))}`}
                        </span>
                      </span>
                    </button>
                    {meeting && (
                      <button
                        type="button"
                        className="btn cal-join-pill"
                        title={`Join ${meeting.label}: ${meeting.url}`}
                        onClick={() => void openExternalUrl(meeting.url)}
                      >
                        Join
                      </button>
                    )}
                  </div>
                );
              });
            })()}
          </div>
        </div>
      </aside>
      )}

      <main className="cal-main">
        <div className="cal-content-area">
          {!eventDraft && (
            <div className="cal-tools-strip" role="toolbar" aria-label="Calendar tools">
              <button
                type="button"
                className={`qf-pill${quickAddOpen ? " active" : ""}`}
                aria-pressed={quickAddOpen}
                onClick={() => setQuickAddOpen((v) => !v)}
              >
                + Quick Add
              </button>
              {(span === "day" || span === "week") && (
                <button
                  type="button"
                  className={`qf-pill${busyBarOpen ? " active" : ""}`}
                  aria-pressed={busyBarOpen}
                  onClick={() => setBusyBarOpen((v) => !v)}
                >
                  Summary
                </button>
              )}
              {secondaryTz && (span === "day" || span === "week") && (() => {
                let secLbl = secondaryTz.split("/").pop() ?? secondaryTz;
                try {
                  secLbl =
                    new Intl.DateTimeFormat("en-US", { timeZone: secondaryTz, timeZoneName: "short" })
                      .formatToParts(anchor)
                      .find((p) => p.type === "timeZoneName")?.value ?? secLbl;
                } catch {
                  // fallback
                }
                return (
                  <button
                    type="button"
                    className={`qf-pill${tzPlannerOpen ? " active" : ""}`}
                    aria-pressed={tzPlannerOpen}
                    onClick={() => setTzPlannerOpen((v) => !v)}
                  >
                    TZ Overlap ({secLbl})
                  </button>
                );
              })()}
            </div>
          )}
          {!eventDraft && quickAddOpen && (
            <div className="cal-quickadd-bar" role="form" aria-label="Quick add calendar event">
              <input
                ref={quickAddInputRef}
                type="text"
                className="cal-quickadd-input"
                aria-label="Quick add event"
                placeholder="Quick add event: e.g. Dentist tomorrow 2:30pm 45m, Sync Fri 10am at Studio…"
                value={nlText}
                onChange={(e) => setNlText(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && nlPreview) {
                    e.preventDefault();
                    void createFromNl();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setNlText("");
                    setNlPreview(null);
                    setQuickAddOpen(false);
                    e.currentTarget.blur();
                  }
                }}
              />
              {nlPreview && (
                <div className="cal-quickadd-preview">
                  <span className="cal-chip">{nlPreview.title}</span>
                  <span className="cal-chip">
                    {new Date(Number(nlPreview.startUtc) * 1000).toLocaleString([], {
                      month: "short",
                      day: "numeric",
                      hour: nlPreview.isAllDay ? undefined : "numeric",
                      minute: nlPreview.isAllDay ? undefined : "2-digit",
                    })}
                  </span>
                  {nlPreview.location && <span className="cal-chip">@ {nlPreview.location}</span>}
                  <button type="button" className="btn primary" onClick={() => void createFromNl()}>
                    Add
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const prev = nlPreview;
                      setEventDraft({
                        id: null,
                        calendarId: defaultWritableCalId,
                        summary: prev.title,
                        location: prev.location ?? "",
                        description: "",
                        startLocal: toLocalInputValue(Number(prev.startUtc)),
                        endLocal: toLocalInputValue(Number(prev.endUtc)),
                        isAllDay: prev.isAllDay,
                        rrule: prev.rrule ?? "",
                        alarmOffsetSecs: prev.alarmOffsetSecs !== null ? Number(prev.alarmOffsetSecs) : 900,
                        readOnly: false,
                        attendees: [],
                        sendInvites: true,
                        isRecurringSeries: false,
                        isOverride: false,
                        origStartUtc: Number(prev.startUtc),
                        tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                      });
                    }}
                  >
                    Edit…
                  </button>
                </div>
              )}
            </div>
          )}
          {searchQuery.trim() && (
            <div className="cal-search-bar" role="status">
              <span className="cal-search-lbl">
                {visibleOccurrences.length} matching {visibleOccurrences.length === 1 ? "event" : "events"}
              </span>
              <div className="cal-search-chips">
                {visibleOccurrences.slice(0, 6).map((o) => (
                  <button
                    key={`${o.eventId}:${o.startUtc}`}
                    type="button"
                    className="cal-chip"
                    onClick={() => openOccurrence(o)}
                  >
                    {o.summary}
                  </button>
                ))}
              </div>
            </div>
          )}
          {statusError && (
          <div className="linkbar" role="alert">
            <span className="linkbar-note">{statusError}</span>
            <button type="button" className="linkbar-x" onClick={() => setStatusError(null)}>
              <Icon name="close" size={12} />
            </button>
          </div>
        )}

        {span === "month" && (
          <div
            className="cal-month-wrap"
            onWheel={(e) => {
              if (Math.abs(e.deltaY) < 40) return;
              const now = Date.now();
              if (now - wheelLockRef.current < 320) return;
              wheelLockRef.current = now;
              const step = e.deltaY > 0 ? 1 : -1;
              setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + step, 1));
            }}
          >
            {(() => {
              const monthDowHeaders = hideWeekends
                ? ["Mon", "Tue", "Wed", "Thu", "Fri"]
                : weekStart === 1
                  ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
                  : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
              const monthColsStyle = {
                gridTemplateColumns: `repeat(${monthDowHeaders.length}, minmax(0, 1fr))`,
              };
              return (
                <>
            <div className="cal-month-dow-row" style={monthColsStyle}>
              {monthDowHeaders.map((d) => (
                <div key={d} className="cal-dow">
                  {d}
                </div>
              ))}
            </div>
            <div className="cal-month-weeks">
              {Array.from({ length: 6 }, (_, wIdx) => {
                const rowDays = monthDays.slice(wIdx * 7, wIdx * 7 + 7);
                const visibleRowDays = hideWeekends
                  ? rowDays.filter((d) => d.getDay() !== 0 && d.getDay() !== 6)
                  : rowDays;
                const colCount = visibleRowDays.length;
                const wStartSec = Math.floor(startOfDay(visibleRowDays[0]!).getTime() / 1000);
                const wEndSec = Math.floor(addDays(startOfDay(visibleRowDays[colCount - 1]!), 1).getTime() / 1000);
                const spanningRaw = visibleOccurrences
                  .filter((o) => {
                    const [s, e] = effectiveRangeSec(o);
                    if (s >= wEndSec || e <= wStartSec) return false;
                    return o.isAllDay || e - s >= 86_400;
                  })
                  .sort((a, b) => effectiveRangeSec(a)[0] - effectiveRangeSec(b)[0]);
                const laneEnds: number[] = [];
                const daySpanLanes = new Array<number>(colCount).fill(0);
                const placedSpans: Array<{
                  o: (typeof spanningRaw)[number];
                  cStart: number;
                  cEnd: number;
                  lane: number;
                }> = [];
                for (const o of spanningRaw) {
                  const [s, e] = effectiveRangeSec(o);
                  let cStart = 0;
                  let cEnd = colCount - 1;
                  for (let i = 0; i < colCount; i++) {
                    const ds = Math.floor(startOfDay(visibleRowDays[i]!).getTime() / 1000);
                    const de = Math.floor(addDays(startOfDay(visibleRowDays[i]!), 1).getTime() / 1000);
                    if (s >= ds && s < de) cStart = i;
                    if (e > ds && e <= de) cEnd = i;
                  }
                  if (s < wStartSec) cStart = 0;
                  if (e > wEndSec) cEnd = colCount - 1;
                  let lane = laneEnds.findIndex((endCol) => endCol < cStart);
                  if (lane === -1) {
                    if (laneEnds.length >= 3) continue;
                    lane = laneEnds.length;
                    laneEnds.push(cEnd);
                  } else {
                    laneEnds[lane] = cEnd;
                  }
                  for (let i = cStart; i <= cEnd; i++) {
                    daySpanLanes[i] = Math.max(daySpanLanes[i]!, lane + 1);
                  }
                  placedSpans.push({ o, cStart, cEnd, lane });
                }
                return (
                  <div key={wIdx} className="cal-week-row">
                    {placedSpans.length > 0 && (
                      <div className="cal-span-layer" style={monthColsStyle} aria-hidden="false">
                        {placedSpans.map(({ o, cStart, cEnd, lane }) => (
                          <button
                            key={`sp-${wIdx}-${o.eventId}:${o.startUtc}`}
                            type="button"
                            className="cal-span-bar"
                            style={{
                              gridRow: lane + 1,
                              gridColumn: `${cStart + 1} / ${cEnd + 2}`,
                              background: `color-mix(in srgb, ${o.calendarColour} 28%, var(--bg-raised))`,
                              borderLeftColor: o.calendarColour,
                            }}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              openOccurrence(o);
                            }}
                          >
                            {o.summary}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="cal-week-cells" style={monthColsStyle}>
                      {visibleRowDays.map((d, idx) => {
                        const dayOccs = occsForDay(d).filter(
                          (o) => !o.isAllDay && Number(o.endUtc) - Number(o.startUtc) < 86_400,
                        );
                        const dayTasks = tasksForDay(d);
                        const cellKey = `m-${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
                        return (
                          <div
                            key={idx}
                            className={`cal-cell${sameDay(d, anchor) ? " sel" : ""}${
                              sameDay(d, new Date()) ? " today" : ""
                            }${d.getDay() === 0 || d.getDay() === 6 ? " weekend" : ""}${
                              d.getMonth() !== anchor.getMonth() ? " dim" : ""
                            }${dragOverKey === cellKey ? " cal-drop-target" : ""}`}
                            onClick={() => openNewEvent(d)}
                            onDragOver={(e) => {
                              if (!dragOccRef.current && !dragTaskRef.current) return;
                              e.preventDefault();
                              e.dataTransfer.dropEffect = "move";
                              if (dragOverKey !== cellKey) setDragOverKey(cellKey);
                            }}
                            onDragLeave={() => {
                              if (dragOverKey === cellKey) setDragOverKey(null);
                            }}
                            onDrop={(e) => {
                              const occ = dragOccRef.current;
                              const task = dragTaskRef.current;
                              dragOccRef.current = null;
                              dragTaskRef.current = null;
                              setDragOverKey(null);
                              if (!occ && !task) return;
                              e.preventDefault();
                              e.stopPropagation();
                              if (occ) void rescheduleOccurrence(occ, d, null);
                              else if (task) void rescheduleTask(task, d, null);
                            }}
                          >
                            <div className="cal-cell-num">{d.getDate()}</div>
                            <div
                              className="cal-cell-events"
                              style={
                                daySpanLanes[idx]! > 0
                                  ? { paddingTop: `${daySpanLanes[idx]! * 21}px` }
                                  : undefined
                              }
                            >
                              {dayOccs.slice(0, 4).map((o) => (
                                <div
                                  key={`${o.eventId}:${o.startUtc}`}
                                  className="cal-ev-pill"
                                  draggable={!o.readOnly && o.contactId === null}
                                  style={{ borderLeftColor: o.calendarColour }}
                                  onDragStart={(e) => {
                                    if (o.readOnly || o.contactId !== null) return;
                                    dragTaskRef.current = null;
                                    dragOccRef.current = o;
                                    e.dataTransfer.effectAllowed = "move";
                                    e.dataTransfer.setData("text/plain", String(o.eventId));
                                  }}
                                  onDragEnd={() => {
                                    dragOccRef.current = null;
                                    dragTaskRef.current = null;
                                    setDragOverKey(null);
                                  }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openOccurrence(o);
                                  }}
                                >
                                  {`${formatTimeShort(Number(o.startUtc))} ${o.summary}`}
                                </div>
                              ))}
                              {dayTasks.slice(0, 3).map((t) => {
                                const done = t.status === "COMPLETED";
                                return (
                                  <div
                                    key={`t-${t.id}`}
                                    className={`cal-task-pill${done ? " is-done" : ""}`}
                                    draggable
                                    title={t.summary}
                                    onDragStart={(e) => {
                                      dragOccRef.current = null;
                                      dragTaskRef.current = t;
                                      e.dataTransfer.effectAllowed = "move";
                                      e.dataTransfer.setData("text/plain", `task:${t.id}`);
                                    }}
                                    onDragEnd={() => {
                                      dragOccRef.current = null;
                                      dragTaskRef.current = null;
                                      setDragOverKey(null);
                                    }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenTasks?.();
                                    }}
                                  >
                                    <button
                                      type="button"
                                      className={`cal-task-check${done ? " checked" : ""}`}
                                      aria-label={`Mark task "${t.summary}" ${done ? "incomplete" : "complete"}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleToggleCalTask(t);
                                      }}
                                    >
                                      {done && (
                                        <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                          <path d="M2.5 6.2L5 8.7L9.5 3.5" />
                                        </svg>
                                      )}
                                    </button>
                                    <span className="cal-task-pill-label">{t.summary}</span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
                </>
              );
            })()}
          </div>
        )}

        {(span === "week" || span === "day") && (
          <div className="cal-hour-grid-wrap">
            {(() => {
              const displayDays =
                span === "day"
                  ? [anchor]
                  : hideWeekends
                    ? weekDays.filter((d) => d.getDay() !== 0 && d.getDay() !== 6)
                    : weekDays;
              const gutterCols = secondaryTz ? "52px 52px" : "58px";
              const secAbbr = secondaryTz
                ? new Intl.DateTimeFormat("en-US", { timeZone: secondaryTz, timeZoneName: "short" })
                    .formatToParts(anchor)
                    .find((p) => p.type === "timeZoneName")?.value ?? secondaryTz.split("/").pop()
                : "";
              const formatSecHour = (hr: number) => {
                const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), hr, 0, 0);
                try {
                  return new Intl.DateTimeFormat([], {
                    timeZone: secondaryTz,
                    hour: "numeric",
                  }).format(d);
                } catch {
                  return "";
                }
              };
              const laidByDay = new Map<number, ReturnType<typeof layoutDayEvents>>();
              let totalTimedEvents = 0;
              let totalBookedMins = 0;
              let overlapCount = 0;
              displayDays.forEach((d, idx) => {
                const dayTimed = occsForDay(d).filter((o) => !o.isAllDay);
                const laid = layoutDayEvents(dayTimed);
                laidByDay.set(idx, laid);
                totalTimedEvents += laid.length;
                for (const pos of laid) {
                  totalBookedMins += Math.max(0, pos.endMins - pos.startMins);
                  if (pos.colCount > 1) overlapCount += 1;
                }
              });
              const bookedHoursStr =
                totalBookedMins % 60 === 0
                  ? `${totalBookedMins / 60}h`
                  : `${(totalBookedMins / 60).toFixed(1)}h`;
              return (
            <>
            {secondaryTz && tzPlannerOpen && (() => {
              const secHourOf = (localHr: number) => {
                const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), localHr, 0, 0);
                try {
                  const parts = new Intl.DateTimeFormat("en-US", {
                    timeZone: secondaryTz,
                    hour: "numeric",
                    hour12: false,
                  }).formatToParts(d);
                  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
                  return h === 24 ? 0 : h;
                } catch {
                  return localHr;
                }
              };
              const overlapHours: number[] = [];
              const slots = Array.from({ length: 24 }, (_, hr) => {
                const secHr = secHourOf(hr);
                const localWork = hr >= workHours.startHour && hr < workHours.endHour;
                const secWork = secHr >= 9 && secHr < 17;
                if (localWork && secWork) overlapHours.push(hr);
                return { hr, secHr, localWork, secWork };
              });
              return (
                <div className="cal-tz-planner" role="region" aria-label={`Timezone overlap with ${secAbbr}`}>
                  <div className="cal-tz-planner-hdr">
                    <strong>Meeting Overlap: Local vs. {secAbbr}</strong>
                    <span>
                      {overlapHours.length > 0
                        ? `${overlapHours.length} shared working hour${overlapHours.length === 1 ? "" : "s"}`
                        : "No shared 9–17 overlap"}
                    </span>
                  </div>
                  <div className="cal-tz-strip">
                    {slots.map((s) => (
                      <button
                        key={s.hr}
                        type="button"
                        className={`cal-tz-slot${
                          s.localWork && s.secWork
                            ? " is-overlap"
                            : s.localWork || s.secWork
                              ? " is-one"
                              : ""
                        }`}
                        title={`Local ${String(s.hr).padStart(2, "0")}:00 / ${secAbbr} ${String(s.secHr).padStart(2, "0")}:00`}
                        onClick={() => openNewEvent(anchor, s.hr)}
                      >
                        {s.hr}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}
            {busyBarOpen && (
              <div className="cal-busy-bar" role="status" aria-label="Schedule summary">
                <span className="cal-busy-label">
                  {span === "day" ? "Day summary:" : "Week summary:"}
                </span>
                {totalTimedEvents === 0 ? (
                  <span className="cal-busy-meta">Open schedule · 0 timed events</span>
                ) : (
                  <span className="cal-busy-meta">
                    <strong>{bookedHoursStr} booked</strong> · {totalTimedEvents} timed{" "}
                    {totalTimedEvents === 1 ? "event" : "events"}
                  </span>
                )}
                {overlapCount > 0 && (
                  <span
                    className="cal-busy-conflict"
                    title={`${overlapCount} overlapping timed event block(s)`}
                  >
                    {overlapCount} overlapping
                  </span>
                )}
              </div>
            )}
            <div
              className="cal-hour-cols-hdr"
              style={{
                gridTemplateColumns: `${gutterCols} repeat(${displayDays.length}, minmax(0, 1fr))`,
              }}
            >
              {secondaryTz && <div className="cal-hour-corner cal-sec-tz-hdr">{secAbbr}</div>}
              <div className="cal-hour-corner">Time</div>
              {displayDays.map((d, idx) => {
                const isToday = sameDay(d, new Date());
                return (
                  <div key={idx} className={`cal-day-hdr${isToday ? " today" : ""}`}>
                    {d.toLocaleDateString([], {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                    })}
                  </div>
                );
              })}
            </div>
            <div
              className="cal-allday-row"
              style={{
                gridTemplateColumns: `${gutterCols} repeat(${displayDays.length}, minmax(0, 1fr))`,
              }}
            >
              {secondaryTz && <div className="cal-hour-gutter cal-sec-tz-cell" />}
              <div className="cal-hour-gutter">All day</div>
              {displayDays.map((d, idx) => {
                const allDayOccs = occsForDay(d).filter((o) => o.isAllDay);
                const allDayTasks = tasksForDay(d).filter((t) => t.isAllDay);
                return (
                  <div
                    key={idx}
                    className="cal-allday-cell"
                    onClick={() => openNewEvent(d, 9)}
                    onDragOver={(e) => {
                      if (!dragOccRef.current && !dragTaskRef.current) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={(e) => {
                      const occ = dragOccRef.current;
                      const task = dragTaskRef.current;
                      dragOccRef.current = null;
                      dragTaskRef.current = null;
                      setDragOverKey(null);
                      if (!occ && !task) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (occ) void rescheduleOccurrence(occ, d, null);
                      else if (task) void rescheduleTask(task, d, null);
                    }}
                  >
                    {allDayOccs.map((o) => (
                      <div
                        key={`${o.eventId}:${o.startUtc}`}
                        className="cal-ev-pill"
                        style={{ borderLeftColor: o.calendarColour }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openOccurrence(o);
                        }}
                      >
                        {o.summary}
                      </div>
                    ))}
                    {allDayTasks.map((t) => {
                      const done = t.status === "COMPLETED";
                      return (
                        <div
                          key={`adt-${t.id}`}
                          className={`cal-task-pill${done ? " is-done" : ""}`}
                          draggable
                          onDragStart={(e) => {
                            dragOccRef.current = null;
                            dragTaskRef.current = t;
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", `task:${t.id}`);
                          }}
                          onDragEnd={() => {
                            dragOccRef.current = null;
                            dragTaskRef.current = null;
                            setDragOverKey(null);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenTasks?.();
                          }}
                        >
                          <button
                            type="button"
                            className={`cal-task-check${done ? " checked" : ""}`}
                            aria-label={`Mark task "${t.summary}" ${done ? "incomplete" : "complete"}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleCalTask(t);
                            }}
                          >
                            {done && (
                              <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M2.5 6.2L5 8.7L9.5 3.5" />
                              </svg>
                            )}
                          </button>
                          <span className="cal-task-pill-label">{t.summary}</span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            <div className="cal-hour-body" ref={timeScrollRef}>
              <div
                className="cal-hour-canvas"
                style={{
                  gridTemplateColumns: `${gutterCols} repeat(${displayDays.length}, minmax(0, 1fr))`,
                  height: `${String(HOUR_COUNT * HOUR_PX)}px`,
                }}
              >
                {secondaryTz && (
                  <div className="cal-hour-gutter-col cal-sec-tz-col">
                    {Array.from({ length: HOUR_COUNT }, (_, i) => i + HOUR_START).map((hr) => (
                      <div
                        key={`sec-${hr}`}
                        className="cal-hour-gutter-cell cal-sec-tz-cell"
                        style={{ height: `${String(HOUR_PX)}px` }}
                      >
                        {formatSecHour(hr)}
                      </div>
                    ))}
                  </div>
                )}
                <div className="cal-hour-gutter-col">
                  {Array.from({ length: HOUR_COUNT }, (_, i) => i + HOUR_START).map((hr) => (
                    <div
                      key={hr}
                      className="cal-hour-gutter-cell"
                      style={{ height: `${String(HOUR_PX)}px` }}
                    >
                      {new Date(2000, 0, 1, hr, 0).toLocaleTimeString([], {
                        hour: "numeric",
                      })}
                    </div>
                  ))}
                </div>
                {displayDays.map((d, idx) => {
                  const now = new Date();
                  const isToday = sameDay(d, now);
                  const nowMins = now.getHours() * 60 + now.getMinutes();
                  const showNow =
                    isToday && nowMins >= HOUR_START * 60 && nowMins < (HOUR_START + HOUR_COUNT) * 60;
                  const nowTop = ((nowMins - HOUR_START * 60) / 60) * HOUR_PX;
                  const timedOccs = occsForDay(d).filter((o) => !o.isAllDay);
                  return (
                    <div
                      key={idx}
                      className={`cal-day-canvas-col${isToday ? " today-col" : ""}`}
                    >
                      {Array.from({ length: HOUR_COUNT }, (_, i) => i + HOUR_START).map((hr) => {
                        const dayKey = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
                        const slotKey = `h-${dayKey}-${hr}`;
                        const dow = d.getDay();
                        const isOffHour =
                          workHours.enabled &&
                          (dow === 0 || dow === 6 || hr < workHours.startHour || hr >= workHours.endHour);
                        return (
                          <div
                            key={hr}
                            className={`cal-hour-bg-slot${isOffHour ? " cal-off-hour" : ""}${dragOverKey === slotKey ? " cal-drop-target" : ""}`}
                            style={{ height: `${String(HOUR_PX)}px` }}
                            onPointerDown={(e) => {
                              if (e.button !== 0 || dragOccRef.current) return;
                              const rect = e.currentTarget.getBoundingClientRect();
                              const frac = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                              const subMins = Math.floor(frac * 4) * 15;
                              const anchorMins = hr * 60 + subMins;
                              setDragCreate({
                                day: d,
                                dayKey,
                                startY: e.clientY,
                                anchorMins,
                                currentMins: Math.min(24 * 60, anchorMins + 60),
                                moved: false,
                              });
                            }}
                            onDragOver={(e) => {
                              if (!dragOccRef.current && !dragTaskRef.current) return;
                              e.preventDefault();
                              e.dataTransfer.dropEffect = "move";
                              if (dragOverKey !== slotKey) setDragOverKey(slotKey);
                            }}
                            onDragLeave={() => {
                              if (dragOverKey === slotKey) setDragOverKey(null);
                            }}
                            onDrop={(e) => {
                              const occ = dragOccRef.current;
                              const task = dragTaskRef.current;
                              dragOccRef.current = null;
                              dragTaskRef.current = null;
                              setDragOverKey(null);
                              if (!occ && !task) return;
                              e.preventDefault();
                              e.stopPropagation();
                              if (occ) void rescheduleOccurrence(occ, d, hr);
                              else if (task) void rescheduleTask(task, d, hr);
                            }}
                          />
                        );
                      })}
                      {dragCreate &&
                        dragCreate.moved &&
                        dragCreate.dayKey === `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` && (() => {
                          const sM = Math.min(dragCreate.anchorMins, dragCreate.currentMins);
                          const eM = Math.max(sM + 15, Math.max(dragCreate.anchorMins, dragCreate.currentMins));
                          const topPx = ((sM - HOUR_START * 60) / 60) * HOUR_PX;
                          const heightPx = Math.max(18, ((eM - sM) / 60) * HOUR_PX);
                          const baseMs = startOfDay(d).getTime();
                          return (
                            <div
                              className="cal-drag-create-ghost"
                              style={{ top: `${String(topPx)}px`, height: `${String(heightPx)}px` }}
                            >
                              <span>
                                {formatTimeShort(Math.floor(baseMs / 1000) + sM * 60)} –{" "}
                                {formatTimeShort(Math.floor(baseMs / 1000) + eM * 60)}
                              </span>
                            </div>
                          );
                        })()}
                      {tasksForDay(d)
                        .filter((t) => !t.isAllDay && t.dueUtc !== null)
                        .map((t) => {
                          const dueDt = new Date(t.dueUtc! * 1000);
                          const startMins = dueDt.getHours() * 60 + dueDt.getMinutes();
                          const top = ((startMins - HOUR_START * 60) / 60) * HOUR_PX;
                          const done = t.status === "COMPLETED";
                          return (
                            <div
                              key={`tblock-${t.id}`}
                              className={`cal-task-block${done ? " is-done" : ""}`}
                              draggable
                              style={{ top: `${String(top)}px`, height: "26px" }}
                              onDragStart={(e) => {
                                dragOccRef.current = null;
                                dragTaskRef.current = t;
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", `task:${t.id}`);
                              }}
                              onDragEnd={() => {
                                dragOccRef.current = null;
                                dragTaskRef.current = null;
                                setDragOverKey(null);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenTasks?.();
                              }}
                            >
                              <button
                                type="button"
                                className={`cal-task-check${done ? " checked" : ""}`}
                                aria-label={`Mark task "${t.summary}" ${done ? "incomplete" : "complete"}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleCalTask(t);
                                }}
                              >
                                {done && (
                                  <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M2.5 6.2L5 8.7L9.5 3.5" />
                                  </svg>
                                )}
                              </button>
                              <span className="cal-task-block-time">{formatTimeShort(t.dueUtc!)}</span>
                              <span className="cal-task-pill-label">{t.summary}</span>
                            </div>
                          );
                        })}
                      {showNow && (
                        <div
                          className="cal-now-line"
                          style={{ top: `${String(nowTop)}px` }}
                          aria-hidden="true"
                        />
                      )}
                      {(laidByDay.get(idx) ?? layoutDayEvents(timedOccs)).map((pos) => {
                        const o = pos.occ;
                        const evKey = `${o.eventId}:${o.startUtc}`;
                        const isResizing = resizingState?.key === evKey;
                        const effEndUtc = isResizing ? resizingState.previewEndUtc : Number(o.endUtc);
                        const effEndMins = isResizing
                          ? Math.min(24 * 60, pos.startMins + Math.max(15, (effEndUtc - Number(o.startUtc)) / 60))
                          : pos.endMins;
                        const top = ((pos.startMins - HOUR_START * 60) / 60) * HOUR_PX;
                        const height = Math.max(22, ((effEndMins - pos.startMins) / 60) * HOUR_PX - 2);
                        const leftPct = (pos.col / pos.colCount) * 100;
                        const widthPct = 100 / pos.colCount;
                        const canEdit = !o.readOnly && o.contactId === null;
                        const isOverlap = pos.colCount > 1;
                        return (
                          <div
                            key={evKey}
                            className={`cal-event-block${isResizing ? " is-resizing" : ""}${isOverlap ? " is-overlap" : ""}`}
                            draggable={canEdit && !isResizing}
                            style={{
                              top: `${String(top)}px`,
                              height: `${String(height)}px`,
                              left: `calc(${String(leftPct)}% + 2px)`,
                              width: `calc(${String(widthPct)}% - 4px)`,
                              right: "auto",
                              borderLeftColor: o.calendarColour,
                              background: `color-mix(in srgb, ${o.calendarColour} 20%, var(--bg-raised))`,
                            }}
                            onDragStart={(e) => {
                              if (!canEdit || isResizing) return;
                              dragTaskRef.current = null;
                              dragOccRef.current = o;
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", String(o.eventId));
                            }}
                            onDragEnd={() => {
                              dragOccRef.current = null;
                              dragTaskRef.current = null;
                              setDragOverKey(null);
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openOccurrence(o);
                            }}
                          >
                            <span className="cal-ev-time">
                              {isOverlap && (
                                <span
                                  className="cal-ev-overlap-badge"
                                  title="Overlaps with another event"
                                  aria-label="Overlapping event"
                                >
                                  !
                                </span>
                              )}
                              {formatTimeShort(Number(o.startUtc))}
                              {isResizing ? ` – ${formatTimeShort(effEndUtc)}` : ""}
                            </span>
                            <strong>{o.summary}</strong>
                            {canEdit && (
                              <div
                                className="cal-ev-resize"
                                title="Drag to resize duration"
                                onClick={(e) => e.stopPropagation()}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  setResizingState({
                                    key: evKey,
                                    occ: o,
                                    startY: e.clientY,
                                    origEndUtc: Number(o.endUtc),
                                    previewEndUtc: Number(o.endUtc),
                                  });
                                }}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
            </>
              );
            })()}
          </div>
        )}

        {span === "agenda" && (
          <div className="cal-agenda-scroll">
            <div className="cal-agenda-toolbar">
              {(
                [
                  [7, "7 days"],
                  [30, "30 days"],
                  [90, "90 days"],
                ] as const
              ).map(([days, label]) => (
                <button
                  key={days}
                  type="button"
                  className={`qf-pill${agendaDays === days ? " active" : ""}`}
                  onClick={() => setAgendaDays(days)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="btn"
                style={{ marginInlineStart: "auto" }}
                onClick={() => {
                  const rangeStart = startOfDay(anchor);
                  const rangeEnd = addDays(rangeStart, agendaDays);
                  const rs = Math.floor(rangeStart.getTime() / 1000);
                  const re = Math.floor(rangeEnd.getTime() / 1000);
                  const evs = [...visibleOccurrences]
                    .filter((o) => {
                      const [s, e] = effectiveRangeSec(o);
                      return e > rs && s < re;
                    })
                    .sort((a, b) => Number(a.startUtc) - Number(b.startUtc));
                  const lines = [
                    `# Agenda — Next ${agendaDays} Days`,
                    "",
                    ...(evs.length === 0
                      ? ["_No events scheduled._"]
                      : evs.map((o) => {
                          const d = new Date(Number(o.startUtc) * 1000);
                          const dateStr = d.toLocaleDateString([], {
                            weekday: "short",
                            month: "short",
                            day: "numeric",
                          });
                          const timeStr = o.isAllDay ? "All day" : formatTimeShort(Number(o.startUtc));
                          return `- **${dateStr} · ${timeStr}** — ${o.summary}${o.location ? ` (${o.location})` : ""}`;
                        })),
                  ];
                  void navigator.clipboard
                    ?.writeText(lines.join("\n"))
                    .then(() => setCalNotice(`Copied ${evs.length} agenda event(s) as Markdown.`));
                }}
              >
                Copy Agenda (.md)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setAnchor(startOfDay(new Date()))}
              >
                Today
              </button>
            </div>
            {(() => {
              const rangeStart = startOfDay(anchor);
              const rangeEnd = addDays(rangeStart, agendaDays);
              const rangeStartSec = Math.floor(rangeStart.getTime() / 1000);
              const rangeEndSec = Math.floor(rangeEnd.getTime() / 1000);
              const sorted = [...visibleOccurrences]
                .filter((o) => {
                  const [s, e] = effectiveRangeSec(o);
                  return e > rangeStartSec && s < rangeEndSec;
                })
                .sort((a, b) => Number(a.startUtc) - Number(b.startUtc));
              const agendaTasks = showCalTasks
                ? scheduledTasks.filter((t) => {
                    if (t.dueUtc === null) return false;
                    const dt = t.isAllDay
                      ? new Date(`${new Date(t.dueUtc * 1000).toISOString().slice(0, 10)}T00:00:00`)
                      : new Date(t.dueUtc * 1000);
                    return dt >= rangeStart && dt < rangeEnd;
                  })
                : [];
              if (sorted.length === 0 && agendaTasks.length === 0) {
                return (
                  <div className="empty">
                    <div className="empty-title">No events in this range</div>
                    <div className="empty-sub">Click + to create an event or import an .ics file.</div>
                  </div>
                );
              }
              type AgendaGroup = { label: string; date: Date; items: EventOccurrence[]; tasks: TaskDto[] };
              const groups = new Map<string, AgendaGroup>();
              const today = startOfDay(new Date());
              const tomorrow = addDays(today, 1);
              const ensureGroup = (d: Date): AgendaGroup => {
                const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
                if (!groups.has(key)) {
                  const base = d.toLocaleDateString([], {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                    year: d.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
                  });
                  const label = sameDay(d, today)
                    ? `Today — ${base}`
                    : sameDay(d, tomorrow)
                      ? `Tomorrow — ${base}`
                      : base;
                  groups.set(key, { label, date: d, items: [], tasks: [] });
                }
                return groups.get(key)!;
              };
              for (const o of sorted) {
                ensureGroup(startOfDay(effectiveStartDate(o))).items.push(o);
              }
              for (const t of agendaTasks) {
                const dt = t.isAllDay
                  ? new Date(`${new Date(t.dueUtc! * 1000).toISOString().slice(0, 10)}T00:00:00`)
                  : new Date(t.dueUtc! * 1000);
                ensureGroup(startOfDay(dt)).tasks.push(t);
              }
              return [...groups.entries()]
                .sort((a, b) => a[1].date.getTime() - b[1].date.getTime())
                .map(([key, g]) => (
                  <section key={key} className="cal-agenda-day">
                    <h4 className={`cal-agenda-head${sameDay(g.date, today) ? " is-today" : ""}`}>
                      {g.label}
                    </h4>
                    {g.tasks.map((t) => {
                      const done = t.status === "COMPLETED";
                      return (
                        <div
                          key={`agt-${t.id}`}
                          className={`cal-agenda-row cal-agenda-task${done ? " is-done" : ""}`}
                          onClick={() => onOpenTasks?.()}
                        >
                          <button
                            type="button"
                            className={`cal-task-check${done ? " checked" : ""}`}
                            aria-label={`Mark task "${t.summary}" ${done ? "incomplete" : "complete"}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleCalTask(t);
                            }}
                          >
                            {done && (
                              <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M2.5 6.2L5 8.7L9.5 3.5" />
                              </svg>
                            )}
                          </button>
                          <span className="cal-agenda-time">
                            {t.isAllDay || !t.dueUtc ? "All day" : formatTimeShort(t.dueUtc)}
                          </span>
                          <span className="cal-agenda-body">
                            <strong>{t.summary}</strong>
                            <span className="cal-agenda-task-badge">Task</span>
                          </span>
                        </div>
                      );
                    })}
                    {g.items.map((o) => (
                      <button
                        key={`ag-${o.eventId}:${o.startUtc}`}
                        type="button"
                        className="cal-agenda-row"
                        onClick={() => openOccurrence(o)}
                      >
                        <span className="cal-dot" style={{ background: o.calendarColour }} />
                        <span className="cal-agenda-time">
                          {o.isAllDay
                            ? "All day"
                            : `${formatTimeShort(Number(o.startUtc))} – ${formatTimeShort(Number(o.endUtc))}`}
                        </span>
                        <span className="cal-agenda-body">
                          <strong>{o.summary}</strong>
                          {o.location && <span className="cal-agenda-loc">{o.location}</span>}
                        </span>
                      </button>
                    ))}
                  </section>
                ));
            })()}
          </div>
        )}

        {span === "year" && (
          <div className="cal-year-grid">
            {Array.from({ length: 12 }, (_, m) => {
              const yr = anchor.getFullYear();
              const mDate = new Date(yr, m, 1);
              const firstDow = dayOffset(mDate.getDay(), weekStart);
              const daysInMonth = new Date(yr, m + 1, 0).getDate();
              const today = new Date();
              const count = visibleOccurrences.filter((o) => {
                const d = new Date(Number(o.startUtc) * 1000);
                return d.getFullYear() === yr && d.getMonth() === m;
              }).length;
              return (
                <div key={m} className="cal-year-card">
                  <button
                    type="button"
                    className="cal-year-month-btn"
                    onClick={() => {
                      setAnchor(mDate);
                      setSpan("month");
                    }}
                  >
                    <strong>{mDate.toLocaleDateString([], { month: "long" })}</strong>
                    {count > 0 && <span className="cal-year-count">{count}</span>}
                  </button>
                  <div className="cal-year-wdays" aria-hidden="true">
                    {(weekStart === 1
                      ? ["M", "T", "W", "T", "F", "S", "S"]
                      : ["S", "M", "T", "W", "T", "F", "S"]
                    ).map((w, i) => (
                      <span key={i}>{w}</span>
                    ))}
                  </div>
                  <div className="cal-year-days">
                    {Array.from({ length: firstDow }, (_, idx) => (
                      <span key={`blank-${idx}`} className="cal-year-blank" />
                    ))}
                    {Array.from({ length: daysInMonth }, (_, idx) => {
                      const dayNum = idx + 1;
                      const dayDate = new Date(yr, m, dayNum);
                      const isToday = sameDay(dayDate, today);
                      const ev = yearDayEvents.get(`${yr}-${m}-${dayNum}`);
                      return (
                        <button
                          key={dayNum}
                          type="button"
                          className={`cal-year-day${isToday ? " is-today" : ""}`}
                          title={ev ? ev.titles.join("\n") : undefined}
                          onClick={() => {
                            setAnchor(dayDate);
                            setSpan("day");
                          }}
                        >
                          <span className="cal-year-num">{dayNum}</span>
                          {ev && (
                            <span className="cal-year-dots" aria-hidden="true">
                              {ev.colours.map((col, ci) => (
                                <i
                                  key={ci}
                                  className="cal-year-dot"
                                  style={{ background: col }}
                                />
                              ))}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </div>

        {eventDraft && (
          <div
            className={`cal-popover${
              eventModalState === "minimised"
                ? " is-minimised"
                : eventModalState === "maximised"
                  ? " is-maximised"
                  : ""
            }`}
            role="dialog"
            aria-label="Event inspector"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setEventDraft(null);
                setEventModalState("normal");
              } else if (e.key === "Enter" && !e.shiftKey && eventModalState !== "minimised") {
                e.preventDefault();
                void commitEventDraft();
              }
            }}
          >
            <div
              className="cal-pop-head"
              onClick={() => {
                if (eventModalState === "minimised") setEventModalState("normal");
              }}
            >
              <h3>
                {eventDraft.id === null ? "New Event" : "Edit Event"}
                {eventModalState === "minimised" && eventDraft.summary.trim()
                  ? ` — ${eventDraft.summary.trim()}`
                  : ""}
              </h3>
              <div
                className="cal-pop-wc"
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  className="wc wc-minimise"
                  role="button"
                  tabIndex={0}
                  aria-label={eventModalState === "minimised" ? "Restore" : "Minimise"}
                  title={eventModalState === "minimised" ? "Restore" : "Minimise"}
                  onClick={() =>
                    setEventModalState((s) => (s === "minimised" ? "normal" : "minimised"))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setEventModalState((s) => (s === "minimised" ? "normal" : "minimised"));
                    }
                  }}
                >
                  <Icon name="minimise" size={14} />
                </div>
                <div
                  className="wc wc-maximise"
                  role="button"
                  tabIndex={0}
                  aria-label={eventModalState === "maximised" ? "Restore size" : "Maximise"}
                  title={eventModalState === "maximised" ? "Restore size" : "Maximise"}
                  onClick={() =>
                    setEventModalState((s) => (s === "maximised" ? "normal" : "maximised"))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setEventModalState((s) => (s === "maximised" ? "normal" : "maximised"));
                    }
                  }}
                >
                  <Icon name="maximise" size={14} />
                </div>
                <div
                  className="wc wc-close"
                  role="button"
                  tabIndex={0}
                  aria-label="Close"
                  title="Close"
                  onClick={() => {
                    setEventDraft(null);
                    setEventModalState("normal");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setEventDraft(null);
                      setEventModalState("normal");
                    }
                  }}
                >
                  <Icon name="close" size={14} />
                </div>
              </div>
            </div>
            {eventModalState !== "minimised" && (
            <>
            {eventDraft.id === null && (
              <div className="cal-nl-inline">
                <input
                  type="text"
                  className="cal-nl-input"
                  aria-label="Quick event entry"
                  autoFocus
                  placeholder="Quick add: e.g. lunch with Sam Thu 1pm at Blue Bottle"
                  value={nlText}
                  onChange={(e) => setNlText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && nlPreview) {
                      e.preventDefault();
                      e.stopPropagation();
                      void createFromNl().then(() => setEventDraft(null));
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      if (nlText) {
                        setNlText("");
                        setNlPreview(null);
                      } else {
                        setEventDraft(null);
                      }
                    }
                  }}
                />
                {nlPreview && (
                  <div className="cal-chips">
                    <span className="cal-chip">{nlPreview.title}</span>
                    <span className="cal-chip">
                      {new Date(Number(nlPreview.startUtc) * 1000).toLocaleString([], {
                        month: "short",
                        day: "numeric",
                        hour: nlPreview.isAllDay ? undefined : "numeric",
                        minute: nlPreview.isAllDay ? undefined : "2-digit",
                      })}
                    </span>
                    {nlPreview.location && <span className="cal-chip">@ {nlPreview.location}</span>}
                    <button type="button" className="btn" onClick={applyNlPreview}>
                      Apply
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => void createFromNl().then(() => setEventDraft(null))}
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>
            )}
            <label className="cal-f">
              <span>Calendar</span>
              <select
                disabled={eventDraft.readOnly}
                value={String(eventDraft.calendarId)}
                onChange={(e) =>
                  setEventDraft({ ...eventDraft, calendarId: Number(e.target.value) })
                }
              >
                {calendars
                  .filter((c) => !c.readOnly || Number(c.id) === eventDraft.calendarId)
                  .map((c) => (
                    <option key={String(c.id)} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="cal-f">
              <span>Title</span>
              <input
                type="text"
                autoFocus={eventDraft.id !== null}
                disabled={eventDraft.readOnly}
                value={eventDraft.summary}
                onChange={(e) => setEventDraft({ ...eventDraft, summary: e.target.value })}
              />
            </label>
            {!eventDraft.readOnly && (
              <div className="cal-tpl-row">
                <select
                  className="tasks-select"
                  aria-label="Apply event template"
                  defaultValue=""
                  onChange={(e) => {
                    const tpl = calTemplates.find((t) => t.id === e.currentTarget.value);
                    e.currentTarget.value = "";
                    if (!tpl) return;
                    const sDt = new Date(eventDraft.startLocal);
                    const startMs = Number.isFinite(sDt.getTime()) ? sDt.getTime() : Date.now();
                    const endSec = Math.floor((startMs + tpl.durationMins * 60 * 1000) / 1000);
                    setEventDraft({
                      ...eventDraft,
                      summary: eventDraft.summary || tpl.name.replace(/\s*\(\d+m\)$/, ""),
                      location: tpl.location || eventDraft.location,
                      endLocal: toLocalInputValue(endSec),
                      alarmOffsetSecs: tpl.alarmOffsetSecs,
                    });
                  }}
                >
                  <option value="">Apply template…</option>
                  {calTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                {eventDraft.summary.trim() && (
                  <button
                    type="button"
                    className="btn"
                    title="Save current duration, location, and reminder as a reusable template"
                    onClick={() => {
                      const sSec = Math.floor(new Date(eventDraft.startLocal).getTime() / 1000);
                      const eSec = Math.floor(new Date(eventDraft.endLocal).getTime() / 1000);
                      const dur = Math.max(15, Math.round(((eSec - sSec) || 1800) / 60));
                      const next: CalendarEventTemplate[] = [
                        ...calTemplates,
                        {
                          id: `tpl-${Date.now()}`,
                          name: `${eventDraft.summary.trim()} (${dur}m)`,
                          durationMins: dur,
                          location: eventDraft.location,
                          alarmOffsetSecs: eventDraft.alarmOffsetSecs,
                        },
                      ];
                      setCalTemplates(next);
                      setCalendarEventTemplatesPref(next);
                      setCalNotice(`Saved template "${eventDraft.summary.trim()}".`);
                    }}
                  >
                    Save Template
                  </button>
                )}
                {calTemplates.length > 0 && (
                  <button
                    type="button"
                    className="btn"
                    aria-expanded={manageTplsOpen}
                    onClick={() => setManageTplsOpen((v) => !v)}
                  >
                    Manage
                  </button>
                )}
              </div>
            )}
            {!eventDraft.readOnly && manageTplsOpen && calTemplates.length > 0 && (
              <div className="cal-tpl-manage" aria-label="Manage event templates">
                {calTemplates.map((t) => (
                  <div key={t.id} className="cal-tpl-manage-row">
                    <input
                      type="text"
                      className="tasks-input-sm"
                      style={{ flex: "1 1 auto", minWidth: 0 }}
                      value={t.name}
                      aria-label="Template name"
                      onChange={(e) => {
                        const next = calTemplates.map((x) =>
                          x.id === t.id ? { ...x, name: e.currentTarget.value } : x,
                        );
                        setCalTemplates(next);
                        setCalendarEventTemplatesPref(next);
                      }}
                    />
                    <button
                      type="button"
                      className="btn danger"
                      aria-label={`Delete template ${t.name}`}
                      onClick={() => {
                        const next = calTemplates.filter((x) => x.id !== t.id);
                        setCalTemplates(next);
                        setCalendarEventTemplatesPref(next);
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            <label className="cal-f">
              <span>Start</span>
              <input
                type="datetime-local"
                disabled={eventDraft.readOnly}
                value={eventDraft.startLocal}
                onChange={(e) => setEventDraft({ ...eventDraft, startLocal: e.target.value })}
              />
            </label>
            <label className="cal-f">
              <span>End</span>
              <input
                type="datetime-local"
                disabled={eventDraft.readOnly}
                value={eventDraft.endLocal}
                onChange={(e) => setEventDraft({ ...eventDraft, endLocal: e.target.value })}
              />
            </label>
            {!eventDraft.readOnly && !eventDraft.isAllDay && (
              <div className="cal-dur-row" role="group" aria-label="Quick event duration">
                {(
                  [
                    [15, "15m"],
                    [30, "30m"],
                    [60, "1h"],
                    [120, "2h"],
                  ] as const
                ).map(([mins, label]) => (
                  <button
                    key={mins}
                    type="button"
                    className="qf-pill"
                    onClick={() => {
                      const sSec = fromLocalInputValue(eventDraft.startLocal);
                      if (Number.isFinite(sSec)) {
                        setEventDraft({
                          ...eventDraft,
                          endLocal: toLocalInputValue(sSec + mins * 60),
                        });
                      }
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {!eventDraft.isAllDay && (() => {
              const startSec = fromLocalInputValue(eventDraft.startLocal);
              const endSec = Math.max(startSec + 900, fromLocalInputValue(eventDraft.endLocal));
              const durationSec = endSec - startSec;
              const timedOccs = visibleOccurrences.filter(
                (o) => !o.isAllDay && Number(o.eventId) !== eventDraft.id,
              );
              const conflicts = timedOccs.filter(
                (o) => Number(o.startUtc) < endSec && Number(o.endUtc) > startSec,
              );
              if (conflicts.length === 0) return null;

              const dayEnd = startOfDay(new Date(startSec * 1000));
              dayEnd.setHours(22, 0, 0, 0);
              const dayEndSec = Math.floor(dayEnd.getTime() / 1000);
              const latestConflictEnd = Math.max(...conflicts.map((c) => Number(c.endUtc)));
              const slots: { start: number; end: number }[] = [];
              let cursor = Math.ceil(latestConflictEnd / 900) * 900;
              while (slots.length < 2 && cursor + durationSec <= dayEndSec) {
                const candidateEnd = cursor + durationSec;
                const hits = timedOccs.some(
                  (o) => Number(o.startUtc) < candidateEnd && Number(o.endUtc) > cursor,
                );
                if (!hits) {
                  slots.push({ start: cursor, end: candidateEnd });
                  cursor = candidateEnd + 900;
                } else {
                  const blocker = timedOccs.find(
                    (o) => Number(o.startUtc) < candidateEnd && Number(o.endUtc) > cursor,
                  );
                  cursor = blocker
                    ? Math.ceil(Number(blocker.endUtc) / 900) * 900
                    : cursor + 900;
                }
              }

              return (
                <div className="cal-conflict-bar" role="status">
                  <div className="cal-conflict-msg">
                    <strong>⚠ Schedule conflict:</strong>{" "}
                    {conflicts
                      .slice(0, 2)
                      .map(
                        (c) =>
                          `"${c.summary}" (${formatTimeShort(Number(c.startUtc))}–${formatTimeShort(Number(c.endUtc))})`,
                      )
                      .join(", ")}
                    {conflicts.length > 2 ? ` +${conflicts.length - 2} more` : ""}
                  </div>
                  {!eventDraft.readOnly && slots.length > 0 && (
                    <div className="cal-conflict-slots">
                      <span>Next free:</span>
                      {slots.map((sl) => (
                        <button
                          key={sl.start}
                          type="button"
                          className="btn cal-slot-btn"
                          onClick={() =>
                            setEventDraft({
                              ...eventDraft,
                              startLocal: toLocalInputValue(sl.start),
                              endLocal: toLocalInputValue(sl.end),
                            })
                          }
                        >
                          {formatTimeShort(sl.start)}–{formatTimeShort(sl.end)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
            <label className="cal-f">
              <span>Time Zone</span>
              <select
                disabled={eventDraft.readOnly}
                value={eventDraft.tzid}
                onChange={(e) => setEventDraft({ ...eventDraft, tzid: e.currentTarget.value })}
              >
                {Array.from(
                  new Set([
                    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                    eventDraft.tzid,
                    ...COMMON_TIMEZONES,
                  ]),
                )
                  .filter(Boolean)
                  .map((tz) => (
                    <option key={tz} value={tz}>
                      {tz.replace("_", " ")}
                    </option>
                  ))}
              </select>
            </label>
            <div className="cal-f">
              <div className="cal-loc-hdr">
                <label htmlFor="cal-ev-location">Location</label>
                {!eventDraft.readOnly && (
                  <button
                    type="button"
                    className="btn cal-video-link-btn"
                    onClick={() => {
                      const url = buildVideoCallUrl(getVideoProviderPref(), {
                        title: eventDraft.summary,
                      });
                      setEventDraft({ ...eventDraft, location: url });
                    }}
                  >
                    + Video Link
                  </button>
                )}
              </div>
              <input
                id="cal-ev-location"
                type="text"
                disabled={eventDraft.readOnly}
                value={eventDraft.location}
                onChange={(e) => setEventDraft({ ...eventDraft, location: e.target.value })}
              />
            </div>
            <label className="cal-f">
              <span>Reminder</span>
              <select
                disabled={eventDraft.readOnly}
                value={eventDraft.alarmOffsetSecs === null ? "none" : String(eventDraft.alarmOffsetSecs)}
                onChange={(e) =>
                  setEventDraft({
                    ...eventDraft,
                    alarmOffsetSecs: e.target.value === "none" ? null : Number(e.target.value),
                  })
                }
              >
                <option value="none">None</option>
                <option value="0">At time of event</option>
                <option value="300">5 minutes before</option>
                <option value="900">15 minutes before</option>
                <option value="1800">30 minutes before</option>
                <option value="3600">1 hour before</option>
                <option value="86400">1 day before</option>
              </select>
            </label>
            <label className="cal-f">
              <span>Recurrence (RRULE)</span>
              <input
                type="text"
                disabled={eventDraft.readOnly}
                placeholder="e.g. FREQ=WEEKLY;BYDAY=MO"
                value={eventDraft.rrule}
                onChange={(e) => setEventDraft({ ...eventDraft, rrule: e.target.value })}
              />
            </label>
            <div className="cal-f cal-invitees-field">
              <span>Invitees</span>
              <div className="cal-invitees-box">
                {eventDraft.attendees.length > 0 && (
                  <div className="cal-chips">
                    {eventDraft.attendees.map((addr) => (
                      <span key={addr} className="cal-chip">
                        {addr}
                        {!eventDraft.readOnly && (
                          <button
                            type="button"
                            className="cal-chip-x"
                            aria-label={`Remove ${addr}`}
                            onClick={() =>
                              setEventDraft({
                                ...eventDraft,
                                attendees: eventDraft.attendees.filter((a) => a !== addr),
                              })
                            }
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                )}
                {!eventDraft.readOnly && (
                  <div className="cal-invite-input-wrap">
                    <input
                      type="text"
                      aria-label="Add invitee email"
                      placeholder="name@example.com (Enter to add)"
                      value={inviteInput}
                      onChange={(e) => setInviteInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ",") {
                          e.preventDefault();
                          addInvitee(inviteInput);
                        }
                      }}
                    />
                    {inviteSuggestions.length > 0 && (
                      <div className="cal-invite-ac" role="listbox" aria-label="Invitee suggestions">
                        {inviteSuggestions.map((s) => (
                          <button
                            key={s.addr}
                            type="button"
                            className="cal-invite-ac-item"
                            onClick={() => addInvitee(s.addr)}
                          >
                            <span>{s.name ?? s.addr}</span>
                            {s.name && <span className="cal-invite-ac-addr">{s.addr}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {!eventDraft.readOnly && eventDraft.attendees.length > 0 && (
                  <label className="cal-vip-chk">
                    <input
                      type="checkbox"
                      checked={eventDraft.sendInvites}
                      onChange={(e) =>
                        setEventDraft({ ...eventDraft, sendInvites: e.target.checked })
                      }
                    />
                    Send .ics invites via email
                  </label>
                )}
              </div>
            </div>
            <label className="cal-vip-chk">
              <input
                type="checkbox"
                disabled={eventDraft.readOnly}
                checked={eventDraft.isAllDay}
                onChange={(e) => setEventDraft({ ...eventDraft, isAllDay: e.target.checked })}
              />
              All-day event
            </label>
            {!eventDraft.readOnly && eventDraft.isRecurringSeries && eventDraft.id !== null && (
              <div className="cal-series-scope" role="radiogroup" aria-label="Recurring edit scope">
                <label className="cal-vip-chk">
                  <input
                    type="radio"
                    name="series-scope"
                    checked={seriesScope === "this"}
                    onChange={() => setSeriesScope("this")}
                  />
                  This occurrence only
                </label>
                <label className="cal-vip-chk">
                  <input
                    type="radio"
                    name="series-scope"
                    checked={seriesScope === "all"}
                    onChange={() => setSeriesScope("all")}
                  />
                  All events in series
                </label>
              </div>
            )}
            {calChatOpen && eventDraft.id !== null && (
              <div className="am-inline-panel" role="region" aria-label="Share event to Workspace Chat">
                <div className="am-inline-panel-row">
                  <strong>Share to Chat</strong>
                  <select
                    value={calChatRoomId}
                    onChange={(e) => setCalChatRoomId(e.currentTarget.value)}
                  >
                    {calChatRooms.length === 0 && <option value="">No rooms available</option>}
                    {calChatRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        #{r.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={calChatBusy || !calChatRoomId}
                    onClick={() => {
                      const room = calChatRooms.find((r) => r.id === calChatRoomId);
                      if (!room) return;
                      setCalChatBusy(true);
                      const when = eventDraft.isAllDay
                        ? `${eventDraft.startLocal.slice(0, 10)} (All day)`
                        : `${eventDraft.startLocal.replace("T", " ")} → ${eventDraft.endLocal.replace("T", " ")}`;
                      const parts = [`Event: ${eventDraft.summary || "(Untitled)"} (${when})`];
                      if (eventDraft.location.trim()) parts.push(`Location: ${eventDraft.location.trim()}`);
                      void amalgativePostChatMessage(calChatRoomId, parts.join("\n"), null)
                        .then(() => {
                          setCalNotice(`Shared event to #${room.name}.`);
                          setCalChatOpen(false);
                        })
                        .catch((e) => setCalNotice(String(e)))
                        .finally(() => setCalChatBusy(false));
                    }}
                  >
                    {calChatBusy ? "Sharing…" : "Send"}
                  </button>
                  <button type="button" className="btn" onClick={() => setCalChatOpen(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            <div className="cal-form-actions">
              {(() => {
                const meeting = extractMeetingUrl(eventDraft.location, eventDraft.description);
                return meeting ? (
                  <button
                    type="button"
                    className="btn cal-join-btn"
                    title={meeting.url}
                    onClick={() => void openExternalUrl(meeting.url)}
                  >
                    Join {meeting.label}
                  </button>
                ) : null;
              })()}
              {!eventDraft.readOnly && (
                <button type="button" className="btn primary" onClick={() => void commitEventDraft()}>
                  Save
                </button>
              )}
              {eventDraft.id !== null && (
                <>
                  {onEmailEvent && eventDraft.attendees.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      title="Compose email to all attendees"
                      onClick={() =>
                        onEmailEvent({
                          to: eventDraft.attendees,
                          subject: eventDraft.summary || "Calendar Event",
                          body: `Hi everyone,\n\nRegarding ${eventDraft.summary || "our upcoming event"} (${eventDraft.startLocal.replace("T", " ")}):\n\n`,
                        })
                      }
                    >
                      Email Attendees
                    </button>
                  )}
                  {onEmailEvent && (
                    <button
                      type="button"
                      className="btn"
                      title="Draft meeting notes email"
                      onClick={() => {
                        const mtg = extractMeetingUrl(eventDraft.location, eventDraft.description);
                        const dateStr = eventDraft.startLocal.slice(0, 10);
                        const linkLine = mtg ? `\nLink: ${mtg.url}\n` : "";
                        onEmailEvent({
                          to: eventDraft.attendees,
                          subject: `Notes: ${eventDraft.summary || "Meeting"} (${dateStr})`,
                          body: `Hi everyone,\n\nNotes and action items from ${eventDraft.summary || "our meeting"}:\n\nSummary\n- \n\nAction Items\n- \n${linkLine}`,
                        });
                      }}
                    >
                      Meeting Notes
                    </button>
                  )}
                  {amConnected && (
                    <button
                      type="button"
                      className="btn"
                      title="Share event to Amalgative Workspace Chat"
                      onClick={() => {
                        if (calChatOpen) {
                          setCalChatOpen(false);
                          return;
                        }
                        setCalChatOpen(true);
                        void amalgativeListChatRooms()
                          .then((rooms) => {
                            setCalChatRooms(rooms);
                            if (rooms.length > 0 && !calChatRoomId) setCalChatRoomId(rooms[0]!.id);
                          })
                          .catch((e) => setCalNotice(String(e)));
                      }}
                    >
                      Share to Chat
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    title="Copy formatted event details to clipboard"
                    onClick={() => {
                      const lines = [
                        eventDraft.summary || "(Untitled event)",
                        eventDraft.isAllDay
                          ? `${eventDraft.startLocal.slice(0, 10)} (All day)`
                          : `${eventDraft.startLocal.replace("T", " ")} → ${eventDraft.endLocal.replace("T", " ")}`,
                      ];
                      if (eventDraft.location.trim()) lines.push(`Location: ${eventDraft.location.trim()}`);
                      if (eventDraft.description.trim()) lines.push("", eventDraft.description.trim());
                      void navigator.clipboard
                        ?.writeText(lines.join("\n"))
                        .then(() => setCalNotice("Copied event details to clipboard."));
                    }}
                  >
                    Copy Details
                  </button>
                  <button
                    type="button"
                    className="btn"
                    title="Clone this event into a new draft"
                    onClick={() => {
                      setEventDraft({
                        ...eventDraft,
                        id: null,
                        calendarId: eventDraft.readOnly ? defaultWritableCalId : eventDraft.calendarId,
                        summary: eventDraft.summary ? `${eventDraft.summary} (Copy)` : "New Event",
                        readOnly: false,
                        isRecurringSeries: false,
                        isOverride: false,
                      });
                      setSeriesScope("all");
                      setConfirmRecurringDelete(false);
                    }}
                  >
                    Duplicate
                  </button>
                </>
              )}
              {!eventDraft.readOnly && eventDraft.id !== null && (
                eventDraft.isRecurringSeries ? (
                  confirmRecurringDelete ? (
                    <>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() => void removeEventDraft("this")}
                      >
                        This occurrence
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() => void removeEventDraft("all")}
                      >
                        All in series
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setConfirmRecurringDelete(false)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => setConfirmRecurringDelete(true)}
                    >
                      Delete
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => void removeEventDraft("all")}
                  >
                    Delete
                  </button>
                )
              )}
              <button
                type="button"
                className="btn"
                title="Create a copy of this event"
                onClick={() => {
                  const targetCal =
                    Number(copyCalId) > 0 ? Number(copyCalId) : eventDraft.calendarId;
                  const sSec = Math.floor(new Date(eventDraft.startLocal).getTime() / 1000);
                  const eSec = Math.floor(new Date(eventDraft.endLocal).getTime() / 1000);
                  if (!Number.isFinite(sSec) || !Number.isFinite(eSec)) return;
                  void saveCalendarEvent({
                    id: null,
                    calendarId: targetCal,
                    summary: eventDraft.summary.trim() || "Untitled event",
                    description: eventDraft.description || null,
                    location: eventDraft.location || null,
                    startUtc: sSec,
                    endUtc: eSec,
                    tzid: eventDraft.tzid || "UTC",
                    isAllDay: eventDraft.isAllDay,
                    rrule: eventDraft.rrule || null,
                    alarmOffsetSecs: eventDraft.alarmOffsetSecs,
                  })
                    .then(async () => {
                      setCalNotice(
                        targetCal !== eventDraft.calendarId
                          ? "Copied event to selected calendar."
                          : "Duplicated event.",
                      );
                      await reload();
                    })
                    .catch((e) => setStatusError(String(e)));
                }}
              >
                Duplicate
              </button>
              {calendars.filter((c) => !c.readOnly).length > 1 && (
                <select
                  className="tasks-select"
                  aria-label="Copy to calendar"
                  value={copyCalId || String(eventDraft.calendarId)}
                  onChange={(e) => setCopyCalId(e.currentTarget.value)}
                >
                  {calendars
                    .filter((c) => !c.readOnly)
                    .map((c) => (
                      <option key={String(c.id)} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                </select>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const ics = buildEventIcs(eventDraft);
                  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  const slug = (eventDraft.summary.trim() || "event")
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-|-$/g, "");
                  a.href = url;
                  a.download = `${slug || "event"}.ics`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Export .ics
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setEventDraft(null);
                  setEventModalState("normal");
                }}
              >
                Close
              </button>
            </div>
            </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
