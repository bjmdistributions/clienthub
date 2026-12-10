import { invoke } from "@tauri-apps/api/core";

// R-546 Cold calls. The list lives on the server (/api/outreach/*), reached through one Tauri command
// that refuses any other path and rejects with the server's own sentence. The status rules live on the
// server too, so this screen and the phone's can never disagree.

// R-643: converted = tied to a supplier and a deal with them closed. Set by hand, never worked out.
export type LeadStatus = "new" | "called" | "emailed" | "talking" | "has_goods" | "supplier" | "converted" | "not_now" | "do_not_contact";

export const STATUS_LABEL: Record<LeadStatus, string> = {
  new: "New", called: "Called", emailed: "Emailed", talking: "Talking", has_goods: "Has goods",
  supplier: "Supplier", converted: "Converted", not_now: "Not now", do_not_contact: "Do not contact",
};
export const STATUSES = Object.keys(STATUS_LABEL) as LeadStatus[];

export const KIND_LABEL: Record<string, string> = {
  prep: "Prep center", ecom: "Ecom 3PL", apparel: "Apparel 3PL", forwarder: "Forwarder", overseas: "Overseas supplier", other: "Other",
};

/** R-631: what an overseas supplier must pass before any money goes to them, in order (the server's CHECKS). */
export const OVERSEAS_CHECKS: [string, string, string][] = [
  ["company", "Company verified", "Registration looked up, and a video call from their warehouse."],
  ["invoices", "Brand invoices checked", "Original brand invoices or a letter allowing the sale, checked with the brand."],
  ["bank", "Bank name matches the company", "The account name is the company's. Any change to bank details is confirmed by phone."],
  ["inspection", "Inspection passed", "QIMA, SGS or Bureau Veritas checked the goods before the balance is paid."],
  ["trial", "Trial order done", "One small order arrived as promised before a container."],
];
export interface Checks { done: Record<string, { at: string; by: string }>; cleared: boolean }
export const isOverseas = (l: { kind?: string }) => l.kind === "overseas";

export const OUTCOMES: [string, string][] = [
  ["no_answer", "No answer"], ["voicemail", "Left a voicemail"], ["send_info", "Send info"], ["call_back", "Call back"],
  ["has_goods", "Has goods"], ["not_interested", "Not interested"], ["wrong_number", "Wrong number"],
];
export const OUTCOME_LABEL: Record<string, string> = Object.fromEntries(OUTCOMES);

export const TOKENS: [string, string][] = [
  ["{first_name}", "First name"], ["{company}", "Company"], ["{city}", "City"], ["{personal_line}", "Personal line"], ["{from_name}", "Your name"],
];

/** A cold email may go to a lead in one of these (the server checks again before every send). */
export const sendable = (s: string) => s === "new" || s === "called" || s === "emailed" || s === "not_now";

export interface Lead {
  id: string;
  company: string;
  contact_name: string;
  email: string;
  phone: string;
  city: string;
  state: string;
  kind: string;
  website: string;
  status: LeadStatus;
  next_touch: string;
  last_touch_at: string;
  personal_line: string;
  notes: string;
  source: string;
  supplier_id: string;
  /** R-643: the name of the supplier it became ("" when not linked; absent from a server before it). */
  supplier_name?: string;
  due?: boolean;
  queued?: number;
  emails_sent?: number;
  // R-581, worked out on the server (absent from a server before it):
  /** The list it came in on: its import's name. */
  list?: string;
  /** The phone written plainly, "(201) 360-6143", and its ten digits ("" when it is not a US number). */
  phone_shown?: string;
  phone_digits?: string;
  emailed?: boolean;
  first_email_at?: string;
  replied?: boolean;
  /** Called or emailed and never heard back. */
  no_reply?: boolean;
  texted?: { at: string; by: string } | null;
  /** R-674: marked as reached out to some other way (no email address); absent from a server before deploy-337. */
  attempted?: { at: string; by: string } | null;
  said?: Said | null;
  // R-606: emails to it that failed, and the latest error.
  failed?: number;
  failed_error?: string;
  // R-654, worked out on the server by the rule Queue takes from (absent from a server before deploy-330):
  /** Where it stands with the first email. */
  mail?: MailStage;
  /** Why it was left out ("" unless `mail` is left_out). */
  mail_why?: string;
  /** The day a waiting email goes: "today", "tomorrow" or "Nov 18". */
  goes?: string;
  // R-631, absent from a server before it:
  country?: string;
  checks?: Checks;
  // Cold Calls v2: delivery bounce/block tracking and org-gated logistics sharing.
  delivery_status?: "" | "bounced" | "blocked";
  delivery_error?: string;
  shared_logistics?: boolean;
  logistics_called_at?: string;
  logistics_called_by?: string;
  logistics_outcome?: string;
  logistics_notes?: string;
}

