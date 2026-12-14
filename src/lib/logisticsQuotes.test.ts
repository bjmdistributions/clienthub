import { describe, expect, it } from "vitest";
import {
  canPutQuoteOnInvoice,
  isQuoteOnInvoice,
  isQuoteVisibleRow,
  quoteBreakdown,
  quoteNeedsAction,
  type QuoteFacts,
} from "./logisticsQuotes";

const base = (over: Partial<QuoteFacts> = {}): QuoteFacts => ({
  status: "quoted",
  quote_cost: 1000,
  quoted_cost: 1000,
  markup_pct: 15,
  markup_amount: 150,
  quote_amount: 1150,
  quote_invoiced_at: "",
  quote_invoiced_amount: null,
  shipping_charge: "",
  standalone: false,
  buy: null,
  can_see_deal: true,
  can_see_money: true,
  ...over,
});

describe("canPutQuoteOnInvoice", () => {
  it("allows quoted loads as well as already-booked/moving/delivered deal loads", () => {
    for (const status of ["quoted", "requested", "booked", "picked_up", "delivered"] as const) {
      expect(canPutQuoteOnInvoice(base({ status }), { full: true })).toBe(true);
    }
  });

  it("allows loads linked from standalone where shipping_charge defaulted to own", () => {
    expect(canPutQuoteOnInvoice(base({ status: "booked", shipping_charge: "own" }), { full: true })).toBe(true);
    expect(canPutQuoteOnInvoice(base({ status: "delivered", shipping_charge: "own" }), { full: true })).toBe(true);
  });

  it("blocks standalone, buy, cancelled, unquoted, or restricted viewers", () => {
    expect(canPutQuoteOnInvoice(base({ standalone: true }), { full: true })).toBe(false);
    expect(canPutQuoteOnInvoice(base({ buy: { id: "b1", name: "Stock", truck_no: 1, trucks: 1, supplier_name: "S" } }), { full: true })).toBe(false);
    expect(canPutQuoteOnInvoice(base({ status: "cancelled" }), { full: true })).toBe(false);
    expect(canPutQuoteOnInvoice(base({ quote_amount: null }), { full: true })).toBe(false);
    expect(canPutQuoteOnInvoice(base(), { full: false })).toBe(false);
    expect(canPutQuoteOnInvoice(base(), { full: true, noMoney: true })).toBe(false);
    expect(canPutQuoteOnInvoice(base({ can_see_money: false }), { full: true })).toBe(false);
  });
});

describe("quoteBreakdown", () => {
  it("reports load cost, markup, and quote clearly", () => {
    const bd = quoteBreakdown(base());
    expect(bd.loadCost).toBe(1000);
    expect(bd.loadCostSource).toBe("quote_cost");
    expect(bd.carrierRateDiffers).toBe(false);
    expect(bd.markupAmount).toBe(150);
    expect(bd.markupPct).toBe(15);
    expect(bd.quoteAmount).toBe(1150);
    expect(bd.missingMarkup).toBe(false);
  });

  it("flags when carrier rate differs from quote_cost or invoiced differs from quote", () => {
    const bd = quoteBreakdown(base({
      quote_cost: 1000,
      quoted_cost: 950,
      quote_amount: 1150,
      quote_invoiced_at: "2026-12-10T10:00:00Z",
      quote_invoiced_amount: 1200,
      shipping_charge: "invoice",
    }));
    expect(bd.carrierRateDiffers).toBe(true);
    expect(bd.invoicedAmount).toBe(1200);
    expect(bd.invoicedDiffersFromQuote).toBe(true);
  });

  it("falls back to carrier rate when quote_cost is absent and flags missing markup", () => {
    const bd = quoteBreakdown(base({ quote_cost: null, quoted_cost: 900, markup_amount: null, markup_pct: null, quote_amount: 1000 }));
    expect(bd.loadCost).toBe(900);
    expect(bd.loadCostSource).toBe("carrier_rate");
    expect(bd.missingMarkup).toBe(true);
  });
});

describe("quoteNeedsAction & isQuoteVisibleRow", () => {
  it("flags uninvoiced quotes even after booking, and clears once invoiced", () => {
    expect(isQuoteOnInvoice(base())).toBe(false);
    expect(quoteNeedsAction(base({ status: "booked", shipping_charge: "own" }))).toBe(true);
    expect(quoteNeedsAction(base({ status: "booked", quote_invoiced_at: "2026-12-10T10:00:00Z", shipping_charge: "invoice" }))).toBe(false);
    expect(quoteNeedsAction(base({ status: "quote", quote_amount: null }))).toBe(true);
    expect(isQuoteVisibleRow(base({ status: "delivered", quote_amount: 1150 }))).toBe(true);
    expect(isQuoteVisibleRow(base({ status: "cancelled", quote_amount: 1150 }))).toBe(false);
  });
});
