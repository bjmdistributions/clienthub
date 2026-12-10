// DEV ONLY: the fixture behind r757-harness.html. Nothing in the app imports this and index.html does not reference
// the page, so it never reaches a build. Every name and figure is invented.
// R-757: the resale chain view (?v=chain, ?done=1 marked complete) and the resell panel (?v=resell).
import ReactDOM from "react-dom/client";
import { ResaleChainGroup, ResellPanel } from "./components/ResaleChain";
import "./index.css";

const q = new URLSearchParams(location.search || (window as any).__Q || "");
const done = q.get("done") === "1";
const AT = "2026-12-09T15:02:11.000Z";
const chain = {
  status: done ? "complete" : "owed",
  deals: [
    { id: "df_a", invoice_number: "INV-2101", client_name: "Harbor Point Outlet", stage: "complete", from_id: null, from_invoice: null,
      units: 1000, units_in: 0, units_away: 600, units_kept: 400, sale: 10000, refunded: 4800, owed_left: done ? 0 : 1200, owed_cancelled: done ? 1200 : 0,
      refund: done ? 4800 : 6000, cost: 1600, profit: done ? 3600 : 2400, chain_complete: done },
    { id: "df_b", invoice_number: "INV-2117", client_name: "Lakeview Resale Co", stage: "payment_received", from_id: "df_a", from_invoice: "INV-2101",
      units: 600, units_in: 600, units_away: 0, units_kept: 600, sale: 4800, refunded: 0, owed_left: 0, owed_cancelled: 0,
      refund: 0, cost: 2400, profit: 2400, chain_complete: done },
  ],
  links: [{ from_id: "df_a", to_id: "df_b", from_invoice: "INV-2101", to_invoice: "INV-2117", to_client: "Lakeview Resale Co",
    units: 600, amount: 2400, refund: 6000, at: AT, cost_ok: true }],
  totals: { sale: 14800, refunded: 4800, owed_left: done ? 0 : 1200, owed_cancelled: done ? 1200 : 0, refund: done ? 4800 : 6000, cost: 4000,
    profit: done ? 6000 : 4800, goods_at_start: 4000, first_alone: 6000, vs_first_alone: done ? 0 : -1200 },
  checks: { adds_up: true, profit_sum: done ? 6000 : 4800, units_known: true, units_start: 1000, units_end: 1000, units_ok: true, cost_once: true, cost_issues: [] },
};
const info = {
  deal_flow_id: "df_a", invoice_number: "INV-2101", client_name: "Harbor Point Outlet",
  rows: [
    { description: "Men's runners", qty: 400, rate: 10, amount: 4000, unit: true },
    { description: "Women's runners", qty: 350, rate: 10, amount: 3500, unit: true },
    { description: "Kids' runners", qty: 250, rate: 10, amount: 2500, unit: true },
    { description: "Shipping", qty: 1, rate: 350, amount: 350, unit: false },
  ],
  units: 1000, units_away: 0, units_available: 1000, unit_cost: 4, unit_cost_estimated: false, goods: 4000, sale: 10350,
};
(window as any).__FIXTURE = (cmd: string) => {
  switch (cmd) {
    case "resale_chain": return chain;
    case "resale_info": return info;
    case "deal_allocations": return [{ id: "al_s1", role: "supplier_payment", amount: 4000, posted_at: "2026-11-20", counterparty_name: "Northfield Liquidators", description: "" }];
    case "list_clients": return [{ id: "c1", name: "Lakeview Resale Co", company: null }, { id: "c2", name: "Riverbend Discount", company: null }];
    case "list_deal_flows": return [];
    default: return null;
  }
};
const v = q.get("v") || "chain";
const stubFlows = chain.deals.map((d) => ({ id: d.id, invoice_number: d.invoice_number, client_name: d.client_name, stage: d.stage })) as any[];
ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="min-h-screen bg-bg p-4">
    {v === "chain" ? (
      <ResaleChainGroup
        chain={stubFlows}
        onReload={() => {}}
        onJumpDeal={() => {}}
        renderDeal={(f, _i, role) => <div className="rounded-xl border border-line bg-surface p-3 text-[13px]">{role}: {f.invoice_number} · {f.client_name}</div>}
      />
    ) : <ResellPanel fromId="df_a" onClose={() => {}} onDone={() => {}} />}
  </div>,
);
