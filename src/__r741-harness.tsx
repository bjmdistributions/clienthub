// DEV ONLY: the fixture behind harness/r741-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-741: the Needs you inbox (ApprovalsView with the real
// useNotices hook) for an admin. Every value is invented. ?decline=fail makes the server refuse a decline;
// ?calls=fail makes the calls unreadable, so their notices stand in.
import ReactDOM from "react-dom/client";
import { ApprovalsView } from "./components/ApprovalsView";
import { ToastHost } from "./components/Toast";
import { useNotices } from "./lib/useNotices";
import type { Me } from "./lib/api";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const dayFrom = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const ME: Me = { id: "u1", email: "owner@example.invalid", display_name: "Morgan Example", role_id: "r1", role_name: "Admin", permissions: ["*"], is_admin: true };

const note = (id: string, kind: string, title: string, body: string, over: A = {}) =>
  ({ id, org_id: "o1", kind, title, body, payload_json: null, entity_id: null, status: "unread", acknowledged_at: null, acknowledged_by: null, created_at: ago(3), subject: "", due_day: "", ...over });
let notes: A[] = [
  note("n1", "bill_overdue", "Warehouse rent is overdue", "", { subject: "Warehouse rent", due_day: dayFrom(-3), entity_id: `bill:b1:${dayFrom(-3)}:overdue` }),
  note("n2", "bank_txn", "New deposit", "$4,200.00", { payload_json: '{"money_in":true,"bank_txn_id":"t1"}', created_at: ago(1) }),
  note("n3", "bill_due", "Truck insurance is due tomorrow", "", { subject: "Truck insurance", due_day: dayFrom(1), entity_id: `bill:b2:${dayFrom(1)}:due` }),
  note("n4", "supply_lead", "Lakeshore Closeouts", "2 truckloads of small appliances", { payload_json: '{"name":"Pat Sample","email":"pat@example.invalid","load_details":"2 truckloads of small appliances"}', created_at: ago(20) }),
  note("n5", "bill_paid", "Internet is paid", "", { subject: "Internet", due_day: dayFrom(-1), entity_id: `bill:b3:${dayFrom(-1)}:paid` }),
  note("n6", "bank_txn", "New charge", "$310.00", { payload_json: '{"money_in":false,"bank_txn_id":"t2"}', created_at: ago(5) }),
  note("n7", "call_request", "Call request: Dana Reyes", "Mornings", { entity_id: "c1" }),
  note("n9", "carrier_overdue", "Carrier overdue", "", { subject: "Harbor Freight Lines, L-1042", due_day: dayFrom(-2), entity_id: `carrier:k1:${dayFrom(-2)}:overdue`, payload_json: '{"booking_id":"k1"}' }),
  note("n10", "supply_lead", "Supplier lead: Old Mill Liquidation", "Shoes", { status: "acknowledged", acknowledged_at: ago(20), acknowledged_by: "u1", subject: "Old Mill Liquidation" }),
  note("n11", "bill_overdue", "Phone is overdue", "", { status: "acknowledged", acknowledged_at: ago(40), acknowledged_by: "auto: bill paid", subject: "Phone", due_day: dayFrom(-9), entity_id: `bill:b4:${dayFrom(-9)}:overdue` }),
  note("n8", "call_urgent", "Urgent call request: Lee Park", "Today", { entity_id: "c2" }),
];
const call = (id: string, name: string, over: A = {}) =>
  ({ id, org_id: "o1", client_id: null, name, email: `${name.split(" ")[0].toLowerCase()}@example.invalid`, phone: "(555) 010-0142", company: "Orchard Outlet", best_time: "Weekday mornings", questions: "Do you have full truckloads of apparel?", status: "pending", scheduled_at: null, confirmed_at: null, confirmation_sent_via: null, archived: false, created_at: ago(6), updated_at: ago(6), ...over });
