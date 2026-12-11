import { describe, expect, it } from "vitest";
import {
  applyBulkPrice,
  boxTakeKey,
  discrepancyOf,
  draftReserved,
  groupGrabByBuy,
  initialGrabRate,
  palletProgress,
  type GrabLineItem,
} from "./invoiceWarehouse";
import type { LoadDetail } from "./deliveries";

describe("invoiceWarehouse", () => {
  it("tracks partial pallet progress (e.g. 4 of 26 pallets counted) and discrepancy", () => {
    const pallets = Array.from({ length: 26 }, (_, i) => ({
      pallet: i + 1,
      location: i < 4 ? `A${i + 1}` : "",
      boxes: i < 4 ? 10 : 0,
      pairs: i < 4 ? 100 : 0,
      recorded: true,
    }));
    const held = {
      pallets,
      tally: { totals: { received: 400, cases: 40 } },
      stock: { received: 400, left: 350, lines: [] },
    } as unknown as LoadDetail;

    const prog = palletProgress(held);
    expect(prog).toEqual({
      countedPallets: 4,
      totalPallets: 26,
      totalCounted: 400,
      currentOnFloor: 350,
      hasHardCount: true,
    });
    expect(discrepancyOf(2600, prog.totalCounted)).toEqual({
      ordered: 2600,
      counted: 400,
      diff: -2200,
    });
  });

  it("reports no hard count when nothing has been counted yet", () => {
    expect(palletProgress(null).hasHardCount).toBe(false);
  });

  it("groups multi-truckload lines separately with independent takes and unit totals", () => {
    const lines: GrabLineItem[] = [
      {
        description: "Hoodie M Black",
        qty: 20,
        rate: 12,
        amount: 240,
        grab: { buy_id: "buy-a", buy_name: "Truckload A", load_id: "ld-a", line_id: "l1", size: "M", unit_cost: 6.5, source: "hard_count" },
      },
      {
        description: "Hoodie L Black",
        qty: 30,
        rate: 12,
        amount: 360,
        grab: { buy_id: "buy-a", buy_name: "Truckload A", load_id: "ld-a", line_id: "l1", size: "L", unit_cost: 6.5, source: "hard_count" },
      },
      {
        description: "Sneakers Lot",
        qty: 15,
        rate: 25,
        amount: 375,
        grab: { buy_id: "buy-b", buy_name: "Truckload B", load_id: "ld-b", line_id: "l9", size: "10", unit_cost: 14.25, source: "hard_count" },
      },
      {
        description: "Freight",
        qty: 1,
        rate: 150,
        amount: 150,
      },
    ];

    const groups = groupGrabByBuy(lines);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({
      buy_id: "buy-a",
      buy_name: "Truckload A",
      load_id: "ld-a",
      unit_cost: 6.5,
      totalUnits: 50,
      takes: [
        { line_id: "l1", size: "M", pairs: 20 },
        { line_id: "l1", size: "L", pairs: 30 },
      ],
    });
    expect(groups[1]).toEqual({
      buy_id: "buy-b",
      buy_name: "Truckload B",
      load_id: "ld-b",
      unit_cost: 14.25,
      totalUnits: 15,
      takes: [{ line_id: "l9", size: "10", pairs: 15 }],
    });

    const reserved = draftReserved(lines);
    expect(reserved.byBuy["buy-a"]).toBe(50);
    expect(reserved.byBuy["buy-b"]).toBe(15);
    expect(reserved.byBox[boxTakeKey("ld-a", "l1", "M")]).toBe(20);
  });

  it("prefills initial rate with storefront price first, then truckload landed cost", () => {
    expect(initialGrabRate(19.99, 6.5)).toBe(19.99);
    expect(initialGrabRate(0, 6.5)).toBe(6.5);
    expect(initialGrabRate(undefined, 6.5)).toBe(6.5);
    expect(initialGrabRate(undefined, 0)).toBe(0);
  });

  it("bulk-adjusts ticked lines by raise, lower, or flat set price", () => {
    const base = [
      { description: "A", qty: 10, rate: 10, amount: 100, tick: true },
      { description: "B", qty: 5, rate: 20, amount: 100, tick: false },
    ];
    const raised = applyBulkPrice(base, "raise", 2.5, "$");
    expect(raised[0].rate).toBe(12.5);
    expect(raised[0].amount).toBe(125);
    expect(raised[1].rate).toBe(20);

    const pct = applyBulkPrice(base, "raise", 20, "%");
    expect(pct[0].rate).toBe(12);
    expect(pct[0].amount).toBe(120);

    const flat = applyBulkPrice(base, "set", 15, "$");
    expect(flat[0].rate).toBe(15);
    expect(flat[0].amount).toBe(150);
    expect(flat[1].rate).toBe(20);
  });
});
