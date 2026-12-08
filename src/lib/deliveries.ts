// R-519: a delivery coming in and the cases received onto its pallets. The shapes are
// case_core.rs's (byte-identical in both repos), and every count comes from there: this file
// only names the shapes and the small text helpers the screen needs. The phone twin is
// www/app.js whd*.

export type SizeQty = { size: string; qty: number };
export type LoadLine = {
  id: string; brand: string; group: string; style: string; color: string; description: string; color_name: string;
  cost: number; msrp: number; sizes: SizeQty[]; sheet_total: number; source: string;
  /** R-537: the tab it was read from, and its picture from the sheet ("media/deliveries/<load>/<line>.jpg"). */
  sheet?: string; image?: string;
  /** R-539: the sheet rows its pairs were read from, and the row its size names came from (0 or absent: none). */
  rows?: number[]; sizes_row?: number;
  /** R-740: its SKU, and every picture of it in the order shown (the first is `image`; absent while it has only the sheet's picture). */
  sku?: string; images?: string[];
};
/** R-740: what the product panel changes on a line (case_core::LineEdit); a field left out stays as it is. */
export type LineEdit = { sku?: string; brand?: string; style?: string; color?: string; description?: string; cost?: number; msrp?: number; images?: string[] };
/** R-740: a line's pictures in the order shown. */
export const linePictures = (l: LoadLine): string[] => (l.images?.length ? l.images : l.image ? [l.image] : []);
/** R-740: the place name that means a shelf, not a pallet on the floor. */
export const SHELVING = "Shelving";
export const onShelving = (p: { location: string }) => p.location.trim().toLowerCase() === "shelving";
/** "Pallet 2 at A4", or "On shelving" for the pallet that stands for the shelves. */
export const placeName = (p: { pallet: number; location: string }) => (onShelving(p) ? "On shelving" : `Pallet ${p.pallet}${p.location ? ` at ${p.location}` : ""}`);

/** R-740: what to write so a product's count comes to `want` (size by size) with the rest standing loose on `pallet`.
 *  What its boxes and its loose items elsewhere hold is never changed here: the difference goes on the one loose row
 *  this product has on that pallet (made when it has none, removed when nothing is left on it). */
export type CountPlan =
  | { kind: "error"; error: string }
  | { kind: "none" }
  | { kind: "remove"; caseId: string }
  | { kind: "save"; caseId: string | null; notes: string; contents: CaseLine[] };
export function planFinalCount(lineId: string, cases: WhCase[], pallet: number, want: Record<string, number>): CountPlan {
  const here = cases.find((c) => c.kind === "loose" && c.pallet === pallet && c.contents.some((x) => x.line_id === lineId));
  const mine: CaseLine[] = [];
  for (const [size, n] of Object.entries(want)) {
    const elsewhere = cases.filter((c) => c !== here).reduce((a, c) => a + c.contents.filter((x) => x.line_id === lineId && x.size === size).reduce((b, x) => b + x.pairs, 0), 0);
    if (!Number.isFinite(n) || n < 0 || Math.round(n) !== n) return { kind: "error", error: "Type the count as a whole number." };
    if (n < elsewhere) return { kind: "error", error: `${elsewhere.toLocaleString("en-US")}${size === ORDER_SIZE ? "" : ` of size ${size}`} are already counted in boxes or in another place. Lower them there first.` };
    if (n > elsewhere) mine.push({ line_id: lineId, size, pairs: n - elsewhere });
  }
  const others = here ? here.contents.filter((x) => x.line_id !== lineId) : [];
  const contents = [...others, ...mine];
  if (!here) return mine.length ? { kind: "save", caseId: null, notes: "", contents } : { kind: "none" };
  const was = here.contents.filter((x) => x.line_id === lineId);
  const same = was.length === mine.length && was.every((w) => mine.some((m) => m.size === w.size && m.pairs === w.pairs));
  if (same) return { kind: "none" };
  return contents.length ? { kind: "save", caseId: here.id, notes: here.notes, contents } : { kind: "remove", caseId: here.id };
}
export type CaseLine = { line_id: string; size: string; pairs: number };
/** R-554: one box (or a pallet's loose items) on a pick list and what to take from it (case_core::PickBox). */
export type PickBox = { case_id: string; pallet: number; number: number; code: string; loose: boolean; location: string; whole: boolean; assumed: boolean; pairs: number; takes: CaseLine[] };
/** R-554: a pick list, pallet by pallet in the order they stand (case_core::Plan). */
export type PickPlan = { boxes: PickBox[]; short: TakeShort[]; unnamed: CaseLine[]; pallets: number; pairs: number };
/** A box, or (kind "loose", number 0) items on the pallet with no box (R-535). */
export type WhCase = { id: string; pallet: number; number: number; contents: CaseLine[]; notes: string; created_at: string; updated_at: string; kind?: string;
  /** R-554: the code written on the carton in sharpie (A3-7); "" on a box made before codes. */
  code?: string;
  /** R-568: units scanned into it whose barcode is not matched yet, by barcode. */
  unmatched?: Record<string, number> };
