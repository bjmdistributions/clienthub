import { describe, expect, it } from "vitest";
import { darkAt } from "./autoTheme";

const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m);

describe("R-708 Auto theme", () => {
  it("is dark from 7 pm and light from 7 am", () => {
    expect(darkAt(at(18, 59))).toBe(false);
    expect(darkAt(at(19, 0))).toBe(true);
    expect(darkAt(at(23, 30))).toBe(true);
    expect(darkAt(at(0, 0))).toBe(true);
    expect(darkAt(at(6, 59))).toBe(true);
    expect(darkAt(at(7, 0))).toBe(false);
    expect(darkAt(at(12, 0))).toBe(false);
  });
});
