export type CostMode = "per_unit" | "total";
export type MarkupKind = "per_unit" | "percent";

export interface DraftPricingInput {
  quantity: number;
  costMode: CostMode;
  costValue: number;
  markupKind: MarkupKind;
  markupValue: number;
}

export interface DraftPricing {
  unitCost: number;
  supplierTotal: number;
  listingUnitPrice: number;
  listingTotal: number;
  profitPerUnit: number;
  profitTotal: number;
  looksLikeUnitPriceInTotal: boolean;
}

export function roundCent(n: number): number {
  return Math.round(n * 100) / 100;
}

export function parseDecimal(raw: string): number {
  const cleaned = raw.replace(/[$,%\s,]/g, "");
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function formatEditableNumber(n: number, maxDecimals = 4): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  const factor = 10 ** maxDecimals;
  const rounded = Math.round(n * factor) / factor;
  return String(rounded);
}

/** Decide the starting cost entry mode and displayed cost input when opening a draft. */
export function initialCostState(quantity: number, supplierTotal: number): {
  costMode: CostMode;
  costText: string;
} {
  if (supplierTotal <= 0) {
    return { costMode: "per_unit", costText: "" };
  }
  if (quantity <= 0) {
    return { costMode: "total", costText: formatEditableNumber(supplierTotal, 2) };
  }
  const perUnit = supplierTotal / quantity;
  if (quantity > 1 && perUnit < 0.01) {
    // Likely a per-unit figure (e.g. $1.80) accidentally saved in supplier_total for thousands of units.
    // Keep the stored number visible in Total mode so the user can see it and convert in one click.
    return { costMode: "total", costText: formatEditableNumber(supplierTotal, 2) };
  }
  return { costMode: "per_unit", costText: formatEditableNumber(perUnit, 4) };
}

/** Compute live supplier cost, listing price, and estimated profit matching the server's rounding. */
export function computeDraftPricing(input: DraftPricingInput): DraftPricing {
  const qty = Number.isFinite(input.quantity) && input.quantity > 0 ? input.quantity : 0;
  const cost = Number.isFinite(input.costValue) && input.costValue > 0 ? input.costValue : 0;
  const markup = Number.isFinite(input.markupValue) && input.markupValue > 0 ? input.markupValue : 0;

  const unitCost =
    input.costMode === "per_unit"
      ? cost
      : qty > 0 && cost > 0
        ? cost / qty
        : 0;

  const supplierTotal =
    input.costMode === "per_unit"
      ? qty > 0 && cost > 0
        ? roundCent(cost * qty)
        : 0
      : cost > 0
        ? roundCent(cost)
        : 0;

  const listingUnitPrice =
    unitCost > 0
      ? roundCent(
          input.markupKind === "percent"
            ? unitCost * (1 + markup / 100)
            : unitCost + markup
        )
      : 0;

  const listingTotal = qty > 0 && listingUnitPrice > 0 ? roundCent(listingUnitPrice * qty) : 0;
  const profitPerUnit = unitCost > 0 && listingUnitPrice > 0 ? roundCent(listingUnitPrice - unitCost) : 0;
  const profitTotal =
    qty > 0 && unitCost > 0 && listingUnitPrice > 0
      ? roundCent((listingUnitPrice - unitCost) * qty)
      : 0;

  const looksLikeUnitPriceInTotal =
    input.costMode === "total" && qty > 1 && cost > 0 && cost / qty < 0.01;

  return {
    unitCost,
    supplierTotal,
    listingUnitPrice,
    listingTotal,
    profitPerUnit,
    profitTotal,
    looksLikeUnitPriceInTotal,
  };
}
