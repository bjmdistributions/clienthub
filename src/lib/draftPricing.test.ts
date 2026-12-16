import { describe, expect, it } from "vitest";
import { computeDraftPricing, initialCostState, parseDecimal } from "./draftPricing";

describe("draftPricing", () => {
  it("computes listing price and profit from per-unit cost and dollar markup", () => {
    const p = computeDraftPricing({
      quantity: 10000,
      costMode: "per_unit",
      costValue: 1.8,
      markupKind: "per_unit",
      markupValue: 1.7,
    });
    expect(p.unitCost).toBe(1.8);
    expect(p.supplierTotal).toBe(18000);
    expect(p.listingUnitPrice).toBe(3.5);
    expect(p.listingTotal).toBe(35000);
    expect(p.profitPerUnit).toBe(1.7);
    expect(p.profitTotal).toBe(17000);
    expect(p.looksLikeUnitPriceInTotal).toBe(false);
  });

  it("computes listing price from per-unit cost and percent markup even before units are filled", () => {
    const p = computeDraftPricing({
      quantity: 0,
      costMode: "per_unit",
      costValue: 4,
      markupKind: "percent",
      markupValue: 25,
    });
    expect(p.unitCost).toBe(4);
    expect(p.listingUnitPrice).toBe(5);
    expect(p.listingTotal).toBe(0);
    expect(p.profitPerUnit).toBe(1);
    expect(p.profitTotal).toBe(0);
  });

  it("computes listing price from total lot cost matching server rounding", () => {
    const p = computeDraftPricing({
      quantity: 1200,
      costMode: "total",
      costValue: 4800,
      markupKind: "percent",
      markupValue: 25,
    });
    expect(p.unitCost).toBe(4);
    expect(p.supplierTotal).toBe(4800);
    expect(p.listingUnitPrice).toBe(5);
    expect(p.listingTotal).toBe(6000);
    expect(p.profitTotal).toBe(1200);
    expect(p.looksLikeUnitPriceInTotal).toBe(false);
  });

  it("flags tiny supplier_total values that look like a per-unit price", () => {
    expect(initialCostState(10000, 1.8)).toEqual({ costMode: "total", costText: "1.8" });
    const p = computeDraftPricing({
      quantity: 10000,
      costMode: "total",
      costValue: 1.8,
      markupKind: "per_unit",
      markupValue: 1.7,
    });
    expect(p.looksLikeUnitPriceInTotal).toBe(true);
  });

  it("opens normal existing drafts in per-unit mode with clean unit cost", () => {
    expect(initialCostState(10000, 18000)).toEqual({ costMode: "per_unit", costText: "1.8" });
    expect(initialCostState(0, 0)).toEqual({ costMode: "per_unit", costText: "" });
  });

  it("parses leading-zero and currency decimal inputs cleanly", () => {
    expect(parseDecimal("0.25")).toBe(0.25);
    expect(parseDecimal(".5")).toBe(0.5);
    expect(parseDecimal("$1,250.50")).toBe(1250.5);
    expect(parseDecimal("")).toBe(0);
  });
});
