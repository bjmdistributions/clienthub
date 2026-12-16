// R-460: notifications on the desktop. Two sources feed the bell and the operating-system alerts.
//   1. The team side (admins, anyone who sees deals or the books): the server's own notices of the six
//      kinds below, read through /api/notifications.
//   2. The Logistics-only side: that account cannot call /api/notifications, so its desktop works the
//      notices out of the bookings it already reads (a load newly in quote, newly to book, newly urgent).
// Everything here is plain logic with no screen, so what is new, what is raised once, and where a notice
// opens are all tested. The hook that polls (useNotices.ts) and the screens only call these.

import type { LeadNotification, LogisticsCompletion } from "./api";
import { daysBetween, shortDay } from "./billsFormat";
import { localDay } from "./format";
import { isHot, loadNumber, type LoadStep } from "./logisticsLoad";
import { can, canViewLogistics, isAdmin, isLogisticsOnly, type Perms } from "./permissions";
import { isRenewal } from "./renewals";

// ─── the team's notices ───────────────────────────────────────────────────

export const TEAM_NOTICE_KINDS = ["logistics_quote", "carrier_due", "carrier_overdue", "bill_due", "bill_overdue", "bill_paid", "bill_found", "logistics_pay_due", "logistics_bol", "bank_txn", "deal_complete", "deal_milestone", "call_urgent", "plan_due", "plan_assigned"] as const;
export type TeamNoticeKind = (typeof TEAM_NOTICE_KINDS)[number];
export const isTeamNoticeKind = (k: string): k is TeamNoticeKind => (TEAM_NOTICE_KINDS as readonly string[]).includes(k);

/** R-464: the kinds only an admin sees. "Pay <payee> today" is raised on the morning of a logistics pay date
 *  and is the owner's to act on; the server hides it from everyone else and this list does too. */
export const ADMIN_NOTICE_KINDS = ["logistics_pay_due", "call_urgent", "plan_due", "plan_assigned"] as const;
const isAdminKind = (k: string): boolean => (ADMIN_NOTICE_KINDS as readonly string[]).includes(k);

/** Who sees the bell with these notices: an admin (as always), or anyone who sees deals or the books. A
 *  Logistics-only account never does (it has its own bell, and the server refuses it these routes). */
export function canSeeTeamNotices(me: Perms | null | undefined): boolean {
  if (!me || isLogisticsOnly(me)) return false;
  return isAdmin(me) || can(me, "deal_flow:view") || can(me, "financials:view");
}

/** R-477: whether the server will answer /api/notifications for this person. The route sits behind the clients
 *  module, so a books-only or deals-only role (it sees the bell, per canSeeTeamNotices) is refused with a 403.
 *  That refusal is not a failed read; there is simply nothing to read. */
export function canReadTeamNotices(me: Perms | null | undefined): boolean {
  return isAdmin(me) || can(me, "clients:view");
}

/** The unread notices of the eight kinds, newest first. Anything else the server sends is not listed here, and
 *  the admin-only kinds are kept only for an admin (the default keeps them out). */
export function teamNoticesOf(list: readonly LeadNotification[] | null | undefined, admin = false): LeadNotification[] {
  return (list ?? [])
    .filter((n) => isTeamNoticeKind(n.kind) && n.status !== "acknowledged" && (admin || !isAdminKind(n.kind)))
    .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}

/** R-477: the supplier leads and supplier details the server keeps with the notices. Admins only. R-594 adds the call requests (see isLeadNoticeKind). */
export const LEAD_NOTICE_KINDS = ["supply_lead", "supplier_profile"] as const;
/** R-594: a call request is kept with the leads too (admins only, counts on the bell, no operating-system alert, like a new
 *  lead); an urgent one is a team kind that does alert. */
const isLeadNoticeKind = (k: string): boolean => (LEAD_NOTICE_KINDS as readonly string[]).includes(k) || k === "call_request";

/** The unread supplier leads and supplier details, newest first. Only an admin has them. */
export function leadNoticesOf(list: readonly LeadNotification[] | null | undefined, admin = false): LeadNotification[] {
  if (!admin) return [];
  return (list ?? [])
    .filter((n) => isLeadNoticeKind(n.kind) && n.status !== "acknowledged")
    .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}

/** R-477: the server's notices that ask something of you. They count on the bell. A paid bill and a supplier's
 *  details only tell you something. */
export const NEEDS_YOU_NOTICE_KINDS = ["bill_due", "bill_overdue", "bill_found", "carrier_due", "carrier_overdue", "logistics_quote", "logistics_pay_due", "call_urgent", "plan_due", "plan_assigned"] as const;
export const isNeedsYouKind = (k: string): boolean => (NEEDS_YOU_NOTICE_KINDS as readonly string[]).includes(k);

/** R-478: the notices that raise an operating-system alert but do not count on the bell. A BOL uploaded to a load is
 *  news the team wants to hear at once; nothing is owed for it, so the bell stays quiet. */
