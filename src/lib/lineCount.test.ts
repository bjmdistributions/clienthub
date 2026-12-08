// R-740: a product's final count typed on its row: the difference from what its boxes hold goes on one row of
// items not in a box, on the pallet chosen.
import { describe, expect, it } from "vitest";
import { planFinalCount, placeName, type WhCase } from "./deliveries";

const box = (id: string, pallet: number, contents: [string, string, number][], kind = "box"): WhCase => ({
  id, pallet, number: kind === "loose" ? 0 : 1, kind, notes: "", created_at: "", updated_at: "",
  contents: contents.map(([line_id, size, pairs]) => ({ line_id, size, pairs })),
});

describe("planFinalCount", () => {
  it("puts a first count on a new row not in a box", () => {
    expect(planFinalCount("a", [], 1, { Each: 480 })).toEqual({ kind: "save", caseId: null, notes: "", contents: [{ line_id: "a", size: "Each", pairs: 480 }] });
  });
  it("counts only the rest when boxes already hold some", () => {
    const cases = [box("b1", 1, [["a", "Each", 300]])];
    expect(planFinalCount("a", cases, 2, { Each: 480 })).toMatchObject({ kind: "save", caseId: null, contents: [{ pairs: 180 }] });
  });
  it("refuses a count below what the boxes hold", () => {
    const cases = [box("b1", 1, [["a", "Each", 300]])];
    expect(planFinalCount("a", cases, 1, { Each: 200 }).kind).toBe("error");
  });
  it("changes the row it already has and keeps the other products on it", () => {
    const cases = [box("l1", 1, [["a", "Each", 50], ["z", "Each", 7]], "loose")];
    expect(planFinalCount("a", cases, 1, { Each: 80 })).toEqual({ kind: "save", caseId: "l1", notes: "", contents: [{ line_id: "z", size: "Each", pairs: 7 }, { line_id: "a", size: "Each", pairs: 80 }] });
  });
  it("removes the row when nothing is left on it, and does nothing when the count is the same", () => {
    const cases = [box("l1", 1, [["a", "Each", 50]], "loose")];
    expect(planFinalCount("a", cases, 1, { Each: 0 })).toEqual({ kind: "remove", caseId: "l1" });
    expect(planFinalCount("a", cases, 1, { Each: 50 })).toEqual({ kind: "none" });
  });
  it("counts size by size", () => {
    const cases = [box("b1", 1, [["a", "7", 6], ["a", "8", 6]])];
    expect(planFinalCount("a", cases, 1, { "7": 6, "8": 10 })).toMatchObject({ kind: "save", contents: [{ size: "8", pairs: 4 }] });
  });
  it("refuses a count that is not a whole number", () => {
    expect(planFinalCount("a", [], 1, { Each: 1.5 }).kind).toBe("error");
  });
});

describe("placeName", () => {
  it("names the shelving as shelving, not as a pallet", () => {
    expect(placeName({ pallet: 3, location: "Shelving" })).toBe("On shelving");
    expect(placeName({ pallet: 2, location: "A4" })).toBe("Pallet 2 at A4");
    expect(placeName({ pallet: 2, location: "" })).toBe("Pallet 2");
  });
});
