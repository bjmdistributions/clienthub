// Pure helpers for grabbing warehouse truckload inventory onto an invoice (multi-load,
// hard-count vs original invoice, discrepancy tracking, and bulk price editing).
import type { LineItem, WarehouseStock } from "./api";
import type { CaseLine, LoadDetail } from "./deliveries";
import { changeRate } from "./invoiceImport";

/** Internal tag kept on an invoice line while the form is open; stripped by plainLines before saving. */
export interface WhGrabTag {
  buy_id: string;
  buy_name: string;
  load_id?: string;
  line_id?: string;
  size?: string;
  unit_cost: number;
  source: "hard_count" | "original_invoice";
}

export type GrabLineItem = LineItem & {
  grab?: WhGrabTag;
  tick?: boolean;
};

export interface PalletProgress {
  countedPallets: number;
  totalPallets: number;
  totalCounted: number;
  currentOnFloor: number;
  hasHardCount: boolean;
}

export interface CountDiscrepancy {
  ordered: number;
  counted: number;
  diff: number;
}

export interface BuyGrabGroup {
  buy_id: string;
  buy_name: string;
  load_id?: string;
  unit_cost: number;
  totalUnits: number;
  takes: CaseLine[];
}

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Pallet count progress and current floor units for a load's boxed delivery. */
export function palletProgress(held: LoadDetail | null): PalletProgress {
  if (!held) {
    return { countedPallets: 0, totalPallets: 0, totalCounted: 0, currentOnFloor: 0, hasHardCount: false };
  }
  const recorded = held.pallets.filter((p) => p.recorded);
  const totalPallets = recorded.length || held.pallets.length;
  const countedPallets = held.pallets.filter((p) => p.boxes > 0 || p.pairs > 0).length;
  const totalCounted = Math.max(0, Math.round(held.tally?.totals?.received ?? held.stock?.received ?? 0));
  const currentOnFloor = Math.max(0, Math.round(held.stock?.left ?? 0));
  return {
    countedPallets,
    totalPallets,
    totalCounted,
    currentOnFloor,
    hasHardCount: totalCounted > 0 || countedPallets > 0,
  };
}

/** Discrepancy between original supplier invoice count and hard-counted units. */
export function discrepancyOf(ordered: number, counted: number): CountDiscrepancy {
  const o = Math.max(0, Math.round(ordered));
  const c = Math.max(0, Math.round(counted));
  return { ordered: o, counted: c, diff: c - o };
}

/** Key for a specific hard-counted product/size on a delivery. */
export const boxTakeKey = (loadId: string, lineId: string, size: string) => `${loadId}|${lineId}|${size}`;

/** How many units are already sitting on the open draft invoice, by buy and by hard-counted item. */
export function draftReserved(items: GrabLineItem[]): {
  byBuy: Record<string, number>;
  byBox: Record<string, number>;
} {
  const byBuy: Record<string, number> = {};
  const byBox: Record<string, number> = {};
  for (const it of items) {
    const g = it.grab;
    const qty = Math.max(0, Math.round(it.qty || 0));
    if (!g || qty <= 0) continue;
    byBuy[g.buy_id] = (byBuy[g.buy_id] ?? 0) + qty;
    if (g.source === "hard_count" && g.load_id && g.line_id && g.size != null) {
      const k = boxTakeKey(g.load_id, g.line_id, g.size);
      byBox[k] = (byBox[k] ?? 0) + qty;
    }
  }
  return { byBuy, byBox };
}

/** Group warehouse-grabbed invoice lines by truckload (buy_id) for independent linking & Deal Flow costs. */
export function groupGrabByBuy(items: GrabLineItem[]): BuyGrabGroup[] {
  const map = new Map<string, BuyGrabGroup>();
  const takeMap = new Map<string, Map<string, CaseLine>>();
  for (const it of items) {
    const g = it.grab;
    const qty = Math.max(0, Math.round(it.qty || 0));
    if (!g || qty <= 0) continue;
    let group = map.get(g.buy_id);
    if (!group) {
      group = {
        buy_id: g.buy_id,
        buy_name: g.buy_name,
        load_id: g.load_id,
        unit_cost: g.unit_cost,
        totalUnits: 0,
        takes: [],
      };
      map.set(g.buy_id, group);
      takeMap.set(g.buy_id, new Map());
    }
    if (!group.load_id && g.load_id) group.load_id = g.load_id;
    group.totalUnits += qty;
    if (g.source === "hard_count" && g.load_id && g.line_id && g.size != null) {
      const tk = `${g.line_id}|${g.size}`;
      const m = takeMap.get(g.buy_id)!;
      const cur = m.get(tk);
      if (cur) cur.pairs += qty;
      else m.set(tk, { line_id: g.line_id, size: g.size, pairs: qty });
    }
  }
  for (const [bid, group] of map.entries()) {
    group.takes = [...(takeMap.get(bid)?.values() ?? [])];
  }
  return [...map.values()];
}

/** Build a lookup of storefront/Inventory unit prices keyed by `load_id|line_id`. */
export function priceMapFromStock(stock: WarehouseStock | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!stock?.products) return out;
  for (const p of stock.products) {
    for (const v of p.variants ?? []) {
      const price = (v.unit_price ?? 0) > 0 ? (v.unit_price ?? 0) : (p.unit_price ?? 0);
      if (!(price > 0)) continue;
      for (const pl of v.places ?? []) {
        for (const lid of pl.lines ?? []) {
          const k = `${pl.load_id}|${lid}`;
          if (!(out[k] > 0)) out[k] = price;
        }
      }
    }
  }
  return out;
}

/** Pick initial invoice rate: Inventory/storefront price if linked, else truckload landed unit cost. */
export function initialGrabRate(storefrontPrice: number | undefined, landedUnitCost: number): number {
  if (storefrontPrice && storefrontPrice > 0) return r2(storefrontPrice);
  return landedUnitCost > 0 ? r2(landedUnitCost) : 0;
}

/** Bulk-adjust all ticked invoice lines: raise, lower, or set to an exact dollar rate. */
export function applyBulkPrice<T extends { qty: number; rate: number; amount: number; tick?: boolean }>(
  items: T[],
  mode: "raise" | "lower" | "set",
  by: number,
  unit: "$" | "%",
): T[] {
  if (!(by >= 0) || (mode !== "set" && !(by > 0))) return items;
  return items.map((it) => {
    if (!it.tick) return it;
    const rate =
      mode === "set"
        ? r2(by)
        : changeRate(it.rate || 0, by, unit, mode === "raise" ? 1 : -1);
    return { ...it, rate, amount: r2((it.qty || 0) * rate) };
  });
}

/** Pallet labels where a given (line_id, size) currently sits on a delivery. */
export function palletsForProduct(held: LoadDetail | null, lineId: string, size: string): string[] {
  if (!held) return [];
  const locByPallet = new Map<number, string>();
  for (const p of held.pallets ?? []) {
    locByPallet.set(p.pallet, p.location || "");
  }
  const seen = new Set<number>();
  for (const c of held.cases ?? []) {
    const hit = (c.contents ?? []).some((l) => l.line_id === lineId && l.size === size && l.pairs > 0);
    if (hit) seen.add(c.pallet);
  }
  return [...seen]
    .sort((a, b) => a - b)
    .map((n) => {
      const loc = locByPallet.get(n);
      return loc ? `P${n} (${loc})` : `P${n}`;
    });
}
