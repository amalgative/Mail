export interface TaskChecklistItem {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
}

export interface ParsedTaskDescription {
  readonly notes: string;
  readonly items: TaskChecklistItem[];
  readonly linkedMessageId: number | null;
}

const MSG_LINK_RE = /\[msg:(\d+)\]/;
const CHECKLIST_LINE_RE = /^\s*-\s*\[([ xX])\]\s+(.+)$/;

function makeItemId(index: number, text: string): string {
  return `cl-${index}-${text.slice(0, 12).replace(/\s+/g, "_")}`;
}

export function parseTaskDescription(raw: string): ParsedTaskDescription {
  const linkMatch = MSG_LINK_RE.exec(raw);
  const linkedMessageId =
    linkMatch && Number.isFinite(Number(linkMatch[1])) && Number(linkMatch[1]) > 0
      ? Number(linkMatch[1])
      : null;

  const withoutLink = raw.replace(/\n?\[msg:\d+\]/g, "");
  const noteLines: string[] = [];
  const items: TaskChecklistItem[] = [];

  for (const line of withoutLink.split(/\r?\n/)) {
    const m = CHECKLIST_LINE_RE.exec(line);
    if (m) {
      const done = m[1]!.toLowerCase() === "x";
      const text = m[2]!.trim();
      if (text) {
        items.push({ id: makeItemId(items.length, text), text, done });
      }
    } else {
      noteLines.push(line);
    }
  }

  return {
    notes: noteLines.join("\n").trim(),
    items,
    linkedMessageId,
  };
}

export function serializeTaskDescription(
  notes: string,
  items: readonly TaskChecklistItem[],
  linkedMessageId: number | null,
): string {
  const parts: string[] = [];
  const cleanNotes = notes.trim();
  if (cleanNotes) parts.push(cleanNotes);
  const checklistLines = items
    .map((item) => {
      const text = item.text.trim();
      return text ? `- [${item.done ? "x" : " "}] ${text}` : "";
    })
    .filter(Boolean);
  if (checklistLines.length > 0) parts.push(checklistLines.join("\n"));
  if (linkedMessageId !== null && linkedMessageId > 0) {
    parts.push(`[msg:${linkedMessageId}]`);
  }
  return parts.join("\n");
}

export function getChecklistProgress(raw: string): { done: number; total: number } {
  const { items } = parseTaskDescription(raw);
  let done = 0;
  for (const item of items) {
    if (item.done) done += 1;
  }
  return { done, total: items.length };
}

export type SnoozePreset = "1h" | "tonight" | "tomorrow" | "next_week";

export function computeSnoozeDue(preset: SnoozePreset): { dueUtc: number; isAllDay: boolean } {
  const now = new Date();
  if (preset === "1h") {
    return { dueUtc: Math.floor(now.getTime() / 1000) + 3600, isAllDay: false };
  }
  if (preset === "tonight") {
    const mins = now.getHours() * 60 + now.getMinutes();
    if (mins > 17 * 60 + 30) {
      const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0);
      return { dueUtc: Math.floor(tmr.getTime() / 1000), isAllDay: false };
    }
    const eve = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0);
    return { dueUtc: Math.floor(eve.getTime() / 1000), isAllDay: false };
  }
  const days = preset === "tomorrow" ? 1 : 7;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const iso = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(
    target.getDate(),
  ).padStart(2, "0")}`;
  return {
    dueUtc: Math.floor(new Date(`${iso}T00:00:00Z`).getTime() / 1000),
    isAllDay: true,
  };
}

export function snoozePresetLabel(preset: SnoozePreset): string {
  switch (preset) {
    case "1h":
      return "+1h";
    case "tonight":
      return "Tonight";
    case "tomorrow":
      return "Tomorrow";
    case "next_week":
      return "Next Week";
  }
}