let calls: A[] = [
  call("c1", "Dana Reyes"),
  call("c2", "Lee Park", { urgent: true, urgent_by: "caller", company: null, questions: null, created_at: ago(1) }),
  // Its notice was cleared long ago; the call is still waiting, so it is still listed.
  call("c3", "Sam Invented", { phone: "(555) 010-0177", company: null, questions: null, created_at: ago(50) }),
];
let paid = false;
const dupRow = (id: string, date: string, description: string) => ({ id, date, description, amount: 412.6, direction: "out", account: "Checking ··4471", booked: id === "d1", category: "supplies", links: [], pending: false });
let pairs: A[] = [{ keep: dupRow("d1", dayFrom(-4), "HARDWARE DEPOT 0412"), extra: dupRow("d2", dayFrom(-2), "HARDWARE DEPOT PURCHASE"), reason: "different_text", gap_days: 2, automatic: false }];
let requests: A[] = [
  { id: "l1", kind: "lot_feed_new", entity_id: null, summary: "New from Muse: Mixed small appliances, 26 pallets", requested_by_name: null, created_at: ago(2) },
  { id: "l2", kind: "lot_feed_new", entity_id: null, summary: "New from Muse: Patio furniture, 12 pallets", requested_by_name: null, created_at: ago(2) },
  { id: "l3", kind: "listing_stale", entity_id: "i1", summary: "Renew or mark sold: Bath towels", requested_by_name: null, created_at: ago(90) },
  { id: "a1", kind: "client_delete", entity_id: "x1", summary: "Delete client: Mesa Outlet", requested_by_name: "Riley Invented", created_at: ago(8) },
  { id: "a2", kind: "unsubscribe", entity_id: "x2", summary: "Harbor Resale unsubscribed from email", requested_by_name: null, created_at: ago(30) },
];
const pendingClients = [{ id: "p1", name: "Northfield Discount", email: "buy@example.invalid", phone: null, company: "Northfield Discount", notes: null, billing_status: "", lead_status: "", created_at: ago(12), updated_at: ago(12), metadata: null, invoice_count: 0 }];

(window as any).__FIXTURE = (cmd: string, args: A) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (cmd) {
    case "list_lead_notifications": return notes.filter((n) => n.status === (args.status || "unread"));
    case "ack_lead_notification": notes = notes.map((n) => (n.id === args.id ? { ...n, status: "acknowledged", acknowledged_at: new Date().toISOString(), acknowledged_by: "u1" } : n)); return null;
    case "unack_lead_notification": notes = notes.map((n) => (n.id === args.id ? { ...n, status: "unread", acknowledged_at: null, acknowledged_by: null } : n)); return null;
    case "bills_list": return { today: dayFrom(0), feed_latest: null, bills: [{ id: "b1", amount: 2400 }, { id: "b2", amount: 318.4 }], summary: {}, upcoming: [], suggestions: 0 };
    case "bills_get": return { bill: { id: args.id, name: args.id === "b1" ? "Warehouse rent" : "Truck insurance", amount: args.id === "b1" ? 2400 : 318.4, method: "bank_transfer", website: "", notes: args.id === "b1" ? "Paid to Oak Street Properties" : "" }, payments: [] };
    case "bills_candidates": return { txns: args.id === "b1" && !paid ? [{ id: "t9", posted_at: dayFrom(-1), amount: -2400, payee: "Oak Street Properties", memo: "", account_id: "Checking", due: dayFrom(-3), linked_to: null }] : [] };
    case "bills_link": paid = true; notes = notes.map((n) => (n.id === "n1" ? { ...n, status: "acknowledged", acknowledged_at: new Date().toISOString(), acknowledged_by: "auto: bill paid" } : n)); return { ok: true };
    case "list_near_duplicates": return pairs;
    case "resolve_near_duplicate": pairs = []; return {};
    case "list_retracted": return [];
    case "list_bank_declined": return { rows: [] };
    case "list_call_requests": if (q.get("calls") === "fail") throw new Error("offline"); return calls;
    case "cancel_call_request":
      if (q.get("decline") === "fail") throw new Error("Couldn't cancel the call (415).");
      calls = calls.map((c) => (c.id === args.id ? { ...c, status: "declined" } : c)); return null;
    case "confirm_call_request": calls = calls.map((c) => (c.id === args.id ? { ...c, status: "confirmed", scheduled_at: args.scheduledAt } : c)); return null;
    case "call_mark_urgent": calls = calls.map((c) => (c.id === args.id ? { ...c, urgent: args.urgent } : c)); return calls.find((c) => c.id === args.id);
    case "list_approval_requests": return requests;
    case "resolve_approval_request": requests = requests.filter((r) => r.id !== args.id); return null;
    case "get_pending_approvals": return pendingClients;
    case "push_prefs_get": return { prefs: {} };
    default: return null;
  }
};

function Screen() {
  const notices = useNotices(ME);
  return (
    <div className="p-8 bg-surface min-h-screen text-ink">
      <ApprovalsView me={ME} notices={notices} />
      <ToastHost />
    </div>
  );
}
ReactDOM.createRoot(document.getElementById("root")!).render(<Screen />);
