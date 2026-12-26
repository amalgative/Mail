export interface FlagColourDef {
  readonly mask: number;
  readonly name: string;
  readonly hex: string;
}

export const FLAG_COLOURS: readonly FlagColourDef[] = [
  { mask: 1, name: "Red", hex: "#FF3B30" },
  { mask: 2, name: "Orange", hex: "#FF9500" },
  { mask: 4, name: "Yellow", hex: "#FFCC00" },
  { mask: 8, name: "Green", hex: "#28CD41" },
  { mask: 16, name: "Blue", hex: "#007AFF" },
  { mask: 32, name: "Purple", hex: "#AF52DE" },
  { mask: 64, name: "Gray", hex: "#8E8E93" },
] as const;

export function flagColourHex(mask: number | undefined, flagged: boolean | undefined): string | null {
  if (!flagged && (!mask || mask === 0)) return null;
  const m = mask ?? 0;
  for (const c of FLAG_COLOURS) {
    if ((m & c.mask) !== 0) return c.hex;
  }
  return "#FF9500";
}

const FLAG_LABELS_KEY = "lm-mail:flag-labels:v1";

export function getFlagLabelsPref(): Record<number, string> {
  try {
    const raw = localStorage.getItem(FLAG_LABELS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    const out: Record<number, string> = {};
    for (const c of FLAG_COLOURS) {
      const val = parsed[String(c.mask)];
      if (typeof val === "string" && val.trim()) out[c.mask] = val.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function setFlagLabelsPref(labels: Readonly<Record<number, string>>): void {
  try {
    localStorage.setItem(FLAG_LABELS_KEY, JSON.stringify(labels));
    window.dispatchEvent(new Event("lm-flag-labels-changed"));
  } catch {
    // ignore
  }
}

export function flagColourLabel(mask: number): string {
  const custom = getFlagLabelsPref()[mask];
  if (custom) return custom;
  return FLAG_COLOURS.find((c) => c.mask === mask)?.name ?? "Flag";
}
