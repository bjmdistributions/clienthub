// R-596: Purchases. Plain words and plain sums for the purchase order screens, with no screen in them so the rules are tested.
// The money rules (cost each, refund owed, state) are buy_core.rs, the same file on the desktop and the server; this only words
// what it returns and adds up the invoice lines as they are typed, the way buy_core::lines_totals does when they are saved.

import type { InvoiceLine, PurchaseState } from "./api";

const r2 = (x: number) => Math.round(x * 100) / 100 + 0;

/** The one word for where an order stands. The state itself is read on the server's rules and the desktop's, never set by hand. */
export const STATE_WORD: Record<PurchaseState, string> = {
  ordered: "Ordered", on_truck: "On the truck", received: "Received", refund_owed: "Refund owed", done: "Done", sold_out: "Sold out",
};
export const STATE_TONE: Record<PurchaseState, "neutral" | "shipping" | "step" | "warning" | "success"> = {
  ordered: "neutral", on_truck: "shipping", received: "step", refund_owed: "warning", done: "success", sold_out: "success",
};

type StageTone = "neutral" | "shipping" | "step" | "warning" | "success";
type StageFacts = { state: PurchaseState; units_received: number | null; bought: number; sold: number; left: number; owed_supplier: number };
/** R-719: Jack, "the status of deliveries makes absolutely zero sense". The state above is the supplier's bill (Received
 *  meant counted but still owed, Done meant counted and paid with every unit unsold). This says where the goods are, from
 *  the same facts: not here yet, in stock, selling, sold. */
export function loadStage(r: StageFacts): { word: string; tone: StageTone } {
  if (r.state === "sold_out") return { word: "Sold out", tone: "success" };
  if (r.units_received == null) return r.state === "on_truck" ? { word: "On the truck", tone: "shipping" } : { word: "Ordered, not here yet", tone: "neutral" };
  const left = Math.max(0, Math.round(r.left));
  if (r.bought > 0 && left === 0) return { word: "All sold", tone: "success" };
  if (r.sold > 0) return { word: `Selling, ${left.toLocaleString("en-US")} left`, tone: "step" };
  return { word: "In stock", tone: "step" };
}
/** R-719: the supplier's side of a load, shown beside where the goods are and only when something is owed. */
export function loadOwes(r: StageFacts): string {
  if (r.state === "refund_owed") return "Refund owed";
  return r.owed_supplier > 0.005 ? "Supplier owed" : "";
}

/** What the invoice lines add up to, live as they are typed: the units and the total to the cent. A line with no name or no
 *  count adds nothing yet. */
export function linesTotals(lines: { what: string; qty: number; price: number }[]): { units: number; total: number } {
  const ok = lines.filter((l) => l.what.trim() && l.qty > 0);
  return { units: ok.reduce((a, l) => a + Math.round(l.qty), 0), total: r2(ok.reduce((a, l) => a + Math.round(l.qty) * Math.max(0, l.price), 0)) };
}

/** The lines worth saving (a name and a count), as the server takes them. */
export function cleanLines(lines: { what: string; qty: number; price: number }[]): InvoiceLine[] {
  return lines.filter((l) => l.what.trim() && l.qty > 0).map((l) => ({ what: l.what.trim(), qty: Math.round(l.qty), price: Math.max(0, l.price) }));
}

/** "150 of 200" once counted, "200 ordered" before. */
export function gotWord(r: { units_ordered: number; units_received: number | null }): string {
  const n = (x: number) => Math.round(x).toLocaleString("en-US");
  return r.units_received == null ? `${n(r.units_ordered)} ordered` : `${n(r.units_received)} of ${n(r.units_ordered)}`;
}

/** "Oct 8, 2026" from a YYYY-MM-DD day, "" when there is none. */
export function dayWord(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "");
  if (!m) return "";
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mo = Number(m[2]) - 1;
  if (mo < 0 || mo > 11) return "";
  return `${names[mo]} ${Number(m[3])}, ${m[1]}`;
}