/** A pallet as the screens show it: its record (where it stands, full or not) and what is on it (R-535). */
export type PalletView = { pallet: number; location: string; closed: boolean; note: string; recorded: boolean; boxes: number; loose: number; pairs: number; styles: number; cost: number; msrp: number;
  /** R-554: boxes with at least one pair in them, and how the boxes stack (rows of per_layer; 0 when not said). */
  filled?: number; layers?: number; per_layer?: number;
  /** R-568: units scanned onto it whose barcode is not matched yet (not in `pairs`). */
  unmatched?: number };
export type SizeCount = { size: string; expected: number; received: number };
export type LineCount = { line_id: string; sizes: SizeCount[]; expected: number; received: number; pallets: number[] };
export type PalletSum = { pallet: number; cases: number; pairs: number; styles: number; cost: number; msrp: number };
export type LoadTotals = { lines: number; expected: number; received: number; short: number; over: number; cases: number; pallets: number; cost: number; msrp: number;
  /** R-568: units scanned whose barcode is not matched yet. Not in `received` until matched. */
  unmatched?: number };
export type LoadHead = { id: string; name: string; source: string; notes: string; archived: boolean; created_at: string; updated_at: string; lines?: LoadLine[];
  /** R-568: "units" when the delivery counts units, else pairs. */
  unit?: string;
  /** R-648: the load (a buy) whose pallets this holds, made by Receive a load; "" for a delivery of its own. */
  buy_id?: string;
  /** R-715: its load is marked sold out (list rows only). */
  sold_out?: boolean };
/** R-568: what a delivery counts, said plainly: "pairs" or "units", "pair" or "unit". */
export const unitWord = (h: { unit?: string } | undefined, n = 2) => (h?.unit === "units" ? (n === 1 ? "unit" : "units") : (n === 1 ? "pair" : "pairs"));
/** R-711: the one size a line from a load's order is counted in (case_core::ORDER_SIZE): it has no sizes, only how many. */
export const ORDER_SIZE = "Each";
/** R-711: a line counted with no sizes, as a load's order lines are. */
export const noSizes = (l: LoadLine) => l.sizes.length === 1 && l.sizes[0].size === ORDER_SIZE;
/** R-711: where a line is, box by box: "Pallet 2 at A3, box A3-5: 12", the boxes in pallet and number order. */
export function whereText(lineId: string, cases: WhCase[], pallets: PalletView[]): string[] {
  return cases
    .filter((c) => c.contents.some((x) => x.line_id === lineId))
    .sort((a, b) => a.pallet - b.pallet || (a.kind === "loose" ? 1 : 0) - (b.kind === "loose" ? 1 : 0) || a.number - b.number)
    .map((c) => {
      const at = pallets.find((p) => p.pallet === c.pallet)?.location;
      const n = c.contents.filter((x) => x.line_id === lineId).reduce((a, x) => a + x.pairs, 0);
      return `${placeName({ pallet: c.pallet, location: at ?? "" })}, ${c.kind === "loose" ? "not in a box" : `box ${c.code || c.number}`}: ${n}`;
    });
}
export type LoadDetail = {
  load: LoadHead; cases: WhCase[]; tally: { counts: LineCount[]; pallets: PalletSum[]; totals: LoadTotals };
  outs: LoadOut[]; stock: Stock; short?: TakeShort[];
  pallets: PalletView[]; recent_locations: string[];
  /** The number of the pallet a start just made (R-550: start_load_pallet only). */
  started?: number;
};
export type LoadSummary = Omit<LoadHead, "lines"> & { totals: LoadTotals };
/**
 * One tab of a manifest as read (R-537). `kind`: "items" (styles to import), "totals" (a totals
 * page: never imported, only checks the count), "copy" (every style is also on the other pages:
 * a master list, left out unless turned on) or "other". `layout`: how its sizes are named.
 */
