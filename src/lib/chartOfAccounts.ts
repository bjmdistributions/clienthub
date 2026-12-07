// R-735, R-736, R-737 (Jack, 2026-12-07): "a screen where it shows all my options for book keeping and have it
// indicate to me which is actually a write off for tax purposes ... allow me to add new sections", a screen for every
// Zelle payment, and Whatnot stock and payouts with their return.
//
// What each category means at filing time, his own categories, and the sums behind the Zelle and Whatnot screens.
// No React and no IPC here, so every rule is tested (chartOfAccounts.test.ts). The category list itself stays in
// FinancialsView.tsx (CATEGORIES); the Rust twin of the rules below is src-tauri/src/chart.rs.

/** What a category does to the tax return. */
export type TaxKind = "writeoff" | "part" | "personal" | "later" | "income" | "less_income" | "less_cost" | "not";

export const TAX_LABEL: Record<TaxKind, string> = {
  writeoff: "Write-off",
  part: "Part write-off",
  personal: "On your personal return",
  later: "Written off over years",
  income: "Income",
  less_income: "Lowers your sales",
  less_cost: "Lowers your costs",
  not: "Not a write-off",
};

/** What a whole group does, for a category with no line of its own (his own categories take their group's). */
export const GROUP_TAX: Record<string, { tax: TaxKind; line: string }> = {
  "Income": { tax: "income", line: "Money the business earned. Taxed." },
  "Sales reductions": { tax: "less_income", line: "Money handed back out of a sale. Comes off your sales, so you are taxed on less." },
  "Cost of goods": { tax: "writeoff", line: "What the goods you sell cost you. Comes off your sales." },
  "Cost reductions": { tax: "less_cost", line: "Money that came back on something you bought. Lowers your costs, so it is not income." },
  "Operating expenses": { tax: "writeoff", line: "A cost of running the business. Comes off your profit." },
  "Taxes & licences": { tax: "writeoff", line: "A tax or licence the business itself owes. Comes off your profit." },
  "Transfers, owner & assets": { tax: "not", line: "Money moving, not money earned or spent. Never income, never a write-off." },
};

