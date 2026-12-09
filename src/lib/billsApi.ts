// R-449 / R-445 / R-446 / R-447 / R-448: the desktop's calls for Bills, Spending, True profit
// and phone notifications (src-tauri/src/bills.rs). The shapes are the build spec's JSON, the
// same ones the server routes return to the phone, so a field is never renamed here alone.
import { invoke } from "@tauri-apps/api/core";

export type Cadence = "weekly" | "biweekly" | "monthly" | "quarterly" | "semiannual" | "annual";
/** 'ignored' rows are dismissed suggestions; the list never returns them. */
export type BillStatus = "active" | "archived" | "ignored";
export type BillMethod = "zelle" | "ach" | "card" | "check" | "other" | "";
export type BillStateStatus = "overdue" | "due_soon" | "paid" | "upcoming" | "not_seen" | "archived";
export type PeriodState = "paid" | "late" | "missed" | "due";

export interface BillPeriod {
  due: string;
  paid_on: string | null;
  paid_amount: number;
  state: PeriodState;
  /** R-453: extra charges posted from this due date up to the next one. */
  extra_amount: number;
}

/** R-453: a payment to the bill's payee that pays no due date (a small charge in between). */
export interface BillExtra {
  posted_at: string;
  amount: number;
}

export interface BillState {
  status: BillStateStatus;
  next_due: string | null;
  days_until: number | null;
  /** Unpaid due dates the bank feed has caught up with, oldest first. */
  overdue: string[];
  last_paid: string | null;
  last_amount: number | null;
  current_paid: boolean;
  paid_count: number;
  on_time_count: number;
  /** Newest first, at most 12. */
  history: BillPeriod[];
  /** R-453: extra charges, newest first, at most 24, and what they add up to over the last year. */
  extras: BillExtra[];
  extras_year: number;
  /** R-455: what a due date has cost on average over the paid ones in `history`; null before the first. */
  avg_amount?: number | null;
  avg_count?: number;
}

export interface BillOut {
  id: string;
  name: string;
  /** "Shows in the bank as": every word must appear in the payee or description. */
  payee_match: string;
  /** 0 means the amount varies. */
  amount: number;
  tolerance_pct: number;
  cadence: Cadence;
  anchor_date: string;
  category: string;
  method: BillMethod;
  website: string;
  /** A small data:image/png or jpeg data URL, or ''. */
  logo: string;
  notes: string;
  status: BillStatus;
  created_at: string;
  updated_at: string;
  monthly: number;
  state: BillState;
}

export interface BillsSummary {
  active: number;
  monthly_total: number;
  due_30_total: number;
  due_30_count: number;
  overdue_count: number;
  overdue_total: number;
  due_soon_count: number;
  paid_this_month: number;
  expected_this_month: number;
}

export interface UpcomingDue {
  bill_id: string;
  due: string;
  amount: number;
  paid: boolean;
}

export interface BillsList {
  today: string;
  feed_latest: string | null;
  /** Active bills first (soonest due first), then archived. */
  bills: BillOut[];
  summary: BillsSummary;
  upcoming: UpcomingDue[];
  /** How many repeating payments the bank history suggests tracking. */
  suggestions: number;
}

export interface BillPayment {
  id: string;
  bank_txn_id: string;
  /** The due date this payment pays, worked out from all the bill's payments. '' for an extra charge. */
  period: string;
  /** R-453: true when it pays no due date. */
  extra: boolean;
  status: "auto" | "confirmed" | "rejected";
  amount: number;
  posted_at: string;
  payee: string;
  memo: string;
  account_id: string;
}

export interface BillDetail {
  bill: BillOut;
  /** Newest first. Rejected ones are included so they can be undone. */
  payments: BillPayment[];
}

/** The columns a person edits. On an update only the keys present change. */
export interface BillFields {
  name: string;
  payee_match: string;
  amount: number;
  tolerance_pct: number;
  cadence: Cadence;
  anchor_date: string;
  category: string;
  method: BillMethod;
  website: string;
  logo: string;
  notes: string;
}

export interface BillCandidate {
  key: string;
  name: string;
  cadence: Cadence;
  amount: number;
  tolerance_pct: number;
  anchor: string;
  next_due: string;
  category: string;
  count: number;
  first_paid: string;
  last_paid: string;
  monthly: number;
  /** A plain sentence saying why it looks like a bill. */
  why: string;
  /** R-681: the payments it was found from, oldest first (absent from an older server). */
  payments?: { posted_at: string; amount: number }[];
}

export interface PickTxn {
  id: string;
  posted_at: string;
  amount: number;
  payee: string;
  memo: string;
  account_id: string;
  /** The due date it would pay, or '' when it would be an extra charge on the bill. */
  due: string;
  /** R-454: the name of another bill this payment already pays, or null. Such a row cannot be linked here. */
  linked_to: string | null;
}

export interface PreviewTxn {
  id: string;
  posted_at: string;
  amount: number;
  payee: string;
}