export type TabRead = {
  name: string; read: boolean; lines: number; pairs: number; note: string;
  kind?: string; layout?: string; samples?: string[]; mismatches?: number; pictures?: number; warnings?: string[];
};
export type GroupCount = { brand: string; group: string; lines: number; pairs: number };
export type ManifestRead = {
  lines: LoadLine[];
  tabs: TabRead[];
  groups: GroupCount[];
  mismatches: { line_id: string; source: string; style: string; color: string; sizes: number; total: number }[];
  warnings: string[];
  stated: { tab: string; lines: number | null; pairs: number } | null;
  pairs: number;
  /** R-537: pictures matched to a style, pictures left out, and the sample lines' pictures as data: URLs. */
  pictures?: number; pictures_left_out?: number; previews?: Record<string, string>;
};
/** What putting a sheet's pictures on a delivery did (R-537). */
export type PicturesAdded = { on_lines: number; not_on_delivery: number; left_out: number };

export const tabKind = (t: TabRead) => t.kind ?? (t.read ? "items" : "other");
/** The tabs a new delivery takes at first: every page of styles, never a totals page or a copy. */
export const defaultTabs = (read: ManifestRead) => new Set(read.tabs.filter((t) => tabKind(t) === "items").map((t) => t.name));
/** The lines of the chosen tabs. A line with no tab (read before R-537) is always kept. */
export const linesOfTabs = (read: ManifestRead, on: Set<string>) => read.lines.filter((l) => !l.sheet || on.has(l.sheet));
/** How a tab names its sizes, said plainly. */
export function layoutText(layout: string | undefined): string {
  if (layout === "above") return "Sizes are on a row above the styles, so each style keeps its own sizes.";
  if (layout === "heading") return "Sizes are across the top of the page.";
  if (layout === "column") return "One size a row, gathered into one line for each style and colour.";
  return "";
}
/** R-539: where on the sheet a shoe was read: "Lamo Hash row 393, sizes from row 392", or "Boots rows 2 to 4 and 7". Empty for a style added by hand. */
export function rowsText(l: LoadLine): string {
  const rs = l.rows ?? [];
  if (!rs.length) return "";
  const runs: string[] = [];
  for (let i = 0; i < rs.length;) {
    let j = i;
    while (j + 1 < rs.length && rs[j + 1] === rs[j] + 1) j++;
    runs.push(j > i ? `${rs[i]} to ${rs[j]}` : String(rs[i]));
    i = j + 1;
  }
  // A style keeps at most 64 rows (case_core MAX_LINE_ROWS): a list that long says there are more.
  const list = (runs.length > 1 ? `${runs.slice(0, -1).join(", ")} and ${runs[runs.length - 1]}` : runs[0]) + (rs.length >= 64 ? " and more" : "");
  const where = `${l.sheet ? `${l.sheet} ` : ""}${rs.length > 1 ? "rows" : "row"} ${list}`;
  return l.sizes_row ? `${where}, sizes from row ${l.sizes_row}` : where;
}

