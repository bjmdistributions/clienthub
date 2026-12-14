// Pure rules for viewing logistics quotes, comparing load cost vs quoted price / markup,
// and deciding when a quote can be sent to a deal's invoice (including loads already booked
// in the system and linked to a deal).

import type { FreightBooking } from "./api";
import { isQuoteStage, moneyHidden } from "./logisticsLoad";

export type QuoteFacts = Pick<
  FreightBooking,
  | "status"
  | "quote_cost"
  | "quoted_cost"
  | "markup_pct"
  | "markup_amount"
  | "quote_amount"
  | "quote_invoiced_at"
  | "quote_invoiced_amount"
  | "shipping_charge"
  | "standalone"
  | "buy"
  | "can_see_deal"
  | "can_see_money"
>;

/** True once the quote has been placed on the deal's invoice. */
export function isQuoteOnInvoice(b: Pick<QuoteFacts, "quote_invoiced_at" | "shipping_charge">): boolean {
  return !!(b.quote_invoiced_at ?? "").trim() || b.shipping_charge === "invoice";
}

/** Whether the team can put (or update) this load's quote on its deal's invoice.
 *  Works at ANY non-cancelled status (quoted, requested, booked, picked up, delivered)
 *  and even when shipping_charge defaulted to "own" (for example right after linking a
 *  standalone load to a deal): POST /invoice-line switches shipping_charge to "invoice". */
export function canPutQuoteOnInvoice(
  b: Pick<QuoteFacts, "status" | "quote_amount" | "standalone" | "buy" | "can_see_money">,
  opts: { full: boolean; noMoney?: boolean },
): boolean {
  if (!opts.full || opts.noMoney || moneyHidden(b)) return false;
  if (b.buy || b.standalone) return false;
  if (b.status === "cancelled") return false;
  return b.quote_amount != null;
}

export interface QuoteBreakdown {
  /** The price of the load in the system: quote_cost (basis of the quote) if set, else carrier rate. */
  loadCost: number | null;
  loadCostSource: "quote_cost" | "carrier_rate" | null;
  /** The carrier rate (quoted_cost) if set. */
  carrierRate: number | null;
  /** True when both quote_cost and carrier rate are set and differ by at least a cent. */
  carrierRateDiffers: boolean;
  /** Logistics markup in dollars and percent. */
  markupAmount: number | null;
  markupPct: number | null;
  /** Quoted price to the customer (loadCost + markupAmount). */
  quoteAmount: number | null;
  /** Amount placed on the invoice, when already invoiced. */
  invoicedAmount: number | null;
  /** True when the invoiced amount differs from the current quote amount. */
  invoicedDiffersFromQuote: boolean;
  /** True when a quote exists without carrier cost / markup recorded. */
  missingMarkup: boolean;
}

export function quoteBreakdown(
  b: Pick<
    QuoteFacts,
    "quote_cost" | "quoted_cost" | "markup_amount" | "markup_pct" | "quote_amount" | "quote_invoiced_at" | "quote_invoiced_amount" | "shipping_charge"
  >,
): QuoteBreakdown {
  const hasQuoteCost = b.quote_cost != null;
  const hasCarrierRate = b.quoted_cost != null;
  const loadCost = hasQuoteCost ? b.quote_cost! : hasCarrierRate ? b.quoted_cost! : null;
  const loadCostSource = hasQuoteCost ? "quote_cost" : hasCarrierRate ? "carrier_rate" : null;
  const carrierRate = hasCarrierRate ? b.quoted_cost! : null;
  const carrierRateDiffers = hasQuoteCost && hasCarrierRate && Math.abs(b.quote_cost! - b.quoted_cost!) >= 0.005;
  const markupAmount = b.markup_amount ?? null;
  const markupPct = b.markup_pct ?? null;
  const quoteAmount = b.quote_amount ?? null;
  const invoiced = isQuoteOnInvoice(b);
  const invoicedAmount = invoiced ? (b.quote_invoiced_amount ?? null) : null;
  const invoicedDiffersFromQuote =
    invoicedAmount != null && quoteAmount != null && Math.abs(invoicedAmount - quoteAmount) >= 0.005;
  const missingMarkup = quoteAmount != null && markupAmount == null && !hasQuoteCost;
  return {
    loadCost,
    loadCostSource,
    carrierRate,
    carrierRateDiffers,
    markupAmount,
    markupPct,
    quoteAmount,
    invoicedAmount,
    invoicedDiffersFromQuote,
    missingMarkup,
  };
}

/** Whether a load belongs in the Quotes tab at all (active quote stage or carries quote pricing). */
export function isQuoteVisibleRow(b: Pick<QuoteFacts, "status" | "quote_amount" | "quote_cost">): boolean {
  if (b.status === "cancelled") return false;
  return isQuoteStage(b.status) || b.quote_amount != null || b.quote_cost != null;
}

/** Whether a quote still needs attention: waiting on logistics to submit, or submitted and not yet on an invoice. */
export function quoteNeedsAction(
  b: Pick<QuoteFacts, "status" | "quote_amount" | "quote_invoiced_at" | "shipping_charge" | "buy">,
): boolean {
  if (b.status === "cancelled" || b.buy) return false;
  if (b.status === "quote") return true;
  if (b.quote_amount != null && !isQuoteOnInvoice(b)) return true;
  return false;
}