export interface BillsAlertItem {
  id: string;
  name: string;
  status: "overdue" | "due_soon";
  next_due: string | null;
  days_until: number | null;
  overdue: string[];
}

export interface BillsAlerts {
  overdue_count: number;
  due_soon_count: number;
  items: BillsAlertItem[];
}

export interface CategorySpendRow {
  category: string;
  label: string;
  amount: number;
  prev_amount: number;
  count: number;
}

export interface PayeeSpendRow {
  payee: string;
  /** The bill this payee is, or ''. */
  bill_id: string;
  amount: number;
  count: number;
}

export interface MonthSpendRow {
  month: string;
  fixed: number;
  other: number;
}

export interface SpendInsight {
  kind: "up" | "down" | "new" | "info";
  text: string;
}

export interface SpendReport {
  total: number;
  prev_total: number;
  /** Money that went out to bills. */
  fixed: number;
  /** Everything else that counts as spending. */
  other: number;
  by_category: CategorySpendRow[];
  by_payee: PayeeSpendRow[];
  months: MonthSpendRow[];
  insights: SpendInsight[];
}

export interface ProfitMonthRow {
  month: string;
  profit: number;
  shipping: number;
  fees: number;
  true_net: number;
  operating: number;
  true_profit: number;
}

export interface ProfitTotals {
  profit: number;
  shipping: number;
  fees: number;
  true_net: number;
  operating: number;
  true_profit: number;
}

export interface ProfitBlock {
  months: ProfitMonthRow[];
  totals: ProfitTotals;
  /** Shipping already inside deal costs (already in deal profit). */
  shipping_in_deals: number;
}

export interface SpendingResponse {
  from: string;
  to: string;
  prev_from: string;
  prev_to: string;
  report: SpendReport;
  /** Money out with no category yet and no bill behind it. */
  unbooked: { count: number; amount: number };
  /** Null when the answer holds no deal profit (the caller may not see it): show Spending instead. */
  profit: ProfitBlock | null;
}

export interface PushPrefs {
  forms: boolean;
  bills: boolean;
  inventory: boolean;
  /** R-450: a booking sent to Logistics, as a push and as an email. Absent on an older server. */
  logistics?: boolean;
  logistics_email?: boolean;
  /** R-459: a quote from logistics is ready, or a BOL was uploaded. */
  quotes?: boolean;
  /** R-493: a new bank transaction. */
  bank?: boolean;
  /** R-496: a deal was completed. */
  deals?: boolean;
  /** Calendar & weekly plan reminders and assignments. */
  plans?: boolean;
}

export interface PushPrefsResponse {
  prefs: PushPrefs;
  /** The categories this person's permissions let them receive. */
  allowed: PushPrefs;
  devices: { id: string; platform: string; label: string; last_seen_at: string }[];
  /** False while the server has no APNs key. */
  configured: boolean;
}

export const billsApi = {
  list: () => invoke<BillsList>("bills_list"),
  alerts: () => invoke<BillsAlerts>("bills_alerts"),
  get: (id: string) => invoke<BillDetail>("bills_get", { id }),
  /** id null creates. On an update send only the keys that changed (logo especially). */
  save: (id: string | null, fields: Partial<BillFields>) =>
    invoke<{ bill: BillOut; linked: number }>("bills_save", { id, fields }),
  archive: (id: string, archived: boolean) => invoke<{ bill: BillOut }>("bills_archive", { id, archived }),
  detect: () => invoke<{ candidates: BillCandidate[] }>("bills_detect").then((r) => r.candidates || []),
  ignore: (key: string, name: string) => invoke<{ ok: boolean }>("bills_ignore", { key, name }),
  /** Without q: the recent unlinked payments, best first. With q: any payment out of the bank,
   *  any date, that matches every word (a payee or memo word, an exact amount, or a YYYY-MM or
   *  YYYY-MM-DD date), newest first. */
  candidates: (id: string, q?: string) =>
    invoke<{ txns: PickTxn[] }>("bills_candidates", { id, q: q?.trim() || null }).then((r) => r.txns || []),
  link: (id: string, bankTxnId: string) => invoke<{ ok: boolean }>("bills_link", { id, bankTxnId }),
  reject: (pid: string) => invoke<{ ok: boolean }>("bills_reject", { pid }),
  restore: (pid: string) => invoke<{ ok: boolean }>("bills_restore", { pid }),
  preview: (payeeMatch: string, amount: number, tolerancePct: number) =>
    invoke<{ count: number; txns: PreviewTxn[] }>("bills_preview", { payeeMatch, amount, tolerancePct }),
  /** A 128px PNG data URL from the website's own icon (the server fetches it). */
  icon: (site: string) => invoke<{ logo: string }>("bills_icon", { site }).then((r) => r.logo),
  spending: (from: string, to: string) => invoke<SpendingResponse>("bills_spending", { from, to }),
};

export const pushApi = {
  get: () => invoke<PushPrefsResponse>("push_prefs_get"),
  set: (prefs: Partial<PushPrefs>) => invoke<PushPrefsResponse>("push_prefs_set", { prefs }),
};
