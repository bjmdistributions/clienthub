import { describe, expect, it } from "vitest";
import { costPlus, priced, startPrice, totals, typedPrice } from "./palletManifest";
import type { PalletManifestRow } from "./api";

const row = (key: string, qty: number, listing: number | null, cost: number | null): PalletManifestRow => ({ key, product: "MP", variant: key, sku: "", qty, listing, cost });

describe("R-768 manifest prices", () => {
  it("adds dollars to the landed cost and rounds up to the next whole dollar", () => {
    expect(costPlus(3.47, 2)).toBe(6);
    expect(costPlus(3.47, 0)).toBe(4);
    expect(costPlus(4, 2)).toBe(6);
    expect(costPlus(1170 / 170, 0)).toBe(7);
    // A cost that is a whole dollar after float noise stays that dollar.
    expect(costPlus(0.1 + 0.2 + 4.7, 0)).toBe(5);
  });

  it("starts each box from the choice, blank where the choice has nothing", () => {
    const r = row("King", 10, 25, 3.47);
    expect(startPrice(r, "listing", 2)).toBe(25);
    expect(startPrice(r, "cost", 2)).toBe(6);
    expect(startPrice(r, "typed", 2)).toBeNull();
    expect(startPrice(row("Queen", 1, null, null), "listing", 0)).toBeNull();
    expect(startPrice(row("Queen", 1, null, null), "cost", 2)).toBeNull();
  });

  it("reads a typed price and keeps it over the choice", () => {
    expect(typedPrice("$1,200.50")).toBe(1200.5);
    expect(typedPrice(" ")).toBeNull();
    expect(typedPrice("abc")).toBeNull();
    expect(typedPrice("-3")).toBeNull();
    const rows = [row("King", 10, 25, 3.47), row("Queen", 3, null, null)];
    const lines = priced(rows, "cost", 2, { Queen: "9" });
    expect(lines.map((l) => l.price)).toEqual([6, 9]);
    expect(totals(lines)).toEqual({ units: 13, value: 87, unpriced: 0 });
    // Clearing a typed box leaves that line without a price.
    expect(totals(priced(rows, "cost", 2, { Queen: "" }))).toEqual({ units: 13, value: 60, unpriced: 1 });
  });
});
