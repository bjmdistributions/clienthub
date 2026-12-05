import { describe, expect, it } from "vitest";
import { proofLine, type BankProof } from "./bankProof";

const p = (x: Partial<BankProof>): BankProof => ({ day: "2026-12-02", proven: true, missing: 0, differs: 0, extra: 0, taken_back: 0, drift: 0, days_proven: 1, rows: [], ...x });

describe("R-701 the proof sentence", () => {
  it("says proven to the cent, when, and for how many days", () => {
    expect(proofLine(p({}), "2026-12-02")).toBe("Matches your bank to the cent, checked today.");
    expect(proofLine(p({ days_proven: 12 }), "2026-12-02")).toBe("Matches your bank to the cent, checked today. 12 checked days in a row.");
    expect(proofLine(p({ day: "2026-11-30" }), "2026-12-02")).toBe("Matches your bank to the cent, checked on Nov 30.");
  });
  it("says exactly what does not match", () => {
    expect(proofLine(p({ proven: false, missing: 2, differs: 1 }), "2026-12-02")).toBe("3 transactions do not match your bank, checked today.");
    expect(proofLine(p({ proven: false, extra: 1, taken_back: 1 }), "2026-12-02"))
      .toBe("1 transaction does not match your bank, and 1 charge your bank took back is still in your books, checked today.");
    expect(proofLine(p({ proven: false, drift: -12.5 }), "2026-12-02"))
      .toBe("Every transaction matches, and the total is off your bank's balance by $12.50, checked today.");
  });
  it("never uses an em dash", () => {
    expect(proofLine(p({ proven: false, missing: 1, taken_back: 2, drift: 3 }), "2026-12-02")).not.toContain("\u2014");
  });
});