export const ALERT_ONLY_NOTICE_KINDS = ["logistics_bol", "bank_txn", "deal_complete", "deal_milestone"] as const;
/** Every notice that raises an alert: the ones that need you (they also count on the bell) and the alert-only ones. */
export const ALERT_NOTICE_KINDS = [...NEEDS_YOU_NOTICE_KINDS, ...ALERT_ONLY_NOTICE_KINDS] as const;
export const isAlertKind = (k: string): boolean => (ALERT_NOTICE_KINDS as readonly string[]).includes(k);

export type NoticeTarget =
  | { to: "load"; id: string; step: LoadStep }
  | { to: "logistics" }
  | { to: "bill"; id?: string }
  /** R-493: a new bank row opens Financials, where it is booked. */
  | { to: "bank" }
  /** R-496: a completed deal opens Deal Flow on its invoice number. */
  | { to: "deal"; invoice: string }
  /** R-594: a call request opens Booked calls (on Clients) on that call. */
  | { to: "call"; id: string }
  /** Calendar plan notice opens the in-app Calendar on that day/plan. */
  | { to: "calendar"; day?: string; planId?: string };

const payloadOf = (n: Pick<LeadNotification, "payload_json">): Record<string, unknown> => {
  try {
    const o = n.payload_json ? JSON.parse(n.payload_json) : null;
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch { return {}; }
};
const idIn = (o: Record<string, unknown>, key: string): string => (typeof o[key] === "string" ? (o[key] as string).trim() : "");

/** Where Open goes. A quote notice opens its load on the Quote step, a carrier notice or a BOL upload the load's Pay
 *  step (where the paperwork is), a bill notice the Bills screen (on the bill when the payload names one), a
 *  pay-day notice the logistics pay tracker. A notice whose payload names no load falls back to the screen that
 *  holds it. */
export function noticeTarget(n: Pick<LeadNotification, "kind" | "payload_json"> & { entity_id?: string | null }): NoticeTarget | null {
  const p = payloadOf(n);
  const load = idIn(p, "booking_id");
  switch (n.kind) {
    case "logistics_quote":
      return load ? { to: "load", id: load, step: "quote" } : { to: "logistics" };
    case "carrier_due":
    case "carrier_overdue":
      return load ? { to: "load", id: load, step: "pay" } : { to: "bill" };
    case "logistics_bol":
      return load ? { to: "load", id: load, step: "pay" } : { to: "logistics" };
    case "bill_due":
    case "bill_overdue":
    case "bill_paid": {
      // R-741: a notice whose payload names no bill still names it in its entity key (`bill:<id>:<day>:due`).
      const key = (n.entity_id || "").split(":");
      const bill = idIn(p, "bill_id") || (key[0] === "bill" && key.length >= 3 ? key[1] : "");
      return bill ? { to: "bill", id: bill } : { to: "bill" };
    }
    // R-681: a payment that looks like a bill is asked about on Bills, in Is this a bill?
    case "bill_found":
      return { to: "bill" };
    // R-543: the pay day notice is what is to pay that day (his pay, the carriers, the bills), all on Bills.
    case "logistics_pay_due":
      return { to: "bill" };
    case "bank_txn":
      return { to: "bank" };
    case "deal_complete": {
      const invoice = idIn(p, "invoice_number");
      return invoice ? { to: "deal", invoice } : null;
    }
    case "call_request":
    case "call_urgent":
      return n.entity_id ? { to: "call", id: n.entity_id } : null;
    case "plan_due":
    case "plan_assigned": {
      const planId = idIn(p, "plan_id") || ((n.entity_id || "").startsWith("plan:") ? (n.entity_id || "").split(":")[1] || "" : "");
      const day = idIn(p, "due_day");
      return { to: "calendar", ...(day ? { day } : {}), ...(planId ? { planId } : {}) };
    }
    default:
      return null;
  }
}

/** The words a notice's kind wears on the Notifications screen. */
export const NOTICE_KIND_LABEL: Record<TeamNoticeKind, string> = {
  logistics_quote: "Quote ready",
  carrier_due: "Carrier due",
  carrier_overdue: "Carrier overdue",
  bill_due: "Bill due",
  bill_overdue: "Bill overdue",
  bill_paid: "Bill paid",
  bill_found: "Looks like a bill",
  logistics_pay_due: "Pay day",
  logistics_bol: "BOL uploaded",
  bank_txn: "Bank",
  deal_complete: "Deal completed",
  // R-709: the team passed another hundred completed deals.
  deal_milestone: "Milestone",
  call_urgent: "Urgent call",
  plan_due: "Plan due",
  plan_assigned: "Plan assigned",
};

/** The Bills screen opens a bill from another screen the same stash-then-switch way Invoices does. */
export const BILL_OPEN_KEY = "bills_open_id";
/** R-594: Clients opens Booked calls on this call when a call notice asks for it, the same stash-then-switch way. */
export const CALL_OPEN_KEY = "calls_open_id";
/** Calendar opens on this day / plan when another screen or notice asks for it. */
export const CALENDAR_OPEN_DAY_KEY = "calendar_open_day";
export const CALENDAR_OPEN_PLAN_KEY = "calendar_open_plan";
/** R-464: Settings opens on this Team sub-screen when another screen asks for the pay tracker. */
export const PAY_TRACKER_KEY = "settings_team_sub";
export const PAY_TRACKER_SUB = "payouts";

/** Whether this person can open what a notice points at. Loads need the Logistics screen, bills the books. */
export function canOpenTarget(t: NoticeTarget | null, me: Perms | null | undefined): boolean {
  if (!t || !me) return false;
  if (t.to === "bill" || t.to === "bank") return isAdmin(me) || can(me, "financials:view");
  if (t.to === "deal") return isAdmin(me) || can(me, "deal_flow:view");
  if (t.to === "call" || t.to === "calendar") return isAdmin(me);
  return canViewLogistics(me);
}

// ─── raised once per device ───────────────────────────────────────────────

export const SEEN_CAP = 500;
/** On a device's first run nothing older than this is raised. */
export const FIRST_RUN_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
/** At most this many alerts from one poll, so catching up after a day away is not a wall of them. */
export const RAISE_CAP = 5;

/** The keys the seen sets live under, per signed-in person so two accounts on one device do not share them. */
export const seenKey = (kind: "team" | "derived", userId: string): string => `ecliptr_notices_seen_${kind}_${userId || "me"}`;
export const DESKTOP_NOTIFY_KEY = "ecliptr_desktop_notifications";

type Store = Pick<Storage, "getItem" | "setItem">;

/** The ids already raised, oldest first. null when nothing was ever stored: the device's first run. */
export function readSeen(store: Store | null | undefined, key: string): string[] | null {
  try {
    const raw = store?.getItem(key);
    if (raw == null) return null;
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  } catch { return null; }
}

export function writeSeen(store: Store | null | undefined, key: string, ids: readonly string[]): void {
  try { store?.setItem(key, JSON.stringify(ids.slice(-SEEN_CAP))); } catch { /* storage blocked: the in-memory copy still holds for this run */ }
}

/** Add `ids` to a seen list (order kept, newest last, no repeats) and trim it to the cap. */
export function mergeSeen(prev: readonly string[] | null, ids: readonly string[]): string[] {
  const have = new Set(prev ?? []);
  const out = [...(prev ?? [])];
  for (const id of ids) if (!have.has(id)) { have.add(id); out.push(id); }
  return out.slice(-SEEN_CAP);
}

/** R-492: the switch in Settings, Notifications, that decides whether a notice of this kind is raised: the same
 *  per-person switches as the phone's pushes, so one choice covers both. null for a kind no switch covers. */
export type NoticeSwitch = "bills" | "quotes" | "bank" | "logistics" | "deals" | "plans" | "forms";
export const NOTICE_SWITCH_LABEL: Record<NoticeSwitch, string> = {
  bills: "Bills",
  quotes: "Quotes from logistics",
  bank: "Bank activity",
  logistics: "Logistics",
  deals: "Deals completed",
  plans: "Calendar & weekly plans",
  forms: "Form submissions",
};
export function switchOf(kind: string): NoticeSwitch | null {
  if (/^bill_/.test(kind) || /^carrier_/.test(kind) || kind === "logistics_pay_due") return "bills";
  if (kind === "logistics_quote" || kind === "logistics_bol") return "quotes";
  if (kind === "bank_txn" || kind === "bank_check" || kind === "tax_set_aside") return "bank";
  if (kind === "deal_complete" || kind === "deal_milestone") return "deals";
  if (kind === "plan_due" || kind === "plan_assigned") return "plans";
  if (kind === "supply_lead" || kind === "call_request" || kind === "call_urgent" || kind === "supplier_profile") return "forms";
  return null;
}

/** R-496: whether a notice plays the money chime: a completed deal, and money in by wire or Zelle. Everything else
 *  keeps the normal sound. */
export function chimes(n: Pick<LeadNotification, "kind" | "payload_json">): boolean {
  if (n.kind === "deal_complete" || n.kind === "deal_milestone") return true;
  if (n.kind !== "bank_txn") return false;
  const p = payloadOf(n);
  return p.money_in === true && (p.rail === "wire" || p.rail === "zelle");
}

/** R-496: the deals this computer completed itself. It played the chime at once, so the server's notice for the same
 *  deal is not raised again here. Kept per device, newest last, capped like the seen lists. */
export const CHIMED_DEALS_KEY = "ecliptr_chimed_deals";
export function noteChimedDeal(store: Store | null | undefined, dealId: string): void {
  writeSeen(store, CHIMED_DEALS_KEY, mergeSeen(readSeen(store, CHIMED_DEALS_KEY), [dealId]));
}
export function chimedHere(n: Pick<LeadNotification, "kind" | "payload_json">, chimed: readonly string[] | null): boolean {
  if (n.kind !== "deal_complete" || !chimed) return false;
  const id = idIn(payloadOf(n), "deal_flow_id");
  return !!id && chimed.includes(id);
}
/** Whether a kind's switch is on. A switch the server did not send (an older server, or no answer) counts as on, as
 *  every one of these is on by default. */
export function switchOn(prefs: Partial<Record<NoticeSwitch, boolean>> | null | undefined, sw: NoticeSwitch | null): boolean {
  return !sw || !prefs || prefs[sw] !== false;
}

/** The "Desktop notifications" switch. On unless someone turned it off on this device. */
export function desktopNoticesOn(store: Store | null | undefined): boolean {
  try { return store?.getItem(DESKTOP_NOTIFY_KEY) !== "0"; } catch { return true; }
}

/** Which of the server's notices to raise now, oldest first, and the seen list after this poll. A notice is
 *  raised once per device. On the first run (`seen` is null) only notices from the last two days are, so a
 *  new install does not announce the whole backlog; every notice in the list is marked seen either way.
 *  R-477: only the kinds that need you are raised. A paid bill only reports good news, so it is marked seen
 *  and never shown, and it does not use up a slot of the cap.
 *  R-478: a BOL uploaded to a load is raised too, though it does not count on the bell. It only takes the slots of
 *  the cap that the notices that need you leave free, so a burst of uploads cannot crowd out an overdue carrier. A
 *  BOL the signed-in person uploaded themselves (the payload's by_user is their id) is marked seen and not raised;
 *  it stays in the shared list. */
export function planTeamRaise(
  list: readonly LeadNotification[], seen: readonly string[] | null, nowMs: number, meId = "",
): { raise: LeadNotification[]; seen: string[] } {
  const known = new Set(seen ?? []);
  const fresh = list.filter((n) => !known.has(n.id));
  const eligible = fresh.filter((n) => {
    if (!isAlertKind(n.kind)) return false;
    if (meId && idIn(payloadOf(n), "by_user") === meId) return false;
    if (seen !== null) return true;
    const t = Date.parse(n.created_at);
    return Number.isFinite(t) && nowMs - t <= FIRST_RUN_WINDOW_MS;
  });
  const oldestFirst = (a: LeadNotification, b: LeadNotification) => (a.created_at || "").localeCompare(b.created_at || "");
  // R-571: the urgent ones take the cap's slots first (money in today, an overdue bill or carrier, the pay day), then
  // the rest that need you, then the news; the newest of each.
  const today = localDay(new Date(nowMs));
  const rank = (n: LeadNotification) => (noticeTier(n, today) === "urgent" ? 0 : isNeedsYouKind(n.kind) ? 1 : 2);
  const picked = [...eligible].sort((a, b) => rank(a) - rank(b) || oldestFirst(b, a)).slice(0, RAISE_CAP);
  return { raise: picked.sort(oldestFirst), seen: mergeSeen(seen, fresh.map((n) => n.id)) };
}

// ─── the Logistics-only account's notices, worked out from its loads ──────

export type DerivedKind = "quote" | "book" | "urgent" | "done";
export interface DerivedNotice { key: string; id: string; kind: DerivedKind; title: string; body: string }

const TITLE: Record<DerivedKind, string> = { quote: "Quote needed", book: "To book", urgent: "Urgent", done: "Deal 100% complete" };

/** The few fields of a load these rules read. */
export interface NoticeLoad { id: string; status: string; urgent?: boolean; archived?: boolean | number; load_number?: string; code: string }

/** What a load is, right now, that a Logistics person should hear about: it is waiting for a quote, it is
 *  waiting to be booked, it is urgent and not picked up. A cancelled or archived load is nothing. */
export function derivedKindsOf(b: Pick<NoticeLoad, "status" | "urgent" | "archived">): DerivedKind[] {
  if (b.archived || b.status === "cancelled") return [];
  const out: DerivedKind[] = [];
  if (b.status === "quote") out.push("quote");
  if (b.status === "requested") out.push("book");
  if (isHot(b)) out.push("urgent");
  return out;
}

/** The loads this person is waiting on: in Quotes to give, plus To book. This is the Logistics bell's count. */
export function logisticsBellCount(bookings: readonly Pick<NoticeLoad, "status" | "archived">[] | null | undefined): number {
  return (bookings ?? []).filter((b) => !b.archived && (b.status === "quote" || b.status === "requested")).length;
}

/** The alerts to raise for this poll of the loads, and the seen list after it. A (load, kind) pair is raised
 *  once per device. The first poll (`seen` is null) raises nothing: every pair already true is seeded as seen,
 *  so only what changes after that is news. `routeOf` says how a load's route reads for this viewer. */
export function planDerived(
  bookings: readonly NoticeLoad[], seen: readonly string[] | null, routeOf: (b: NoticeLoad) => string,
): { raise: DerivedNotice[]; seen: string[] } {
  const known = new Set(seen ?? []);
  const fresh: { key: string; b: NoticeLoad; kind: DerivedKind }[] = [];
  for (const b of bookings) for (const kind of derivedKindsOf(b)) {
    const key = `${b.id}:${kind}`;
    if (!known.has(key)) fresh.push({ key, b, kind });
  }
  const raise: DerivedNotice[] = seen === null ? [] : fresh.map(({ key, b, kind }) => {
    const route = routeOf(b).trim();
    const num = loadNumber(b);
    return { key, id: b.id, kind, title: TITLE[kind], body: route ? `${num}, ${route}` : num };
  });
  return { raise: raise.slice(0, RAISE_CAP), seen: mergeSeen(seen, fresh.map((p) => p.key)) };
}

/** R-538: "Deal 100% complete" for a Logistics-only desktop, from the server's deals completed in the last seven days with
 *  every truck paid (the list's `completed`). Raised once per completion per device. Planned against the seen list as it
 *  stood before this poll (the first poll, `seen` null, only learns what is there), like planDerived. */
export function planDone(completed: readonly LogisticsCompletion[], seen: readonly string[] | null): { raise: DerivedNotice[]; seen: string[] } {
  const known = new Set(seen ?? []);
  const fresh = completed.filter((c) => c && c.key && (c.loads ?? []).length > 0 && !known.has(`done:${c.key}`));
  const raise: DerivedNotice[] = seen === null ? [] : fresh.map((c) => ({
    key: `done:${c.key}`, id: c.loads[0].id, kind: "done" as const, title: TITLE.done,
    body: `${c.loads.map((l) => (l.lane ? `${l.code}, ${l.lane}` : l.code)).join("; ")}: the carrier is paid and the deal is done.`,
  }));
  return { raise: raise.slice(0, RAISE_CAP), seen: mergeSeen(seen, fresh.map((c) => `done:${c.key}`)) };
}

// ─── R-477: the Notifications screen, in groups, most urgent first ────────

export type NoticeGroup = "bills" | "logistics" | "bank" | "customers" | "requests" | "leads" | "calls";
/** The fixed order groups keep when nothing else separates them. */
export const GROUP_ORDER: readonly NoticeGroup[] = ["bills", "logistics", "bank", "customers", "requests", "leads", "calls"];
export const GROUP_LABEL: Record<NoticeGroup, string> = {
  bills: "Bills", logistics: "Logistics", bank: "Money", customers: "Customers", requests: "Team requests", leads: "Supplier leads", calls: "Calls",
};

/** Overdue (red), needs you or is due soon (amber), for your information (grey). */
export type Urgency = "overdue" | "needs" | "info";
const URGENCY_RANK: Record<Urgency, number> = { overdue: 0, needs: 1, info: 2 };

export type RowKind = TeamNoticeKind | "call_request" | "supply_lead" | "supplier_profile" | "pending_customer" | "client_delete" | "unsubscribe" | "lot_feed_new" | "lot_feed_repeat";

/** R-559: the two requests the Muse upload raises. A deal Muse sent while approval is on, and a
 *  deal it sent that is already listed. Both are answered on the request; the server does the work. */
export const FEED_KINDS = ["lot_feed_new", "lot_feed_repeat"] as const;
export const isFeedKind = (k: string): k is (typeof FEED_KINDS)[number] => (FEED_KINDS as readonly string[]).includes(k);

const ROW_INFO: Record<RowKind, { group: NoticeGroup; label: string; urgency: Urgency }> = {
  bill_overdue: { group: "bills", label: NOTICE_KIND_LABEL.bill_overdue, urgency: "overdue" },
  bill_due: { group: "bills", label: NOTICE_KIND_LABEL.bill_due, urgency: "needs" },
  bill_paid: { group: "bills", label: NOTICE_KIND_LABEL.bill_paid, urgency: "info" },
  bill_found: { group: "bills", label: NOTICE_KIND_LABEL.bill_found, urgency: "needs" },
  carrier_overdue: { group: "logistics", label: NOTICE_KIND_LABEL.carrier_overdue, urgency: "overdue" },
  carrier_due: { group: "logistics", label: NOTICE_KIND_LABEL.carrier_due, urgency: "needs" },
  logistics_pay_due: { group: "logistics", label: NOTICE_KIND_LABEL.logistics_pay_due, urgency: "needs" },
  logistics_quote: { group: "logistics", label: NOTICE_KIND_LABEL.logistics_quote, urgency: "needs" },
  logistics_bol: { group: "logistics", label: NOTICE_KIND_LABEL.logistics_bol, urgency: "info" },
  bank_txn: { group: "bank", label: NOTICE_KIND_LABEL.bank_txn, urgency: "info" },
  deal_complete: { group: "bank", label: NOTICE_KIND_LABEL.deal_complete, urgency: "info" },
  deal_milestone: { group: "bank", label: NOTICE_KIND_LABEL.deal_milestone, urgency: "info" },
  pending_customer: { group: "customers", label: "To review", urgency: "needs" },
  client_delete: { group: "requests", label: "Delete request", urgency: "needs" },
  unsubscribe: { group: "requests", label: "Unsubscribed", urgency: "info" },
  lot_feed_new: { group: "requests", label: "New from Muse", urgency: "needs" },
  lot_feed_repeat: { group: "requests", label: "Already listed", urgency: "needs" },
  call_request: { group: "calls", label: "Call request", urgency: "needs" },
  call_urgent: { group: "calls", label: NOTICE_KIND_LABEL.call_urgent, urgency: "overdue" },
  plan_due: { group: "requests", label: NOTICE_KIND_LABEL.plan_due, urgency: "needs" },
  plan_assigned: { group: "requests", label: NOTICE_KIND_LABEL.plan_assigned, urgency: "needs" },
  supply_lead: { group: "leads", label: "New lead", urgency: "needs" },
  supplier_profile: { group: "leads", label: "Supplier details", urgency: "info" },
};

/** One line of the screen, whatever it came from. Every row reads the same way. */
export interface NoticeRow {
  key: string;
  group: NoticeGroup;
  kind: RowKind;
  label: string;
  urgency: Urgency;
  /** What it is about, plain text with no relative words. */
  subject: string;
  /** The YYYY-MM-DD it is about (a due day, a pay date), or "". */
  dueDay: string;
  /** When it was raised, or "" when the source keeps no time. */
  createdAt: string;
  /** R-571: a bank row that is money coming in. */
  moneyIn?: boolean;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const text = (s: unknown): string => (typeof s === "string" ? s.trim() : "");

/** The day a notice is about: the server's `due_day`, else (an older server) the day inside its entity key
 *  (`bill:<id>:<day>:due`, `carrier:<load>:<day>:overdue`, `lpay:<org>:<pay date>`). "" when it has none. */
export function dueDayOf(n: Pick<LeadNotification, "kind" | "entity_id" | "due_day">): string {
  const given = text(n.due_day);
  if (DAY_RE.test(given)) return given;
  const parts = (n.entity_id || "").split(":");
  let day = "";
  if (parts[0] === "lpay" && n.kind === "logistics_pay_due") day = parts[parts.length - 1];
  else if (
    (parts[0] === "bill" && n.kind.startsWith("bill_")) ||
    (parts[0] === "carrier" && n.kind.startsWith("carrier_")) ||
    (parts[0] === "plan" && n.kind.startsWith("plan_") && parts.length >= 4)
  ) day = parts[parts.length - 2] ?? "";
  return DAY_RE.test(day) ? day : "";
}

/** A server notice as a row, or null for a kind this screen does not list (a system note). */
export function noticeRow(n: LeadNotification): NoticeRow | null {
  const kind: string = n.kind;
  if (!isTeamNoticeKind(kind) && !isLeadNoticeKind(kind)) return null;
  // R-493: a bank row's amount is the one figure it carries. R-571: it reads "Money in" or "Charge" by its direction;
  // smart buyer payment matches keep their tailored title.
  if (kind === "bank_txn") {
    const pl = payloadOf(n);
    const dir = pl.money_in;
    const label = pl.smart_match && text(n.title)
      ? text(n.title)
      : dir === true ? "Money in" : dir === false ? "Charge" : text(n.title) || ROW_INFO.bank_txn.label;
    return { key: `n:${n.id}`, ...ROW_INFO.bank_txn, kind, label, subject: text(n.body), dueDay: "", createdAt: n.created_at || "", moneyIn: dir === true };
  }
  // R-496: a completed deal reads its invoice number under "Deal completed".
  if (kind === "deal_complete") {
    return { key: `n:${n.id}`, ...ROW_INFO.deal_complete, kind, subject: idIn(payloadOf(n), "invoice_number") || text(n.body), dueDay: "", createdAt: n.created_at || "" };
  }
  // R-594: the server's title reads "Call request: <name>" or "Urgent call request: <name>"; the label already says which.
  if (kind === "call_request" || kind === "call_urgent") {
    const name = text(n.title).replace(/^(urgent )?call request:\s*/i, "");
    return { key: `n:${n.id}`, ...ROW_INFO[kind], kind, subject: name || text(n.title), dueDay: "", createdAt: n.created_at || "" };
  }
  return {
    key: `n:${n.id}`, ...ROW_INFO[kind as RowKind], kind: kind as RowKind,
    subject: text(n.subject) || text(n.title), dueDay: dueDayOf(n), createdAt: n.created_at || "",
  };
}

/** A pending customer. It carries the day the client signed up, so it reads and sorts like every other row. */
export function customerRow(c: { id: string; name: string; created_at?: string }): NoticeRow {
  return { key: `c:${c.id}`, ...ROW_INFO.pending_customer, kind: "pending_customer", subject: text(c.name) || "New customer", dueDay: "", createdAt: c.created_at || "" };
}

/** An approval request as a row: a deletion to decide, or an unsubscribe to clear. Anything else (a new
 *  client, a listing to renew) is shown some other way, so null. */
export function requestRow(a: { id: string; kind: string; summary: string; created_at: string }): NoticeRow | null {
  if (a.kind !== "client_delete" && a.kind !== "unsubscribe" && !isFeedKind(a.kind)) return null;
  const subject = a.kind === "client_delete"
    ? text(a.summary).replace(/^Delete client:\s*/i, "")
    : isFeedKind(a.kind)
      ? text(a.summary).replace(/^(New from Muse|Already listed):\s*/i, "")
      : text(a.summary).replace(/\s+unsubscribed from email$/i, "");
  return { key: `a:${a.id}`, ...ROW_INFO[a.kind], kind: a.kind, subject: subject || text(a.summary), dueDay: "", createdAt: a.created_at || "" };
}

const ms = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

/** Red first, then amber, then grey. Inside one colour a dated row goes first, earliest day first; the rest
 *  follow, newest first. */
export function compareRows(a: NoticeRow, b: NoticeRow): number {
  if (a.urgency !== b.urgency) return URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
  if (a.dueDay || b.dueDay) {
    if (!a.dueDay) return 1;
    if (!b.dueDay) return -1;
    if (a.dueDay !== b.dueDay) return a.dueDay < b.dueDay ? -1 : 1;
  }
  return ms(b.createdAt) - ms(a.createdAt);
}

export interface RowGroup<T extends NoticeRow = NoticeRow> {
  group: NoticeGroup;
  label: string;
  rows: T[];
  /** The read behind this group failed. It shows one line saying so, never an empty list. */
  failed: boolean;
}

/** The groups that have something to show, most urgent row first (a group with a red row, then amber, then
 *  grey); a tie keeps the fixed order. A group that could not load sits after the rest and shows no rows. */
export function groupRows<T extends NoticeRow>(rows: readonly T[], failed: readonly NoticeGroup[] = []): RowGroup<T>[] {
  const out: RowGroup<T>[] = [];
  for (const group of GROUP_ORDER) {
    if (failed.includes(group)) { out.push({ group, label: GROUP_LABEL[group], rows: [], failed: true }); continue; }
    const mine = rows.filter((r) => r.group === group).sort(compareRows);
    if (mine.length > 0) out.push({ group, label: GROUP_LABEL[group], rows: mine, failed: false });
  }
  const rank = (g: RowGroup<T>) => (g.failed ? 99 : URGENCY_RANK[g.rows[0].urgency]);
  return out.sort((a, b) => rank(a) - rank(b));
}

/** Whether a group could hold anything for this person, so a failed read only complains about groups they have. */
export function canSeeGroup(g: NoticeGroup, me: Perms | null | undefined): boolean {
  if (!me) return false;
  if (isAdmin(me)) return true;
  if (g === "bills" || g === "bank") return can(me, "financials:view");
  if (g === "logistics") return can(me, "deal_flow:view") || can(me, "financials:view");
  return false;
}

const createdDay = (iso: string): string => {
  if (DAY_RE.test(iso)) return iso;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? localDay(new Date(t)) : "";
};

/** The "when" of a row, worked out from `today` (YYYY-MM-DD) and never from the stored title. A row about a day
 *  reads from that day ("3 days overdue", "Due tomorrow", "Paid Oct 5", "Pay day Oct 10"); every other row reads
 *  from when it was raised ("Today", "Yesterday", "4 days ago", then "Oct 5"). A row with no time reads "". */
export function whenWords(r: Pick<NoticeRow, "kind" | "dueDay" | "createdAt">, today: string): string {
  if (r.dueDay) {
    const late = daysBetween(r.dueDay, today);
    if (r.kind === "bill_paid") return `Paid ${shortDay(r.dueDay)}`;
    if (r.kind === "logistics_pay_due") return `Pay day ${shortDay(r.dueDay)}`;
    if ((r.kind === "bill_overdue" || r.kind === "carrier_overdue") && late >= 1) return `${late} ${late === 1 ? "day" : "days"} overdue`;
    return late === 0 ? "Due today" : late === -1 ? "Due tomorrow" : `Due ${shortDay(r.dueDay)}`;
  }
  const from = createdDay(r.createdAt);
  if (!from) return "";
  const n = daysBetween(from, today);
  return n <= 0 ? "Today" : n === 1 ? "Yesterday" : n <= 6 ? `${n} days ago` : shortDay(from);
}

/** Whether the "when" of a row is written in the same colour as its label. Only an overdue row's is, so "3 days
 *  overdue" (and "Due today" on the day an overdue kind falls due) reads as loudly as "Bill overdue"; every other
 *  row keeps the muted when. */
export const whenWearsUrgency = (r: Pick<NoticeRow, "urgency">): boolean => r.urgency === "overdue";

/** R-571: how hard a row asks for you, the phone push's three levels. Urgent: money came in today, or waiting costs
 *  you (an overdue bill or carrier, the pay day). Quiet: for the record. Everything else is normal. The server's
 *  push.rs (level_for_notification, bank_messages) and the phone's ntTier (www/app.js) hold the same rule: change
 *  the three together. Only the day differs: a push is sent the moment the money moves, a row stays urgent that day. */
export type Tier = "urgent" | "normal" | "quiet";
const URGENT_KINDS: readonly string[] = ["bill_overdue", "carrier_overdue", "logistics_pay_due", "call_urgent"];
const QUIET_KINDS: readonly string[] = ["bill_paid", "logistics_bol", "supplier_profile", "unsubscribe"];
export function tierOf(r: Pick<NoticeRow, "kind" | "createdAt" | "moneyIn">, today: string): Tier {
  if (URGENT_KINDS.includes(r.kind)) return "urgent";
  if (r.kind === "bank_txn" && r.moneyIn && createdDay(r.createdAt) === today) return "urgent";
  return QUIET_KINDS.includes(r.kind) ? "quiet" : "normal";
}
type NoticeLike = { kind: string; status?: string; payload_json?: string | null; created_at?: string };
const noticeTier = (n: NoticeLike, today: string): Tier =>
  tierOf({ kind: n.kind as RowKind, createdAt: n.created_at || "", moneyIn: payloadOf({ payload_json: n.payload_json ?? null }).money_in === true }, today);

/** R-571: the label's colour words for a money row: money in is green, a charge plain ink. null for every other row. */
export const moneyTone = (r: Pick<NoticeRow, "kind" | "moneyIn" | "label">): "in" | "out" | null =>
  r.kind !== "bank_txn" ? null : r.moneyIn ? "in" : r.label === "Charge" ? "out" : null;

/** R-727: a call request still waiting for an answer, as a row. It is listed from the call itself and not from its
 *  notice, so a notice someone cleared can never take an unanswered call off the screen. */
export function callRow(c: { id: string; name: string; created_at?: string; urgent?: boolean }): NoticeRow {
  const kind = c.urgent ? "call_urgent" : "call_request";
  return { key: `call:${c.id}`, ...ROW_INFO[kind], kind, subject: text(c.name) || "Call request", dueDay: "", createdAt: c.created_at || "" };
}

/** R-727: the three parts of Needs you, always in this order. Now: waiting costs you (the urgent tier). For the
 *  record: news that asks nothing of you. Today: everything else, which waits on your answer. */
export type Section = "now" | "today" | "record";
export const SECTION_ORDER: readonly Section[] = ["now", "today", "record"];
export const SECTION_LABEL: Record<Section, string> = { now: "Now", today: "Today", record: "For the record" };
export function sectionOf(r: Pick<NoticeRow, "kind" | "createdAt" | "moneyIn" | "urgency">, today: string): Section {
  if (tierOf(r, today) === "urgent") return "now";
  return r.urgency === "info" ? "record" : "today";
}

/** The number on the bell: only what needs you. Pending customers, deletions to decide, one item for all the
 *  listings to renew, the unread supplier leads, and the unread notices that ask something of you. A paid
 *  bill, a supplier's details and an unsubscribe are for your information and do not count. R-571: money that came
 *  in today counts too, until it is cleared or the day ends; a charge does not. */
export function bellCountOf(a: {
  pendingCustomers: number;
  requests: readonly { kind: string }[];
  notices: readonly NoticeLike[];
  /** R-727: how many call requests still wait for an answer, read from the calls themselves. When it is known the
   *  calls are counted from it and their notices are not, so a cleared notice cannot hide a waiting call. */
  pendingCalls?: number | null;
  /** R-741: the questions about the bank feed still waiting for an answer. They are on Needs you, so they count. */
  bankQuestions?: number;
  /** R-744: the tasks teammates sent this person that are not done. */
  tasks?: number;
}, today: string = localDay()): number {
  const callsKnown = typeof a.pendingCalls === "number";
  const isCall = (k: string) => k === "call_request" || k === "call_urgent";
  const waiting = a.notices.filter((n) => n.status !== "acknowledged" && !(callsKnown && isCall(n.kind))
    && (n.kind === "supply_lead" || n.kind === "call_request" || isNeedsYouKind(n.kind) || (n.kind === "bank_txn" && noticeTier(n, today) === "urgent"))).length;
  const deletions = a.requests.filter((r) => r.kind === "client_delete" || isFeedKind(r.kind)).length;
  return a.pendingCustomers + deletions + (a.requests.some(isRenewal) ? 1 : 0) + waiting + (callsKnown ? (a.pendingCalls as number) : 0) + Math.max(0, a.bankQuestions ?? 0) + Math.max(0, a.tasks ?? 0);
}

/** R-571: the bell is red while anything urgent is waiting, and a calm grey when what waits can wait. */
export function bellUrgentOf(notices: readonly NoticeLike[], today: string = localDay()): boolean {
  return notices.some((n) => n.status !== "acknowledged" && noticeTier(n, today) === "urgent");
}

/** The bell's tooltip. */
export const bellTitle = (n: number): string => (n <= 0 ? "Needs you" : n === 1 ? "1 needs you" : `${n} need you`);