/** R-581: one thing they said or we heard: a reply's gist and tags, a call's outcome and note, or a note. */
export interface Said { kind: "reply" | "call" | "note"; outcome: string; text: string; tags: string[]; at: string; by: string }

/** An import's answer. `queued` / `need_address` (R-609): the new warehouses join the queue by themselves. */
export interface ImportAnswer { added: number; skipped: Skipped[]; tab: string; queued?: number; need_address?: boolean }

export interface LeadListName {
  name: string; total: number; emailed: number; replied: number; texted: number; suppliers: number;
  /** R-643: deals closed (absent from a server before it). */
  converted?: number;
  // R-606/R-609: waiting to send, failed, and never emailed yet (exactly what Queue takes, R-654).
  waiting?: number; failed?: number; not_emailed?: number;
}
export interface MapPin { id: string; lat: number; lng: number; place: "street" | "city" }
export interface MapAnswer { pins: MapPin[]; pending: number; unplaced: number; problem: "" | "no_key" | "key_refused" }

export interface OutreachSettings {
  send_from: string;
  from_name: string;
  address_line: string;
  daily_cap: number;
  pump_seen_at: string;
  pump_note: string;
  hours: string;
  subject: string;
  body: string;
  bump: string;
  /** R-638: what ends a reply sent from Replies, and the logo under it (a PNG or JPEG data URL). Absent before deploy-320. */
  signature?: string;
  signature_logo?: string;
}

export interface LeadList {
  today: string;
  due: number;
  leads: Lead[];
  counts: Partial<Record<LeadStatus, number>>;
  /** `line` (R-606): when the waiting emails go, written by the server. */
  queue: { waiting: number; sent_today: number; failed: number; line?: string };
  settings: OutreachSettings;
  /** Replies not answered yet (R-563); absent from a server before deploy-276. */
  replies_waiting?: number;
  /** R-581: each list, in the order they came in. */
  lists?: LeadListName[];
  /** Cold Calls v2: org-gated feature flag for sharing no-email leads with the logistics team. */
  logistics_share_enabled?: boolean;
}

export interface LeadEvent { id: string; kind: string; outcome: string; subject: string; body: string; at: string; by: string }
export interface QueuedEmail { id: string; subject: string; body: string; status: string; error: string; bump: boolean; created_at: string; sent_at: string }
export interface LeadDetail { lead: Lead; events: LeadEvent[]; queue: QueuedEmail[]; said?: Said[] }

export interface DraftEmail { lead_id: string; company: string; to: string; subject: string; body: string; reply_to: string; bump: boolean }
export interface Skipped { lead_id?: string; row?: number; company: string; reason: string }

/** R-563 + Cold Calls v2: one reply with AI classification (meaningful vs blocked/bounced/OOO/auto-ack). */
export interface OutreachReply {
  id: string; lead_id: string; company: string; contact_name: string; email: string; status: LeadStatus;
  subject: string; at: string; body: string; new_text: string; gist: string; tags: string[]; phone: string;
  answered: boolean; answered_how: string; answered_at: string;
  ai_category?: string;
  ai_meaningful?: boolean;
  ai_summary?: string;
  ai_reason?: string;
  ai_extracted?: { referral_name?: string; referral_email?: string; follow_up_date?: string; pallets?: string };
  ai_overridden?: boolean;
  ai_classified?: boolean;
  yours: { subject: string; body: string; at: string } | null;
  /** R-638: his reply still waiting to send, or the one that failed (with his words, to try again). */
  my_reply?: { status: "queued" | "sending" | "failed"; error: string; text: string; at: string } | null;
}

