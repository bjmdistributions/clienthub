import { describe, expect, it } from "vitest";
import { deck, pitchDraft, starting, summary } from "./eclipseSetup";

describe("Eclipse setup slides (R-822, R-824)", () => {
  it("asks a company seven questions and a logistics account four, about loads only", () => {
    const company = deck("company", true).filter((s) => s.key);
    expect(company.map((s) => s.key)).toEqual(["does", "goods", "who", "skip", "reach", "size", "pitch"]);
    const loads = deck("logistics", true).filter((s) => s.key);
    expect(loads.map((s) => s.key)).toEqual(["l_do", "l_move", "l_lane", "l_first"]);
    const words = JSON.stringify(deck("logistics", true)).toLowerCase();
    for (const w of ["supplier", "buyer", "profit", "leads"]) {
      // Named only where Eclipse says what it will not talk about.
      expect(words.split(w).length - 1).toBeLessThanOrEqual(1);
    }
  });

  it("opens differently for a new company and for an owner who already uses Eclipse", () => {
    expect(deck("company", true)[0].ask).toContain("Hi. I'm Eclipse");
    expect(deck("company", false)[0].ask).toContain("only on your account");
  });

  it("starts from what was saved, else from a few ticks", () => {
    expect(starting("company", null)).toEqual({ who: ["3pls"], skip: ["freight"], reach: "state" });
    expect(starting("company", { goods: ["toys"] })).toEqual({ goods: ["toys"] });
    expect(starting("logistics", {})).toEqual({ l_do: ["booking"] });
  });

  it("drafts the introduction from the answers", () => {
    const p = pitchDraft({ goods: ["shoes", "clothing"], town: "Newark, NJ", size: "truckload" });
    expect(p).toContain("in Newark, NJ");
    expect(p).toContain("overstock shoes and clothing");
    expect(p).toContain("by the truckload,");
    expect(pitchDraft({ size: "truckloads" })).toContain("several truckloads at a time");
    expect(pitchDraft({})).toContain("overstock and closeout goods");
    expect(pitchDraft({})).not.toContain("—");
  });

  it("sums up in the words he picked, and always names who is left out", () => {
    const rows = summary("company", { goods: ["shoes"], brands: "Nike", skip: ["freight"], reach: "neighbors", town: "Newark, NJ" });
    expect(rows.find((r) => r.label === "Goods you want")?.value).toBe("Shoes, Nike");
    expect(rows.find((r) => r.label === "Left out of every search")?.value).toBe("Freight brokers and trucking, Anyone already in Ecliptr");
    expect(rows.find((r) => r.label === "Where to look")?.value).toBe("Newark, NJ, My state and the ones next to it");
    expect(summary("logistics", { l_do: ["booking", "paying"] })).toEqual([{ label: "What you handle", value: "Booking the carrier, Paying carriers" }]);
  });
});
