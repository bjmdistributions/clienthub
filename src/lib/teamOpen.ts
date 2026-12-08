// R-744 release 3: where a task's button and a shared record lead. Each one leaves a note for the screen it opens
// (the same hand-off the rest of the app uses) and then switches to it. Pure enough to test: storage is passed in.
import { api } from "./api";
import { can, type Perms } from "./permissions";
import { WAREHOUSE_OPEN_KEY } from "./warehouse";
import type { TeamCard, TeamTask } from "./teamApi";

export const INVOICE_NEW_CLIENT_KEY = "invoices_open_client";
export const QUOTE_NEW_KEY = "quotes_open_new";
export const QUOTE_NEW_CLIENT_KEY = "quotes_open_client";
export const INVENTORY_OPEN_LOT_KEY = "inventory_open_lot";
/** Members opens on this person's conversation ("team" for the shared one). */
export const MEMBERS_OPEN_KEY = "members_open_id";

export interface Hand { tab: string; local?: Record<string, string>; session?: Record<string, string> }

const refuse = (what: string) => `Your account cannot ${what}. Ask an admin.`;

/** The screen a task's button opens, or the words that say why this account cannot. */
export function taskHand(t: Pick<TeamTask, "kind" | "client_id">, me: Perms | null | undefined): Hand | string {
  if (t.kind === "invoice") {
    if (!can(me, "deal_flow:edit")) return refuse("make invoices");
    return { tab: "invoices", local: { invoices_open_new: "1", ...(t.client_id ? { [INVOICE_NEW_CLIENT_KEY]: t.client_id } : {}) } };
  }
  if (t.kind === "quote") {
    if (!can(me, "quotes:edit")) return refuse("make quotes");
    return { tab: "quotes", local: { [QUOTE_NEW_KEY]: "1", ...(t.client_id ? { [QUOTE_NEW_CLIENT_KEY]: t.client_id } : {}) } };
  }
  if (t.kind === "call") {
    if (!can(me, "clients:view")) return refuse("open customers");
    return { tab: "clients", session: t.client_id ? { "clienthub.globe.clientId": t.client_id } : {} };
  }
  if (t.kind === "count") {
    if (!can(me, "inventory:view")) return refuse("open the warehouse");
    return { tab: "warehouse", local: { warehouse_view_r648: "deliveries" } };
  }
  return "";
}

/** The screen a shared record opens, or the words that say why this account cannot. A deal still needs its
 *  invoice number looked up (see `openCard`). */
export function cardHand(c: Pick<TeamCard, "kind" | "id">, me: Perms | null | undefined): Hand | string {
  const no = "Your account cannot open that.";
  if (c.kind === "client") return can(me, "clients:view") ? { tab: "clients", session: { "clienthub.globe.clientId": c.id } } : no;
  if (c.kind === "invoice") return can(me, "deal_flow:view") ? { tab: "invoices", local: { invoices_open_id: c.id } } : no;
  if (c.kind === "deal") return can(me, "deal_flow:view") ? { tab: "dealflow" } : no;
  if (c.kind === "lot") return can(me, "inventory:view") ? { tab: "inventory", session: { [INVENTORY_OPEN_LOT_KEY]: c.id } } : no;
  if (c.kind === "load") return can(me, "inventory:view") ? { tab: "warehouse", local: { [WAREHOUSE_OPEN_KEY]: JSON.stringify({ kind: "load", id: c.id }) } } : no;
  return no;
}

function follow(h: Hand) {
  try {
    for (const [k, v] of Object.entries(h.local ?? {})) window.localStorage.setItem(k, v);
    for (const [k, v] of Object.entries(h.session ?? {})) window.sessionStorage.setItem(k, v);
  } catch { /* storage blocked: the screen still opens */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: h.tab }));
}

/** Open the screen a task asks for. "" when it opened (or the task has no screen), else why it did not. */
export function startTask(t: Pick<TeamTask, "kind" | "client_id">, me: Perms | null | undefined): string {
  const h = taskHand(t, me);
  if (typeof h === "string") return h;
  follow(h);
  return "";
}

/** Open a shared record. "" when it opened, else why it did not. */
export async function openCard(c: Pick<TeamCard, "kind" | "id">, me: Perms | null | undefined): Promise<string> {
  const h = cardHand(c, me);
  if (typeof h === "string") return h;
  if (c.kind === "deal") {
    // Deal Flow is found by its invoice number, so the deal's own invoice is looked up first.
    try {
      const flow = (await api.listDealFlows()).find((f) => f.id === c.id);
      const inv = flow ? (await api.listInvoices()).find((i) => i.id === flow.invoice_id) : undefined;
      if (inv?.number) h.local = { dealflow_invoice_filter: inv.number };
    } catch { /* Deal Flow opens unfiltered */ }
  }
  follow(h);
  return "";
}

/** Open Members on one conversation. */
export function openConversationWith(id: string) {
  follow({ tab: "members", session: { [MEMBERS_OPEN_KEY]: id } });
}
