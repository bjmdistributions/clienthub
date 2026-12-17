// DEV ONLY: the fixture behind harness/r660-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. Mounts the REAL Accounts tab (R-659) or the REAL Personal tab
// (R-660, ?view=personal) on invented banks and invented spending. Every value here is invented.
import ReactDOM from "react-dom/client";
import AccountsView from "./components/AccountsView";
import PersonalView from "./components/PersonalView";
import BalancesAndTax from "./components/BalancesAndTax";
import FinancialsAttention from "./components/FinancialsAttention";
import { ToastHost } from "./components/Toast";
import "./index.css";

const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");

// A small round logo drawn here, so the logo path is exercised without any real bank's mark.
function logo(letter: string, fill: string): string {
  const c = document.createElement("canvas");
  c.width = 64; c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = fill; g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
  g.fillStyle = "white"; g.font = "bold 30px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(letter, 32, 34);
  return c.toDataURL("image/png").split("base64,")[1];
}
const brand = {
  pi_a: { logo: logo("H", "teal"), color: "teal" },
  pi_b: { logo: null, color: "rebeccapurple" },
  pi_c: { logo: logo("N", "crimson"), color: "crimson" },
};
const acct = (key: string, item: string, institution: string, name: string, mask: string, type: string, balance: number, extra: object = {}) =>
  ({ key, item, institution, name, mask, type, subtype: "", balance, available: null, label: `${name} ··${mask}`, drift: null, ledger_rows: 0, ...extra });

const d = (n: number) => { const x = new Date(); x.setDate(x.getDate() - n); return x.toISOString().slice(0, 10); };
let id = 0;
const t = (days: number, amount: number, direction: string, category: string, merchant: string, account = "Everyday Card ··4417") =>
  ({ id: `k.btpl_${++id}`, account_key: "northfield|4417", account, posted_at: d(days), amount, direction, description: merchant.toUpperCase(), merchant, category, pending: days === 0 });

