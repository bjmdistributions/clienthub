import { describe, expect, it } from "vitest";
import { changeRate, toInvoiceLine } from "./invoiceImport";
import { read } from "./manifestGrid";

describe("R-697 lines from another invoice", () => {
  const rows = [
    ["Acme Supply", "", "", ""],
    ["Item", "Qty", "Unit price", "Total"],
    ["Blue mugs", "12", "$1.50", "$18.00"],
    ["Red plates", "3", "", "$100.00"],
    ["Freight", "", "", "45"],
    ["Total", "", "", "$163.00"],
  ];

  it("takes the price each, else the line total over the quantity, and a blank quantity is 1", () => {
    const r = read(rows, 1, { name: 0, qty: 1, each: 2, line: 3 });
    expect(r.lines.map(toInvoiceLine)).toEqual([
      { description: "Blue mugs", qty: 12, rate: 1.5, amount: 18 },
      { description: "Red plates", qty: 3, rate: 33.3333, amount: 3 * 33.3333 },
      { description: "Freight", qty: 1, rate: 45, amount: 45 },
    ]);
  });

  it("with only a line total picked, the line is one at that total", () => {
    const r = read(rows, 1, { name: 0, line: 3 });
    expect(toInvoiceLine(r.lines[0])).toEqual({ description: "Blue mugs", qty: 1, rate: 18, amount: 18 });
  });

  it("raises and lowers by dollars or percent, to the cent", () => {
    expect(changeRate(1.5, 2, "$", 1)).toBe(3.5);
    expect(changeRate(1.5, 2, "$", -1)).toBe(-0.5);
    expect(changeRate(1.37, 10, "%", 1)).toBe(1.51);
    expect(changeRate(20, 10, "%", -1)).toBe(18);
    expect(changeRate(0.1, 0.2, "$", 1)).toBe(0.3);
  });

  it("a rate finer than a cent keeps four places", () => {
    expect(changeRate(0.125, 0.1, "$", 1)).toBe(0.225);
    expect(changeRate(33.3333, 2, "$", 1)).toBe(35.3333);
  });
});
