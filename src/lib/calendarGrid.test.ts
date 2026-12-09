import { describe, expect, it } from "vitest";
import {
  filterEvents,
  formatClock,
  mondayOf,
  monthGridDays,
  shiftDays,
  weekDays,
  weekRangeHeading,
} from "./calendarGrid";
import type { CalendarEventItem } from "./api";

describe("calendarGrid", () => {
  it("computes Mon-Sun weeks accurately across Sunday and month boundaries", () => {
    // 2026-12-09 is a Wednesday; Monday is 2026-12-07, Sunday is 2026-12-13.
    expect(mondayOf("2026-12-09")).toBe("2026-12-07");
    expect(mondayOf("2026-12-13")).toBe("2026-12-07");
    expect(mondayOf("2026-12-07")).toBe("2026-12-07");
    const days = weekDays("2026-12-09");
    expect(days).toHaveLength(7);
    expect(days[0]).toBe("2026-12-07");
    expect(days[6]).toBe("2026-12-13");
    expect(weekRangeHeading("2026-12-09")).toBe("Dec 7 – 13, 2026");
  });

  it("builds full Mon-Sun month grids without missing boundary days", () => {
    const g = monthGridDays("2026-12-09");
    expect(g.monthPrefix).toBe("2026-12");
    expect(g.days.length % 7).toBe(0);
    expect(g.days[0]).toBe("2026-11-30"); // Monday before Dec 1, 2026 (Tue)
    expect(g.days).toContain("2026-12-01");
    expect(g.days).toContain("2026-12-31");
    expect(g.from).toBe(g.days[0]);
    expect(g.to).toBe(g.days[g.days.length - 1]);
  });

  it("formats 12-hour and 24-hour times cleanly", () => {
    expect(formatClock("")).toBe("");
    expect(formatClock("09:00", false)).toBe("9 AM");
    expect(formatClock("14:30", false)).toBe("2:30 PM");
    expect(formatClock("00:15", false)).toBe("12:15 AM");
    expect(formatClock("14:30", true)).toBe("14:30");
  });

  it("shifts days across month boundaries", () => {
    expect(shiftDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDays("2027-01-01", -1)).toBe("2026-12-31");
  });

  it("filters calendar events by category", () => {
    const sample = [
      { key: "1", id: "1", kind: "plan", category: "plans", day: "2026-12-09", time: "", title: "Plan", subtitle: "", done: false, urgent: false },
      { key: "2", id: "2", kind: "bill", category: "money", day: "2026-12-09", time: "", title: "Rent", subtitle: "", done: false, urgent: false },
      { key: "3", id: "3", kind: "pickup", category: "trucks", day: "2026-12-09", time: "08:00", title: "Pickup", subtitle: "", done: false, urgent: false },
    ] as CalendarEventItem[];
    expect(filterEvents(sample, "all")).toHaveLength(3);
    expect(filterEvents(sample, "plans").map((e) => e.id)).toEqual(["1"]);
    expect(filterEvents(sample, "money").map((e) => e.id)).toEqual(["2"]);
    expect(filterEvents(sample, "trucks").map((e) => e.id)).toEqual(["3"]);
  });
});
