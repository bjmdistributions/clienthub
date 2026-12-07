// DEV ONLY: the fixture behind r734-harness.html. Nothing in the app imports this and index.html does not reference the
// page, so it never reaches a build. Renders the REAL link card (LinkDelivery) for a load counted in boxes, and the list
// a sale on the load opens (SaleGrab), on invented data. Every call is kept in window.__calls.
import ReactDOM from "react-dom/client";
import LinkDelivery from "./components/LinkDelivery";
import { SaleGrab } from "./components/WhereToGrab";
import { ToastHost } from "./components/Toast";
import type { Invoice } from "./lib/api";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: A[] = [];
(window as unknown as { __calls: A[] }).__calls = calls;

const invoice = {
  id: "i1", client_id: "c1", number: "INV-9001", issue_date: "2026-12-07", due_date: "2026-12-07",
  line_items_json: JSON.stringify([
    { description: "Sample mint mattress pad", qty: 30, rate: 12, amount: 360 },
    { description: "Sample grey throw blanket", qty: 18, rate: 9, amount: 162 },
    { description: "Shipping", qty: 1, rate: 120, amount: 120 },
  ]),
  subtotal: 642, tax: 0, total: 642, status: "sent", pdf_path: null, sent_at: null,
} as unknown as Invoice;

const line = (id: string, style: string, qty: number) => ({ id, brand: "", group: "", style, color: "", description: "", color_name: "", cost: 0, msrp: 0, sizes: [{ size: "Each", qty }], sheet_total: qty, source: "From the order" });
const lines = [line("o1", "Sample mint mattress pad", 60), line("o2", "Sample grey throw blanket", 40), line("o3", "Sample white pillow, a name long enough to wrap in a narrow panel", 24)];
const left = (id: string, n: number) => ({ line_id: id, sizes: [{ size: "Each", received: n, out: 0, left: n }], received: n, out: 0, left: n, pallets: [1] });
const held = {
  load: { id: "L9", name: "Northfield Supply load", source: "", notes: "", archived: false, created_at: "", updated_at: "", unit: "units", buy_id: "b1", lines },
  cases: [], tally: { counts: [], pallets: [], totals: { received: 124 } }, outs: [], pallets: [], recent_locations: [],
  stock: { lines: [left("o1", 60), left("o2", 40), left("o3", 24)], groups: [], received: 124, out: 0, left: 124, oversold: [], unnamed: 0, not_boxed: 0 },
};
const box = (id: string, pallet: number, location: string, number: number, whole: boolean, takes: [string, number][], loose = false) => ({
  case_id: id, pallet, number, code: loose ? "" : `${location || "P" + pallet}-${number}`, loose, location, whole, assumed: false,
  pairs: takes.reduce((a, t) => a + t[1], 0), takes: takes.map(([line_id, pairs]) => ({ line_id, size: "Each", pairs })),
});
const planFor = (takes: A[]) => {
  const n = (id: string) => takes.find((t) => t.line_id === id)?.pairs ?? 0;
  const boxes: A[] = [];
  if (n("o1") >= 12) boxes.push(box("c1", 1, "A1", 1, true, [["o1", 12]]), box("c2", 1, "A1", 2, true, [["o1", 12]]));
  if (n("o1") > 24) boxes.push(box("c3", 1, "A1", 3, false, [["o1", Math.min(12, n("o1") - 24)]]));
  if (n("o2") > 0) boxes.push(box("c7", 2, "A2", 1, n("o2") >= 20, [["o2", Math.min(20, n("o2"))]]));
  if (n("o3") > 0) boxes.push(box("c9", 4, "", 0, false, [["o3", Math.min(6, n("o3"))]], true));
  const short = n("o3") > 6 ? [{ line_id: "o3", size: "Each", asked: n("o3"), taken: 6 }] : [];
  return { boxes, short, unnamed: [], pallets: new Set(boxes.map((b) => b.pallet)).size, pairs: boxes.reduce((a, b) => a + b.pairs, 0) };
};
let taken: A[] = [];
(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === "list_clients") return [{ id: "c1", name: "Harbor Street Goods" }];
  if (cmd === "list_invoices") return [invoice];
  if (cmd === "list_warehouse_loads") return [{ id: "L9", name: "Northfield Supply load", archived: false, buy_id: "b1", unit: "units" }];
  if (cmd === "get_warehouse_buy") return {
    buy: { id: "b1", name: "Northfield Supply load", invoice_no: "4471", units_received: 124, archived: false, sold_out_at: "" },
    rollup: { state: "done", units_received: 124, bought: 124, sold: 0, left: 124, owed_supplier: 0 }, unit_goods: 4.5, unit_ship: 0.5, unit_markup: 0, orders: [],
  };
  if (cmd === "get_warehouse_load") return held;
  if (cmd === "plan_load_pick") return planFor(args.takes);
  if (cmd === "add_warehouse_buy_order") return { order_id: "o1", own_cost: false };
  if (cmd === "take_load_pairs") { taken = args.takes; return { ...held, short: [] }; }
  if (cmd === "load_out_pick") return planFor(taken.length ? taken : [{ line_id: "o1", pairs: 30 }, { line_id: "o2", pairs: 18 }]);
  return [];
};

const narrow = new URLSearchParams(location.search).get("w");
ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-6 bg-canvas min-h-screen">
    <div style={{ maxWidth: narrow ? Number(narrow) : 680 }}>
      <div className="text-[12px] text-muted mb-2">On a load's page, Add an invoice, the load counted in boxes</div>
      <LinkDelivery buyId="b1" onLinked={() => calls.push({ cmd: "__linked" })} onCancel={() => calls.push({ cmd: "__cancel" })} />
      <div className="text-[12px] text-muted mt-6 mb-2">Under Sales from this load, Where to grab on a sale</div>
      <SaleGrab loadId="L9" invoiceId="i1" lines={lines as never} title="Where to grab for INV-9001" onClose={() => calls.push({ cmd: "__close" })} />
    </div>
    <ToastHost />
  </div>,
);
