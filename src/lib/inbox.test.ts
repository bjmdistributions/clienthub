import { describe, expect, it } from "vitest";
import type { LeadNotification } from "./api";
import { countOf, doneRows, headOf, rowsOn, tabOf, taskRow, waitedWords, wordsOf, type InboxRow } from "./inbox";
import type { TeamTask } from "./teamApi";
import { bellCountOf, callRow, customerRow, noticeRow, noticeTarget } from "./notices";

const TODAY = "2026-12-08";
const NOW = Date.parse("2026-12-08T15:00:00Z");
const note = (id: string, kind: string, over: Partial<LeadNotification> = {}): LeadNotification => ({
  id, org_id: "o1", kind: kind as LeadNotification["kind"], title: "", body: "", payload_json: null, entity_id: null,
  status: "unread", acknowledged_at: null, acknowledged_by: null, created_at: "2026-12-08T12:00:00Z", subject: "", due_day: "", ...over,
});
const row = (over: Partial<InboxRow>): InboxRow => ({ key: "k", group: "bills", kind: "bill_due", label: "Bill due", urgency: "needs", subject: "", dueDay: "", createdAt: "", ...over });

describe("R-741: how a row reads in the inbox", () => {
  it("an overdue bill says who, how late and how much, in red", () => {
    const r = { ...noticeRow(note("n1", "bill_overdue", { subject: "Warehouse rent", due_day: "2026-12-05" }))!, amount: 2400 };
    expect(wordsOf(r, TODAY, NOW)).toEqual({ title: "Warehouse rent", line: "Bill, 3 days overdue", meta: "$2,400.00", hot: true });
    expect(headOf(r, TODAY, NOW)).toBe("Bill, 3 days overdue");
  });
  it("a bill due soon is calm and says the day", () => {
    const r = noticeRow(note("n2", "bill_due", { subject: "Truck insurance", due_day: "2026-12-09" }))!;
    expect(wordsOf(r, TODAY, NOW)).toEqual({ title: "Truck insurance", line: "Due tomorrow", meta: "", hot: false });
  });
  it("a call says who is asking and how long they have waited", () => {
    const r = callRow({ id: "c1", name: "Dana Reyes", created_at: "2026-12-08T13:00:00Z" });
    expect(wordsOf(r, TODAY, NOW)).toMatchObject({ title: "Dana Reyes", line: "Wants a call", meta: "2 hours", hot: false });
    expect(headOf(r, TODAY, NOW)).toBe("Call request, waiting 2 hours");
    expect(wordsOf(callRow({ id: "c2", name: "Lee Park", urgent: true, created_at: "2026-12-08T14:40:00Z" }), TODAY, NOW)).toMatchObject({ line: "Wants a call, urgent", meta: "20 min", hot: true });
  });
  it("a carrier, a customer and a bank question each read as who and what it asks", () => {
    const carrier = noticeRow(note("n3", "carrier_overdue", { subject: "Harbor Freight Lines, L-1042", due_day: "2026-12-06" }))!;
    expect(wordsOf(carrier, TODAY, NOW)).toMatchObject({ title: "Harbor Freight Lines, L-1042", line: "Carrier to pay, 2 days overdue", hot: true });
    expect(wordsOf(customerRow({ id: "p1", name: "Northfield Discount", created_at: "2026-12-07T10:00:00Z" }), TODAY, NOW))
      .toEqual({ title: "Northfield Discount", line: "New customer waiting for approval", meta: "Yesterday", hot: false });
    const bank = row({ key: "bank:p:1:2", group: "bank", kind: "bank_question", label: "One payment or two?", subject: "HARDWARE DEPOT 0412", createdAt: "2026-12-04", amount: 412.6 });
    expect(wordsOf(bank, TODAY, NOW)).toEqual({ title: "HARDWARE DEPOT 0412", line: "One payment or two?", meta: "$412.60", hot: false });
    expect(headOf(bank, TODAY, NOW)).toBe("Bank question, 4 days ago");
  });
  it("waited words use the largest whole unit", () => {
    expect(waitedWords("2026-12-08T14:59:40Z", NOW)).toBe("1 min");
    expect(waitedWords("2026-12-08T14:00:00Z", NOW)).toBe("1 hour");
    expect(waitedWords("2026-12-05T14:00:00Z", NOW)).toBe("3 days");
    expect(waitedWords("", NOW)).toBe("");
  });
});

