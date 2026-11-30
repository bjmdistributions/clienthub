// DEV ONLY: the fixture behind harness/r693-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. Mounts the REAL weekly brief letter (R-693) as Brief, This week
// shows it. Every name and figure here is invented. ?dark=1 for the dark theme, ?empty=1 for a clear week,
// ?setup=1 opens the Weekly brief settings.
import ReactDOM from "react-dom/client";
import WeekLetter from "./components/WeekLetter";
import "./index.css";

const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");

const item = (date: string, day: string, when: string, title: string, detail: string, kind: string, extra: Record<string, unknown> = {}) =>
  ({ date, day, when, title, detail, amount: null, tone: "", late: 0, pill: null, kind, id: kind + date, ...extra });

const full = {
  week: "2026-12-07", week_end: "2026-12-13", today: "2026-12-07", first_name: "Jack",
  line: "A busy week. Two loads move, $21,420 is due in from two buyers, and four people are waiting on a reply. Start with Sample Goods Co, invoice 1042 is three days late.",
  count: 9,
  days: [["2026-12-07", "Mon", 3, true], ["2026-12-08", "Tue", 2, false], ["2026-12-09", "Wed", 1, false], ["2026-12-10", "Thu", 2, false],
    ["2026-12-11", "Fri", 1, false], ["2026-12-12", "Sat", 0, false], ["2026-12-13", "Sun", 0, false]]
    .map(([date, label, n, today]) => ({ date, label, n, today, past: false })),
  first: item("2026-12-07", "Today", "late", "Chase Sample Goods Co for invoice 1042", "Three days late. It was due December 4.", "invoice", { amount: 8940, tone: "in", late: 3 }),
  items: [
    item("2026-12-07", "Today", "2:00 pm", "Call with Sample Supply", "They asked for a delivered price last time.", "call"),
    item("2026-12-07", "Today", "owed", "Pay Sample Pallets the balance", "The buyer on invoice 1039 has paid.", "deal", { amount: 11400, tone: "out" }),
    item("2026-12-08", "Tue", "9 to noon", "Load 2214 lands at Sample warehouse", "26 pallets from Sample Pallets.", "load", { pill: { text: "On the way", tone: "ship" } }),
    item("2026-12-08", "Tue", "due", "Pay the carrier for 2209", "Sample Freight. Due Tuesday.", "carrier", { amount: 2450, tone: "out" }),
    item("2026-12-09", "Wed", "follow up", "Follow up with Sample Trading", "", "client"),
    item("2026-12-10", "Thu", "pickup", "Load 2216 picks up at Sample DC", "18 pallets, carrier Sample Lines.", "load", { pill: { text: "Booked", tone: "ship" } }),
    item("2026-12-10", "Thu", "bill", "Warehouse rent", "Due Thursday.", "bill", { amount: 3200, tone: "out" }),
    item("2026-12-11", "Fri", "due in", "Sample Outlet pays invoice 1047", "Due Friday.", "invoice", { amount: 12480, tone: "in" }),
  ],
  money: { in: 21420, in_note: "2 invoices, 1 late", out: 17050, out_note: "Suppliers, carriers, bills" },
  mail: { inboxes: 2, checked_at: "2026-12-07T12:40:00Z", total: 4, items: [
    { name: "Dana, Sample Liquidators", subject: "Pallet count for Thursday's truck?", days: 5, inbox: "Sales" },
    { name: "Sample Surplus", subject: "Photos of the mixed lots", days: 3, inbox: "Suppliers" },
    { name: "Sample Pallets", subject: "Can you take 40 more cases?", days: 2, inbox: "Suppliers" },
    { name: "Sample Goods Co", subject: "Resend the BOL for 2214", days: 1, inbox: "Sales" },
  ] },
  muse: { text: "Sample Liquidators books Thursday's truck as soon as Dana has your pallet count, so that reply is holding a load up. Two new suppliers wrote in over the weekend; neither is in Ecliptr yet.", received_at: "2026-12-07T12:40:00Z" },
  next: "2026-12-14", built_at: "2026-12-07T13:00:00Z",
};
const empty = { ...full, line: "A clear week. Nothing is due and nobody is waiting on you.", count: 0, first: null, items: [], money: null,
  days: full.days.map(d => ({ ...d, n: 0 })), mail: { inboxes: 0, checked_at: null, total: 0, items: [] }, muse: null };
const settings = {
  enabled: true, day: 1, minute: 420,
  inboxes: [{ key: "org:sales", label: "Sales", scope: "org", on: true, checked_at: "2026-12-07T12:40:00Z" }],
  muse: { on: true, made_at: "x", last_received_at: "2026-12-07T12:40:00Z", address: "https://m.ecliptr.app/api/brief/muse" },
  push: { configured: true, phones: 1 },
};

(window as any).__FIXTURE = (cmd: string, args: any) => {
  if (cmd !== "brief_request") return null;
  return args.path === "/api/brief/week" ? (q.get("empty") === "1" ? empty : full) : settings;
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="min-h-screen bg-surface text-ink p-8">
    <div className="text-[13px] text-muted mt-1 mb-2">Dec 7 to Dec 7</div>
    <WeekLetter />
  </div>,
);
if (q.get("setup") === "1") setTimeout(() => (document.querySelector(".wl-ghost") as HTMLButtonElement | null)?.click(), 300);
