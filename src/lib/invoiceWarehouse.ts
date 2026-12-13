// Pure helpers for grabbing warehouse truckload inventory onto an invoice (multi-load,
// multi-pallet, hard-count vs original invoice, discrepancy tracking, and bulk price editing).
import type { LineItem, PurchaseRow, StockPlace, WarehouseStock } from "./api";
import type { CaseLine, LoadDetail, LoadSummary } from "./deliveries";
import { formatPalletName } from "../components/stockSums";
import { changeRate } from "./invoiceImport";

/** Internal tag kept on an invoice line while the form is open; stripped by plainLines before saving. */
export interface WhGrabTag {
  buy_id: string;
  buy_name: string;
  load_id?: string;
  line_id?: string;
  size?: string;
  /** Optional explicit unit count when one invoice line spans multiple loads/lines via `grabs`. */
  qty?: number;
  unit_cost: number;
  source: "hard_count" | "original_invoice";
}

export type GrabLineItem = LineItem & {
  grab?: WhGrabTag;
  /** When a single invoice line pulls from multiple loads or load lines, each slice is tracked here. */
  grabs?: WhGrabTag[];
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

export interface GlobalStockRow {
  key: string;
  description: string;
  productName: string;
  variantLabel: string;
  sku: string;
  available: number;
  defaultRate: number;
  palletSummary: string;
  searchBlob: string;
  places: StockPlace[];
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

/** Key for a load+line regardless of size (used by global Stock search). */
export const loadLineKey = (loadId: string, lineId: string) => `${loadId}|${lineId}`;

function tagsOf(it: GrabLineItem): Array<{ tag: WhGrabTag; qty: number }> {
  const lineQty = Math.max(0, Math.round(it.qty || 0));
  if (lineQty <= 0) return [];
  if (it.grabs && it.grabs.length > 0) {
    // Scale proportionally if the user edited the line qty after grabbing.
    const sumTag = it.grabs.reduce((a, g) => a + Math.max(0, Math.round(g.qty || 0)), 0);
    if (sumTag === lineQty || sumTag === 0) {
      return it.grabs
        .map((tag) => ({ tag, qty: Math.max(0, Math.round(tag.qty || 0)) }))
        .filter((x) => x.qty > 0);
    }
    let rem = lineQty;
    const out: Array<{ tag: WhGrabTag; qty: number }> = [];
    for (let i = 0; i < it.grabs.length && rem > 0; i++) {
      const g = it.grabs[i];
      const cap = Math.max(0, Math.round(g.qty || 0));
      const take = i === it.grabs.length - 1 ? rem : Math.min(rem, cap);
      if (take > 0) {
        out.push({ tag: g, qty: take });
        rem -= take;
      }
    }
    return out;
  }
  if (it.grab) return [{ tag: it.grab, qty: lineQty }];
  return [];
}

/** How many units are already sitting on the open draft invoice, by buy, by box, and by load+line. */
export function draftReserved(items: GrabLineItem[]): {
  byBuy: Record<string, number>;
  byBox: Record<string, number>;
  byLoadLine: Record<string, number>;
} {
  const byBuy: Record<string, number> = {};
  const byBox: Record<string, number> = {};
  const byLoadLine: Record<string, number> = {};
  for (const it of items) {
    for (const { tag: g, qty } of tagsOf(it)) {
      byBuy[g.buy_id] = (byBuy[g.buy_id] ?? 0) + qty;
      if (g.source === "hard_count" && g.load_id && g.line_id) {
        const llk = loadLineKey(g.load_id, g.line_id);
        byLoadLine[llk] = (byLoadLine[llk] ?? 0) + qty;
        if (g.size != null) {
          const k = boxTakeKey(g.load_id, g.line_id, g.size);
          byBox[k] = (byBox[k] ?? 0) + qty;
        }
      }
    }
  }
  return { byBuy, byBox, byLoadLine };
}

/** Group warehouse-grabbed invoice lines by truckload (buy_id) for independent linking & Deal Flow costs. */
export function groupGrabByBuy(items: GrabLineItem[]): BuyGrabGroup[] {
  const map = new Map<string, BuyGrabGroup>();
  const takeMap = new Map<string, Map<string, CaseLine>>();
  for (const it of items) {
    for (const { tag: g, qty } of tagsOf(it)) {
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

/** Consistent pallet labels where a given (line_id, size) currently sits on a delivery. */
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
    .map((n) => formatPalletName(n, locByPallet.get(n)));
}

/** Build globally searchable inventory rows across every counted product & variant on the warehouse floor. */
export function buildGlobalStockRows(
  stock: WarehouseStock | null,
  reserved: { byLoadLine: Record<string, number> },
): GlobalStockRow[] {
  if (!stock?.products) return [];
  const out: GlobalStockRow[] = [];
  for (let pi = 0; pi < stock.products.length; pi++) {
    const p = stock.products[pi];
    for (let vi = 0; vi < (p.variants ?? []).length; vi++) {
      const v = p.variants[vi];
      const validPlaces = (v.places ?? [])
        .filter((pl) => pl.qty > 0 && (pl.lines ?? []).length > 0)
        .slice()
        .sort((a, b) => a.load.localeCompare(b.load) || a.pallet - b.pallet);
      if (validPlaces.length === 0) continue;

      const totalRaw = validPlaces.reduce((s, pl) => s + pl.qty, 0);
      // Subtract any units already reserved on the open draft for the lines backing this variant.
      const seenLL = new Set<string>();
      let alreadyDrafted = 0;
      for (const pl of validPlaces) {
        for (const lid of pl.lines ?? []) {
          const llk = loadLineKey(pl.load_id, lid);
          if (!seenLL.has(llk)) {
            seenLL.add(llk);
            alreadyDrafted += reserved.byLoadLine[llk] ?? 0;
          }
        }
      }
      const available = Math.max(0, totalRaw - alreadyDrafted);
      if (available <= 0) continue;

      const description = v.label ? `${p.name} — ${v.label}` : p.name;
      const firstCost = validPlaces.map((pl) => stock.costs?.[pl.load_id] ?? 0).find((c) => c > 0) ?? 0;
      const sfPrice = (v.unit_price ?? 0) > 0 ? v.unit_price : p.unit_price;
      const defaultRate = initialGrabRate(sfPrice, firstCost);

      const palletParts = validPlaces.map((pl) => `${formatPalletName(pl.pallet, pl.place)} (${pl.qty})`);
      const loadNames = [...new Set(validPlaces.map((pl) => pl.load).filter(Boolean))];
      const palletSummary = `${palletParts.join(", ")}${loadNames.length ? ` · ${loadNames.join(", ")}` : ""}`;
      const searchBlob = [
        p.name,
        v.label,
        v.sku || "",
        ...validPlaces.flatMap((pl) => [pl.load, pl.place || "", formatPalletName(pl.pallet, pl.place), `p${pl.pallet}`]),
      ]
        .join(" ")
        .toLowerCase();

      out.push({
        key: `gs:${p.lot_id || pi}:${v.label || vi}`,
        description,
        productName: p.name,
        variantLabel: v.label,
        sku: v.sku || "",
        available,
        defaultRate,
        palletSummary,
        searchBlob,
        places: validPlaces,
      });
    }
  }
  return out;
}

/** Allocate a requested quantity for a GlobalStockRow across one or more loads/pallets into WhGrabTag slices. */
export function allocateGlobalStockTags(
  row: GlobalStockRow,
  qty: number,
  buys: PurchaseRow[],
  loadsByBuy: Record<string, LoadSummary>,
  stockCosts: Record<string, number> | undefined,
  loadDetailsById: Record<string, LoadDetail | null>,
): WhGrabTag[] {
  let rem = Math.max(0, Math.round(qty) || 0);
  if (rem <= 0) return [];

  // Map load_id -> PurchaseRow
  const buyByLoad = new Map<string, PurchaseRow>();
  for (const b of buys) {
    const ld = loadsByBuy[b.buy.id];
    if (ld) buyByLoad.set(ld.id, b);
    if (b.buy.load_id) buyByLoad.set(b.buy.load_id, b);
  }

  // Group places by load_id preserving deterministic order
  const byLoad = new Map<string, { loadName: string; qty: number; lines: Set<string> }>();
  for (const pl of row.places) {
    let cur = byLoad.get(pl.load_id);
    if (!cur) {
      cur = { loadName: pl.load, qty: 0, lines: new Set() };
      byLoad.set(pl.load_id, cur);
    }
    cur.qty += pl.qty;
    for (const lid of pl.lines ?? []) cur.lines.add(lid);
  }

  const tags: WhGrabTag[] = [];
  for (const [loadId, info] of byLoad.entries()) {
    if (rem <= 0) break;
    const takeFromLoad = Math.min(rem, info.qty);
    const buyRow = buyByLoad.get(loadId);
    const buyId = buyRow?.buy.id ?? loadId;
    const buyName = buyRow?.buy.name ?? info.loadName;
    const unitCost = stockCosts?.[loadId] ?? 0;

    const ld = loadDetailsById[loadId];
    if (ld?.stock?.lines) {
      let loadRem = takeFromLoad;
      for (const sl of ld.stock.lines) {
        if (loadRem <= 0) break;
        if (!info.lines.has(sl.line_id)) continue;
        for (const sz of sl.sizes ?? []) {
          if (loadRem <= 0) break;
          if (!(sz.left > 0)) continue;
          const take = Math.min(loadRem, sz.left);
          tags.push({
            buy_id: buyId,
            buy_name: buyName,
            load_id: loadId,
            line_id: sl.line_id,
            size: sz.size,
            qty: take,
            unit_cost: unitCost,
            source: "hard_count",
          });
          loadRem -= take;
        }
      }
      rem -= takeFromLoad - loadRem;
    } else {
      // Fallback when LoadDetail wasn't fetched: assign to first line_id with "Each"
      const firstLine = [...info.lines][0];
      if (firstLine) {
        tags.push({
          buy_id: buyId,
          buy_name: buyName,
          load_id: loadId,
          line_id: firstLine,
          size: "Each",
          qty: takeFromLoad,
          unit_cost: unitCost,
          source: "hard_count",
        });
        rem -= takeFromLoad;
      }
    }
  }
  return tags;
}