describe("R-741: the tabs", () => {
  const overdue = noticeRow(note("a", "bill_overdue", { subject: "Rent", due_day: "2026-12-01" }))!;
  const lead = noticeRow(note("b", "supply_lead", { subject: "Lakeshore" }))!;
  const paid = noticeRow(note("c", "bill_paid", { subject: "Internet", due_day: "2026-12-07" }))!;
  const charge = noticeRow(note("d", "bank_txn", { body: "$310.00", payload_json: '{"money_in":false}' }))!;
  const moneyIn = noticeRow(note("e", "bank_txn", { body: "$4,200.00", payload_json: '{"money_in":true}', created_at: new Date(`${TODAY}T12:00:00`).toISOString() }))!;
  const lots: InboxRow = row({ key: "lots", group: "requests", kind: "lots", label: "New lots", subject: "4 new lots", count: 4 });
  const all: InboxRow[] = [paid, lead, charge, overdue, moneyIn, lots];
  it("To do holds what asks something of you, most urgent first; News holds the rest", () => {
    expect(rowsOn(all, "todo", TODAY).map((r) => r.key)[0]).toBe("n:a");
    expect(rowsOn(all, "todo", TODAY).map((r) => r.key).sort()).toEqual(["lots", "n:a", "n:b", "n:e"]);
    expect(rowsOn(all, "news", TODAY).map((r) => r.key).sort()).toEqual(["n:c", "n:d"]);
    expect(tabOf(lots, TODAY)).toBe("todo");
  });
  it("the To do number counts every waiting lot behind the one row, and matches the bell", () => {
    expect(countOf(rowsOn(all, "todo", TODAY))).toBe(7);
    const bell = bellCountOf({
      pendingCustomers: 0, requests: [1, 2, 3, 4].map(() => ({ kind: "lot_feed_new" })),
      notices: [note("a", "bill_overdue"), note("b", "supply_lead"), note("e", "bank_txn", { payload_json: '{"money_in":true}', created_at: new Date(`${TODAY}T12:00:00`).toISOString() }), note("c", "bill_paid")],
    }, TODAY);
    expect(bell).toBe(7);
  });
  it("the bell counts the bank questions", () => {
    expect(bellCountOf({ pendingCustomers: 1, requests: [], notices: [], bankQuestions: 3 }, TODAY)).toBe(4);
    expect(bellCountOf({ pendingCustomers: 1, requests: [], notices: [] }, TODAY)).toBe(1);
  });
});

describe("R-741: Done", () => {
  it("lists what left, newest first, and only what a person cleared can be put back", () => {
    const rows = doneRows([
      note("x", "bill_overdue", { status: "acknowledged", acknowledged_at: "2026-12-06T10:00:00Z", acknowledged_by: "auto: bill paid", subject: "Phone", due_day: "2026-11-29" }),
      note("y", "supply_lead", { status: "acknowledged", acknowledged_at: "2026-12-07T10:00:00Z", acknowledged_by: "u1", subject: "Old Mill" }),
      note("z", "supply_lead", { subject: "Still waiting" }),
      note("s", "system", { status: "acknowledged", acknowledged_at: "2026-12-07T11:00:00Z" }),
    ], TODAY);
    expect(rows).toEqual([
      { id: "y", title: "Old Mill", line: "New supplier lead", how: "Put aside", at: "2026-12-07T10:00:00Z", canPutBack: true },
      { id: "x", title: "Phone", line: "Bill overdue", how: "Done: bill paid", at: "2026-12-06T10:00:00Z", canPutBack: false },
    ]);
  });
});

describe("R-741: a bill notice names its bill", () => {
  it("from the payload, else from its entity key", () => {
    expect(noticeTarget({ kind: "bill_due", payload_json: '{"bill_id":"b_9"}' })).toEqual({ to: "bill", id: "b_9" });
    expect(noticeTarget({ kind: "bill_overdue", payload_json: null, entity_id: "bill:b1:2026-12-05:overdue" })).toEqual({ to: "bill", id: "b1" });
    expect(noticeTarget({ kind: "bill_due", payload_json: null, entity_id: null })).toEqual({ to: "bill" });
  });
});

describe("R-744: a task a teammate sent is on Needs you until it is done", () => {
  const task = (over: Partial<TeamTask> = {}): TeamTask => ({
    id: "t1", message_id: "m1", kind: "invoice", title: "", client_id: "c1", client_name: "Mesa Outlet", due_day: "2026-12-10",
    status: "not_started", from_id: "u2", mine: true, created_at: "2026-12-08T12:00:00Z", words: "Invoice needed: Mesa Outlet, by Dec 10\n40 pallets", from_name: "Riley Stone", ...over,
  });
  it("reads as what was asked, who asked and by when", () => {
    const r = taskRow(task(), TODAY);
    expect(wordsOf(r, TODAY, NOW)).toEqual({ title: "Invoice needed: Mesa Outlet", line: "From Riley, due Dec 10", meta: "", hot: false });
    expect(headOf(r, TODAY, NOW)).toBe("Task from Riley, due Dec 10");
    expect(tabOf(r, TODAY)).toBe("todo");
  });
  it("is red once its day has passed, and says it was started", () => {
    const r = taskRow(task({ due_day: "2026-12-05", status: "started" }), TODAY);
    expect(wordsOf(r, TODAY, NOW)).toMatchObject({ line: "From Riley, started, was due Dec 5", hot: true });
  });
  it("uses the sender's own words for a task of their own, and counts on the bell", () => {
    const r = taskRow(task({ kind: "other", title: "Sweep bay 3", due_day: "", words: "Task: Sweep bay 3" }), TODAY);
    expect(wordsOf(r, TODAY, NOW)).toMatchObject({ title: "Sweep bay 3", line: "From Riley" });
    expect(bellCountOf({ pendingCustomers: 0, requests: [], notices: [], tasks: 2 }, TODAY)).toBe(2);
  });
});