export const AI_CATEGORY_LABEL: Record<string, [string, "neutral" | "step" | "accent" | "warning" | "success" | "danger"]> = {
  hot_stock: ["Has stock", "success"],
  warm_interest: ["Interested", "accent"],
  referral: ["Referral", "step"],
  future_maybe: ["Check back later", "warning"],
  polite_no: ["Human no", "neutral"],
  hard_stop: ["Asked to stop", "danger"],
  blocked_spam: ["Blocked / Spam filter", "danger"],
  hard_bounce: ["Bounced", "danger"],
  soft_bounce: ["Mailbox full / Soft bounce", "warning"],
  auto_ooo: ["Out of office", "neutral"],
  auto_ack: ["Auto-reply / Ticket", "neutral"],
};

export interface OutreachAnalytics {
  window_days: number;
  list: string;
  sent: {
    total: number; cold: number; bumps: number; manual_replies: number;
    unique_leads_emailed: number; today: number; waiting: number; failed_smtp: number;
  };
  delivery: {
    delivered: number; delivered_leads: number; bounced: number; blocked: number;
    bounced_or_blocked: number; deliverability_rate: number; bounce_block_rate: number;
    top_errors: { reason: string; count: number }[];
  };
  answers: {
    raw_replies: number; meaningful: number; meaningful_leads: number; meaningful_rate: number;
    positive: number; positive_leads: number; positive_rate: number;
    hot_stock: number; warm_interest: number; referral: number; future_maybe: number;
    polite_no: number; hard_stop: number; noise: number; auto_ooo: number; auto_ack: number;
    blocked_replies: number; unanswered_meaningful: number; unclassified: number;
  };
  leads: {
    total: number; new_cold_in_window: number; new_supplier_in_window: number; new_total_in_window: number;
    referrals_found: number; talking: number; has_goods: number; suppliers: number; converted: number; conversion_rate: number;
  };
  lists: {
    name: string; total: number; emailed: number; delivered: number; bounced_blocked: number;
    meaningful: number; positive: number; meaningful_rate: number; positive_rate: number;
    suppliers: number; converted: number; new_in_window: number;
  }[];
  logistics_share: {
    enabled: boolean; shared: number; called: number; talking: number; has_goods: number; converted: number;
  };
}

export interface LogisticsColdCallsResponse {
  enabled: boolean;
  leads: Lead[];
  script: { subject: string; body: string; from_name: string } | null;
  stats: { total?: number; called?: number; talking?: number; has_goods?: number; converted?: number };
}

export const REPLY_TAG: Record<string, [string, "neutral" | "step" | "accent" | "warning" | "success" | "danger"]> = {
  stop: ["Asked to stop", "danger"], away: ["Out of office", "neutral"], no: ["Not interested", "neutral"],
  stock: ["Has stock", "success"], call: ["Wants a call", "accent"], details: ["Wants details", "step"],
  elsewhere: ["Points to someone", "step"],
};

export const ANSWERED_HOW: Record<string, string> = {
  answer: "You emailed them", call: "You called", email: "Email sent", answered: "Marked answered", stop: "Asked to stop", noise: "Filtered noise",
};

/** R-643: the warehouse to open when Cold calls is reached from a supplier's From Cold calls tag. */
export const COLD_LEAD_OPEN_KEY = "ecliptr_cold_lead_open";
/** R-643: switch to Cold calls with that warehouse open. */
export function openColdLead(leadId: string) {
  try { localStorage.setItem(COLD_LEAD_OPEN_KEY, leadId); } catch { /* storage blocked: Cold calls just opens */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "coldcalls" }));
}

/** R-643: a supplier that came from Cold calls: the warehouse and the list it was on. */
export interface SupplierLink { supplier_id: string; lead_id: string; company: string; list: string; status: LeadStatus }

