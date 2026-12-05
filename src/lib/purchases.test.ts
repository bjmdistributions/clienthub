import { describe, it, expect } from "vitest";
import { cleanLines, csvRowCount, dayWord, fromSupplier, gotWord, linesTotals, loadOwes, loadResults, loadStage, loadTotals, purchaseName, receivedProblem, shortsToAsk } from "./purchases";

describe("the invoice lines", () => {
  it("add up to the total and the units, to the cent, leaving out a line with no name or count", () => {
    const lines = [{ what: "Hats", qty: 100, price: 10.1 }, { what: "Caps", qty: 3, price: 0.33 }, { what: "", qty: 5, price: 9 }, { what: "Socks", qty: 0, price: 4 }];
    expect(linesTotals(lines)).toEqual({ units: 103, total: 1010.99 });
    expect(cleanLines(lines)).toEqual([{ what: "Hats", qty: 100, price: 10.1 }, { what: "Caps", qty: 3, price: 0.33 }]);
    expect(linesTotals([])).toEqual({ units: 0, total: 0 });
  });
});

describe("how an order reads", () => {
  it("says how many got here against how many were ordered", () => {
    expect(gotWord({ units_ordered: 200, units_received: 150 })).toBe("150 of 200");
    expect(gotWord({ units_ordered: 1200, units_received: null })).toBe("1,200 ordered");
    expect(gotWord({ units_ordered: 40, units_received: 0 })).toBe("0 of 40");
  });
  it("words a day plainly and nothing for no day", () => {
    expect(dayWord("2026-10-08")).toBe("Oct 8, 2026");
    expect(dayWord("")).toBe("");
    expect(dayWord("2026-13-01")).toBe("");
  });
  it("names an order from its supplier and invoice, else its first line", () => {
    expect(purchaseName({ supplier: "Sample Supply", invoiceNo: "INV-9" })).toBe("Sample Supply, invoice INV-9");
    expect(purchaseName({ supplier: " ", invoiceNo: "", firstLine: "Hats" })).toBe("Hats");
    expect(purchaseName({ supplier: "", invoiceNo: "" })).toBe("Purchase order");
  });
});

describe("counting an order in", () => {
  it("always needs the units and the day", () => {
    expect(receivedProblem(150, "2026-10-08")).toBe("");
    expect(receivedProblem(0, "2026-10-08")).toBe("");
    expect(receivedProblem(null, "2026-10-08")).toBe("Enter how many arrived.");
    expect(receivedProblem(150, "")).toBe("Say the day it was counted.");
  });
  it("takes the unit count from a CSV manifest: the filled rows under its header", () => {
    expect(csvRowCount("sku,qty\nA,1\nB,2\n\n,,\n")).toBe(2);
    expect(csvRowCount("")).toBe(0);
    expect(csvRowCount("sku,qty\n")).toBe(0);
  });
});

describe("R-715 a load marked sold out", () => {
  it("asks the units of a refunded invoice with none recorded, until one is typed (0 counts)", () => {
    const orders = [{ id: "a", refunded: true, short: 0 }, { id: "b", refunded: true, short: 4 }, { id: "c", refunded: false, short: 0 }, { id: "d", refunded: true }];
    expect(shortsToAsk(orders, {})).toEqual(["a", "d"]);
    expect(shortsToAsk(orders, { a: 0 })).toEqual(["d"]);
  });

  it("lists only sold-out loads, newest first, with what each cost, sold for and made, and the totals", () => {
    const row = (id: string, at: string, cost: number, sales: number, made: number, sup = "s1") => ({
      id, name: `Load ${id}`, supplier_id: sup, supplier_name: "Invented Supplier",
      buy: { invoice_no: `INV-${id}`, sold_out_at: at }, rollup: { bought: 10, load_cost: cost, sales, made_on_sold: made },
    });
    const rs = loadResults([row("a", "2026-11-02T10:00:00Z", 100, 150, 50), row("b", "", 1, 1, 0), row("c", "2026-11-20T10:00:00Z", 200, 0, -200)]);
    expect(rs.map((r) => [r.id, r.day, r.margin])).toEqual([["c", "2026-11-20", null], ["a", "2026-11-02", 50 / 150]]);
    expect(loadTotals(rs)).toEqual({ loads: 2, units: 20, paid: 300, sales: 150, made: -150, margin: -1 });
    expect(loadTotals([])).toEqual({ loads: 0, units: 0, paid: 0, sales: 0, made: 0, margin: null });
  });

  it("matches a load to its supplier by id, else by name", () => {
    const s = { id: "s1", name: "Invented Supplier" };
    expect(fromSupplier({ supplier_id: "s1", supplier_name: "Other" }, s)).toBe(true);
    expect(fromSupplier({ supplier_id: "s2", supplier_name: "Invented Supplier" }, s)).toBe(false);
    expect(fromSupplier({ supplier_id: "", supplier_name: " invented supplier " }, s)).toBe(true);
    expect(fromSupplier({ supplier_id: "", supplier_name: "" }, s)).toBe(false);
  });
});

// R-719: the pill says where the goods are; the supplier's side is a second word, only when something is owed.
describe("loadStage and loadOwes", () => {
  const f = (o: Partial<Parameters<typeof loadStage>[0]>) => ({ state: "ordered" as const, units_received: null, bought: 100, sold: 0, left: 100, owed_supplier: 0, ...o });
  it("reads not here yet until it is counted in, truck or no truck", () => {
    expect(loadStage(f({})).word).toBe("Ordered, not here yet");
    expect(loadStage(f({ state: "on_truck" })).word).toBe("On the truck");
  });
  it("reads in stock once counted, whatever the supplier is owed", () => {
    expect(loadStage(f({ state: "received", units_received: 100, owed_supplier: 50 })).word).toBe("In stock");
    expect(loadStage(f({ state: "done", units_received: 100 })).word).toBe("In stock");
    expect(loadOwes(f({ state: "received", units_received: 100, owed_supplier: 50 }))).toBe("Supplier owed");
    expect(loadOwes(f({ state: "done", units_received: 100 }))).toBe("");
    expect(loadOwes(f({ state: "refund_owed", units_received: 90 }))).toBe("Refund owed");
  });
  it("counts down as it sells and ends sold", () => {
    expect(loadStage(f({ state: "done", units_received: 100, sold: 40, left: 60 })).word).toBe("Selling, 60 left");
    expect(loadStage(f({ state: "done", units_received: 100, sold: 100, left: 0 })).word).toBe("All sold");
    expect(loadStage(f({ state: "sold_out", units_received: 100, sold: 80, left: 0 })).word).toBe("Sold out");
  });
});
