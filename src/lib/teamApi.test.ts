import { describe, expect, it } from "vitest";
import { planMessageRaise, whenLabel } from "./teamApi";

const msg = (id: string) => ({ id, from_id: "u1", from_name: "Sam", body: "hi", created_at: "2026-12-02T15:00:00Z" });

describe("R-707 message pop-ups", () => {
  it("raises nothing on the first read, only remembers", () => {
    const p = planMessageRaise([msg("a"), msg("b")], null);
    expect(p.raise).toEqual([]);
    expect(p.seen).toEqual(["a", "b"]);
  });
  it("raises each new message once", () => {
    const first = planMessageRaise([msg("a")], []);
    expect(first.raise.map((m) => m.id)).toEqual(["a"]);
    const again = planMessageRaise([msg("b"), msg("a")], first.seen);
    expect(again.raise.map((m) => m.id)).toEqual(["b"]);
    const quiet = planMessageRaise([msg("b"), msg("a")], again.seen);
    expect(quiet.raise).toEqual([]);
  });
});

describe("whenLabel", () => {
  const now = new Date(2026, 11, 2, 16, 0);
  it("reads a time today, Yesterday, then a date", () => {
    expect(whenLabel(new Date(2026, 11, 2, 9, 5).toISOString(), now)).toMatch(/9:05/);
    expect(whenLabel(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toBe("Yesterday");
    expect(whenLabel(new Date(2026, 10, 20, 9, 5).toISOString(), now)).toMatch(/Nov/);
    expect(whenLabel("nonsense", now)).toBe("");
  });
});
