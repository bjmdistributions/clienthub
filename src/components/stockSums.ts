// R-784 / R-785: the sums Warehouse > Stock draws, kept out of the screen so they can be tested.
import type { StockPlace, StockProduct, WarehouseStock } from "../lib/api";

/** One thing that can be sold off one pallet: a product's size or colour there, and the load's lines it is counted under. */
export interface SellPlace { label: string; load_id: string; pallet: number; qty: number; lines: string[]; unit_price: number }

const key = (pl: { load_id: string; pallet: number }) => `${pl.load_id}|${pl.pallet}`;

/** Every pallet a product stands on, its sizes and colours put together, in the order Stock gives them. */
export function placesOf(p: StockProduct): StockPlace[] {
  const out: StockPlace[] = [];
  for (const v of p.variants) {
    for (const pl of v.places) {
      const have = out.find((x) => key(x) === key(pl));
      if (have) {
        have.qty += pl.qty;
        have.boxes += pl.boxes;
      } else {
        out.push({ ...pl, lines: [...(pl.lines ?? [])] });
      }
    }
  }
  return out.sort((a, b) => a.load.localeCompare(b.load) || a.pallet - b.pallet);
}

/** What of a product can be sold off the pallet `at` ("load|pallet"): one entry a size or colour that has units there. */
export function sellable(p: StockProduct, at: string): SellPlace[] {
  const out: SellPlace[] = [];
  for (const v of p.variants) {
    const pl = v.places.find((x) => key(x) === at);
    if (pl && pl.qty > 0 && (pl.lines ?? []).length > 0) {
      out.push({ label: v.label, load_id: pl.load_id, pallet: pl.pallet, qty: pl.qty, lines: pl.lines ?? [], unit_price: v.unit_price || 0 });
    }
  }
  return out;
}

/** The figures across the top: units counted on loads, the pallets holding them, and what they cost (each load's cost a unit). */
export function stockTotals(s: WarehouseStock): { units: number; pallets: number; cost: number } {
  const pallets = new Set<string>();
  let units = 0;
  let cost = 0;
  for (const p of s.products) {
    for (const v of p.variants) {
      for (const pl of v.places) {
        units += pl.qty;
        if (pl.qty > 0) pallets.add(key(pl));
        cost += pl.qty * (s.costs?.[pl.load_id] ?? 0);
      }
    }
  }
  return { units, pallets: pallets.size, cost: Math.round(cost * 100) / 100 };
}