/** Each category: what it does to the return, and one line on what belongs in it. */
export const CAT_TAX: Record<string, { tax: TaxKind; line: string }> = {
  receipt:             { tax: "income", line: "What a buyer paid you for goods." },
  service_income:      { tax: "income", line: "Brokerage or commission you earned, not goods you sold." },
  shipping_income:     { tax: "income", line: "Freight you charged the customer. Income, not a cost offset." },
  interest_income:     { tax: "income", line: "Interest a bank paid you." },
  other_income:        { tax: "income", line: "Business income that fits nowhere above." },
  whatnot_payout:      { tax: "income", line: "Money Whatnot paid out to your bank. The fees Whatnot kept first are added on the Whatnot screen, so sales read in full." },

  customer_refund:     { tax: "less_income", line: "Money back to a buyer. Comes off sales, never counts as cost of goods." },
  sales_discount:      { tax: "less_income", line: "A price break or allowance granted after the sale." },
  chargeback:          { tax: "less_income", line: "A card dispute you lost." },
  bad_debt:            { tax: "less_income", line: "An invoice you have given up on collecting." },

  payment:             { tax: "writeoff", line: "What you paid a supplier for goods." },
  merchandise:         { tax: "writeoff", line: "Goods bought to sell that are not tied to one supplier deal." },
  shipping:            { tax: "writeoff", line: "Freight you paid to bring goods in or send them out." },
  customs:             { tax: "writeoff", line: "Duty, tariff and customs-broker charges on an imported lot." },
  packaging:           { tax: "writeoff", line: "Boxes, pallets, labels and shipping materials." },
  storage:             { tax: "writeoff", line: "3PL, pallet and warehousing charges tied to stock." },
  whatnot_stock:       { tax: "writeoff", line: "Goods bought to sell on Whatnot. Written off as they sell: what is still unsold at your year-end count waits for next year." },

  supplier_refund:     { tax: "less_cost", line: "A supplier reversal or credit. Lowers what the goods cost you." },
  purchase_discount:   { tax: "less_cost", line: "A rebate or early-payment discount from a supplier." },
  card_rewards:        { tax: "less_cost", line: "Cash back or a statement credit earned on business spending. A rebate on what you bought, not income." },

  meals:               { tax: "part", line: "Business meals. Half is a write-off." },
  auto:                { tax: "writeoff", line: "Fuel and running costs of a vehicle, for the business share of its miles." },
  travel:              { tax: "writeoff", line: "Flights, hotels and fares on a business trip." },
  office:              { tax: "writeoff", line: "Office supplies and small things the business uses up." },
  utilities:           { tax: "writeoff", line: "Phone, internet, power. Only the business share when you also use it personally." },
  rent:                { tax: "writeoff", line: "Rent for a warehouse, office or storage unit." },
  repairs:             { tax: "writeoff", line: "Fixing and keeping up what the business already owns." },
  equipment:           { tax: "writeoff", line: "Cheap, short-lived tools. Anything lasting years is Equipment or vehicle bought." },
  software:            { tax: "writeoff", line: "Software, apps and memberships the business pays for." },
  advertising:         { tax: "writeoff", line: "Ads, promotion and marketing." },
  insurance:           { tax: "writeoff", line: "Insurance on the business, its stock or its vehicles." },
  health_insurance:    { tax: "personal", line: "Your own premiums. Deducted on your personal return, not as a business expense." },
  professional:        { tax: "writeoff", line: "Your accountant, bookkeeper or lawyer, for work on the business. Their fee for your personal return is not one." },
  payroll:             { tax: "writeoff", line: "Wages and what you paid contractors." },
  commissions:         { tax: "writeoff", line: "What you paid a rep or partner out of a deal." },
  retirement:          { tax: "personal", line: "SEP or solo 401(k) contributions for yourself. Deducted on your personal return." },
  education:           { tax: "writeoff", line: "Training that keeps up or improves skills the business already uses." },
  gifts:               { tax: "part", line: "Gifts to clients. A write-off up to $25 per person per year." },
  charity:             { tax: "personal", line: "Donations. For a sole owner these go on the personal return, not the business." },
  fee:                 { tax: "writeoff", line: "Bank charges and wire fees." },
  merchant_fees:       { tax: "writeoff", line: "Stripe, Shopify, PayPal and card-processing charges." },
  whatnot_fees:        { tax: "writeoff", line: "Whatnot's commission, processing and label charges." },
  interest_expense:    { tax: "writeoff", line: "Interest only. The principal of a loan repayment is not an expense." },
  other_expense:       { tax: "writeoff", line: "A real business cost that fits nowhere above. Add a note saying what it was." },

  taxes:               { tax: "writeoff", line: "Business taxes only. Your own income tax is Owner estimated tax." },
  payroll_taxes:       { tax: "writeoff", line: "The employer's share of payroll taxes." },
  sales_tax_collected: { tax: "not", line: "Not income: you are holding it for the state." },
  sales_tax_remitted:  { tax: "not", line: "Handing the state what you collected. Not an expense." },
  licenses:            { tax: "writeoff", line: "Business licences, permits and filing fees." },
  estimated_tax:       { tax: "not", line: "Your personal income tax. Not a business deduction." },

  internal_transfer:   { tax: "not", line: "Money moved between your own accounts." },
  card_payment:        { tax: "not", line: "Paying down a card. The charges on the card are the expense." },
  owner_draw:          { tax: "not", line: "Money you took out for yourself, and anything personal paid from the business." },
  owner_contribution:  { tax: "not", line: "Money you put in. Not income." },
  asset_purchase:      { tax: "later", line: "Something with years of life, like a vehicle or a forklift. Your accountant spreads it over those years." },
  cash_in:             { tax: "not", line: "Cash paid in. File what the cash was for if it was a sale." },
  cash_out:            { tax: "not", line: "Cash taken out. File what it was spent on if it paid for something." },
  loan_received:       { tax: "not", line: "Borrowed money. Not income." },
  loan_repayment:      { tax: "not", line: "Paying a loan back. Only the interest is an expense." },
};

/** The prefix of one of his own categories and the group it files under (`chart::CUSTOM_PREFIX_GROUPS`). */
export const CUSTOM_PREFIX_GROUPS: [string, string][] = [
  ["u_inc_", "Income"],
  ["u_sred_", "Sales reductions"],
  ["u_cog_", "Cost of goods"],
  ["u_cred_", "Cost reductions"],
  ["u_opx_", "Operating expenses"],
  ["u_tax_", "Taxes & licences"],
  ["u_trf_", "Transfers, owner & assets"],
];

/** The group one of his own categories files under, read from its value. "" for anything else. */
export function customGroup(value: string): string {
  for (const [p, g] of CUSTOM_PREFIX_GROUPS) {
    if (value.startsWith(p) && /^[a-z0-9_]{1,40}$/.test(value.slice(p.length))) return g;
  }
  return "";
}

