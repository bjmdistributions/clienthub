import { describe, expect, it } from "vitest";
import { SEARCH_SELECT_MIN, matchChoices, type Choice } from "./searchSelect";

const c = (index: number, label: string, group = "", disabled = false): Choice => ({ index, label, group, disabled });
const all = [c(0, ""), c(1, "Shipping & freight", "Cost of goods"), c(2, "Fuel & auto", "Operating expenses"), c(3, "Rent & warehouse", "Operating expenses"), c(4, "Refund to a customer", "Sales reductions")];

describe("R-815 a long dropdown is searched by typing", () => {
  it("is for more than eight choices", () => {
    expect(SEARCH_SELECT_MIN).toBe(9);
  });
  it("keeps every choice until something is typed", () => {
    expect(matchChoices(all, "")).toEqual(all);
    expect(matchChoices(all, "   ")).toEqual(all);
  });
  it("finds a choice by any part of its words, in any case", () => {
    expect(matchChoices(all, "FREI").map((x) => x.index)).toEqual([1]);
    expect(matchChoices(all, "re").map((x) => x.index)).toEqual([1, 3, 4]);
  });
  it("needs every typed word, in any order", () => {
    expect(matchChoices(all, "customer refund").map((x) => x.index)).toEqual([4]);
    expect(matchChoices(all, "refund rent")).toEqual([]);
  });
  it("finds a choice by the heading it sits under", () => {
    expect(matchChoices(all, "operating").map((x) => x.index)).toEqual([2, 3]);
  });
});
