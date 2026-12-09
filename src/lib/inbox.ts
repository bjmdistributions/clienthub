// R-741: Needs you as an inbox. A list on the left (who or what, what it asks, the amount or how long it has
// waited) and the picked item on the right with its own action. This file is the plain logic: how a row reads,
// which tab it sits on, and what the history says. No screen here, so it is all tested.

import type { LeadNotification } from "./api";
import { fmtAmount } from "./format";
import { compareRows, noticeRow, sectionOf, whenWords, type NoticeRow, type RowKind } from "./notices";
import type { TeamTask } from "./teamApi";

/** Three kinds the server's notices do not have: a question about the bank feed, the storefront listings to renew
 *  (one row for all of them), and the lots waiting at the upload address (one row for all of them). */
export type InboxKind = RowKind | "bank_question" | "renewals" | "lots" | "team_task";
export type InboxRow = Omit<NoticeRow, "kind"> & {
  kind: InboxKind;
  /** How many things this one row stands for on the count (the waiting lots). 1 when absent. */
  count?: number;
  /** The money it is about, when the source names one. */
  amount?: number | null;
};

const asNotice = (r: Pick<InboxRow, "kind" | "createdAt" | "moneyIn" | "urgency">) =>
  r as Pick<NoticeRow, "kind" | "createdAt" | "moneyIn" | "urgency">;

/** The tab a row sits on. To do: it asks something of you, or waiting costs you. News: it only tells you something. */
export type InboxTab = "todo" | "news";
export const tabOf = (r: Pick<InboxRow, "kind" | "createdAt" | "moneyIn" | "urgency">, today: string): InboxTab =>
  sectionOf(asNotice(r), today) === "record" ? "news" : "todo";

/** The rows of one tab, most urgent first. */
export function rowsOn<T extends InboxRow>(rows: readonly T[], tab: InboxTab, today: string): T[] {
  return rows.filter((r) => tabOf(r, today) === tab).sort((a, b) => compareRows(a as unknown as NoticeRow, b as unknown as NoticeRow));
}

/** R-744: a task a teammate sent in a message, as a row. It stays until it is marked done, and it is red once its
 *  day has passed. The label says who it is from; the subject is what they asked for. */
export function taskRow(t: TeamTask, today: string): InboxRow {
  const first = (t.words || "").split("\n")[0].replace(/, by [A-Z][a-z]{2} \d+$/, "").trim();
  const from = (t.from_name || "").trim().split(/\s+/)[0] || "a teammate";
  return {
    key: `task:${t.id}`, group: "requests", kind: "team_task",
    label: `From ${from}${t.status === "started" ? ", started" : ""}`,
    urgency: t.due_day && t.due_day < today ? "overdue" : "needs",
    dueDay: t.due_day || "", subject: (t.kind === "other" ? t.title : first) || "Task", createdAt: t.created_at || "",
  };
}

/** The number a tab wears. A row that stands for several things counts each of them, so To do matches the bell. */
export const countOf = (rows: readonly { count?: number }[]): number => rows.reduce((n, r) => n + (r.count ?? 1), 0);

/** How long something has waited, in the largest whole unit: "5 min", "2 hours", "3 days". "" with no time. */
export function waitedWords(createdAt: string, nowMs: number): string {
  const t = Date.parse(createdAt);
  if (!Number.isFinite(t)) return "";
  const min = Math.max(0, Math.floor((nowMs - t) / 60000));
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ${h === 1 ? "hour" : "hours"}`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"}`;
}

const lowerFirst = (s: string): string => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

export interface RowWords {
  /** Who or what, in bold. */
  title: string;
  /** What it asks, or what happened. */
  line: string;
  /** The right-hand side: the amount when there is one, else when. */
  meta: string;
  /** Overdue, or waiting costs you: the line and the meta are red. */
  hot: boolean;
}

