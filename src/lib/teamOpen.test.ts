import { describe, expect, it } from "vitest";
import { cardHand, taskHand } from "./teamOpen";

const all = { permissions: ["*"] };
const none = { permissions: [] as string[] };

describe("R-744 release 3: where a task's button and a shared record lead", () => {
  it("starts a new invoice or quote with the customer the task named", () => {
    expect(taskHand({ kind: "invoice", client_id: "c1" }, all)).toEqual({ tab: "invoices", local: { invoices_open_new: "1", invoices_open_client: "c1" } });
    expect(taskHand({ kind: "invoice", client_id: "" }, all)).toEqual({ tab: "invoices", local: { invoices_open_new: "1" } });
    expect(taskHand({ kind: "quote", client_id: "c1" }, all)).toEqual({ tab: "quotes", local: { quotes_open_new: "1", quotes_open_client: "c1" } });
  });
  it("opens the customer to call and the deliveries to count", () => {
    expect(taskHand({ kind: "call", client_id: "c1" }, all)).toEqual({ tab: "clients", session: { "clienthub.globe.clientId": "c1" } });
    expect(taskHand({ kind: "count", client_id: "" }, all)).toEqual({ tab: "warehouse", local: { warehouse_view_r648: "deliveries" } });
  });
  it("has no screen for a task in the sender's own words", () => {
    expect(taskHand({ kind: "other", client_id: "" }, all)).toBe("");
  });
  it("says so when the account cannot do the work, and opens nothing", () => {
    expect(taskHand({ kind: "invoice", client_id: "c1" }, none)).toBe("Your account cannot make invoices. Ask an admin.");
    expect(taskHand({ kind: "invoice", client_id: "c1" }, { permissions: ["deal_flow:view"] })).toMatch(/cannot make invoices/);
    expect(cardHand({ kind: "lot", id: "l1" }, none)).toBe("Your account cannot open that.");
  });
  it("opens each kind of shared record on its own screen", () => {
    expect(cardHand({ kind: "invoice", id: "i1" }, all)).toEqual({ tab: "invoices", local: { invoices_open_id: "i1" } });
    expect(cardHand({ kind: "client", id: "c1" }, all)).toEqual({ tab: "clients", session: { "clienthub.globe.clientId": "c1" } });
    expect(cardHand({ kind: "lot", id: "l1" }, all)).toEqual({ tab: "inventory", session: { inventory_open_lot: "l1" } });
    expect(cardHand({ kind: "deal", id: "d1" }, all)).toEqual({ tab: "dealflow" });
    expect(cardHand({ kind: "load", id: "w1" }, all)).toMatchObject({ tab: "warehouse" });
  });
});