// R-686: an invented picture of a card (stripes and a ring), as his own card picture would arrive.
function cardPicture(): string {
  const c = document.createElement("canvas");
  c.width = 320; c.height = 202;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 320, 202);
  grad.addColorStop(0, "navy"); grad.addColorStop(1, "teal");
  g.fillStyle = grad; g.fillRect(0, 0, 320, 202);
  g.strokeStyle = "rgba(255,255,255,0.35)"; g.lineWidth = 10;
  for (let i = -200; i < 320; i += 46) { g.beginPath(); g.moveTo(i, 202); g.lineTo(i + 200, 0); g.stroke(); }
  g.beginPath(); g.arc(250, 140, 34, 0, Math.PI * 2); g.stroke();
  g.fillStyle = "white"; g.font = "bold 20px sans-serif"; g.fillText("SAMPLE CARD", 22, 44);
  return c.toDataURL("image/jpeg", 0.85).split("base64,")[1];
}
let checkRuns = 0;
let taxKeys = "a2";
const declined: any[] = [
  { id: "d1", txn_id: "t1", source: "plaid", reason: "missing", account_id: "Operating \u00b7\u00b70451", posted_at: d(3), amount: 60.5, direction: "out",
    description: "PAPER SUPPLY CO", matched: [], bank: {}, status: "open", resolved_by: "", resolved_at: "", created_at: d(1) },
  { id: "d2", txn_id: "t2", source: "plaid", reason: "differs", account_id: "Operating \u00b7\u00b70451", posted_at: d(2), amount: 25, direction: "out",
    description: "MONTHLY SERVICE FEE", matched: [], status: "open", resolved_by: "", resolved_at: "", created_at: d(1),
    bank: { amount: 25, posted_at: d(2), description: "MONTHLY SERVICE FEE", fields: ["amount"], ledger: { posted_at: d(2), amount: 20, direction: "out", description: "MONTHLY SERVICE FEE" } } },
];
const looks: Record<string, any> = { a4: { color: "#AEAEB2" }, a9: { art: cardPicture() } };
(window as any).__FIXTURE = (cmd: string, args?: any) => {
  switch (cmd) {
    case "bank_balances": return {
      last_sync: new Date().toISOString(), reserve_key: "",
      accounts: [
        // R-688: one account in each state the automatic check can leave it in.
        acct("a1", "pi_a", "Harbor Bank", "Business Checking", "1182", "depository", 48210.55, { available: 46110.55, drift: 0, checked: true }),
        acct("a2", "pi_a", "Harbor Bank", "Business Savings", "2290", "depository", 120000, { checked_on: "Mac" }),
        acct("a3", "pi_b", "Summit Credit Union", "Operating", "0451", "depository", 9312.4, { drift: -85.5, checked: true }),
        // Off and not yet checked in this state: the screen checks it by itself, and the check below settles it.
        acct("a4", "pi_c", "Northfield Card", "Business Rewards", "7731", "credit", -3920.18, { limit: 15000, drift: checkRuns > 0 ? 0 : -12, checked: checkRuns > 0 }),
        acct("a5", "pi_b", "Summit Credit Union", "Visa Business", "8810", "credit", -11250, { limit: 12500, needs_fix: true }),
        // R-683: card names that say their finish.
        acct("a6", "pi_c", "Northfield Card", "Business Platinum", "3004", "credit", -18420.75, { limit: 50000, drift: 0 }),
        acct("a7", "pi_c", "Northfield Card", "Business Gold", "5512", "credit", -2210, { limit: 20000, drift: -30, checked: true }),
        acct("a8", "pi_a", "Harbor Bank", "Reserve Black", "9001", "credit", -640.2, { limit: 30000, drift: 0 }),
        acct("a9", "pi_a", "Harbor Bank", "Ink Blue Cash", "4470", "credit", -5120, { limit: 10000, drift: 0 }),
      ],
    };
    case "bank_branding": return brand;
    // R-678: card looks he set (a4 in silver), saved in memory here.
    case "account_looks": return looks;
    case "set_account_look": {
      const { key, reset, ...patch } = args ?? {};
      if (reset) delete looks[key];
      else {
        const l = { ...(looks[key] ?? {}) };
        for (const [k, v] of Object.entries(patch)) { if (v === undefined) continue; if (v === "") delete l[k]; else l[k] = v; }
        looks[key] = l;
      }
      return { ...looks };
    }
    // R-685: Check against bank from Accounts, and the differences under an Off from books row.
    // R-688: what waits on an answer, on the Operating account only.
    case "list_near_duplicates": return [];
    case "list_retracted": return [];
    case "list_bank_declined": return { check: null, rows: declined.filter((d) => d.status === "open") };
    case "resolve_bank_declined": { const d = declined.find((x) => x.id === args?.id); if (d) d.status = "imported"; return { ok: true }; }
    case "session_me": return null;
    case "check_against_bank": checkRuns += 1; return { checked_at: new Date().toISOString(), accounts: [], missing: 2, differs: 0, not_at_bank: 0, new_rows: 0, closed: 0, errors: [],
      fixed: { imported: 3, amended: 0, removed: 1, moved: 0, two_payments: 0, copies: 0, agreed: 0 } };
    case "explain_bank_drift": return {
      account: "Operating ··0451", bank_balance: 9312.4, ledger_net: 100, baseline: 9297.9, baseline_at: d(40), drift: -85.5, books_balance: 9397.9,
      causes: [{ kind: "missing", effect: -85.5, rows: [
        { id: "m1", date: d(3), description: "PAPER SUPPLY CO", amount: 60.5, direction: "out", effect: -60.5 },
        { id: "m2", date: d(2), description: "MONTHLY SERVICE FEE", amount: 25, direction: "out", effect: -25 },
      ] }],
      explained: -85.5, residual: 0, statement: null, bank_check: { posted: 212, exact: 210, not_exact: 2, checked_at: new Date().toISOString() },
    };
    case "site_logo": return logo("S", "#007AFF");
    case "plaid_refresh_sync": return { refresh_refused: [] };
    case "personal_overview": return {
      accounts: [{ account_key: "northfield|4417", label: "Everyday Card ··4417", institution: "Northfield Card", type: "credit", balance: 842.3, available: null, credit_limit: 5000, balance_at: new Date().toISOString() }],
      txns: [
        t(0, 6.75, "out", "FOOD_AND_DRINK", "Corner Coffee"),
        t(1, 82.4, "out", "GENERAL_MERCHANDISE", "Hometown Market"),
        t(2, 45.0, "out", "TRANSPORTATION", "Quick Fuel"),
        t(3, 24.0, "in", "GENERAL_MERCHANDISE", "Hometown Market"),
        t(4, 129.99, "out", "ENTERTAINMENT", "Lakeside Tickets"),
        t(5, 600, "in", "LOAN_PAYMENTS", "Card payment"),
        t(6, 58.2, "out", "FOOD_AND_DRINK", "Pine Street Grill"),
        t(8, 14.99, "out", "GENERAL_SERVICES", "Stream Box"),
        t(9, 2500, "in", "INCOME", "Owner draw"),
        t(12, 210.0, "out", "TRAVEL", "Coast Hotel"),
        t(13, 31.5, "out", "OTHER", "Unknown Shop"),
        t(14, 12.0, "out", "", "Paper Co"),
      ],
      candidates: [
        { account_key: "harbor bank|1182", label: "Business Checking ··1182", institution: "Harbor Bank", type: "depository", balance: 48210.55, rows: 812 },
        { account_key: "label|old card ··0099", label: "Old Card ··0099", institution: "", type: "", balance: null, rows: 37 },
        { account_key: "label|travel card ··5150", label: "Travel Card ··5150", institution: "", type: "", balance: null, rows: 1, removed: true },
      ],
    };
    case "personal_mark": return { moved: 37, not_moved: 0, kept: [{ id: "x" }] };
    case "personal_unmark": return { back: 10 };
    // R-828: one charge stays because it is linked to a deal.
    case "remove_card": return { removed: 41, personal_removed: 12, not_removed: 0,
      linked: [{ id: "x1", posted_at: d(20), amount: 129.99, direction: "out", description: "LAKESIDE TICKETS GROUP ORDER" }] };
    // R-663 and R-665: sorting, the notice switch, the attention strip and the tax lines.
    case "personal_set_category": return null;
    case "personal_notify_get": return false;
    case "personal_notify_set": return null;
    case "plaid_health": return { banks: [{ id: "pi_b", institution: "Summit Credit Union", needs_login: true, error: "", code: "", last_ok: null, last_try: null, webhook_ok: null, last_ring: null }], warnings: [] };
    case "reconcile_accounts": return [
      { account: "Business Checking ··1182", bank_balance: 48210.55, ledger_net: 100, implied_opening: 1, baseline: 1, drift: 0, txn_count: 3, settled_before: -420 },
      { account: "Operating ··0451", bank_balance: 9312.4, ledger_net: 100, implied_opening: 1, baseline: 2, drift: -85.5, txn_count: 3, settled_before: 0 },
    ];
    case "financials_overview": return {
      tax_base: 64000, tax_reserve: 19200, tax_paid: 4000, tax_should_have: 15200, tax_sweep_pct: 0.3, reserve_account_key: taxKeys,
      balance_source: "plaid",
      tax_extra: { reserve_in_year: 14000, reserve_out_year: 4000, uncategorised_in: 1250, uncategorised_out: 3380.4, uncategorised_rows: 7 },
    };
    // R-689: the tax savings accounts he ticks (one key per line), and invented months for the dashboard.
    case "set_money_config": taxKeys = args?.reserveAccountKey ?? taxKeys; return null;
    case "payouts_request": return args?.path === "/api/payouts/tax-months" ? {
      year: new Date().getFullYear(), rate: 0.3, due_closed: 17100, this_month: 2100, set_aside_year: 19200, tax_paid: 4000,
      months: [["01", -6000, 0], ["02", 4000, 0], ["03", 9000, 2100], ["04", 12500, 3750], ["05", -3500, -1050], ["06", 8000, 2400],
               ["07", 11000, 3300], ["08", 6500, 1950], ["09", 9500, 2850], ["10", 6000, 1800], ["11", 7000, 2100]]
        .map(([m, net, due], i) => ({ month: `${new Date().getFullYear()}-${m}`, net, base: net, due, closed: i < 10 })),
    } : null;
    case "get_money_config": return { bank_balance: 0, credit_card_balance: 0, cash_floor: 0, tax_sweep_pct: 0.3, refund_reserve_pct: 0, war_chest: 0 };
    default: return null;
  }
};

const which = q.get("view");
const view = which === "personal" ? <PersonalView />
  : which === "tax" ? <BalancesAndTax onToBook={() => {}} />
  : which === "attention" ? <FinancialsAttention onGo={(g) => { document.title = `went:${g}`; }} />
  : <AccountsView />;
ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-6 max-w-[1180px]">{view}<ToastHost /></div>,
);
