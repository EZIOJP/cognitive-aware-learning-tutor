import { focusToast } from "./focusToast";

export type HydrationState = {
  enabled: boolean;
  intervalMinutes: number;
  quietStart: string;
  quietEnd: string;
  dueAt: number;
  day: string;
  glasses: number;
};

const key = "calt:bodycare:hydration";
export const hydrationChanged = "calt:hydration:changed";
const minute = 60_000;

function dayKey(now: Date) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].join("-");
}

function minuteOfDay(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function isHydrationQuiet(now: Date, start: string, end: string): boolean {
  const current = now.getHours() * 60 + now.getMinutes();
  const from = minuteOfDay(start), until = minuteOfDay(end);
  if (from === until) return false;
  return from < until ? current >= from && current < until : current >= from || current < until;
}

export function loadHydration(now = new Date()): HydrationState {
  const today = dayKey(now);
  const defaults: HydrationState = {
    enabled: false, intervalMinutes: 60, quietStart: "22:00", quietEnd: "07:00",
    dueAt: 0, day: today, glasses: 0,
  };
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<HydrationState>;
    const clock = (v: unknown) => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
    return {
      enabled: value.enabled === true,
      intervalMinutes: Math.max(15, Math.min(240, Math.round(Number(value.intervalMinutes) || 60))),
      quietStart: clock(value.quietStart) ? value.quietStart! : defaults.quietStart,
      quietEnd: clock(value.quietEnd) ? value.quietEnd! : defaults.quietEnd,
      dueAt: Number.isFinite(value.dueAt) ? Math.max(0, value.dueAt!) : 0,
      day: today,
      glasses: value.day === today ? Math.max(0, Math.floor(Number(value.glasses) || 0)) : 0,
    };
  } catch {
    return defaults;
  }
}

function saveHydration(value: HydrationState): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(hydrationChanged));
    return true;
  } catch {
    return false;
  }
}

export function updateHydration(patch: Partial<HydrationState>, now = new Date()): void {
  const old = loadHydration(now);
  const next = { ...old, ...patch };
  if (!next.enabled) next.dueAt = 0;
  else if (!old.enabled || patch.intervalMinutes !== undefined)
    next.dueAt = now.getTime() + next.intervalMinutes * minute;
  saveHydration(next);
}

export function recordHydration(action: "log" | "snooze", now = new Date()): void {
  const value = loadHydration(now);
  if (action === "log") value.glasses += 1;
  if (value.enabled) value.dueAt = now.getTime() + (action === "snooze" ? 15 : value.intervalMinutes) * minute;
  saveHydration(value);
}

export function checkHydrationReminder(now = new Date()): void {
  const value = loadHydration(now);
  if (!value.enabled || isHydrationQuiet(now, value.quietStart, value.quietEnd)) return;
  if (!value.dueAt) {
    saveHydration({ ...value, dueAt: now.getTime() + value.intervalMinutes * minute });
    return;
  }
  if (now.getTime() < value.dueAt) return;
  if (saveHydration({ ...value, dueAt: now.getTime() + value.intervalMinutes * minute })) {
    focusToast("CALT · Water break", "Log a glass or snooze in Settings → Day.");
  }
}