/** R-643: a share as a whole percent, one decimal under 10% so a small rate is not shown as 0%. */
export function rate(n: number, of: number): string {
  if (!of) return "None yet";
  const p = (n / of) * 100;
  return `${p > 0 && p < 10 ? p.toFixed(1).replace(/\.0$/, "") : Math.round(p)}%`;
}

/** R-642: a supplier lead from the website form, read as an email, with the mail since. */
export interface SupplierLead {
  id: string; kind: "supply_lead" | "supplier_profile"; name: string; company: string; email: string; phone: string;
  subject: string; at: string; last_at: string; lines: { label: string; value: string }[]; gist: string; acknowledged: boolean;
  answered: boolean; answered_how: "" | "answer" | "answered" | "acknowledged"; answered_at: string;
  thread: { dir: "in" | "out"; subject: string; body: string; whole: string; at: string }[];
  my_reply: { status: "queued" | "sending" | "failed"; error: string; text: string; at: string } | null;
}

export const LEAD_HOW: Record<string, string> = { answer: "You emailed them", answered: "Marked answered", acknowledged: "Acknowledged" };

export interface PumpState { on: boolean; login: string; inboxes: string[]; last_error: string; last_sent_at: string; watching: string }

const call = <T>(method: "GET" | "POST", path: string, body?: unknown) =>
  invoke<T>("outreach_request", { method, path, body: body ?? null });
const id = (s: string) => encodeURIComponent(s);

