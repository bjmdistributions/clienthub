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

/** Consistent pallet display name across Stock, Invoice picker, and Eclipse Bot.
 *  Short floor codes (e.g. "A3", "B-12") render as "Pallet A3"; descriptive locations render as
 *  "Pallet P7 (Back wall)"; unplaced pallets render as "Pallet P7". */
export function formatPalletName(pallet: number, place?: string | null): string {
  const l = (place || "").trim();
  if (l && l.length <= 8 && /^[A-Za-z0-9-]+$/.test(l)) return `Pallet ${l}`;
  if (l) return `Pallet P${pallet} (${l})`;
  return `Pallet P${pallet}`;
}

/** One pallet deduction in a multi-pallet sale. */
export interface MultiPalletSlice {
  load_id: string;
  load: string;
  pallet: number;
  place: string;
  palletName: string;
  lines: string[];
  qty: number;
  available: number;
  cash: number;
}

/** One variant of a product with all pallets that hold it (or a single pallet if restricted). */
export interface SellableVariant {
  label: string;
  sku: string;
  qty: number;
  unit_price: number;
  places: StockPlace[];
}

/** All sellable variants of a product across all pallets (or filtered to one pallet key "load|pallet"). */
export function sellableVariants(p: StockProduct, onlyPalletKey?: string): SellableVariant[] {
  const out: SellableVariant[] = [];
  for (const v of p.variants) {
    const places = v.places
      .filter((pl) => pl.qty > 0 && (pl.lines ?? []).length > 0 && (!onlyPalletKey || key(pl) === onlyPalletKey))
      .slice()
      .sort((a, b) => a.load.localeCompare(b.load) || a.pallet - b.pallet);
    const qty = places.reduce((s, pl) => s + pl.qty, 0);
    if (qty > 0) {
      out.push({
        label: v.label,
        sku: v.sku || "",
        qty,
        unit_price: v.unit_price || 0,
        places,
      });
    }
  }
  return out;
}

/** Allocate `qty` units across one or more pallets in order, pro-rating `totalCash` to the exact cent. */
export function planMultiPalletSale(
  places: StockPlace[],
  qty: number,
  totalCash: number,
): { slices: MultiPalletSlice[]; allocated: number; short: number } {
  const want = Math.max(0, Math.round(qty) || 0);
  const cleanCash = Number.isFinite(totalCash) && totalCash >= 0 ? Math.round(totalCash * 100) / 100 : 0;
  if (want <= 0) return { slices: [], allocated: 0, short: 0 };

  const ordered = places
    .filter((pl) => pl.qty > 0 && (pl.lines ?? []).length > 0)
    .slice()
    .sort((a, b) => a.load.localeCompare(b.load) || a.pallet - b.pallet);

  const slices: MultiPalletSlice[] = [];
  let rem = want;
  for (const pl of ordered) {
    if (rem <= 0) break;
    const take = Math.min(rem, pl.qty);
    slices.push({
      load_id: pl.load_id,
      load: pl.load,
      pallet: pl.pallet,
      place: pl.place || "",
      palletName: formatPalletName(pl.pallet, pl.place),
      lines: [...(pl.lines ?? [])],
      qty: take,
      available: pl.qty,
      cash: 0,
    });
    rem -= take;
  }

  const allocated = want - rem;
  if (allocated > 0 && cleanCash > 0) {
    let cashLeftCents = Math.round(cleanCash * 100);
    for (let i = 0; i < slices.length; i++) {
      if (i === slices.length - 1) {
        slices[i].cash = cashLeftCents / 100;
      } else {
        const shareCents = Math.round((cashLeftCents * slices[i].qty) / (allocated - slices.slice(0, i).reduce((a, x) => a + x.qty, 0)));
        slices[i].cash = shareCents / 100;
        cashLeftCents -= shareCents;
      }
    }
  }

  return { slices, allocated, short: rem };
}

/** Whether a StockProduct matches a search term across name, variant, SKU, load name, or pallet label. */
export function matchesStockQuery(p: StockProduct, rawTerm: string): boolean {
  const term = rawTerm.trim().toLowerCase();
  if (!term) return true;
  if (p.name.toLowerCase().includes(term)) return true;
  for (const v of p.variants) {
    if (v.label.toLowerCase().includes(term)) return true;
    if ((v.sku || "").toLowerCase().includes(term)) return true;
    for (const pl of v.places) {
      if (pl.load.toLowerCase().includes(term)) return true;
      if ((pl.place || "").toLowerCase().includes(term)) return true;
      if (formatPalletName(pl.pallet, pl.place).toLowerCase().includes(term)) return true;
      if (`p${pl.pallet}` === term || `pallet ${pl.pallet}` === term) return true;
    }
  }
  return false;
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