/** One of his own categories whose name has not arrived yet, read as its own words. */
export function customFallbackLabel(value: string): string {
  const p = CUSTOM_PREFIX_GROUPS.find(([pre]) => value.startsWith(pre));
  const words = (p ? value.slice(p[0].length) : value).replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface CustomCategory { value: string; label: string; group: string; hint: string }

/** What a category does to the return and its one line. `group` and `hint` are for one of his own. */
export function taxOf(value: string, group = "", hint = ""): { tax: TaxKind; label: string; line: string } {
  const own = CAT_TAX[value];
  const g = GROUP_TAX[group || customGroup(value)];
  const tax: TaxKind = own?.tax ?? g?.tax ?? "not";
  const line = own?.line ?? (hint ? `${hint}${/[.!?]$/.test(hint) ? "" : "."} ${g?.line ?? ""}`.trim() : g?.line ?? "Not sorted yet, so it counts nowhere.");
  return { tax, label: value ? TAX_LABEL[tax] : "Not sorted", line };
}

/** True when the money lowers this year's taxable profit in full or in part. */
export const isWriteOff = (tax: TaxKind) => tax === "writeoff" || tax === "part";

// ---------------------------------------------------------------- Zelle

interface ZRow {
  id: string; posted_at: string; amount: number; direction: "in" | "out"; description: string;
  rail?: string; confirmed_method?: string; category: string;
  counterparty_name: string; alloc_count?: number; unallocated?: number; note?: string;
}

/** A Zelle payment: he said so, or the bank's own words say so. Same test as the server's `chart::is_zelle`. */
export function isZelle(t: Pick<ZRow, "description" | "rail" | "confirmed_method">): boolean {
  if (t.confirmed_method) return t.confirmed_method === "zelle";
  const words = (t.description || "").toUpperCase();
  return t.rail === "zelle" || words.includes("ZELLE") || words.includes("QUICKPAY");
}

const NO_NAME = "No name on the payment";
// The words a bank puts between the name and its reference.
const AFTER_NAME = new Set(["conf", "confirmation", "ref", "id", "on"]);

/** Who a Zelle payment went to or came from: the payee on the row, else the name in the bank's words: what follows
 *  "to" or "from" after the word Zelle, up to the bank's reference (a word of six or more characters with a digit
 *  in it). Same steps as the server's `chart::zelle_person`. */
export function zellePerson(t: Pick<ZRow, "description" | "counterparty_name">): string {
  const named = (t.counterparty_name || "").trim();
  if (named) return named;
  const words = (t.description || "").split(/\s+/).filter(Boolean);
  const z = words.findIndex((w) => /zelle|quickpay/i.test(w));
  const at = z < 0 ? -1 : words.findIndex((w, i) => i > z && /^(to|from)$/i.test(w));
  if (at < 0) return NO_NAME;
  const name: string[] = [];
  for (const w of words.slice(at + 1)) {
    if (AFTER_NAME.has(w.toLowerCase().replace(/[#:]+$/, "")) || (w.length >= 6 && /\d/.test(w))) break;
    name.push(w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  }
  return name.length ? name.join(" ") : NO_NAME;
}

export interface ZelleGroup<T> {
  person: string; rows: T[]; total: number;
  /** How the money is filed, largest first: [category value, amount, rows]. "" is not sorted; "deal" is tied to a deal. */
  filed: [string, number, number][];
}

/** Zelle payments one way in one year, grouped by person, the largest total first. */
export function zelleGroups<T extends ZRow>(txns: T[], year: number, direction: "in" | "out"): ZelleGroup<T>[] {
  const by = new Map<string, T[]>();
  for (const t of txns) {
    if (t.direction !== direction || (t.posted_at || "").slice(0, 4) !== String(year) || !isZelle(t)) continue;
    const key = zellePerson(t);
    by.set(key, [...(by.get(key) ?? []), t]);
  }
  return [...by.entries()].map(([person, rows]) => {
    const filed = new Map<string, [number, number]>();
    for (const t of rows) {
      const k = zelleFiledAs(t);
      const cur = filed.get(k) ?? [0, 0];
      filed.set(k, [cur[0] + t.amount, cur[1] + 1]);
    }
    rows.sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
    return {
      person, rows, total: rows.reduce((s, t) => s + t.amount, 0),
      filed: [...filed.entries()].map(([k, [a, n]]) => [k, a, n] as [string, number, number]).sort((a, b) => b[1] - a[1]),
    };
  }).sort((a, b) => b.total - a.total);
}

/** How one row is filed: "deal" when its money is tied to a deal (the deal is its story), else its category. */
export function zelleFiledAs(t: Pick<ZRow, "category" | "alloc_count">): string {
  return (t.alloc_count ?? 0) > 0 ? "deal" : t.category || "";
}

/** The year's Zelle money one way, split by what it does to the return. `groupOf` names a category's group. */
export function zelleTotals(rows: ZRow[], groupOf: (v: string) => string) {
  const out = { total: 0, writeoff: 0, other: 0, not: 0, unsorted: 0, unsortedRows: 0 };
  for (const t of rows) {
    out.total += t.amount;
    const k = zelleFiledAs(t);
    if (k === "") { out.unsorted += t.amount; out.unsortedRows += 1; continue; }
    // Money tied to a deal is that deal's cost of goods or its sale.
    const tax = k === "deal" ? (t.direction === "out" ? "writeoff" : "income") : taxOf(k, groupOf(k)).tax;
    if (isWriteOff(tax)) out.writeoff += t.amount;
    else if (tax === "not") out.not += t.amount;
    else out.other += t.amount;
  }
  return out;
}

// ---------------------------------------------------------------- Whatnot

export type WhatnotYears = Record<string, { end?: number; fees?: number }>;

/** The lines a year's profit and loss gains from the Whatnot count (`chart::whatnot_rows`, same rules). */
export function whatnotRows(years: WhatnotYears, year: number): { category: string; direction: "in" | "out"; amount: number }[] {
  const num = (y: number, k: "end" | "fees") => { const n = years[String(y)]?.[k]; return typeof n === "number" && n > 0.004 ? n : null; };
  const rows: { category: string; direction: "in" | "out"; amount: number }[] = [];
  const begin = num(year - 1, "end"), end = num(year, "end"), fees = num(year, "fees");
  if (begin !== null) rows.push({ category: "whatnot_unsold", direction: "out", amount: begin });
  if (end !== null) rows.push({ category: "whatnot_unsold", direction: "in", amount: end });
  if (fees !== null) {
    rows.push({ category: "whatnot_payout", direction: "in", amount: fees });
    rows.push({ category: "whatnot_fees", direction: "out", amount: fees });
  }
  return rows;
}

export interface WhatnotYear {
  /** Cost of the stock on hand on 1 January: last year's count. */
  begin: number;
  /** Stock bought in the year, less any of it refunded. */
  bought: number;
  /** The year-end count, or null when the year has not been counted. */
  end: number | null;
  /** Cost of what sold: begin + bought - end. With no count yet, everything on hand is still stock, so 0 is unknown: null. */
  cost: number | null;
  payouts: number;
  feesKept: number;
  feesPaid: number;
  /** Sales before fees: payouts + the fees Whatnot kept. */
  gross: number;
  /** gross - all fees - cost. Null until the year is counted. */
  profit: number | null;
  /** profit over cost, as a fraction. Null when either is unknown or cost is 0. */
  returnOn: number | null;
}

/** One year of Whatnot from the booked rows and the saved counts. Signed by direction, so a refund comes off. */
export function whatnotYear(txns: Pick<ZRow, "posted_at" | "amount" | "direction" | "category">[], years: WhatnotYears, year: number): WhatnotYear {
  let bought = 0, payouts = 0, feesPaid = 0;
  for (const t of txns) {
    if ((t.posted_at || "").slice(0, 4) !== String(year)) continue;
    const out = t.direction === "out" ? t.amount : -t.amount;
    if (t.category === "whatnot_stock") bought += out;
    else if (t.category === "whatnot_fees") feesPaid += out;
    else if (t.category === "whatnot_payout") payouts -= out;
  }
  const begin = years[String(year - 1)]?.end ?? 0;
  const endRaw = years[String(year)]?.end;
  const end = typeof endRaw === "number" ? endRaw : null;
  const feesKept = years[String(year)]?.fees ?? 0;
  const cost = end === null ? null : begin + bought - end;
  const gross = payouts + feesKept;
  const profit = cost === null ? null : gross - feesKept - feesPaid - cost;
  return { begin, bought, end, cost, payouts, feesKept, feesPaid, gross, profit,
    returnOn: profit !== null && cost !== null && cost > 0.004 ? profit / cost : null };
}