export const outreach = {
  list: () => call<LeadList>("GET", "/api/outreach/leads"),
  get: (leadId: string) => call<LeadDetail>("GET", `/api/outreach/leads/${id(leadId)}`),
  add: (fields: Partial<Lead>) => call<{ id: string }>("POST", "/api/outreach/leads", fields),
  edit: (leadId: string, fields: Partial<Lead>) => call<{ ok: boolean }>("POST", `/api/outreach/leads/${id(leadId)}`, fields),
  remove: (leadId: string) => call<{ ok: boolean }>("POST", `/api/outreach/leads/${id(leadId)}/remove`, {}),
  logCall: (leadId: string, outcome: string, note: string, next_touch: string) =>
    call<{ status: LeadStatus; next_touch: string }>("POST", `/api/outreach/leads/${id(leadId)}/call`, { outcome, note, next_touch }),
  note: (leadId: string, text: string) => call<{ ok: boolean }>("POST", `/api/outreach/leads/${id(leadId)}/note`, { text }),
  makeSupplier: (leadId: string) => call<{ supplier_id: string }>("POST", `/api/outreach/leads/${id(leadId)}/supplier`, {}),
  /** R-643: tie it to a supplier already in Suppliers; "" undoes a wrong link. */
  linkSupplier: (leadId: string, supplierId: string) =>
    call<{ supplier_id: string; supplier_name?: string }>("POST", `/api/outreach/leads/${id(leadId)}/link-supplier`, { supplier_id: supplierId }),
  /** R-643: which suppliers came from Cold calls. */
  supplierLinks: () => call<{ links: SupplierLink[] }>("GET", "/api/outreach/supplier-links"),
  importSheet: (name: string, data: string, source = "") =>
    call<ImportAnswer>("POST", "/api/outreach/import", { name, data, source }),
  /** R-654: the first email, in the saved words, for the warehouses picked; each one not queued comes back with why. */
  queuePicked: (lead_ids: string[]) =>
    call<{ queued: number; left_out: number; left?: Skipped[] }>("POST", "/api/outreach/queue-all", { lead_ids }),
  preview: (lead_ids: string[], subject: string, body: string) =>
    call<{ emails: DraftEmail[]; skipped: Skipped[] }>("POST", "/api/outreach/preview", { lead_ids, subject, body }),
  bumps: (body: string) => call<{ emails: DraftEmail[]; skipped: Skipped[] }>("POST", "/api/outreach/bumps", { body }),
  queue: (emails: Pick<DraftEmail, "lead_id" | "subject" | "body" | "reply_to" | "bump">[]) =>
    call<{ queued: number; skipped: Skipped[] }>("POST", "/api/outreach/queue", { emails }),
  cancel: (queueId: string) => call<{ ok: boolean }>("POST", `/api/outreach/queue/${id(queueId)}/cancel`, {}),
  retry: (queueId: string) => call<{ ok: boolean }>("POST", `/api/outreach/queue/${id(queueId)}/retry`, {}),
  saveSettings: (s: Pick<OutreachSettings, "send_from" | "from_name" | "address_line" | "daily_cap" | "signature" | "signature_logo">) =>
    call<OutreachSettings>("POST", "/api/outreach/settings", s),
  replies: () => call<{ replies: OutreachReply[]; waiting: number }>("GET", "/api/outreach/replies"),
  markAnswered: (replyId: string) => call<{ ok: boolean }>("POST", `/api/outreach/replies/${id(replyId)}/answered`, {}),
  /** R-642: supplier leads from the website form, as an inbox. */
  supplierLeads: () => call<{ leads: SupplierLead[]; waiting: number }>("GET", "/api/outreach/supplier-leads"),
  supplierReply: (leadId: string, text: string) => call<{ ok: boolean; pump_seen_at: string }>("POST", `/api/outreach/supplier-leads/${id(leadId)}/reply`, { text }),
  supplierAnswered: (leadId: string) => call<{ ok: boolean }>("POST", `/api/outreach/supplier-leads/${id(leadId)}/answered`, {}),
  settings: () => call<OutreachSettings>("GET", "/api/outreach/settings"),
  /** R-642: the reply signature and logo alone, without touching the cold email settings. */
  saveSignature: (signature: string, signature_logo: string) => call<OutreachSettings>("POST", "/api/outreach/signature", { signature, signature_logo }),
  /** R-638: queue his reply; the sending computer sends it within a minute, with his signature and logo. */
  reply: (replyId: string, text: string) => call<{ ok: boolean; pump_seen_at: string }>("POST", `/api/outreach/replies/${id(replyId)}/reply`, { text }),
  texted: (leadId: string, texted: boolean) => call<{ texted: boolean }>("POST", `/api/outreach/leads/${id(leadId)}/texted`, { texted }),
  /** R-674: mark warehouses as reached out to some other way, or take the mark back. */
  attempted: (lead_ids: string[], attempted: boolean) =>
    call<{ attempted: boolean; marked: number }>("POST", "/api/outreach/attempted", { lead_ids, attempted }),
  /** R-694: the warehouses picked as a call sheet with a Done tick box per row, saved at `path`; answers the rows. */
  exportSheet: (lead_ids: string[], path: string) => invoke<number>("outreach_export", { leadIds: lead_ids, path }),
  check: (leadId: string, key: string, done: boolean) => call<{ checks: Checks }>("POST", `/api/outreach/leads/${id(leadId)}/check`, { key, done }),
  renameList: (from: string, to: string) => call<{ renamed: number }>("POST", "/api/outreach/lists/rename", { from, to }),
  map: () => call<MapAnswer>("GET", "/api/outreach/map"),
  analytics: (days?: number, list?: string) => {
    const qs = new URLSearchParams();
    if (days && days > 0) qs.set("days", String(days));
    if (list) qs.set("list", list);
    const q = qs.toString();
    return call<OutreachAnalytics>("GET", q ? `/api/outreach/analytics?${q}` : "/api/outreach/analytics");
  },
  classifyBackfill: (limit = 40) =>
    call<{ classified_ai: number; classified_rules: number; flagged_blocked: number; remaining: number }>(
      "POST", "/api/outreach/classify-backfill", { limit },
    ),
  overrideClassify: (replyId: string, meaningful: boolean, category?: string) =>
    call<{ ok: boolean; meaningful: boolean; category: string }>(
      "POST", `/api/outreach/replies/${id(replyId)}/classify`, { meaningful, category: category ?? "" },
    ),
  shareWithLogistics: (opts: { share_all_no_email?: boolean; lead_ids?: string[]; shared: boolean }) =>
    call<{ ok: boolean; shared: boolean; updated: number }>("POST", "/api/outreach/logistics-share", opts),
  pump: () => invoke<PumpState>("outreach_pump_get"),
  setPump: (on: boolean) => invoke<void>("outreach_pump_set", { on }),
};

