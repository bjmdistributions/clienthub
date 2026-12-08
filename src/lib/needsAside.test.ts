import { describe, expect, it } from "vitest";
import { asideCount, parseAside, pruneAside } from "./needsAside";

describe("R-749: what is put aside on Needs you", () => {
  it("reads nothing from a missing or broken store", () => {
    expect(parseAside(null)).toEqual({});
    expect(parseAside("not json")).toEqual({});
    expect(parseAside("[1,2]")).toEqual({});
  });
  it("counts each thing a row stood for, so the bell leaves out the same number", () => {
    const a = parseAside(JSON.stringify({ "call:c1": { n: 1, title: "Dana Reyes", line: "Wants a call", at: "" }, lots: { n: 4, title: "4 new lots", line: "", at: "" } }));
    expect(asideCount(a)).toBe(5);
  });
  it("drops a row once the thing it stood for was settled somewhere else", () => {
    const a = parseAside(JSON.stringify({ "call:c1": { n: 1, title: "a", line: "", at: "" }, "task:t1": { n: 1, title: "b", line: "", at: "" } }));
    expect(Object.keys(pruneAside(a, new Set(["task:t1"])))).toEqual(["task:t1"]);
  });
});