/** "8 rows have Totals that do not match their sizes" */
export const offText = (n: number) => (n === 1 ? "1 row has a Total that does not match its sizes" : `${n.toLocaleString("en-US")} rows have Totals that do not match their sizes`);
/** "5 × 20 · 6 × 24": the sizes the manifest lists for a line. */
export const sizesText = (l: LoadLine) => l.sizes.filter((s) => s.qty > 0).map((s) => `${s.size} × ${s.qty}`).join(" · ");
export const lineQty = (l: LoadLine) => l.sizes.reduce((a, s) => a + Math.max(0, s.qty), 0);
/** Lines and pairs by brand and group, in the order they first appear (case_core::group_counts). */
export function groupsOf(lines: LoadLine[]): GroupCount[] {
  const out: GroupCount[] = [];
  for (const l of lines) {
    let g = out.find((x) => x.brand === l.brand && x.group === l.group);
    if (!g) { g = { brand: l.brand, group: l.group, lines: 0, pairs: 0 }; out.push(g); }
    g.lines += 1; g.pairs += lineQty(l);
  }
  return out;
}
export type NewLine = { brand: string; group: string; style: string; color: string; description: string; cost: number; msrp: number; sizes: string };

/** "CK2316 CNT" */
export const lineTitle = (l: LoadLine) => [l.style, l.color].filter(Boolean).join(" ");
/** "Wrangler Kids, Chestnut" */
export const lineDesc = (l: LoadLine) => [l.description, l.color_name && l.color_name !== l.color ? l.color_name : ""].filter(Boolean).join(", ");

/** Every word typed appears somewhere in the line's brand, group, style, colour or name. */
export function lineMatches(l: LoadLine, q: string): boolean {
  const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return true;
  const hay = [l.brand, l.group, l.style, l.color, l.description, l.color_name, l.sku ?? ""].join(" ").toLowerCase();
  return toks.every((t) => hay.includes(t));
}

/** Pairs short and over, size by size, so an over in one size never hides a short in another. */
export function lineStatus(c: LineCount): { short: number; over: number } {
  let short = 0, over = 0;
  for (const s of c.sizes) { short += Math.max(0, s.expected - s.received); over += Math.max(0, s.received - s.expected); }
  return { short, over };
}

/** A case's contents as one entry a style: [{ line_id, sizes: [["7", 2], ...] }]. */
export function byStyle(contents: CaseLine[]): { line_id: string; sizes: [string, number][] }[] {
  const out: { line_id: string; sizes: [string, number][] }[] = [];
  for (const c of contents) {
    let g = out.find((x) => x.line_id === c.line_id);
    if (!g) { g = { line_id: c.line_id, sizes: [] }; out.push(g); }
    g.sizes.push([c.size, c.pairs]);
  }
  return out;
}

// ---- R-519 phase 2: selling from a delivery -------------------------------------------------

export type SizeLeft = { size: string; received: number; out: number; left: number };
export type LineLeft = { line_id: string; sizes: SizeLeft[]; received: number; out: number; left: number; pallets: number[] };
export type Stock = {
  lines: LineLeft[]; groups: { brand: string; group: string; styles: number; left: number }[];
  received: number; out: number; left: number; oversold: { line_id: string; size: string; over: number }[];
  /** R-565: pairs sold by a count alone (no style named), and pairs sold that no box holds yet. */
  unnamed: number; not_boxed: number;
};
/** An order that took pairs; `invoice_state` is "live", "voided", "removed", "gone" or "" (no invoice). */
/** R-569: a listing's count. On the truck = received, plus what the manifest still says is to come for each
 *  style; less every live out. The server's delivery_listing::count is the one kept on the lot; this seeds the form. */
export function listingCount(lines: LoadLine[], stock: Stock, outs: LoadOut[]): number {
  const got = new Map(stock.lines.map((l) => [l.line_id, l.received]));
  const truck = stock.received + lines.reduce((a, l) => a + Math.max(0, l.sizes.reduce((s, z) => s + Math.max(0, z.qty || 0), 0) - (got.get(l.id) ?? 0)), 0);
  const sold = outs.filter((o) => !o.undone).reduce((a, o) => a + Math.max(o.pairs, o.takes.reduce((s, t) => s + Math.max(0, t.pairs), 0)), 0);
  return Math.max(0, truck - sold);
}

