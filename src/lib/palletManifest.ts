// R-768: the prices on a pallet manifest. The rows come from Rust (`pallet_manifest`); the phone copies these as
// `pmCostPlus` / `pmStart` in www/app.js.
import type { PalletManifestLine, PalletManifestRow } from "./api";

export type PriceFrom = "listing" | "cost" | "typed";

/** "My cost plus $X": the landed cost a unit plus the amount, to the cent, then up to the next whole dollar.
 *  $3.47 + $2.00 is $6.00, $3.47 + $0 is $4.00, and a whole $6.00 stays $6.00. */
export function costPlus(cost: number, add: number): number {
  return Math.ceil(Math.round((cost + add) * 100) / 100);
}

/** What a row's price box starts with for the choice; null leaves it blank to type. */
export function startPrice(r: PalletManifestRow, from: PriceFrom, add: number): number | null {
  if (from === "listing") return r.listing ?? null;
  if (from === "cost") return r.cost != null ? costPlus(r.cost, add) : null;
  return null;
}

/** A typed price: "$1,200.50" is 1200.5; blank or not a price is null. */
export function typedPrice(s: string): number | null {
  const t = s.replace(/[$,\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** The rows as they go on the sheet: each one's typed price if it has one, else the choice's. */
export function priced(rows: PalletManifestRow[], from: PriceFrom, add: number, typed: Record<string, string>): PalletManifestLine[] {
  return rows.map((r) => {
    const p = r.key in typed ? typedPrice(typed[r.key]) : startPrice(r, from, add);
    return { product: r.product, variant: r.variant, sku: r.sku, qty: r.qty, price: p == null ? null : Math.round(p * 100) / 100 };
  });
}

export function totals(lines: PalletManifestLine[]) {
  return {
    units: lines.reduce((a, l) => a + l.qty, 0),
    value: lines.reduce((a, l) => a + (l.price == null ? 0 : l.qty * l.price), 0),
    unpriced: lines.filter((l) => l.price == null).length,
  };
}