const logCall = <T>(method: "GET" | "POST", path: string, body?: unknown) =>
  invoke<T>("logistics_request", { method, path, body: body ?? null });

/** Org-gated (org_default) logistics team access to shared no-email cold-call leads and call script. */
export const logisticsColdCalls = {
  list: () => logCall<LogisticsColdCallsResponse>("GET", "/api/logistics/cold-calls"),
  update: (
    leadId: string,
    payload: { reached: boolean; outcome?: string; notes?: string; status?: string; next_touch?: string },
  ) => logCall<{ ok: boolean; status: LeadStatus; called_at: string }>("POST", `/api/logistics/cold-calls/${id(leadId)}/update`, payload),
};

/** "Due today", "Due since Tue, Oct 20", "Next Fri, Oct 23", or "" with no date. */
export function nextLine(next: string, today: string): string {
  if (!next) return "";
  if (next === today) return "Due today";
  return (next < today ? "Due since " : "Next ") + dayLabel(next);
}

export function dayLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

// ── R-581: lists, filters, the map's colours, what they said ──

/** Where a warehouse stands on the map and in the legend, furthest first.
 *  Bland gray = no response; vivid colors = active replies, stock, converted, or bounced/blocked. */
export type Stage = "stop" | "bounced" | "converted" | "supplier" | "has_goods" | "replied" | "emailed" | "waiting" | "not_emailed";
export const STAGES: [Stage, string, string][] = [
  ["emailed", "No response", "--c-muted"],
  ["not_emailed", "Not emailed", "--c-line-3"],
  ["waiting", "Queued", "--c-warning"],
  ["replied", "Replied", "--c-accent"],
  ["has_goods", "Has goods", "--c-step-now"],
  ["supplier", "Supplier", "--c-ink"],
  ["converted", "Converted", "--c-success"],
  ["bounced", "Bounced / Blocked", "--c-danger"],
  ["stop", "Do not contact", "--c-danger"],
];

export function isBouncedOrBlocked(l: Lead): boolean {
  return l.delivery_status === "bounced" || l.delivery_status === "blocked" || (l.failed ?? 0) > 0;
}

export function stageOf(l: Lead): Stage {
  if (l.status === "do_not_contact") return "stop";
  if (l.status === "converted") return "converted";
  if (l.status === "supplier") return "supplier";
  if (l.status === "has_goods") return "has_goods";
  if (l.delivery_status === "bounced" || l.delivery_status === "blocked") return "bounced";
  if (l.replied) return "replied";
  if (l.emailed) return "emailed";
  return l.queued ? "waiting" : "not_emailed";
}

/** R-654: where a warehouse stands with the first email. One rule on the server makes it, and Queue takes from it,
 *  so the count of not emailed is the number that gets queued. */
export type MailStage = "not_emailed" | "waiting" | "sent" | "replied" | "failed" | "left_out";
/** The counts across the top, in the order an email moves. */
export const MAIL: [MailStage, string][] = [
  ["not_emailed", "Not emailed"], ["waiting", "Waiting to send"], ["sent", "Sent"], ["replied", "Replied"], ["failed", "Failed"], ["left_out", "Left out"],
];
/** The server's word, or the nearest from what a server before deploy-330 sends. */
export function mailOf(l: Lead): MailStage {
  if (l.mail) return l.mail;
  if (l.replied) return "replied";
  if (l.emailed) return "sent";
  if (l.queued) return "waiting";
  if (l.failed) return "failed";
  return l.email && (l.status === "new" || l.status === "called") ? "not_emailed" : "left_out";
}
/** The two lines in a warehouse's email column: what happened, then when or why. */
export function mailLines(l: Lead): [string, string] {
  const day = (iso: string | undefined) => {
    const t = iso ? new Date(iso) : null;
    return t && !isNaN(t.getTime()) ? t.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
  };
  switch (mailOf(l)) {
    case "waiting": return ["Waiting to send", l.goes ? `Goes ${l.goes}` : ""];
    case "sent": return ["Sent", day(l.first_email_at)];
    case "replied": return ["Replied", day(l.said?.kind === "reply" ? l.said.at : undefined)];
    case "failed": return ["Failed to send", "Open it to try again"];
    case "left_out": return ["Left out", l.mail_why || (l.email ? "" : "No email address")];
    default: return ["Not emailed", ""];
  }
}