export type LoadOut = {
  id: string; invoice_id: string; reference: string; note: string; takes: CaseLine[]; pairs: number; cost: number;
  undone: boolean; undone_at: string; created_at: string; updated_at: string; invoice_state: string;
};
export type TakeShort = { line_id: string; size: string; asked: number; taken: number };

/** The pick, a draft kept on this device per delivery until its invoice exists. */
export const pickKey = (loadId: string) => `warehouse_pick:${loadId}`;
/** An invoice whose pairs did not leave the delivery (the call failed after it was created). */
export const pendingTakeKey = (loadId: string) => `warehouse_pending_take:${loadId}`;

export type Pick = Record<string, Record<string, number>>;
export type Bucket = { key: string; brand: string; group: string; pairs: number; styles: number; cost: number; msrp: number; takes: CaseLine[] };

/** One bucket per brand and group, in manifest order: the invoice gets one line each, priced per pair. */
export function buckets(lines: LoadLine[], pick: Pick): Bucket[] {
  const out: Bucket[] = [];
  for (const l of lines) {
    const sizes = pick[l.id] || {};
    const n = Object.values(sizes).reduce((a, b) => a + (b || 0), 0);
    if (!(n > 0)) continue;
    const key = `${l.brand}\u0001${l.group}`;
    let b = out.find((x) => x.key === key);
    if (!b) { b = { key, brand: l.brand, group: l.group, pairs: 0, styles: 0, cost: 0, msrp: 0, takes: [] }; out.push(b); }
    b.pairs += n; b.styles += 1; b.cost += n * (l.cost || 0); b.msrp += n * (l.msrp || 0);
    for (const [size, pairs] of Object.entries(sizes)) if (pairs > 0) b.takes.push({ line_id: l.id, size, pairs });
  }
  for (const b of out) { b.cost = Math.round(b.cost * 100) / 100; b.msrp = Math.round(b.msrp * 100) / 100; }
  return out;
}
export const bucketName = (b: Bucket) => [b.brand, b.group].filter(Boolean).join(" ") || "Other";
/** "Lamo Hash WOMEN'S, 31 styles": the invoice line for a bucket. */
export const bucketLine = (b: Bucket) => `${bucketName(b)}, ${b.styles} ${b.styles === 1 ? "style" : "styles"}`;
/** A rate from a percent of the bucket's average MSRP, to the cent. */
export const pctRate = (b: Bucket, pct: number) => (b.pairs > 0 ? Math.round((b.msrp / b.pairs) * pct) / 100 : 0);

/** "pallet 2 at A2, pallet 5" for the pallets a style stands on (R-535). */
export function palletNames(ns: number[], pallets: PalletView[]): string {
  if (!ns.length) return "";
  // R-740: the pallet that stands for the shelves is named as shelving, never as a pallet.
  const shelf = (n: number) => { const p = pallets.find((x) => x.pallet === n); return !!p && onShelving(p); };
  const floor = ns.filter((n) => !shelf(n));
  const names = floor.length ? (floor.length === 1 ? "pallet " : "pallets ") + floor.map((n) => { const p = pallets.find((x) => x.pallet === n); return p?.location ? `${n} at ${p.location}` : String(n); }).join(", ") : "";
  return [names, floor.length < ns.length ? "on shelving" : ""].filter(Boolean).join(", ");
}
/** "1 box · 2 loose · 2 styles · $51.00 cost", or "Empty". */
export function palletMeta(p: PalletView, money: (n: number) => string, order = false): string {
  const parts: string[] = [];
  if (p.boxes) parts.push(`${p.boxes} ${p.boxes === 1 ? "box" : "boxes"}`);
  if (p.loose) parts.push(`${p.loose} loose`);
  // R-711: a load's pallets hold items from its order, and their cost is the load's, not shown here.
  if (p.styles) parts.push(order ? `${p.styles} ${p.styles === 1 ? "item" : "items"}` : `${p.styles} ${p.styles === 1 ? "style" : "styles"}`);
  if (p.pairs && !order) parts.push(`${money(p.cost)} cost`);
  return parts.join(" · ") || "Empty";
}
