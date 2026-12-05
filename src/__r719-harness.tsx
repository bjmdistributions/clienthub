// DEV ONLY: the fixture behind r719-harness.html. Nothing in the app imports this and index.html does not reference the
// page, so it never reaches a build. Renders the REAL link card (LinkDelivery) on invented data: over a page as an invoice
// or a deal opens it (it must hide the page behind it), and on a load's page. Every call is kept in window.__calls.
import ReactDOM from "react-dom/client";
import LinkDelivery, { LinkDeliveryModal } from "./components/LinkDelivery";
import { LoadStatus } from "./components/StatusPill";
import { ToastHost } from "./components/Toast";
import type { Invoice } from "./lib/api";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: A[] = [];
(window as unknown as { __calls: A[] }).__calls = calls;

const invoice = {
  id: "i1", client_id: "c1", number: "INV-9001", issue_date: "2026-12-05", due_date: "2026-12-05",
  line_items_json: JSON.stringify([{ description: "Sample cleaner kits", qty: 500, rate: 4, amount: 2000 }, { description: "Shipping", qty: 1, rate: 120, amount: 120 }]),
  subtotal: 2120, tax: 0, total: 2120, status: "sent", pdf_path: null, sent_at: null,
} as unknown as Invoice;
const roll = (o: A) => ({ state: "ordered", units_received: null, bought: 0, sold: 0, left: 0, owed_supplier: 0, ...o });
const po = (id: string, supplier: string, no: string, r: A, buy: A = {}) => ({
  id, name: supplier + " load", supplier_id: "", supplier_name: supplier, item_id: "", load_id: "", on_the_way: true,
  buy: { id, name: supplier + " load", invoice_no: no, units_received: r.units_received ?? null, archived: false, sold_out_at: "", ...buy }, rollup: roll(r),
});
const loads = [
  po("b1", "Northfield Supply", "4471", { state: "done", units_received: 1200, bought: 1200, sold: 300, left: 900 }),
  po("b2", "Birch Lane Trading", "", { bought: 800, left: 800 }),
  po("b3", "Gone Co", "1", { state: "sold_out", bought: 10 }, { sold_out_at: "2026-12-01" }),
];
(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === "list_clients") return [{ id: "c1", name: "Harbor Street Goods" }];
  if (cmd === "list_invoices") return [invoice];
  if (cmd === "list_warehouse_buys") return { purchases: loads };
  if (cmd === "list_warehouse_loads") return [{ id: "L1", name: "Sample shoe truck 7", archived: false, buy_id: "", unit: "pairs" }];
  if (cmd === "get_warehouse_buy") {
    const p = loads.find((x) => x.id === args.id)!;
    return { buy: p.buy, rollup: p.rollup, unit_goods: 1.5, unit_ship: 0.25, unit_markup: 0, orders: [] };
  }
  if (cmd === "warehouse_buy_for") return { buy: null };
  if (cmd === "get_warehouse_load") return { outs: [] };
  if (cmd === "add_warehouse_buy_order") return { order_id: "o1", own_cost: false };
  return [];
};

const modal = new URLSearchParams(location.search).get("modal") !== "0";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-6 bg-canvas min-h-screen">
    <div className="text-[12px] text-muted mb-2">The status on every load list</div>
    <div className="flex flex-col gap-2 mb-6">
      {[roll({}), roll({ state: "on_truck" }), roll({ state: "received", units_received: 100, bought: 100, left: 100, owed_supplier: 40 }),
        roll({ state: "done", units_received: 100, bought: 100, sold: 40, left: 60 }), roll({ state: "refund_owed", units_received: 90, bought: 90, sold: 90 }), roll({ state: "sold_out" })]
        .map((r, i) => <div key={i}><LoadStatus r={r as never} /></div>)}
    </div>
    <div className="text-[12px] text-muted mb-2">On a load's page, Add an invoice</div>
    <div className="max-w-[640px]"><LinkDelivery buyId="b2" onLinked={(d) => calls.push({ linked: d })} onCancel={() => calls.push({ cancelled: true })} /></div>
    {Array.from({ length: 12 }, (_, i) => <p key={i} className="text-[14px] text-ink mt-3">Page text behind the card, line {i + 1}. Drop a supplier invoice PDF here, or choose files.</p>)}
    {modal && <LinkDeliveryModal invoice={invoice} onClose={() => calls.push({ closed: true })} />}
    <ToastHost />
  </div>,
);
