// DEV ONLY: the fixture behind harness/r756-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-756: the REAL load page for a load made with New load, its Link to
// a deal button and the deal picker; picking a deal answers with the load on that deal. Every value here is invented.
import { useState } from "react";
import ReactDOM from "react-dom/client";
import LogisticsBookingForm from "./components/LogisticsBookingForm";
import { ToastHost } from "./components/Toast";
import type { FreightBooking } from "./lib/api";
import "./index.css";

type A = Record<string, any>;
const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");

const load = {
  id: "fb_1", code: "L-ab12cd", load_number: "LD-0042", status: "quoted", request_note: "",
  pickup_name: "Harbor Pallet Co", pickup_address: "100 Example Rd, Springfield, KY 40000", pickup_date: "", pickup_window: "",
  pickup_contact: "", pickup_phone: "", pickup_notes: "",
  delivery_name: "Sample Warehouse", delivery_address: "200 Test Ave, Lakeview, IL 60000", delivery_date: "", delivery_window: "",
  delivery_contact: "", delivery_phone: "", delivery_notes: "", delivered_at: "", picked_up_at: "",
  carrier: "", broker: "", service: "", equipment: "", bol: "", pro: "", pickup_number: "", reference: "", tracking_url: "",
  driver_name: "", driver_phone: "", truck_number: "", trailer_number: "",
  pallets: "6", pieces: "", weight_lbs: "4200", freight_class: "", dimensions: "48x40x60", commodity: "", accessorials: "",
  quoted_cost: null, quote_amount: 1450, paid_amount: null, paid_at: "", paid_method: "", paid_note: "", notes: "",
  created_by_name: "Sam", updated_by_name: "", created_at: "2026-12-08T12:00:00Z", updated_at: "2026-12-08T12:00:00Z",
  can_see_names: true, can_see_addresses: true, can_see_deal: true, can_see_money: true, tracking: null,
  deal: null, standalone: true, shipping_charge: "own", invoice_sent: true, deal_paid: true,
  extra_pickups: [], files: [], urgent: false,
} as unknown as FreightBooking;

const deals = [
  { id: "df_1", invoice_id: "inv_1", stage: "invoiced", created_at: "2026-12-07", client_name: "Sample Buyer", invoice_number: "1001", invoice_total: 18250 },
  { id: "df_2", invoice_id: "inv_2", stage: "payment_received", created_at: "2026-12-05", client_name: "Example Outlet", invoice_number: "998", invoice_total: 7400 },
  { id: "df_3", invoice_id: "inv_3", stage: "complete", created_at: "2026-12-08", client_name: "Done Deal Test", invoice_number: "1003", invoice_total: 100 },
];

const calls: A[] = [];
(window as unknown as { __calls: A[] }).__calls = calls;
(window as unknown as { __FIXTURE: (cmd: string, a: A) => unknown }).__FIXTURE = (cmd: string, a: A) => {
  calls.push({ cmd, a });
  if (cmd === "logistics_request") {
    const p = String(a.path);
    if (p === "/api/logistics/bookings/fb_1/deal") {
      const d = a.body?.deal_flow_id ? deals.find((x) => x.id === a.body.deal_flow_id) : null;
      return { ...load, standalone: !d, deal: d ? { id: d.id, invoice_number: d.invoice_number, client_name: d.client_name, stage: d.stage } : null };
    }
    if (p.startsWith("/api/logistics/settings")) return { freight_by_team: true };
    if (p.startsWith("/api/logistics/bookings/fb_1")) return load;
    if (p.startsWith("/api/logistics/bookings")) return { bookings: [load] };
    if (p.startsWith("/api/logistics/carriers")) return { carriers: [] };
    return null;
  }
  switch (cmd) {
    case "employee_me": return { id: "u1", name: "Sam", permissions: ["*"] };
    case "list_deal_flows": return deals;
    case "list_freight_bookings": return [];
    case "netsync_push_wait": return 0;
    default:
      if (cmd.startsWith("plugin:event|")) return 1;
      return null;
  }
};

function Host() {
  const [b, setB] = useState(load);
  return <LogisticsBookingForm booking={b} onClose={() => {}} onSaved={setB} onChanged={() => {}} />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<><Host /><ToastHost /></>);