/** R-671: the waiting first emails by the day they go, soonest first, from the server's word for each ("today",
 *  "tomorrow", "Nov 18"). `day` is "Today", "Tomorrow" or the weekday; `date` is "Nov 18". */
export function rollout(leads: Lead[], now: Date = new Date()): { day: string; date: string; n: number }[] {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = (w: string): number => {
    if (w === "today") return base;
    if (w === "tomorrow") return base + 864e5;
    const d = new Date(`${w} ${now.getFullYear()}`);
    if (isNaN(d.getTime())) return NaN;
    // "Jan 2" seen in late December is next year.
    if (d.getTime() < base - 30 * 864e5) d.setFullYear(d.getFullYear() + 1);
    return d.getTime();
  };
  const by = new Map<number, number>();
  for (const l of leads) {
    if (mailOf(l) !== "waiting" || !l.goes) continue;
    const t = at(l.goes);
    if (!isNaN(t)) by.set(t, (by.get(t) ?? 0) + 1);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([t, n]) => {
    const d = new Date(t);
    return {
      day: t === base ? "Today" : t === base + 864e5 ? "Tomorrow" : d.toLocaleDateString("en-US", { weekday: "short" }),
      date: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      n,
    };
  });
}

/** R-674: a warehouse with no email address to write to. */
export const noEmail = (l: Lead) => !(l.email ?? "").trim();
/** R-674: how a warehouse with no email was reached out to, or "" when it was not yet: marked attempted, texted,
 *  or any status past New (a logged call moves it to Called). */
export function attemptLine(l: Lead): string {
  const day = (iso: string) => { const t = new Date(iso); return isNaN(t.getTime()) ? "" : t.toLocaleDateString("en-US", { month: "short", day: "numeric" }); };
  if (l.attempted) return `Attempted ${day(l.attempted.at)}`.trim();
  if (l.texted) return `Texted ${day(l.texted.at)}`.trim();
  if (l.status !== "new") return STATUS_LABEL[l.status] ?? "Attempted";
  return "";
}

/** The chips beside the search: the calling ones. The email counts across the top filter by `mail`. */
export const REACH: [string, string][] = [["due", "Due today"], ["no_reply", "No reply yet"], ["texted", "Texted"]];
export function inReach(l: Lead, f: string): boolean {
  if (MAIL.some(([m]) => m === f)) return mailOf(l) === f;
  switch (f) {
    case "due": return !!l.due;
    case "no_reply": return !!l.no_reply;
    case "texted": return !!l.texted;
    default: return true;
  }
}

/** The line under a warehouse saying what they said, or what the last call or note was. "" with nothing. */
export function saidLine(s: Said | null | undefined): string {
  if (!s) return "";
  if (s.kind === "reply") return s.text ? `They said: ${s.text}` : "They replied";
  if (s.kind === "call") return `Call: ${OUTCOME_LABEL[s.outcome] ?? s.outcome}${s.text ? `. ${s.text}` : ""}`;
  return `Note: ${s.text}`;
}

/** "Emailed Oct 20", "Emailed" (set by hand, no email on record), or "Not emailed". */
export function emailedLine(l: Lead): string {
  if (!l.emailed) return "Not emailed";
  const t = l.first_email_at ? new Date(l.first_email_at) : null;
  return t && !isNaN(t.getTime()) ? `Emailed ${t.toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Emailed";
}

/** Pins of one city sit on one point: spread them in a small ring so each can be clicked. */
export function spread(pins: MapPin[]): MapPin[] {
  const seen = new Map<string, number>();
  return pins.map((p) => {
    const k = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    if (n === 0) return p;
    const a = n * 2.4, r = 0.012 * Math.sqrt(n);
    return { ...p, lat: p.lat + r * Math.sin(a), lng: p.lng + r * Math.cos(a) };
  });
}
