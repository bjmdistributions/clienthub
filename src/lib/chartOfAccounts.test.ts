import { describe, expect, it } from "vitest";
import { CAT_TAX, customGroup, customFallbackLabel, isZelle, taxOf, whatnotRows, whatnotYear, zelleGroups, zellePerson, zelleTotals } from "./chartOfAccounts";
import { CATEGORIES } from "../components/FinancialsView";

const row = (id: string, day: string, amount: number, direction: "in" | "out", description: string, category = "", extra: object = {}) =>
  ({ id, posted_at: day, amount, direction, description, category, counterparty_name: "", rail: "", confirmed_method: "", ...extra });

describe("what a category does to the return", () => {
  it("has a line for every category in the list", () => {
    const missing = CATEGORIES.filter((c) => c.value && c.value !== "whatnot_unsold" && !CAT_TAX[c.value]).map((c) => c.value);
    expect(missing).toEqual([]);
  });
  it("marks the ones he has mislabelled before", () => {
    expect(taxOf("owner_draw").tax).toBe("not");
    expect(taxOf("estimated_tax").tax).toBe("not");
    expect(taxOf("card_payment").tax).toBe("not");
    expect(taxOf("professional").tax).toBe("writeoff");
    expect(taxOf("card_rewards").tax).toBe("less_cost");
    expect(taxOf("meals").label).toBe("Part write-off");
    expect(taxOf("").label).toBe("Not sorted");
  });
  it("gives one of his own categories its group's treatment and his note", () => {
    expect(customGroup("u_opx_phone_plan")).toBe("Operating expenses");
    expect(customGroup("u_opx_")).toBe("");
    expect(customGroup("u_opx_Phone")).toBe("");
    const t = taxOf("u_opx_phone_plan", "", "The business line on the family plan");
    expect(t.tax).toBe("writeoff");
    expect(t.line).toMatch(/^The business line on the family plan\. A cost of running/);
    expect(taxOf("u_trf_money_to_family").tax).toBe("not");
    expect(customFallbackLabel("u_opx_phone_plan")).toBe("Phone plan");
  });
});

describe("Zelle", () => {
  it("knows a Zelle from the bank's words, and his own answer wins", () => {
    expect(isZelle(row("a", "2031-01-05", 50, "out", "Zelle payment to Rosa Marin 20111222333"))).toBe(true);
    expect(isZelle(row("b", "2031-01-05", 50, "out", "QUICKPAY WITH ZELLE PAYMENT TO DEL NORTE 9911"))).toBe(true);
    expect(isZelle(row("c", "2031-01-05", 50, "out", "CARD PURCHASE HARDWARE"))).toBe(false);
    expect(isZelle(row("d", "2031-01-05", 50, "out", "Zelle payment to Rosa", "", { confirmed_method: "wire" }))).toBe(false);
    expect(isZelle(row("e", "2031-01-05", 50, "out", "ONLINE PAYMENT", "", { confirmed_method: "zelle" }))).toBe(true);
  });
  it("reads the person, and the payee on the row wins", () => {
    expect(zellePerson(row("a", "", 1, "out", "Zelle payment to Rosa Marin 20111222333"))).toBe("Rosa Marin");
    expect(zellePerson(row("b", "", 1, "out", "ZELLE PAYMENT TO ROSA MARIN JPM99a1b2c3d4"))).toBe("Rosa Marin");
    expect(zellePerson(row("c", "", 1, "in", "Zelle payment from DEL NORTE TRADING Conf# 8812"))).toBe("Del Norte Trading");
    expect(zellePerson(row("d", "", 1, "out", "Zelle payment to R M 123456789", "", { counterparty_name: "Mom" }))).toBe("Mom");
    expect(zellePerson(row("e", "", 1, "out", "ZELLE DEBIT"))).toBe("No name on the payment");
  });
  it("groups a year by person and says how the money is filed", () => {
    const txns = [
      row("a", "2031-01-05", 60, "out", "Zelle payment to Rosa Marin 111111111", "utilities"),
      row("b", "2031-02-05", 60, "out", "Zelle payment to Rosa Marin 222222222", "utilities"),
      row("c", "2031-03-05", 45, "out", "Zelle payment to Rosa Marin 333333333"),
      row("d", "2031-03-09", 900, "out", "Zelle payment to Del Norte 444444444", "", { alloc_count: 1 }),
      row("e", "2030-12-30", 10, "out", "Zelle payment to Rosa Marin 555555555"),
      row("f", "2031-03-09", 20, "in", "Zelle payment from Ana 666666666"),
      row("g", "2031-04-01", 70, "out", "Zelle payment to Rosa Marin 777777777", "owner_draw"),
    ];
    const g = zelleGroups(txns, 2031, "out");
    expect(g.map((x) => x.person)).toEqual(["Del Norte", "Rosa Marin"]);
    expect(g[1].rows.map((r) => r.id)).toEqual(["g", "c", "b", "a"]);
    expect(g[1].filed).toEqual([["utilities", 120, 2], ["owner_draw", 70, 1], ["", 45, 1]]);
    const tot = zelleTotals(g.flatMap((x) => x.rows), () => "");
    expect(tot).toEqual({ total: 1135, writeoff: 1020, other: 0, not: 70, unsorted: 45, unsortedRows: 1 });
  });
});

describe("Whatnot", () => {
  const txns = [
    row("s1", "2031-01-15", 350, "out", "Zelle payment to Seller One", "whatnot_stock"),
    row("s2", "2031-02-01", 300, "out", "Zelle payment to Seller Two", "whatnot_stock"),
    row("s3", "2031-02-10", 50, "in", "Zelle payment from Seller Two", "whatnot_stock"),
    row("p1", "2031-03-01", 900, "in", "WHATNOT PAYOUT", "whatnot_payout"),
    row("f1", "2031-03-02", 20, "out", "WHATNOT LABELS", "whatnot_fees"),
    row("x", "2030-06-01", 999, "out", "old", "whatnot_stock"),
  ];
  it("does not guess a cost before the year is counted", () => {
    const y = whatnotYear(txns, {}, 2031);
    expect(y.bought).toBe(600);
    expect(y.cost).toBeNull();
    expect(y.profit).toBeNull();
    expect(y.gross).toBe(900);
  });
  it("costs the year from the two counts and shows sales before fees", () => {
    const y = whatnotYear(txns, { "2030": { end: 100 }, "2031": { end: 200, fees: 100 } }, 2031);
    expect(y.begin).toBe(100);
    expect(y.cost).toBe(500);            // 100 + 600 - 200
    expect(y.gross).toBe(1000);          // 900 paid out + 100 kept
    expect(y.profit).toBe(380);          // 1000 - 100 kept - 20 paid - 500
    expect(y.returnOn).toBeCloseTo(0.76);
  });
  it("gives the tax report the same lines the Rust side does", () => {
    const rows = whatnotRows({ "2030": { end: 400 }, "2031": { end: 150, fees: 80 } }, 2031);
    const net = rows.reduce((s, r) => s + (r.direction === "in" ? r.amount : -r.amount), 0);
    expect(net).toBe(-250);
    expect(rows).toContainEqual({ category: "whatnot_payout", direction: "in", amount: 80 });
    expect(whatnotRows({ "2031": { end: 150 } }, 2032)).toEqual([{ category: "whatnot_unsold", direction: "out", amount: 150 }]);
    expect(whatnotRows({}, 2031)).toEqual([]);
  });
});