/** The name an order carries in lists and on its deals: the supplier and their invoice number, else the first thing on it. */
export function purchaseName(o: { supplier: string; invoiceNo: string; firstLine?: string }): string {
  const parts = [o.supplier.trim(), o.invoiceNo.trim() ? `invoice ${o.invoiceNo.trim()}` : ""].filter(Boolean);
  if (parts.length) return parts.join(", ");
  return o.firstLine?.trim() || "Purchase order";
}

/** The units in a manifest saved as a spreadsheet's plain text (CSV): the filled rows under its header row. 0 when it has none. */
export function csvRowCount(text: string): number {
  const rows = text.split(/\r?\n/).filter((l) => l.replace(/[,;\t"\s]/g, "").length > 0);
  return Math.max(0, rows.length - 1);
}

/** Why an order's count cannot be saved yet, or "". The day it was counted is always asked for. */
export function receivedProblem(units: number | null, day: string): string {
  if (units == null || !Number.isFinite(units) || units < 0) return "Enter how many arrived.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "Say the day it was counted.";
  return "";
}

/** R-715: the invoices whose buyer got a refund with no units short recorded and none typed yet. The close-out screen asks
 *  how many units each was short (0 is an answer) before the load can be marked sold out. */
export function shortsToAsk(orders: { id: string; refunded?: boolean; short?: number }[], typed: Record<string, number>): string[] {
  return orders.filter((o) => o.refunded && !((o.short ?? 0) > 0) && !(o.id in typed)).map((o) => o.id);
}

/** R-715: one load marked sold out, as Analytics and the supplier's page show it: what it cost with its shipping in (`paid`),
 *  what its invoices sold for, what it made (sales less that cost, the deals' other costs and refunds) and the margin. */
export interface LoadResult {
  id: string; name: string; supplier_id: string; supplier_name: string; invoice_no: string; day: string;
  units: number; paid: number; sales: number; made: number; margin: number | null;
}
type LoadRow = {
  id: string; name: string; supplier_id: string; supplier_name: string;
  buy: { invoice_no: string; sold_out_at?: string };
  rollup: { bought: number; load_cost: number; sales: number; made_on_sold: number };
};
export function loadResults(rows: LoadRow[]): LoadResult[] {
  return rows
    .filter((p) => !!p.buy.sold_out_at)
    .map((p) => {
      const r = p.rollup;
      return {
        id: p.id, name: p.name, supplier_id: p.supplier_id, supplier_name: p.supplier_name, invoice_no: p.buy.invoice_no,
        day: (p.buy.sold_out_at ?? "").slice(0, 10), units: r.bought, paid: r.load_cost, sales: r.sales, made: r.made_on_sold,
        margin: r.sales > 0.005 ? r.made_on_sold / r.sales : null,
      };
    })
    .sort((a, b) => b.day.localeCompare(a.day));
}
export function loadTotals(rs: LoadResult[]): { loads: number; units: number; paid: number; sales: number; made: number; margin: number | null } {
  const t = rs.reduce((a, x) => ({ units: a.units + x.units, paid: a.paid + x.paid, sales: a.sales + x.sales, made: a.made + x.made }), { units: 0, paid: 0, sales: 0, made: 0 });
  return { loads: rs.length, units: t.units, paid: r2(t.paid), sales: r2(t.sales), made: r2(t.made), margin: t.sales > 0.005 ? t.made / t.sales : null };
}

/** R-715: whether a load was bought from this supplier: their id when the load has one, else the same name. */
export function fromSupplier(p: { supplier_id: string; supplier_name: string }, s: { id: string; name: string }): boolean {
  if (p.supplier_id) return p.supplier_id === s.id;
  return !!p.supplier_name.trim() && p.supplier_name.trim().toLowerCase() === s.name.trim().toLowerCase();
}
