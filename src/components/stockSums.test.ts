import { describe, expect, it } from "vitest";
import type { StockProduct, WarehouseStock } from "../lib/api";
import { formatPalletName, matchesStockQuery, placesOf, planMultiPalletSale, sellable, sellableVariants, stockTotals } from "./stockSums";

// Invented stock: a sneaker in two sizes on pallets 3 and 7 of one load, a bottle on pallet 1 of another.
const place = (load_id: string, pallet: number, qty: number, boxes: number, lines: string[]) => ({ load_id, load: load_id === "L1" ? "Load 12" : "Load 9", pallet, place: `A${pallet}`, boxes, qty, lines });
const sneaker: StockProduct = {
  name: "Canvas sneaker", lot_id: "lot1", listing: "off the storefront", unit_price: 22, photo: "", qty: 168, boxes: 14,
  variants: [
    { label: "Size 9", qty: 72, unit_price: 24, places: [place("L1", 3, 48, 4, ["a"]), place("L1", 7, 24, 2, ["a"])] },
    { label: "Size 10", qty: 36, places: [place("L1", 3, 36, 3, ["b"])] },
    { label: "Size 11", qty: 60, places: [place("L1", 7, 60, 5, ["c"])] },
  ],
};
const bottle: StockProduct = { name: "Water bottle", lot_id: "", listing: "", unit_price: 0, photo: "", qty: 312, boxes: 13, variants: [{ label: "", qty: 312, places: [place("L2", 1, 312, 13, ["d"])] }] };
const stock: WarehouseStock = { products: [sneaker, bottle], older: [{ name: "Hats", kind: "Product", units: 10 }], units: 490, boxes: 27, costs: { L1: 9.5 } };

describe("Warehouse > Stock sums (R-784, R-785)", () => {
  it("puts a product's sizes together on each pallet", () => {
    expect(placesOf(sneaker).map((p) => [p.pallet, p.qty, p.boxes])).toEqual([[3, 84, 7], [7, 84, 7]]);
    // The stock handed in is not changed by adding the sizes up.
    expect(sneaker.variants[0].places[0].qty).toBe(48);
  });

  it("offers only what stands on the pallet he named, with the lines to sell from", () => {
    expect(sellable(sneaker, "L1|3")).toEqual([
      { label: "Size 9", load_id: "L1", pallet: 3, qty: 48, lines: ["a"], unit_price: 24 },
      { label: "Size 10", load_id: "L1", pallet: 3, qty: 36, lines: ["b"], unit_price: 0 },
    ]);
    expect(sellable(sneaker, "L1|7").map((c) => c.label)).toEqual(["Size 9", "Size 11"]);
    expect(sellable(sneaker, "L2|1")).toEqual([]);
  });

  it("counts the units on loads, the pallets holding them, and the cost only where a load has one", () => {
    expect(stockTotals(stock)).toEqual({ units: 480, pallets: 3, cost: 1596 });
    expect(stockTotals({ ...stock, costs: undefined })).toEqual({ units: 480, pallets: 3, cost: 0 });
  });

  it("leaves a place an older server sent without lines unsellable rather than guessing", () => {
    const old: StockProduct = { ...bottle, variants: [{ label: "", qty: 312, places: [{ load_id: "L2", load: "Load 9", pallet: 1, place: "A1", boxes: 13, qty: 312 }] }] };
    expect(sellable(old, "L2|1")).toEqual([]);
  });

  it("formats pallet names consistently across short codes, long locations, and unplaced pallets", () => {
    expect(formatPalletName(3, "A3")).toBe("Pallet A3");
    expect(formatPalletName(7, " B-12 ")).toBe("Pallet B-12");
    expect(formatPalletName(2, "Back by office")).toBe("Pallet P2 (Back by office)");
    expect(formatPalletName(5, "")).toBe("Pallet P5");
    expect(formatPalletName(5, undefined)).toBe("Pallet P5");
  });

  it("allocates a multi-pallet sale across pallets and pro-rates cash to the exact cent", () => {
    const size9 = sellableVariants(sneaker).find((v) => v.label === "Size 9")!;
    expect(size9.qty).toBe(72);
    const plan = planMultiPalletSale(size9.places, 60, 100);
    expect(plan.allocated).toBe(60);
    expect(plan.short).toBe(0);
    expect(plan.slices.map((s) => [s.palletName, s.qty, s.cash])).toEqual([
      ["Pallet A3", 48, 80],
      ["Pallet A7", 12, 20],
    ]);
    // Penny rounding stays exact
    const oddPlan = planMultiPalletSale(size9.places, 50, 100);
    const sumCash = Math.round(oddPlan.slices.reduce((a, s) => a + s.cash, 0) * 100) / 100;
    expect(sumCash).toBe(100);
  });

  it("matches stock search queries by product, variant, load, and pallet name", () => {
    expect(matchesStockQuery(sneaker, "canvas")).toBe(true);
    expect(matchesStockQuery(sneaker, "size 10")).toBe(true);
    expect(matchesStockQuery(sneaker, "Pallet A7")).toBe(true);
    expect(matchesStockQuery(sneaker, "load 12")).toBe(true);
    expect(matchesStockQuery(sneaker, "A99")).toBe(false);
  });
});
