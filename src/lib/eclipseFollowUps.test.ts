import { describe, expect, it } from "vitest";
import { addDays, lateLabel } from "./eclipseFollowUps";

describe("eclipseFollowUps", () => {
  it("moves a day as a calendar day, across months, years and clock changes", () => {
    expect(addDays("2026-12-09", 1)).toBe("2026-12-10");
    expect(addDays("2026-12-09", 7)).toBe("2026-12-16");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
  it("says how late in plain words", () => {
    expect(lateLabel(0)).toBe("Due today");
    expect(lateLabel(1)).toBe("1 day late");
    expect(lateLabel(26)).toBe("26 days late");
  });
});
