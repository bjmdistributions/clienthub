// DEV ONLY: the fixture behind harness/r733-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-733: a deal's Payments & reconciliation at the widths of a
// narrow side panel, where the title used to be cut to "B..." beside its buttons. Every value is invented.
import ReactDOM from "react-dom/client";
import ReconciliationPanel from "./components/ReconciliationPanel";
import { api } from "./lib/api";
import "./index.css";

const flow: any = { id: "d1", invoice_total: 21480.5, net_profit: 3120.25, client_name: "Harbor Lane Outlet", supplier_payments: [{ amount: 17200, category: "supplier" }], metadata: "{}", updated_at: "2026-01-02" };
const alloc = (id: string, role: string, direction: string, amount: number, who: string): any =>
  ({ id, role, direction, amount, counterparty_name: who, posted_at: "2026-01-05", source_format: "csv", note: "", txn_note: "" });
const sets: Record<string, any[]> = {
  d1: [],
  d2: [alloc("a1", "buyer_payment", "in", 9000, "Harbor Lane Outlet wire"), alloc("a2", "supplier_payment", "out", 17200, "Northfield Returns")],
};
Object.assign(api, {
  dealAllocations: async (id: string) => sets[id],
  dealReconciliation: async (id: string) => ({
    expected_profit: 3120.25, gross_revenue: 21480.5, total_cost: 18360.25, actual_profit: id === "d1" ? 0 : -8200,
    pieces: { buyer_paired: id === "d1" ? 0 : 9000, supplier_paired: id === "d1" ? 0 : 17200, fee_paired: 0, refund_total: 0, refund_in: 0 },
    payment_received_paired: false, supplier_paid_paired: id !== "d1", fully_reconciled: false,
    legs: {
      buyer: id === "d1" ? { state: "missing", expected: 21480.5, linked: 0, note: "" } : { state: "part", expected: 21480.5, linked: 9000, note: "" },
      supplier: { state: id === "d1" ? "open" : "linked", expected: 17200, linked: id === "d1" ? 0 : 17200, note: "" },
      shipping: { state: "none", expected: 0, linked: 0, note: "" },
    },
  }),
  warehouseBuyChoices: async () => [],
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-6 space-y-10">
    {[340, 424, 520, 760].map((w) => (
      <div key={w} id={`w${w}`} style={{ width: w }} className="bg-surface">
        <div className="text-[12px] text-muted mb-2">{w}px wide</div>
        <ReconciliationPanel flow={flow} />
        {w === 424 && <ReconciliationPanel flow={{ ...flow, id: "d2" }} />}
      </div>
    ))}
  </div>,
);
