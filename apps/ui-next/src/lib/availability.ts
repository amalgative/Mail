export interface FreeSlotDay {
  readonly dayLabel: string;
  readonly slots: readonly string[];
}

export interface BusyOccurrenceLike {
  readonly startUtc: bigint | number;
  readonly endUtc: bigint | number;
  readonly isAllDay?: boolean;
}

function fmtTime(d: Date): string {
  return d.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Deterministic, zero-AI free-slot finder over the next `daysAhead` weekdays
 * (Mon–Fri, 09:00–17:00 local time).
 */
export function computeFreeSlots(
  occurrences: readonly BusyOccurrenceLike[],
  nowMs: number,
  slotMinutes = 30,
  daysAhead = 5,
  maxBlocksPerDay = 3,
): FreeSlotDay[] {
  const minGapMs = Math.max(15, slotMinutes) * 60_000;
  const timedBusy = occurrences
    .filter((o) => !o.isAllDay)
    .map((o) => ({
      start: Number(o.startUtc) * 1000,
      end: Number(o.endUtc) * 1000,
    }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start)
    .sort((a, b) => a.start - b.start);

  const cursor = new Date(nowMs);
  cursor.setSeconds(0, 0);
  // Start tomorrow if local time is past 4:30 PM.
  if (cursor.getHours() > 16 || (cursor.getHours() === 16 && cursor.getMinutes() >= 30)) {
    cursor.setDate(cursor.getDate() + 1);
  }
  cursor.setHours(0, 0, 0, 0);

  const out: FreeSlotDay[] = [];
  for (let guard = 0; guard < 18 && out.length < daysAhead; guard++) {
    const dow = cursor.getDay();
    if (dow !== 0 && dow !== 6) {
      const workStart = new Date(cursor);
      workStart.setHours(9, 0, 0, 0);
      const workEnd = new Date(cursor);
      workEnd.setHours(17, 0, 0, 0);

      // For today, round up to the next half-hour boundary.
      let winStart = workStart.getTime();
      if (winStart < nowMs) {
        const halfHour = 30 * 60_000;
        winStart = Math.max(winStart, Math.ceil(nowMs / halfHour) * halfHour);
      }
      const winEnd = workEnd.getTime();

      if (winEnd - winStart >= minGapMs) {
        const clipped = timedBusy
          .filter((b) => b.end > winStart && b.start < winEnd)
          .map((b) => ({
            start: Math.max(winStart, b.start),
            end: Math.min(winEnd, b.end),
          }))
          .sort((a, b) => a.start - b.start);

        const merged: { start: number; end: number }[] = [];
        for (const b of clipped) {
          const prev = merged[merged.length - 1];
          if (prev && b.start <= prev.end) {
            prev.end = Math.max(prev.end, b.end);
          } else {
            merged.push({ ...b });
          }
        }

        const gaps: string[] = [];
        let pos = winStart;
        for (const b of merged) {
          if (b.start - pos >= minGapMs) {
            gaps.push(`${fmtTime(new Date(pos))} – ${fmtTime(new Date(b.start))}`);
            if (gaps.length >= maxBlocksPerDay) break;
          }
          pos = Math.max(pos, b.end);
        }
        if (gaps.length < maxBlocksPerDay && winEnd - pos >= minGapMs) {
          gaps.push(`${fmtTime(new Date(pos))} – ${fmtTime(new Date(winEnd))}`);
        }

        if (gaps.length > 0) {
          const dayLabel = cursor.toLocaleDateString(undefined, {
            weekday: "short",
            month: "short",
            day: "numeric",
          });
          out.push({ dayLabel, slots: gaps });
        }
      }
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

export function formatAvailabilityText(days: readonly FreeSlotDay[], tzLabel?: string): string {
  const tz =
    tzLabel && tzLabel.trim()
      ? tzLabel.trim()
      : Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
  const lines = [`Here are some times that work on my end (${tz}):`];
  for (const d of days) {
    lines.push(`• ${d.dayLabel}: ${d.slots.join(", ")}`);
  }
  return lines.join("\n");
}