/** How a row reads in the list. Every row is the same shape, whatever it came from. */
export function wordsOf(r: InboxRow, today: string, nowMs: number = Date.now()): RowWords {
  const when = whenWords(r as unknown as NoticeRow, today);
  const subject = r.subject.trim();
  const hot = r.urgency === "overdue";
  const money = typeof r.amount === "number" && Number.isFinite(r.amount) && r.amount !== 0 ? fmtAmount(Math.abs(r.amount)) : "";
  let title = subject || r.label;
  let line = r.label;
  let meta = money || (r.dueDay ? "" : when);
  switch (r.kind) {
    case "call_request": line = "Wants a call"; meta = waitedWords(r.createdAt, nowMs) || when; break;
    case "call_urgent": line = "Wants a call, urgent"; meta = waitedWords(r.createdAt, nowMs) || when; break;
    case "bill_due": title = subject || "A bill"; line = when || "Bill due"; break;
    case "bill_overdue": title = subject || "A bill"; line = when ? `Bill, ${lowerFirst(when)}` : "Bill overdue"; break;
    case "bill_paid": title = subject || "A bill"; line = when || "Bill paid"; break;
    case "bill_found": title = subject || "A payment in your bank"; line = "Looks like a bill. Is it one?"; break;
    case "carrier_due":
    case "carrier_overdue": title = subject || "A carrier"; line = when ? `Carrier to pay, ${lowerFirst(when)}` : "Carrier to pay"; break;
    case "logistics_pay_due": title = subject || "Pay day"; line = when || "Pay day"; break;
    case "logistics_quote": title = subject || "A load"; line = "Quote ready to look at"; break;
    case "logistics_bol": title = subject || "A load"; line = "BOL uploaded"; break;
    case "bank_txn": title = r.label; line = subject; break;
    case "deal_complete": title = "Deal completed"; line = subject; break;
    case "deal_milestone": title = "Milestone"; line = subject; break;
    case "pending_customer": line = "New customer waiting for approval"; break;
    case "client_delete": line = "A teammate asked to delete this customer"; break;
    case "unsubscribe": line = "Unsubscribed from email"; break;
    case "lot_feed_new": line = "New lot waiting to be added"; break;
    case "lot_feed_repeat": line = "Already listed. Reset its time or remove the copy"; break;
    case "supply_lead": line = "New supplier lead"; break;
    case "supplier_profile": line = "Sent their supplier details"; break;
    case "lots": line = "Sent to your upload address"; break;
    case "renewals": line = "On your storefront past their time"; break;
    // A bank question keeps its question as the label and the transaction's own words as the subject.
    case "bank_question": title = subject || "Your bank"; line = r.label; meta = money; break;
    case "team_task": {
      const due = r.dueDay ? (hot ? when.replace(/^Due /, "Was due ") : when) : "";
      title = subject || "Task"; line = due ? `${r.label}, ${lowerFirst(due)}` : r.label; meta = r.dueDay ? "" : when;
      break;
    }
    case "plan_due": title = subject || "Calendar plan"; line = when ? `Calendar plan, ${lowerFirst(when)}` : "Due today"; break;
    case "plan_assigned": title = subject || "Calendar plan"; line = when ? `Assigned on Calendar, ${lowerFirst(when)}` : "Assigned on Calendar"; break;
  }
  return { title, line, meta, hot };
}

/** The small line above the title on the right-hand side: what kind of thing it is and how long it has waited. */
export function headOf(r: InboxRow, today: string, nowMs: number = Date.now()): string {
  if (r.kind === "team_task") return `Task ${lowerFirst(wordsOf(r, today, nowMs).line)}`;
  const waited = r.kind === "call_request" || r.kind === "call_urgent" ? waitedWords(r.createdAt, nowMs) : "";
  const kind = r.kind === "bank_question" ? "Bank question" : r.kind === "lots" ? "New lots" : r.kind === "renewals" ? "Storefront" : r.label;
  if (waited) return `${kind}, waiting ${waited}`;
  const when = whenWords(r as unknown as NoticeRow, today);
  // A dated row already says its day in the list line ("Bill, 3 days overdue"), so the head reads the same.
  if (r.dueDay && when) {
    if (r.kind === "bill_due" || r.kind === "bill_overdue" || r.kind === "bill_paid") return `Bill, ${lowerFirst(when)}`;
    if (r.kind === "carrier_due" || r.kind === "carrier_overdue") return `Carrier to pay, ${lowerFirst(when)}`;
    return when;
  }
  return when && when !== kind ? `${kind}, ${lowerFirst(when)}` : kind;
}

/** One line of Done: a notice that left the list, how it left, and whether it can be put back. */
export interface DoneRow {
  id: string;
  title: string;
  line: string;
  /** "Bill paid", "Put aside by you", and so on. */
  how: string;
  /** When it left, as the server stored it. */
  at: string;
  /** A person cleared it, so it can go back on the list. One the app cleared for a finished job cannot. */
  canPutBack: boolean;
}

const AUTO = /^auto:\s*/i;

/** The history, most recently cleared first. Kinds this screen never lists are left out. */
export function doneRows(list: readonly LeadNotification[] | null | undefined, today: string): DoneRow[] {
  const out: DoneRow[] = [];
  for (const n of list ?? []) {
    if (n.status !== "acknowledged") continue;
    const row = noticeRow(n);
    if (!row) continue;
    const w = wordsOf(row, today);
    const by = (n.acknowledged_by || "").trim();
    const auto = AUTO.test(by);
    const reason = by.replace(AUTO, "").trim();
    out.push({
      // A dated row reads by its kind here: "3 days overdue" was true while it waited, not now that it is done.
      id: n.id, title: w.title, line: row.dueDay ? row.label : w.line,
      how: auto ? `Done: ${reason || "its job was finished"}` : "Put aside",
      at: n.acknowledged_at || n.created_at || "",
      canPutBack: !auto,
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
