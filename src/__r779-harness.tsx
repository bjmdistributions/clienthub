// DEV ONLY: the fixture behind harness/r779-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. Mounts the REAL Accounts tab, and above it the strip To book and
// the Ledger show, on an invented bank where one computer imports an account and another has seen payments on it
// that are not in the books yet (R-779). Every value here is invented.
import ReactDOM from "react-dom/client";
import AccountsView from "./components/AccountsView";
import WaitingAtBank from "./components/WaitingAtBank";
import { ToastHost } from "./components/Toast";
import type { BankBalance } from "./lib/api";
import { waitingCount } from "./lib/bankWaiting";
import "./index.css";

const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");
const w = Number(q.get("w") || 0);

const day = (n: number) => { const x = new Date(); x.setDate(x.getDate() - n); return x.toISOString().slice(0, 10); };
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const acct = (key: string, institution: string, name: string, mask: string, type: string, balance: number, drift: number | null): BankBalance =>
  ({ key, item: "pi_a", institution, name, mask, type, subtype: type === "depository" ? "checking" : "", balance, available: null, label: `${name} ··${mask}`, drift, ledger_rows: 40 });
const ACCOUNTS: BankBalance[] = [
  // Another computer imports this one and has been closed three hours; this computer saw a wire and a card payment.
  { ...acct("a1", "Harbor Bank", "Business Checking", "1182", "depository", 6240.35, null), available: 6240.35,
    checked_on: "Windows PC (FRONT-DESK)", checked_on_at: hoursAgo(3), waiting_count: 2,
    waiting: [
      { date: day(0), amount: 14250.5, direction: "out", description: "ONLINE DOMESTIC WIRE TRANSFER VIA: SAMPLE BANK A/C: ORCHARD SUPPLY LLC REF 20261209 SAMPLE", pending: false },
      { date: day(0), amount: 86.4, direction: "out", description: "FUEL STOP 22", pending: true },
    ] },
  // This computer took the account over and is reading the bank now.
  { ...acct("a2", "Harbor Bank", "Savings", "4410", "depository", 9035.19, 0), waiting_count: 1,
    waiting: [{ date: day(1), amount: 2500, direction: "in", description: "TRANSFER FROM CHECKING", pending: false }] },
  // Seven waiting, five listed.
  { ...acct("a3", "Northfield Card", "Business Rewards", "7731", "credit", -2310.4, null), limit: 8000, checked_on: "Mac", checked_on_at: hoursAgo(30), waiting_count: 7,
    waiting: [1, 2, 3, 4, 5].map((i) => ({ date: day(i), amount: 40 + i * 12.25, direction: "out", description: ["PALLET DEPOT", "BOX AND TAPE CO", "CITY UTILITIES", "DOCK RENTAL", "LAKESHORE FREIGHT"][i - 1], pending: false })) },
  // Nothing waiting: said as before.
  { ...acct("a4", "Northfield Card", "Travel Card", "9034", "credit", -1042.89, null), limit: 6000, checked_on: "Windows PC (FRONT-DESK)", checked_on_at: hoursAgo(3) },
  acct("a5", "Lakeside Credit Union", "Payroll", "2207", "depository", 18400, 0),
];

(window as any).__FIXTURE = (cmd: string) => {
  switch (cmd) {
    case "bank_balances": return { last_sync: new Date().toISOString(), reserve_key: "", accounts: ACCOUNTS };
    case "bank_branding": return { pi_a: { logo: null, color: null } };
    case "account_looks": return {};
    default: return null;
  }
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-6 space-y-5" style={{ maxWidth: w || 1180 }}>
    {/* The strip as FinancialsView draws it on To book and the Ledger. */}
    <div className="rounded-xl ring-1 ring-line divide-y divide-line min-w-0">
      {ACCOUNTS.filter((a) => waitingCount(a) > 0).map((a) => (
        <div key={a.key} className="px-3.5 py-3 min-w-0"><WaitingAtBank a={a} named /></div>
      ))}
    </div>
    <AccountsView onOpenRow={() => {}} />
    <ToastHost />
  </div>,
);
