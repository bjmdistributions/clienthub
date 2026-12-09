import type { CalendarEventCategory, CalendarEventItem } from "./api";

export type CalendarMode = "week" | "month";
export type CalendarFilter = "all" | CalendarEventCategory;

export const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export function parseIsoDay(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
}

export function toIsoDay(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function shiftDays(iso: string, delta: number): string {
  const dt = parseIsoDay(iso);
  dt.setDate(dt.getDate() + delta);
  return toIsoDay(dt);
}

export function shiftMonths(iso: string, delta: number): string {
  const dt = parseIsoDay(iso);
  dt.setDate(1);
  dt.setMonth(dt.getMonth() + delta);
  return toIsoDay(dt);
}

/** Monday (YYYY-MM-DD) of the Mon-Sun week containing `iso`. */
export function mondayOf(iso: string): string {
  const dt = parseIsoDay(iso);
  const dow = dt.getDay(); // 0=Sun, 1=Mon..6=Sat
  const offset = dow === 0 ? -6 : 1 - dow;
  dt.setDate(dt.getDate() + offset);
  return toIsoDay(dt);
}

/** 7 YYYY-MM-DD strings from Monday to Sunday for the week containing `anchor`. */
export function weekDays(anchor: string): string[] {
  const mon = mondayOf(anchor);
  return Array.from({ length: 7 }, (_, i) => shiftDays(mon, i));
}

/** 35 or 42 YYYY-MM-DD cells (Mon-Sun rows) covering the full calendar month of `anchor`. */
export function monthGridDays(anchor: string): { days: string[]; monthPrefix: string; from: string; to: string } {
  const dt = parseIsoDay(anchor);
  const year = dt.getFullYear();
  const month = dt.getMonth();
  const firstIso = toIsoDay(new Date(year, month, 1, 12, 0, 0));
  const lastIso = toIsoDay(new Date(year, month + 1, 0, 12, 0, 0));
  const start = mondayOf(firstIso);
  const lastMon = mondayOf(lastIso);
  const end = shiftDays(lastMon, 6);
  const days: string[] = [];
  let cur = start;
  while (cur <= end && days.length < 42) {
    days.push(cur);
    cur = shiftDays(cur, 1);
  }
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}`;
  return { days, monthPrefix, from: days[0], to: days[days.length - 1] };
}

export function weekRangeHeading(anchor: string): string {
  const days = weekDays(anchor);
  const a = parseIsoDay(days[0]);
  const b = parseIsoDay(days[6]);
  const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  const sameYear = a.getFullYear() === b.getFullYear();
  const ma = a.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (sameMonth) {
    return `${ma} – ${b.getDate()}, ${b.getFullYear()}`;
  }
  if (sameYear) {
    const mb = b.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `${ma} – ${mb}, ${b.getFullYear()}`;
  }
  return `${a.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} – ${b.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
}

export function monthHeading(anchor: string): string {
  return parseIsoDay(anchor).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export function friendlyDay(iso: string, today?: string): string {
  if (!iso) return "";
  const label = parseIsoDay(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  if (today && iso === today) return `Today · ${label}`;
  if (today && iso === shiftDays(today, 1)) return `Tomorrow · ${label}`;
  if (today && iso === shiftDays(today, -1)) return `Yesterday · ${label}`;
  return label;
}

export function formatClock(hhmm: string, use24 = false): string {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return "";
  if (use24) return hhmm;
  const [h, m] = hhmm.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${period}` : `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

export function filterEvents(events: readonly CalendarEventItem[], filter: CalendarFilter): CalendarEventItem[] {
  if (filter === "all") return [...events];
  return events.filter((e) => e.category === filter);
}

export function groupEventsByDay(events: readonly CalendarEventItem[]): Record<string, CalendarEventItem[]> {
  const out: Record<string, CalendarEventItem[]> = {};
  for (const ev of events) {
    if (!out[ev.day]) out[ev.day] = [];
    out[ev.day].push(ev);
  }
  return out;
}
