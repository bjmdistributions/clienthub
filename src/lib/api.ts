import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { shareReads } from "./shareReads";
import { localDay } from "./format";
import { queryText } from "./logisticsCarriers";
import { bolPdfPath } from "./logisticsBols";
import type { ImportResult, LayoutInput, Mapping, SheetRead, WarehouseInput, WarehouseItem, WarehouseLayout, WhChange, WhShort } from "./warehouse";
import type { Capacity, FitRequest, FitResult, FitType, NewPallet, PalletLine, PalletSpec, WarehousePallet } from "./palletFit";
import type { CaseLine, LineEdit, LoadDetail, LoadLine, LoadSummary, ManifestRead, NewLine, PickPlan, PicturesAdded } from "./deliveries";
import type { ItemCode, Resolved } from "./receive";
import type { Floor, FloorList, FloorShape, PalletSpot } from "./floor";
import type { BuyTake } from "./buyPay";
import type { DealLegs } from "./dealLegs";

// R-701: the same read asked for at once is made once (see shareReads).
const invoke = shareReads(tauriInvoke);

// R-263: the lead-programme commands (call_requests, notifications, lead_clicks)
// are server-proxied and don't exist until Pass 2. Every wrapper below routes
// through this helper so a rejected invoke becomes an explicit unavailable
// value instead of an unhandled promise — the bubbles render "Unavailable"
// and the rest of the app keeps working.
export interface Unavailable { unavailable: true }
export type OrUnavailable<T> = T | Unavailable;
export const isUnavailable = <T,>(v: OrUnavailable<T>): v is Unavailable =>
  !!v && typeof v === "object" && (v as any).unavailable === true;
function safe<T>(p: Promise<T>): Promise<OrUnavailable<T>> {
  return p.catch(() => ({ unavailable: true }) as Unavailable);
}

// ===== Types =====
export interface Note {
  id: string;
  body: string;
  color: string;
  pinned: boolean;
  author: string;
  created_at: string;
  updated_at: string;
  x: number;
  y: number;
  w: number;
  h: number;
  editing_by: string;
  editing_at: string;
  urgency: string;      // 'normal' | 'high' | 'urgent'
  reviewed_at: string;  // last "still needed" confirmation; staleness measured from here
}
export interface Client {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  notes: string | null;
  billing_status: string;
  lead_status: string;
  created_at: string;
  updated_at: string;
  metadata: Record<string, any> | null;
  invoice_count: number;
  last_contact_at?: string | null;
  total_revenue: number;
  category: string | null;
  tags: string | null;
  street_address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  country: string | null;
  next_follow_up_date: string | null;
  needs_review: boolean;
  is_blacklisted: boolean;
  // Real columns (promoted from metadata). Toggle commands return the new value.
  high_value?: boolean;
  exclusive?: boolean;
  approval_status: string;
  /** True until this client has been sent ANY email; self-clears server-side on first send. */
  first_contact?: boolean;
  /** The supplier record that is the same company (R-175, migration 80). LINKED,
   *  never merged, and money is never netted across it. Optional because
   *  `get_client`'s SELECT does not return it yet — see `getPartyLink`. */
  linked_party_id?: string | null;
}

/** One end of the dual-role party link. The two records stay separate: what they
 *  pay us is revenue and what we pay them is cost, and a UI that shows one
 *  combined figure for the pair calls it POSITION, never profit. */
export interface PartyLink {
  /** The id of the record on the OTHER side of the link. */
  linked_id: string;
  linked_name: string;
  /** Which table `linked_id` lives in. */
  linked_type: "client" | "supplier";
  /** The link names a row THIS DEVICE HAS NOT PULLED YET. Migration 80 is explicit
   *  that an id we do not hold means "not linked here yet", never an error, so the
   *  backend reports it as a flag rather than failing. On this shape `linked_id`
   *  and `linked_name` are empty — there is nothing here to name — so a caller must
   *  read it as "linked, but not on this device" and never print the blank name. */
  link_pending?: boolean;
}

/** The `linked_party_payments` envelope. Only the identity half is read here: both
 *  payment lists are fetched per side through `counterpartyPayments`, which is what
 *  keeps the two sides separate and stops anything netting them. */
interface LinkedPartyEnvelope {
  linked: { ctype: "client" | "supplier"; id: string; name: string } | null;
  link_pending: boolean;
}

export interface ClientInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  notes?: string | null;
  metadata?: Record<string, any> | null;
  lead_status?: string;
  category?: string | null;
  tags?: string | null;
  street_address?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  country?: string | null;
  next_follow_up_date?: string | null;
  needs_review?: boolean;
}

export interface ClientFilter {
  category?: string;
  tiers?: string[];
  tag?: string;
  state?: string;
  stale_days?: number;
  missing?: string;
  needs_review?: boolean;
  /** Only clients who unsubscribed from email. */
  unsubscribed?: boolean;
  search?: string;
  sort_by?: string;
  /** Exact lead_status, or "active_not_dormant" for everyone who isn't dormant. */
  lead_status?: string;
  /** Filter to clients whose lead_representative / source_rep matches this name. */
  rep?: string;
  /** R-285: filter to clients whose metadata.lead_source matches this name. */
  source?: string;
}

export interface MissingInfoReport {
  missing_email: Client[];
  missing_phone: Client[];
  missing_address: Client[];
  missing_category: Client[];
  never_contacted: Client[];
  needs_review: Client[];
  total_incomplete: number;
}

export interface Newsletter {
  id: string;
  subject: string;
  body: string;
  status: string;
  recipient_count: number;
  sent_count: number;
  created_at: string;
  sent_at?: string;
}

export interface NewsletterSendError {
  client_name: string;
  error: string;
}

export interface NewsletterSendResult {
  sent: number;
  failed: number;
  skipped: number;
  errors: NewsletterSendError[];
}

export interface GlobalSearchResults {
  clients: SearchClient[];
  invoices: SearchInvoice[];
  deals: SearchDeal[];
  suppliers: SearchSupplier[];
}

export interface SearchClient { id: string; name: string; company: string | null; email: string | null; }
export interface SearchInvoice { id: string; number: string; client_name: string; }
export interface SearchDeal { id: string; title: string; client_name: string; }
export interface SearchSupplier { id: string; name: string; }

export interface ScheduledSend {
  id: string;
  newsletter_id: string;
  subject: string;
  body: string;
  attachment_path: string | null;
  scheduled_at: string;
  interval_seconds: number;
  total_recipients: number;
  recipients_json: string;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  status: "pending" | "running" | "completed" | "cancelled" | "failed";
  error: string | null;
  created_at: string;
}

export interface ScheduledSendProgress {
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  total_recipients: number;
  status: string;
}

// R-586/R-587: a bank transaction that is not in the ledger exactly as the bank states it.
export type BankDeclinedReason = "copy" | "held_reference" | "change_unknown" | "statement_feed_twin" | "feed_statement_twin" | "missing" | "differs" | "not_at_bank";
export type BankDeclinedAction = "import" | "import_anyway" | "copy" | "use_bank" | "keep" | "remove" | "remove_unlink" | "reopen";
/** R-590: the ledger row Import found that already is this payment. */
export interface BankAlready { id: string; account_id: string; posted_at: string; description: string; count: number; bank_same: number }
/** R-590: one account this computer's bank links serve, and which computer feeds the books with it. */
export interface BankFeedAccount { key: string; label: string; here: boolean; set: boolean; owner_name: string; last_pull: string | null }
export interface BankDeclined {
  id: string;
  txn_id: string;
  source: "plaid" | "statement";
  reason: BankDeclinedReason;
  account_id: string;
  posted_at: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  matched: string[];
  /** R-701: the rows in the books this question is about (open rows only). */
  in_books?: { id: string; account_id: string; posted_at: string; amount: number; direction: string; description: string; category: string; booked: boolean; pending: boolean; retracted: boolean }[];
  bank: {
    posted_at?: string; amount?: number; direction?: string; description?: string; removed_before?: boolean;
    fields?: ("date" | "amount" | "direction" | "memo")[];
    ledger?: { posted_at: string; amount: number; direction: string; description: string };
  };
  status: "open" | "imported" | "copy" | "fixed" | "kept" | "removed" | "same_pending" | "same_posted" | "not_business";
  resolved_by: string;
  resolved_at: string;
  created_at: string;
}
export interface BankCheckAccount { account: string; posted: number; exact: number; not_exact: number; from_statement: number; /** R-670: every posted transaction is in the books exactly, with nothing extra. */ clean?: boolean }
export interface BankCheck {
  checked_at: string;
  accounts: BankCheckAccount[];
  missing: number;
  differs: number;
  not_at_bank: number;
  new_rows: number;
  closed: number;
  errors: { institution: string; error: string }[];
  /** R-670: what the run put right by itself. */
  fixed?: { imported: number; amended: number; removed: number; moved: number; two_payments: number; copies: number; agreed: number };
}
export interface BankDeclinedList { rows: BankDeclined[]; check: BankCheck | null }

export interface Me {
  id: string;
  email: string;
  display_name: string;
  role_id: string;
  role_name: string;
  permissions: string[];
  is_admin: boolean;
  avatar?: string;
  title?: string;
  phone?: string;
}
export interface StaffMember {
  id: string;
  email: string;
  display_name: string;
  role_id: string;
  role_name: string | null;
  status: string;
  commission_pct: number;
  hide_pay_cuts: boolean;
  avatar?: string;
  title?: string;
  phone?: string;
  created_at?: string | null;
}
export interface RoleDef {
  id: string;
  name: string;
  permissions: string[];
  is_system: boolean;
}
export interface InviteRow {
  token: string;
  role_id: string;
  role_name: string | null;
  email: string | null;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}
export interface ApprovalRequest {
  id: string;
  kind: string;
  entity_id: string | null;
  summary: string;
  requested_by_name: string | null;
  created_at: string;
}
// R-263 data contract (see R263-LEAD-PROGRAMME-PLAN-2026-09-10.md). Server is
// the system of record; desktop commands proxy to it the way get_load_inbox does.
export interface CallRequest {
  id: string;
  org_id: string;
  client_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  best_time: string | null;
  questions: string | null;
  status: "pending" | "confirmed" | "cancelled" | "declined";
  scheduled_at: string | null;
  confirmed_at: string | null;
  confirmation_sent_via: string | null;
  archived: boolean;
  created_at: string;
  updated_at: string;
  /** R-594: asked for urgently by the caller (website tick) or marked so by staff. Absent from a server that predates it. */
  urgent?: boolean;
  /** "caller" or the staff member's name. */
  urgent_by?: string | null;
}
export interface LeadNotification {
  id: string;
  org_id: string;
  /** R-460: the last eight are the team's logistics and bill notices (see lib/notices.ts). */
  kind: "supply_lead" | "supplier_profile" | "call_request" | "call_urgent" | "system"
    | "logistics_quote" | "carrier_due" | "carrier_overdue" | "bill_due" | "bill_overdue" | "bill_paid" | "logistics_pay_due" | "logistics_bol"
    // R-681: a payment that looks like a bill (title "Is this a bill?"), asked about on Bills.
    | "bill_found"
    // R-493: a new bank row a Plaid sync brought in (title "New deposit" or "New charge", body the amount).
    | "bank_txn"
    // R-496: a deal was completed (title "Deal completed", payload carries the deal and its invoice number).
    | "deal_complete"
    // R-709: the team passed another hundred completed deals (title "300 deals closed", payload carries the number).
    | "deal_milestone"
    | "plan_due"
    | "plan_assigned";
  title: string;
  body: string;
  payload_json: string | null;
  entity_id: string | null;
  status: "unread" | "acknowledged";
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  created_at: string;
  /** R-477: what the notice is about, in plain words (the bill, the carrier and load, the supplier). Absent from an older server. */
  subject?: string | null;
  /** R-477: the day it is about (a bill's due day, a carrier's pay day, a pay date) as YYYY-MM-DD, or "". Absent from an older server. */
  due_day?: string | null;
}
export interface LeadClick {
  id: string;
  org_id: string;
  kind: "whatsapp";
  lot_id: string | null;
  lot_name: string | null;
  source_host: string | null;
  created_at: string;
  day: string;
}
export interface LeadDashboardStats {
  pending_requests: number;
  next_call: { id: string; name: string; scheduled_at: string } | null;
  pending_calls: number;
  organic_leads: { total: number; last_30d: number; today: number };
  unacknowledged: Record<string, number>;
}
// ===== Show packing (R-271/R-272) =====
// `shows`/`show_items`/`show_buyers`/`show_sales` live on the SERVER only (never
// synced — see the Leads section above for the identical shape). Every call goes
// through the one `show_packing_request` proxy command below.
export interface Show {
  id: string;
  org_id: string;
  name: string;
  show_date: string;
  status: "prep" | "live" | "done";
  fee_pct: number;
  processing_pct: number;
  processing_fixed: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
}
/** A show list row: the show plus the counts the list view needs. */
export interface ShowListRow extends Show {
  items: number;
  sold: number;
  giveaways: number;
  buyers: number;
  gross: number;
}
export interface ShowItem {
  id: string;
  org_id: string;
  show_id: string;
  item_number: number;
  title: string;
  source_lot_id: string | null;
  unit_cost: number;
  start_price: number | null;
  status: "pending" | "sold" | "giveaway" | "unsold" | "removed";
  buyer: string | null;
  bin_number: number | null;
  sale_price: number | null;
  sold_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface ShowBuyer {
  id: string;
  org_id: string;
  show_id: string;
  username: string;
  display_name: string;
  bin_number: number;
  created_at: string;
}
export interface ShowSaleRow {
  id: string;
  org_id: string;
  show_id: string;
  order_id: string;
  item_number: number | null;
  listing_title: string;
  buyer: string;
  sale_price: number;
  fees: number | null;
  match_status: "matched" | "price_diff" | "buyer_diff" | "no_item" | "not_recorded";
  imported_at: string;
}
export interface ShowPnl {
  gross: number;
  fees: number;
  fees_source: "imported" | "estimated";
  cost: number;
  net: number;
  sold: number;
  giveaways: number;
  // Server may name the not-yet-sold count either way — read defensively.
  pending?: number;
  unsold?: number;
  buyers: number;
  avg_sale: number;
}
export interface ShowDetail {
  show: Show;
  items: ShowItem[];
  buyers: ShowBuyer[];
  last_sale: ShowItem | null;
  pnl: ShowPnl;
  sales_imported: number;
  mismatches: ShowSaleRow[];
}
export interface ShowAddonConfig {
  fee_pct: number;
  processing_pct: number;
  processing_fixed: number;
}
export interface ShowAddonState {
  entitled: boolean;
  enabled: boolean;
  config: ShowAddonConfig;
}
export interface ShowSellResult {
  item: ShowItem;
  buyer: { username: string; display_name: string; bin_number: number; is_new: boolean } | null;
  next_item: ShowItem | null;
}
export interface ShowImportResult {
  imported: number;
  matched: number;
  mismatches: ShowSaleRow[];
}
export interface FormField {
  id: string;
  type: string; // name | email | phone | company | text | textarea | select | checkbox | date
  label: string;
  required: boolean;
  placeholder?: string;
  options?: string[];
  map?: string; // canonical target: "name"|"email"|"phone"|"company"|"notes"|"cf:<key>"|"" (store as answer)
}
export interface FormDef {
  id: string;
  name: string;
  title: string;
  intro: string;
  fields_json: string;
  active: boolean;
  created_at: string;
  updated_at: string;
  collects: "clients" | "suppliers";
}
export interface CheckupSession {
  id: string;
  name: string;
  owner_name: string | null;
  status: string;
  created_at: string;
  total: number;
  done: number;
}
export interface CheckupItem {
  id: string;
  client_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** 0 = to reach out, 1 = reached out, 2 = done */
  stage: number;
  note: string;
  reached_out_at: string | null;
}
export interface CheckupDetail {
  id: string;
  name: string;
  status: string;
  items: CheckupItem[];
}

export interface NewsletterSchedule {
  id: string;
  name: string;
  subject: string;
  body: string;
  recipient_filter: string;
  interval_type: string;
  interval_value: number;
  send_hour: number;
  next_run_at: string;
  last_run_at: string | null;
  active: number;
  created_at: string;
  /** 0 = Monday … 6 = Sunday (weekly only), -1 = not pinned. Hour and minute are Central time. */
  send_weekday: number;
  send_minute: number;
  /** 0 = the whole list at once; otherwise recipients released per hour. */
  batch_per_hour: number;
}

export interface Category {
  id: string;
  label: string;
  sort_order: number;
  parent_id?: string | null;
}

export interface CategoryInput {
  label: string;
  parent_id?: string | null;
}

export interface SheetSyncConfig {
  id: number;
  sheet_url: string | null;
  name_col: string;
  first_name_col: string;
  last_name_col: string;
  email_col: string;
  phone_col: string;
  company_col: string;
  category_col: string;
  lead_status_col: string;
  notes_col: string;
  skip_header_rows: number;
  last_synced_at: string | null;
  last_synced_count: number;
  field_mapping_json: string | null;
  /** When true, approving a lead appends a row to the connected sheet. */
  writeback_enabled: boolean;
}

/** Live status of the approved-lead → sheet write-back (Settings status banner). */
export interface SheetWritebackStatus {
  enabled: boolean;
  sheet_configured: boolean;
  google_connected: boolean;
  active: boolean;
  state: "active" | "disabled" | "no_sheet" | "not_connected";
  message: string;
}

export interface CustomField {
  id: string;
  field_key: string;
  label: string;
  field_type: string;
  options_json: string | null;
  sort_order: number;
  created_at: string;
}

export interface SheetHeader {
  column_letter: string;
  header_text: string;
}

export interface SheetSyncResult {
  new_clients: number;
  skipped_duplicates: number;
  errors: string[];
}

export interface SheetSyncLogEntry {
  id: string;
  synced_at: string;
  new_clients: number;
  skipped_duplicates: number;
  errors: string | null;
}

export interface Interaction {
  id: string;
  client_id: string;
  kind: string;
  subject: string | null;
  body: string | null;
  created_at: string;
  /** Who logged it. `interactions.user_name` has existed since migration 25 and
   *  the desktop writer fills it in, but the desktop READ path never selected it,
   *  so every row on a profile showed no author (R-152-c). The server half shipped
   *  in v0.16.1. Optional here because a build whose `list_interactions` has not
   *  been updated yet simply omits the field — it must read as "not known", never
   *  as an error. Add `user_name` to the `Interaction` struct and to the SELECT in
   *  `commands.rs::list_interactions` and every row fills in. */
  user_name?: string | null;
}

export interface LineItem {
  description: string;
  qty: number;
  rate: number;
  amount: number;
}

export interface Invoice {
  id: string;
  client_id: string;
  number: string;
  issue_date: string;
  due_date: string;
  line_items_json: string;
  subtotal: number;
  tax: number;
  total: number;
  status: string;
  pdf_path: string | null;
  sent_at: string | null;
  notes?: string;
  cost_items_json: string | null;
  total_cost: number | null;
  profit: number | null;
  margin: number | null;
  carrier: string | null;
  tracking_number: string | null;
  shipping_charged: number | null;
  pickup_date: string | null;
  delivery_date: string | null;
  is_complete: boolean;
  deal_flow_id?: string | null;
  deal_flow_stage?: string | null;
  voided?: boolean;
  /** Return-policy wording this invoice was sent under (R-162), frozen at creation.
   *  Empty/absent means no clause was sent — never falls back to the current default. */
  return_policy?: string | null;
}

export interface ShippingInfo {
  carrier?: string;
  tracking_number?: string;
  shipping_charged?: number;
  pickup_date?: string;
  delivery_date?: string;
  is_complete: boolean;
}

export interface CostItem {
  description: string;
  amount: number;
}

export interface DealCostItem {
  description: string;
  amount: number;
  supplier_name?: string;
}

export interface InvoiceNumberingConfig {
  prefix: string;
  next_number: number;
  padding: number;
  preview: string;
}

export interface Payment {
  id: string;
  invoice_id: string;
  amount: number;
  currency: string;
  status: string;
  payment_method: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  stripe_customer_id: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface StripeConfigStatus {
  configured: boolean;
  publishable_key_present: boolean;
  secret_key_present: boolean;
  webhook_secret_present: boolean;
}

export interface SupplierNameSuggestion {
  supplier_name: string;
  count: number;
}

export interface Deal {
  id: string;
  client_id: string;
  title: string;
  stage: 'lead' | 'quoted' | 'negotiating' | 'won' | 'lost';
  line_items_json: string;
  supplier_costs_json: string;
  shipping_cost: number;
  other_costs: number;
  asking_price: number;
  payment_terms?: string;
  notes?: string;
  expected_close_date?: string;
  created_at: string;
  updated_at: string;
  won_at?: string;
  lost_at?: string;
  lost_reason?: string;
  converted_invoice_id?: string;
  metadata?: string;
}

export interface DealInput {
  client_id: string;
  title: string;
  stage?: string;
  line_items: LineItem[];
  supplier_costs: DealCostItem[];
  shipping_cost?: number;
  other_costs?: number;
  asking_price?: number;
  payment_terms?: string;
  notes?: string;
  expected_close_date?: string;
}

// ── Receivables (AR) — aged by invoice due date, deal-aware ──
export interface ReceivablesSummary {
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  total: number;
  open_count: number;
  due_soon: number;
}
export interface ARClient {
  client_id: string;
  client_name: string;
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  total: number;
  oldest_days: number;
}
/** One open receivable (invoice). `deal_flow_id` set → drill-down to the deal. */
export interface ARItem {
  invoice_id: string;
  invoice_number: string;
  deal_flow_id: string | null;
  client_id: string;
  client_name: string;
  amount: number;
  due_date: string;
  days_overdue: number;
  bucket: string;
  /** true = deal past the speculative stage; false = speculative early invoice. */
  committed: boolean;
  deal_flow_stage: string | null;
}
export interface ReceivablesAging {
  summary: ReceivablesSummary;
  by_client: ARClient[];
  items: ARItem[];
}

// ── Payables (AP) — what you owe suppliers/freight/wires, deal-aware ──
export interface PayablesSummary {
  d0_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  total: number;
  open_count: number;
}
export interface PayableSupplier {
  payee: string;
  d0_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  total: number;
  oldest_days: number;
  /** R-315: true when every line in this group is Jack's own cost, not supplier
   *  money — the "Your own costs" group is always this; a real payee group can be
   *  too if none of its lines are billed by a supplier. */
  own_cost?: boolean;
}
/** One open payable (a deal cost). Surfaces which customer/deal it's for. */
export interface APItem {
  deal_flow_id: string;
  invoice_id: string | null;
  invoice_number: string | null;
  payee: string;
  amount: number;
  client_id: string | null;
  client_name: string | null;
  anchor_date: string;
  days: number;
  bucket: string;
  /** true = deal past the speculative stage; false = speculative early payable. */
  committed: boolean;
  deal_flow_stage: string | null;
  /** R-315: not owed to the supplier — Jack's own cost (freight/wire/other he pays
   *  himself, not billed by the supplier). */
  own_cost?: boolean;
  /** R-400: 'shipping' for a live unpaid freight booking with a quote. It has no supplier
   *  payment behind it, so nothing here can mark it paid: the amount paid is typed on the
   *  booking. Every other item carries no kind. */
  kind?: "shipping";
  booking_id?: string;
  /** R-460: on a shipping row, the truck's load number (LD-0012), "" before numbering. */
  load_number?: string;
}
export interface PayablesAging {
  summary: PayablesSummary;
  by_payee: PayableSupplier[];
  items: APItem[];
}

export interface SupplierPayment {
  id: string;
  supplier_name: string;
  supplier_id?: string | null;
  amount: number;
  original_amount?: number | null;
  price_changed?: boolean;
  quantity?: number | null;
  unit_price?: number | null;
  method?: string | null;
  notes?: string | null;
  paid: boolean;
  paid_at?: string | null;
  /** Cost type: supplier (default) | freight | wire_in | wire_out | other. */
  category?: string | null;
  /** "Didn't pay — kept it": excluded from cost/profit. Distinct from `paid`. */
  kept?: boolean;
  /** R-315: for a non-"supplier" line, whether the supplier actually billed this
   *  cost. Off by default — a freight/wire/other line reads as Jack's own cost
   *  until he flips this. See `owed_to_supplier` on the desktop. */
  supplier_billed?: boolean;
  /** R-324: present only on a `partner` line — how the cut was worked out. */
  split?: PartnerSplit | null;
}

/** R-324: a partner's cut is a share of the spread over the cost he was SHOWN, which
 *  is not always the cost actually paid. The four inputs travel with the line so the
 *  screen can say which cost the split was taken on, and so the backend can re-derive
 *  the amount rather than trusting one sent from here. */
export interface PartnerSplit {
  units: number;
  sale_unit_price: number;
  /** The per-unit cost the partner was shown. The split is taken on this. */
  basis_unit_cost: number;
  share_pct: number;
}

export interface SupplierPaymentInput {
  supplier_name: string;
  supplier_id?: string | null;
  amount: number;
  quantity?: number | null;
  unit_price?: number | null;
  method?: string | null;
  notes?: string | null;
  category?: string | null;
  /** Omitted on an update keeps the line's stored value (R-511 FD-08). */
  supplier_billed?: boolean;
  /** R-324. When set, the backend computes `amount` from it and ignores the one sent. Omitted on an update keeps the stored split. */
  split?: PartnerSplit | null;
}

export interface PaymentReceivedInput {
  amount: number;
  method?: string | null;
  notes?: string | null;
  received_at?: string | null;
}

export interface Supplier {
  id: string;
  name: string;
  contact_name?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  payment_method?: string | null;
  payment_details?: string | null;
  payment_terms?: string | null;
  typical_lead_time?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  archived: boolean;
  total_paid: number;
  deal_count: number;
  last_deal_date?: string | null;
  /** Most recent email to or from this supplier (R-239). Distinct from last_deal_date,
   *  which counts COMPLETED deals only. */
  last_contact?: string | null;
  /** 'email_in' or 'email_out' — which direction that most recent contact was. */
  last_contact_kind?: string | null;
  /** R-830: other emails and phones for the same supplier. */
  more_emails?: string[];
  more_phones?: string[];
  avg_deal_amount: number;
  total_profit: number;    // profit on their deals, apportioned by their share of the payments
  total_revenue: number;   // apportioned the same way — 0 means "no revenue recorded", not "0%"
  /** The client record that is the same company (R-175, migration 80). See
   *  `PartyLink` — linked, never merged, never netted. */
  linked_party_id?: string | null;
}

export interface SupplierInput {
  name: string;
  contact_name?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  payment_method?: string | null;
  payment_details?: string | null;
  payment_terms?: string | null;
  typical_lead_time?: string | null;
  notes?: string | null;
  /** R-830: the other emails and phones. Left out means untouched. */
  more_emails?: string[];
  more_phones?: string[];
}

export interface SupplierPriceEntry {
  id: string;
  supplier_id: string;
  item_description: string;
  price: number;
  quantity?: number | null;
  recorded_at: string;
  deal_flow_id?: string | null;
  notes?: string | null;
}

export interface PriceAlert {
  supplier_id: string;
  supplier_name: string;
  item_description: string;
  previous_price: number;
  current_price: number;
  change_pct: number;
  deal_flow_id: string;
}

export interface SupplierNode {
  supplier_payment_id: string;
  supplier_id?: string | null;
  supplier_name: string;
  amount: number;
  original_amount?: number | null;
  price_changed: boolean;
  quantity?: number | null;
  unit_price?: number | null;
  paid: boolean;
  paid_at?: string | null;
  method?: string | null;
  notes?: string | null;
  supplier_contact?: string | null;
  supplier_email?: string | null;
  supplier_phone?: string | null;
  payment_method?: string | null;
  payment_details?: string | null;
}

export interface DealFlowNodeMap {
  deal_flow_id: string;
  invoice_number: string;
  client_name: string;
  client_email?: string | null;
  invoice_total: number;
  stage: string;
  payment_received?: number | null;
  supplier_nodes: SupplierNode[];
  net_profit: number;
  profit_jack: number;
  profit_ben: number;
  profit_business: number;
  is_loss: boolean;
  price_alerts: PriceAlert[];
}

export interface CompleteDealResult {
  profit: number;
  is_loss: boolean;
  warning?: string | null;
}

export interface ProfitSplit {
  business_pct: number;
  jack_pct: number;
  ben_pct: number;
  jack_name: string;
  ben_name: string;
}

/** A configured payout recipient. Empty recipient list = payouts not set up. */
export interface PayoutShare {
  name: string;
  pct: number;
  is_business: boolean;
}

// ===== Commission ledger (R-577) =====
// The ledger lives on the server: what each person earned from each deal (booked once, then only
// differences, each saying why) and what they were paid. The desktop does no payout math here; it
// shows what /api/payouts answers, through `payouts_request`.
export type PayeeKind = "rep" | "logistics" | "owner" | "business";
export type PayType = "profit_pct" | "gross_pct" | "fixed";
/** One payee's line on a deal, as the server's engine works it out. `amount` is what they get;
 *  `computed` is the rule's figure, shown beside a typed amount. */
export interface PayoutLine {
  kind: PayeeKind;
  payee_id: string;
  name: string;
  /** The rule in words ("10% of profit"), null for an owner. */
  rule: string | null;
  applied: { pay_type: PayType; value: number } | null;
  share_pct: number | null;
  split_kind: string | null;
  basis: number;
  computed: number;
  amount: number;
  typed: boolean;
  /** Logistics pay not settled yet (shown as pending, $0 for now). */
  pending: boolean;
}
/** GET /api/payouts/deals/:id. `projected`: the deal does not count yet, so the lines are what
 *  today's rules would pay. `booked`: what the ledger holds per payee. */
export interface DealPayoutView {
  deal_flow_id: string;
  stage: string;
  counted: boolean;
  projected: boolean;
  payout: { gross: number; net: number; pool: number; lines: PayoutLine[]; unallocated: number } | null;
  booked: { kind: PayeeKind; payee_id: string; name: string; amount: number }[];
  reps: { rep_id: string; name: string; share_pct: number }[];
  reps_paid: boolean;
  problem: string | null;
}
/** One person on the Payouts screen. `before_ledger`: what they earned before the ledger started
 *  and was not paid in it, what Settle would count as paid. */
export interface PayoutPerson {
  kind: PayeeKind;
  payee_id: string;
  name: string;
  earned: number;
  paid: number;
  balance: number;
  deals: number;
  before_ledger: number;
}
export interface PayoutPersonLine {
  id: string;
  deal_flow_id: string;
  invoice_number: string;
  client: string;
  /** earned: booked when the deal completed; backfilled: a deal from before the ledger, worked out
   *  afterwards; adjusted: a later change, `note` says why. */
  reason: "earned" | "backfilled" | "adjusted";
  note: string;
  on_day: string;
  amount: number;
  kind: PayeeKind;
  name: string;
  rule: string | null;
  share_pct: number | null;
  basis: number | null;
  computed: number | null;
  typed: boolean;
}
export interface PayoutPayment {
  id: string;
  amount: number;
  paid_on: string;
  /** "settled" marks Settle everything before the ledger. */
  method: string;
  note: string;
  undone: boolean;
  recorded_by: string;
  kind: PayeeKind;
}
export interface PayoutPersonDetail extends PayoutPerson {
  lines: PayoutPersonLine[];
  payments: PayoutPayment[];
  problems?: { deal_flow_id?: string; error?: string }[];
}
export interface PayRulePerson {
  staff_id: string;
  name: string;
  logistics_only: boolean;
  hide_pay_figures: boolean;
  rule_now: { pay_type: PayType; value: number; label: string } | null;
  rules: { from_day: string; pay_type: PayType; value: number; label: string }[];
}
/** An owner split entry as saved. `id` is what the ledger knows the entry by; a rename keeps it. */
export interface SplitShare { id?: string; name: string; pct: number; is_business: boolean; kind?: string }

function payoutsRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  return invoke<T>("payouts_request", { method, path, body: body ?? null });
}
const enc = encodeURIComponent;

/** A recipient's cut across the brief periods (empty list when unconfigured). */
/** R-618: one connected account on Balances and tax (`bank_balances`). A card's balance is what is owed. */
export interface BankBalance {
  key: string;
  institution: string;
  name: string;
  mask: string;
  type: string;
  subtype: string;
  balance: number;
  available: number | null;
  label: string;
  /** The books check: how far the ledger is from the bank on this account; null when it is not checked. */
  drift: number | null;
  ledger_rows: number;
  /** R-659: a card's credit limit, when the bank gives one. */
  limit?: number | null;
  /** R-659: the bank link the account came through (keys `bankBranding`). */
  item?: string;
  /** R-678: its bank wants a sign-in, or stopped sharing this account (Fix connection under Setup). */
  needs_fix?: boolean;
  /** R-688: Check against bank has read the bank's list for this account in the state it is in now. */
  checked?: boolean | null;
  /** R-688: the computer that feeds and checks this account, when it is not this one (then `drift` is null). */
  checked_on?: string | null;
  /** R-779: when that computer last pulled the account from the bank. */
  checked_on_at?: string | null;
  /** R-779: transactions a computer of his has seen at the bank that are not in the books yet (five at most). */
  waiting?: import("./bankWaiting").BankWaiting[];
  /** R-779: how many of them there are in all. */
  waiting_count?: number;
  /** R-701: the latest saved proof against the bank's own list, when this computer made one. */
  proof?: import("./bankProof").BankProof | null;
}

/** R-678: how he has set an account's card to look, by account key; a missing field is the bank's own. */
export interface AccountLook { color?: string; logo?: string; site?: string; /** R-683: a preset card finish id; "plain" is his own colour. */ finish?: string; /** R-686: his picture of the card itself (base64 JPEG); it wins over the finish. */ art?: string }

/** R-659: a bank's logo (base64 PNG) and brand colour (#rrggbb) from Plaid, either may be missing. */
export interface BankBrand { logo: string | null; color: string | null }

/** R-660: a personal account, with its balance from the bank's last pull. */
export interface PersonalAccount {
  account_key: string;
  label: string;
  institution: string;
  type: string;
  balance: number | null;
  available: number | null;
  credit_limit: number | null;
  balance_at: string;
}
/** R-660: one personal transaction. `category` is Plaid's spending group (FOOD_AND_DRINK and so on). */
export interface PersonalTxn {
  id: string;
  account_key: string;
  account: string;
  posted_at: string;
  amount: number;
  direction: "in" | "out" | string;
  description: string;
  merchant: string;
  category: string;
  pending: boolean;
}
/** R-660: an account that could be made personal; `rows` is how many business rows carry its name. */
export interface PersonalCandidate {
  account_key: string;
  label: string;
  institution: string;
  type: string;
  balance: number | null;
  rows: number;
  /** R-828: removed, and offered again only while rows of it are still on the books. */
  removed?: boolean;
}

/** R-828: a charge of a removed card that stays on the books because it is tied to a deal or bill. */
export interface RemovedCardRow {
  id: string;
  posted_at?: string;
  amount?: number;
  direction?: string;
  description?: string;
}

/** R-617: the tax set-aside month by month, on the deals that closed (GET /api/payouts/tax-months). */
/** R-621: one month of the tax owed on the books' net income. */
export interface TaxMonth {
  month: string;
  /** The month's net income from the ledger (an older server sends `base` only). */
  net?: number;
  base: number;
  /** The rate on the year's net income through the month's end. */
  owed?: number;
  /** What the month changed the owed figure by: minus for a month that lost money. */
  due: number;
  /** False for the month we are in. */
  closed: boolean;
}
export interface TaxMonths {
  year: number;
  rate: number;
  months: TaxMonth[];
  due_closed: number;
  this_month: number;
  set_aside_year: number;
  owed_year?: number;
  net_ytd?: number;
  tax_paid: number;
}

/** R-622: one row behind an account's books check difference, and what it does to it. */
export interface DriftRow { id: string; date: string; description: string; amount: number; direction: string; effect: number; reason?: string }
export interface DriftCause { kind: "missing" | "differs" | "not_at_bank" | "withdrawn" | "duplicate" | "late" | "removed"; effect: number; rows: DriftRow[] }
export interface DriftExplain {
  account: string;
  bank_balance: number;
  ledger_net: number;
  baseline: number | null;
  baseline_at: string | null;
  drift: number;
  /** The starting point plus every row since: what the books say the balance should be. */
  books_balance: number | null;
  causes: DriftCause[];
  explained: number;
  residual: number;
  statement: { end: string; ending: number; since: number; expected: number; gap: number } | null;
  bank_check: { posted: number; exact: number; not_exact: number; checked_at: string | null } | null;
}

/** R-667: one row of an account's statement. `balance` is the account's balance after it (a card: negative is owed). */
export interface StatementLine { id: string; date: string; description: string; amount: number; direction: string; balance: number | null }
/** R-667: a day the bank's own balance is known for, held against the books. `gap` is bank less books. */
export interface StatementPoint { date: string; bank: number; books: number; gap: number; source: "statement" | "you" }
/** R-667: an account as a statement, counted back from the bank's balance today. */
export interface AccountStatementData {
  account: string;
  card: boolean;
  bank_balance: number;
  drift: number;
  /** The balance before the first row on the books. */
  opening: number;
  /** Posted rows, newest first. */
  lines: StatementLine[];
  pending: StatementLine[];
  pending_total: number;
  withdrawn: StatementLine[];
  withdrawn_total: number;
  points: StatementPoint[];
  /** Where the books stop matching: after `after`, through `through` ("" = today). */
  window: { after: string; through: string; gap: number; count: number; same_amount: string[] } | null;
  /** Rows the clean-up or the near-duplicate rule takes for a second copy. */
  copies: string[];
}

export interface PayoutTotal {
  name: string;
  is_business: boolean;
  /** R-577, from the ledger: owner | business | reps (every rep together) | logistics. */
  kind?: string;
  payee_id?: string;
  this_week: number;
  this_month: number;
  all_time: number;
}

/**
 * Split a single completed deal's net profit across the configured recipients.
 * Mirrors the Rust `allocate_payout`: the whole net goes to the "included" bucket
 * when partners were cut in, otherwise to the business recipient(s). Returns [] when
 * unconfigured so callers render no split (never an assumed split or partner names).
 */
export function allocateDealPayout(
  net: number,
  payoutIncluded: boolean,
  recipients: PayoutShare[],
): { name: string; is_business: boolean; amount: number }[] {
  if (!recipients.length) return [];
  const netIncl = payoutIncluded ? net : 0;
  const netExcl = payoutIncluded ? 0 : net;
  const bizPctSum = recipients.filter((r) => r.is_business).reduce((a, r) => a + (Number(r.pct) || 0), 0);
  const bizCount = recipients.filter((r) => r.is_business).length;
  const anyBiz = bizCount > 0;
  return recipients.map((r) => {
    const pct = Number(r.pct) || 0;
    const base = (netIncl * pct) / 100;
    let extra = 0;
    if (Math.abs(netExcl) >= 1e-6) {
      if (anyBiz) {
        if (r.is_business) extra = bizPctSum > 0 ? (netExcl * pct) / bizPctSum : netExcl / bizCount;
      } else {
        extra = (netExcl * pct) / 100;
      }
    }
    return { name: r.name, is_business: r.is_business, amount: Math.round((base + extra) * 100) / 100 };
  });
}

/** Parse a deal_flow's metadata for whether partners were cut in (default false). */
export function dealPayoutIncluded(flow: { metadata?: string | null }): boolean {
  try { return !!JSON.parse(flow.metadata || "{}").payout_included; } catch { return false; }
}

/**
 * The recipients breakdown captured when the deal was completed
 * (metadata.payout_recipients, written by complete_deal_flow). These are the
 * authoritative per-deal amounts — they reflect the split configured at
 * completion time, not today's config. Null for deals completed before
 * breakdowns existed (callers fall back to allocateDealPayout + live config).
 */
export function dealPayoutRecipients(
  flow: { metadata?: string | null },
): { name: string; pct: number; is_business: boolean; kind?: string; amount: number }[] | null {
  try {
    const arr = JSON.parse(flow.metadata || "{}").payout_recipients;
    if (!Array.isArray(arr) || arr.length === 0) return null;
    return arr
      .filter((r) => r && typeof r === "object" && (r.name || r.is_business))
      .map((r) => ({
        name: r.is_business && !r.name ? "Business" : String(r.name ?? ""),
        pct: Number(r.pct) || 0,
        is_business: !!r.is_business,
        kind: typeof r.kind === "string" ? r.kind : undefined,
        amount: Number(r.amount) || 0,
      }));
  } catch { return null; }
}

/**
 * Per-deal profit split for display: the completion-time breakdown when the
 * deal has one, otherwise re-derived from the CURRENT config (old deals).
 * Empty when payouts aren't set up.
 */
export function dealPayoutSplit(
  flow: { metadata?: string | null; net_profit: number },
  recipients: PayoutShare[],
): { name: string; is_business: boolean; amount: number }[] {
  const stored = dealPayoutRecipients(flow);
  if (stored) return stored;
  return allocateDealPayout(flow.net_profit, dealPayoutIncluded(flow), recipients);
}

export interface DealFlow {
  id: string;
  name?: string | null;
  invoice_id: string;
  stage: 'invoiced' | 'payment_received' | 'supplier_paid' | 'complete';
  payment_received_amount: number;
  deposit_amount: number;
  payment_received_method: string | null;
  payment_received_at: string | null;
  supplier_payments_json: string;
  supplier_payments: SupplierPayment[];
  /** R-315: unpaid, not-kept, owed_to_supplier — what could actually get wired to
   *  the supplier by mistake. Computed server-side so every reader agrees. */
  supplier_owed: number;
  /** R-315: unpaid, not-kept, NOT owed_to_supplier — freight/wire/other Jack pays
   *  himself (e.g. shipping charged to the customer the supplier never billed). */
  own_costs_unpaid: number;
  /** R-315: every non-kept own cost, paid or not. */
  own_costs_total: number;
  total_supplier_cost: number;
  completed_at: string | null;
  gross_revenue: number;
  total_cost: number;
  net_profit: number;
  profit_jack: number;
  profit_ben: number;
  profit_business: number;
  notes: string | null;
  metadata?: string | null;
  created_at: string;
  updated_at: string;
  invoice_number: string | null;
  client_id: string | null;
  client_name: string | null;
  invoice_total: number;
  /** Shipping lifecycle (R-154). pickup_date = when it leaves, expected_delivery_date
   *  = when it lands. Bare 'YYYY-MM-DD' — parse with parseDay, never `new Date(s)`,
   *  or it renders one day early in Central. */
  pickup_date?: string | null;
  expected_delivery_date?: string | null;
  /** The explicit "no pickup / ships direct" answer — an empty date is an unanswered
   *  question, this is the answer "there isn't one". */
  ships_direct?: boolean;
  /** What a reschedule replaced, so a slipped date does not rewrite history. */
  pickup_date_prev?: string | null;
  expected_delivery_date_prev?: string | null;
  /** R-400: the shipping leg as recorded at the last completion or resync. null on every deal
   *  recorded before logistics, which is not the same as none: never read null as zero. */
  shipping_cost?: number | null;
  /** R-400, derived from the live freight bookings and the bank links. Read them tolerantly:
   *  an older response has none of them. */
  logistics_bookings?: number;
  /** R-533: on an open deal, the loads the completion gate holds it for (not paid in full through the bank); on a
   *  completed deal, the loads still owed money. */
  logistics_unpaid?: number;
  logistics_paid?: number;
  /** R-533: what is still to pay the carriers (the rest of a part-paid rate included). */
  logistics_quoted?: number;
  /** R-533: the loads still owed money: nothing recorded, part paid, or a $0. A typed figure is not owed. */
  carrier_owing?: number;
  /** R-533: the codes of the loads the completion gate holds the deal for. */
  carrier_due_loads?: string[];
  /** Least advanced status among the live bookings, '' when there are none. */
  logistics_stage?: "" | "quote" | "quoted" | "requested" | "booked" | "picked_up" | "delivered";
  /** R-481: how many loads are at quoted, requested, booked or picked_up (a count, not money). */
  logistics_live_quoted?: number;
  /** R-486: the next eight describe the least advanced live load (the one `logistics_stage` names), for the Deal Flow
   *  shipping line. Days are `YYYY-MM-DD` or "". `logistics_quote` is null until the load is priced, and for a viewer
   *  without deal numbers. `logistics_live_count` counts the loads not cancelled and not archived, a quote included.
   *  Read them tolerantly: an older response has none of them. */
  logistics_carrier?: string;
  logistics_pickup_day?: string;
  logistics_picked_up_day?: string;
  logistics_delivery_day?: string;
  logistics_delivered_day?: string;
  logistics_asked_day?: string;
  logistics_quote?: number | null;
  logistics_live_count?: number;
  shipping_linked?: number;
  freight_typed?: number;
  /** True once the deal has a booking or a bank payment linked as shipping: the booking
   *  then replaces the typed freight lines. */
  shipping_mode?: boolean;
  shipping_estimate?: number;
  /** R-415: what the customer was charged for shipping (the invoice's shipping lines, else its
   *  shipping charge), and where that figure came from. Zero without the dollar switch. */
  shipping_billed?: number;
  shipping_billed_source?: "lines" | "field" | "none";
  /** R-460: the load numbers of the deal's live and quote-stage bookings, space-joined, "" when none. */
  load_numbers?: string;
  /** total_supplier_cost - freight_typed + shipping_estimate. What an open deal is expected
   *  to cost. Equal to total_supplier_cost for a deal that does not use logistics. */
  projected_cost?: number;
  /** R-513: the supplier invoice files on the deal — {id, name, mime, size, by, at}, the
   *  bytes fetched from the server. Read tolerantly: an older response has none. */
  files?: FreightFile[];
  /** R-514: what the carriers are still owed (the R-418 floor). 0 once every truck is paid,
   *  or without logistics. Zeroed for a viewer without the dollar switch. */
  shipping_owed?: number;
  /** R-515: the deal's item, as the invoice names it (the first line-item description),
   *  "" when the invoice has no lines. */
  item_name?: string;
  /** R-633: when the payment confirmation was emailed to the buyer, and to which address ("" until sent). */
  confirmation_sent_at?: string;
  confirmation_sent_to?: string;
}

/** R-277: one Priority1 shipment, built from its tracking emails. `deal_flow_id` empty =
 *  not attached to a deal yet. `stage` is '' until the first email for a pasted number. */
export interface Shipment {
  id: string;
  deal_flow_id: string;
  broker: string;
  shipment_number: string;
  bol: string;
  pro: string;
  pickup_number: string;
  refs_json: string;
  carrier: string;
  status: string;
  stage: "" | "booked" | "picked_up" | "in_transit" | "out_for_delivery" | "delivered" | "exception";
  origin: string;
  destination: string;
  last_location: string;
  last_note: string;
  last_update_at: string;
  details_url: string;
  /** [{ at, status, stage, location, note, message_id }] oldest first. */
  events_json: string;
  dismissed: number;
  created_at: string;
  updated_at: string;
}

export interface ShipmentDealSuggestion {
  deal_flow_id: string;
  label: string;
  score: number;
  reason: string;
}

export interface BuyerTier {
  client_id: string;
  client_name: string;
  tier: string;
  avg_deal_value: number;
  actual_paid: number;
  total_profit: number;   // net profit earned from this client, after refunds
  invoices_sent: number;
  last_invoice_date: string | null;
  purchase_cadence_days: number | null;
  avg_commission_pct: number;
  quotes_sent: number;
  quotes_won: number;
  deals_landed: number;      // completed deals — now a tier factor
  reliability: string;       // "unrated" | "reliable" | "mixed" | "low"
  reliability_pct: number;
}

export interface CustomerHealth {
  client_id: string;
  client_name: string;
  score: number;
  risk_level: 'healthy' | 'watch' | 'at_risk' | 'critical';
  trend: 'improving' | 'stable' | 'declining';
  risk_factors: string[];
  last_interaction_days?: number;
  last_invoice_days?: number;
  avg_days_to_pay?: number;
  revenue_trend_pct: number;
}

export interface PolicyClauseSettings {
  /** The 24-hour notification clause: rides invoice AND quote sends. */
  notice_24h_enabled: boolean;
  notice_24h_text: string;
  /** The return policy: invoices only, and editable per deal on the invoice form. */
  return_policy_enabled: boolean;
  return_policy_text: string;
}

export interface InvoiceInput {
  client_id: string;
  due_date: string;
  issue_date?: string;
  line_items: LineItem[];
  tax_rate: number;
  notes?: string;
  recurring?: string;
  return_policy?: string;
}

export interface ReleaseLetterInput {
  buyer_name: string;
  buyer_company: string;
  description: string;
  letter_date: string;
  seller_name: string;
  /** Letter body; {BUYER}, {SELLER} and {DESCRIPTION} are substituted server-side. */
  body: string;
  /** data:image/png;base64,... from the signature canvas. */
  signature_png: string | null;
  output_path: string;
}

// ---- Purchase order (R-585) ----
export interface PurchaseOrderLine {
  style: string;
  sku: string;
  size: string;
  condition: string;
  qty: number;
  unit_price: number;
}

export interface PurchaseOrderInput {
  po_number: string;
  po_date: string;
  buyer_name: string;
  buyer_company: string;
  buyer_contact: string;
  seller_name: string;
  seller_company: string;
  seller_contact: string;
  items: PurchaseOrderLine[];
  /** The terms and contingencies, editable; the form prefills the protection clauses. */
  terms: string;
  buyer_sign_name: string;
  seller_sign_name: string;
  output_path: string;
}

// ---- Client statement / receipt (R-190) ----
// One PDF covering many deals for one client. Deliberately carries no cost, margin
// or supplier field — it is handed to the customer.

export interface StatementPayment {
  id: string;
  date: string;
  amount: number;
  method: string;
  reference: string;
  /** 'bank' = a real bank line behind it; 'recorded' = the figure typed on the deal. */
  source: 'bank' | 'recorded';
  date_missing: boolean;
  method_missing: boolean;
}

export interface StatementRefund {
  id: string;
  date: string;
  amount: number;
  method: string;
  reason: string;
}

export interface StatementDeal {
  deal_flow_id: string;
  invoice_id: string;
  invoice_number: string;
  name: string;
  stage: string;
  issue_date: string;
  due_date: string;
  closed_date: string;
  pickup_date: string;
  delivery_date: string;
  items: LineItem[];
  /** Stands in for the item table when the invoice has none. */
  label: string;
  subtotal: number;
  tax: number;
  total: number;
  payments: StatementPayment[];
  refunds: StatementRefund[];
  paid: number;
  refunded: number;
  balance: number;
}

export interface StatementClient {
  id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  address_lines: string[];
}

/** A blank the document would print. `writes_back` says whether filling it in updates
 *  the record or only this one PDF — payment dates/methods live on bank_txn, and
 *  rewriting a posted date would move the deal's closed date. */
export interface StatementGap {
  kind: 'client_email' | 'client_address' | 'deal_label' | 'payment_date' | 'payment_method';
  target_id: string;
  deal_flow_id: string;
  label: string;
  writes_back: boolean;
}

export interface StatementTotals {
  invoiced: number;
  paid: number;
  refunded: number;
  net_received: number;
  balance: number;
}

export interface StatementData {
  client: StatementClient;
  deals: StatementDeal[];
  gaps: StatementGap[];
  totals: StatementTotals;
}

export interface StatementOptions {
  include_items: boolean;
  include_payments: boolean;
  include_refunds: boolean;
  include_dates: boolean;
  include_summary: boolean;
  include_balance: boolean;
  title: string;
  intro: string;
}

export interface StatementOverrides {
  /** allocation id -> YYYY-MM-DD */
  payment_dates: Record<string, string>;
  /** allocation id -> how it arrived */
  payment_methods: Record<string, string>;
  /** deal_flow id -> what the deal was, when the invoice has no item lines */
  deal_labels: Record<string, string>;
}

export interface StatementInput {
  client_id: string;
  /** Ticked deals. Empty = every deal the client has. */
  deal_ids: string[];
  options: StatementOptions;
  overrides: StatementOverrides;
  output_path: string;
}

export interface Quote {
  id: string;
  client_id: string;
  number: string;
  issue_date: string;
  valid_until: string;
  line_items_json: string;
  subtotal: number;
  tax: number;
  total: number;
  status: string;
  pdf_path: string | null;
  sent_at: string | null;
  notes: string | null;
  converted_invoice_id: string | null;
  created_at: string;
}

export interface QuoteInput {
  client_id: string;
  valid_until: string;
  issue_date?: string;
  line_items: LineItem[];
  tax_rate: number;
  notes?: string;
}

export interface RecurringInvoice {
  id: string;
  client_id: string;
  client_name: string;
  template_name: string;
  line_items_json: string;
  tax_rate: number;
  notes: string | null;
  payment_method_label: string | null;
  frequency: string;
  next_due_date: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface RecurringInvoiceInput {
  client_id: string;
  template_name: string;
  line_items: LineItem[];
  tax_rate: number;
  notes?: string;
  payment_method_label?: string;
  frequency: string;
}

export interface DealHighlight {
  deal_id: string;
  client_name: string;
  title: string;
  asking_price: number;
  margin_pct: number;
}

export interface InvoiceHighlight {
  invoice_id: string;
  client_name: string;
  number: string;
  total: number;
}

export interface MonthStat {
  month: string;       // "YYYY-MM"
  count: number;
  revenue: number;
  net_profit: number;  // refund-aware
  margin_pct: number;
}

export interface BriefProduct {
  name: string;
  qty: number;  // UI hides it when <= 1
}

export interface BriefDeal {
  deal_flow_id: string;
  invoice_id: string;
  invoice_number: string;
  client_name: string;
  completed_on: string;  // bare YYYY-MM-DD — parse with parseLocalDay, never as a datetime
  products: BriefProduct[];
  suppliers: string[];
  revenue: number;
  net_profit: number;
}

export interface WeeklyBrief {
  generated_at: string;
  week_start: string;
  week_end: string;
  avg_margin_this_month: number;
  avg_margin_all_time: number;
  revenue_this_month: number;
  revenue_all_time: number;
  monthly_breakdown: MonthStat[];
  revenue_this_week: number;
  revenue_last_week: number;
  revenue_change_pct: number;
  profit_this_week: number;
  profit_last_week: number;
  profit_change_pct: number;
  avg_margin_this_week: number;
  deals_closed_this_week: number;
  deals_lost_this_week: number;
  win_rate_this_week: number;
  overdue_invoices_count: number;
  overdue_invoices_value: number;
  follow_ups_due: number;
  best_margin_deal: DealHighlight | null;
  worst_margin_deal: DealHighlight | null;
  biggest_invoice: InvoiceHighlight | null;
  new_clients_this_week: number;
  interactions_this_week: number;
  completed_deals_this_week: number;
  completed_deals_last_week: number;
  net_profit_this_week: number;
  net_profit_last_week: number;
  net_profit_change_pct: number;
  profit_jack_this_week: number;
  profit_ben_this_week: number;
  profit_business_this_week: number;
  profit_jack_all_time: number;
  profit_ben_all_time: number;
  profit_business_all_time: number;
  net_profit_this_month: number;
  profit_jack_this_month: number;
  profit_ben_this_month: number;
  profit_business_this_month: number;
  loss_deals_this_week: number;
  loss_total_this_week: number;
  refunded_deals_this_week: number;
  refunded_total_this_week: number;
  rep_earnings_this_week: number;
  /** Config-driven payout split per recipient; empty when payouts aren't set up. */
  payout_totals: PayoutTotal[];
  completed_deals: BriefDeal[];
}


export interface DuplicateGroup {
  key: string;
  count: number;
  client_ids: string[];
  names: string[];
}

export interface ParsedEmail {
  uid: number;
  message_id: string | null;
  from: string;
  from_name: string | null;
  to: string[];
  subject: string;
  body_text: string;
  body_html: string | null;
  date: string | null;
  has_attachments: boolean;
  source?: string;
}
export interface EmailInbox {
  id: string;
  label: string;
  host: string;
  port: number;
  user: string;
  /** "org" (shared, inherited by all admins) or "me" (personal, this device only). */
  scope?: "org" | "me";
  /** "oauth2" once this mailbox's owner has linked it by signing in with Google. */
  auth_method?: "password" | "oauth2";
}

export interface EmailSettings {
  smtp_host: string;
  smtp_port: number;
  imap_host: string;
  imap_port: number;
  user: string;
  auth_method: "password" | "oauth2";
  /** Staff id of the admin who currently owns/receives the shared inbox. */
  owner_staff_id?: string;
  /** Address mail leaves as, when it differs from the login. Blank = use `user`. */
  from_email?: string;
  /** Invoice-only From, so invoices carry a billing address. Blank = `from_email`. */
  from_invoices?: string;
}

/** One address a compose-time "from" picker can offer (R-194). */
export interface FromOption {
  address: string;
  label: string;
  kind: "login" | "sales" | "invoices";
}

export interface CompanyInfo {
  name: string;
  address: string;
  email: string;
  phone?: string | null;
  tax_id?: string | null;
  logo_path?: string | null;
  show_company_name?: boolean | null;
}

// Invoice branding template — drives the generated PDF (and the live preview).
// Defaults keep today's look.
export interface InvoiceTemplate {
  logo_placement: "left" | "center" | "right";
  logo_size: "small" | "medium" | "large";
  show_company_name: boolean;
  show_address: boolean;
  show_email: boolean;
  show_phone: boolean;
  show_tax_id: boolean;
  accent_color: string;   // hex
  title_label: string;    // default "INVOICE"
  footer_note: string;
}

// One soft-deleted (archived) record — an invoice, deal, or deal flow.
export interface ArchiveItem {
  kind: "invoice" | "deal" | "deal_flow";
  id: string;
  title: string;
  client_name: string | null;
  amount: number;
  reason: "deleted" | "fell_through";
  archived_at: string | null;
}

// Data safety — one cross-device integrity anomaly and the rows a converge would delete.
export interface IntegrityTarget {
  table: string;
  id: string;
  label: string;
}
export interface IntegrityItem {
  kind: "resurrected_invoice" | "orphan_payment" | "orphan_deal_flow";
  id: string;
  title: string;
  detail: string;
  amount: number | null;
  targets: IntegrityTarget[];
}

/// One account's answer to "does the ledger still agree with the bank?".
/// `implied_opening` (bank balance minus net ledger movement) can never legitimately
/// change; `drift` is how far it has moved since the baseline, i.e. the size of the
/// transactions that were added, removed or altered behind us.
export interface ReconAccount {
  account: string;
  bank_balance: number;
  ledger_net: number;
  implied_opening: number;
  baseline: number | null;
  drift: number;
  txn_count: number;
  /** R-662: history that came in after the check started for days well before it; left out of `drift`. */
  settled_before: number;
}

/// A write this device gave up delivering to the server (and therefore to every
/// other device). The local row is still correct here — only the delivery failed.
export interface StrandedWrite {
  event_id: string;
  table: string;
  row_id: string;
  op: "upsert" | "delete" | "unknown";
  reason: string;
  at: string;
  /// One of the money tables — these are the ones that change a figure.
  is_money: boolean;
  detail: string;
}

export interface DashboardStats {
  clients: number;
  invoices: number;
  outstanding: number;
  // New hero counts (backend-provided).
  total_clients: number;
  open_deals: number;
  completed_this_month: number;
  // Hero money — revenue = paid invoices, profit = completed deal flows.
  revenue_all_time: number;
  revenue_prev_month: number;
  profit_all_time: number;
  profit_prev_month: number;
  paid_ytd: number;
  revenue_this_week: number;
  clients_this_week: number;
  interactions_this_week: number;
  total_cost: number;
  total_profit: number;
  avg_margin: number;
  monthly_profit: { month: string; revenue: number; cost: number; profit: number; shipping: number; fees: number; true_net: number }[];
  top_clients_by_profit: { name: string; total_revenue: number; total_profit: number; margin: number }[];
  pipeline_value: number;
  pipeline_count: number;
  incomplete_shipping: number;
  category_breakdown: { category: string; client_count: number; revenue: number }[];
  invoice_status_breakdown: { status: string; count: number; total: number }[];
  top_spenders: { name: string; company: string | null; invoice_count: number; total_spent: number; total_profit: number; last_invoice: string | null }[];
  loss_deals_this_month: number;
  loss_total_this_month: number;
  revenue_mtd: number;
  profit_mtd: number;
  deals_mtd: number;
  top_suppliers: { name: string; contact_name: string; deal_count: number; total_paid: number }[];
  all_time_revenue: number;
  refunded_total: number;
  refund_owed_remaining: number;
  deals_won_all: number;
  deals_lost_all: number;
  // R-313: shipping/fee overhead + true net (profit minus overhead), same windows as
  // the revenue/profit hero above.
  shipping_mtd: number;
  fees_mtd: number;
  shipping_prev_month: number;
  fees_prev_month: number;
  shipping_all_time: number;
  fees_all_time: number;
  true_net_mtd: number;
  true_net_prev_month: number;
  // R-482: the average of every earlier month over the same days (1st to today's day).
  revenue_same_day_avg?: number;
  profit_same_day_avg?: number;
  true_net_same_day_avg?: number;
  same_day_months?: number;
  true_net_all_time: number;
  true_net_enabled: boolean;
}

// ── Analytics (R-316) ────────────────────────────────────────────────────────
// `get_analytics_range`'s payload. Every field is range-scoped and built off the same
// deal population as `total_revenue`/`total_profit`, so no two figures on the Analytics
// screen can disagree. Additive to what R-313 already returned.

export interface AnalyticsMonth {
  month: string;              // "YYYY-MM"
  revenue: number;
  cost: number;
  profit: number;
  shipping: number;
  fees: number;
  true_net: number;
  count: number;              // deals closed that month
  margin_pct: number;
  overhead_pct: number;       // (shipping + fees) / revenue
}

export interface AnalyticsClientShare {
  name: string;
  revenue: number;
  profit: number;
  pct: number;
}

export interface AnalyticsSupplierShare {
  name: string;
  deal_count: number;
  total_paid: number;
  pct: number;
}

export interface AnalyticsDeal {
  deal_flow_id: string;
  invoice_id: string;
  invoice_number: string;
  client_name: string;
  completed_on: string;       // bare YYYY-MM-DD
  products: { name: string; qty: number }[];
  suppliers: string[];
  revenue: number;
  net_profit: number;
}

export interface AnalyticsRange {
  total_revenue: number;
  total_cost: number;
  total_profit: number;
  avg_margin: number;
  deal_count: number;
  deals_lost: number;
  refunded_in_range: number;
  total_shipping: number;
  total_fees: number;
  true_net: number;
  monthly_profit: AnalyticsMonth[];
  top_clients_by_profit: { name: string; total_revenue: number; total_profit: number; margin: number }[];
  // Overhead as a share of revenue — the read that survives a change in month size.
  overhead_ratio: number;
  // Concentration is a risk read, not a leaderboard: one buyer at 40% of revenue is a
  // different business from five at 8% each.
  concentration: {
    client_count: number; total_revenue: number;
    top1_pct: number; top3_pct: number; top5_pct: number;
  };
  top_revenue_clients: AnalyticsClientShare[];
  supplier_concentration: { supplier_count: number; total_spend: number; top1_pct: number; top3_pct: number };
  top_suppliers_range: AnalyticsSupplierShare[];
  // Classified per DEAL against the buyer's earliest completed deal of all time, so an
  // unbounded range still splits instead of reading 100% new.
  repeat_new: {
    new_clients: number; new_deals: number; new_revenue: number; new_profit: number;
    repeat_clients: number; repeat_deals: number; repeat_revenue: number; repeat_profit: number;
  };
  margin_bands: { label: string; deals: number; revenue: number; profit: number }[];
  velocity: {
    median_days: number | null;
    deals_measured: number;
    by_month: { month: string; deals: number; median_days: number | null }[];
  };
  // R-319. How the current month is going against the three before it, cumulative by day
  // of month. NOT range-scoped — the question is about the month we are in, the same way
  // Cash position is about now.
  pace: AnalyticsPace | null;
  // Null unless today sits inside the range and its month has a bucket. Drawn dashed.
  run_rate: {
    month: string; days_elapsed: number; days_in_month: number;
    revenue_so_far: number; profit_so_far: number;
    projected_revenue: number; projected_profit: number;
  } | null;
  loss_deals: number;
  loss_total: number;
  refunded_deals: number;
  best_margin_deal: AnalyticsDealHighlight | null;
  worst_margin_deal: AnalyticsDealHighlight | null;
  biggest_invoice: { invoice_id: string; client_name: string; number: string; total: number } | null;
  completed_deals: AnalyticsDeal[];
  completed_deals_capped: boolean;
  new_clients: number;
  interactions: number;
  revenue_all_time: number;
  profit_all_time: number;
  margin_all_time: number;
  revenue_this_month: number;
  profit_this_month: number;
  margin_this_month: number;
}

// R-319. One month's cumulative pace line. `days` is dense — one point per day of that
// calendar month, each the running total THROUGH that day — so a flat stretch on the
// chart is a real week with nothing closing, not a gap in the data.
export interface AnalyticsPaceMonth {
  month: string;              // "YYYY-MM"
  days_in_month: number;
  is_current: boolean;
  days: { day: number; revenue: number; profit: number }[];
  at_day_revenue: number;     // where this month stood on the CURRENT day index
  at_day_profit: number;      // (a month shorter than that index reports its final value)
  final_revenue: number;
  final_profit: number;
}

export interface AnalyticsPace {
  day_of_month: number;
  days_in_month: number;
  current_month: string;
  months: AnalyticsPaceMonth[];   // oldest first; the last one is the current month
  revenue_so_far: number;
  profit_so_far: number;
  prior_count: number;            // how many of the three previous months exist
  prev_month: string;
  prev_at_day_revenue: number;
  prev_at_day_profit: number;
  avg_at_day_revenue: number;
  avg_at_day_profit: number;
  projected_revenue: number;
  projected_profit: number;
}

export interface AnalyticsDealHighlight {
  deal_id: string;
  client_name: string;
  title: string;
  revenue: number;
  margin_pct: number;
  net_profit: number;
}

// ── Reconciliation (R-317) ──────────────────────────────────────────────────
// `analytics_reconciliation`'s payload. Built off the same deal population and the same
// SQL constants as `get_analytics_range`, so no figure here can disagree with the ones
// already on the screen.

/** One line of a bridge. `amount` is the SIGNED contribution — a subtract row is
 *  already negative. `running` and `drift` are set only on a subtotal or the total. */
export interface ReconRow {
  label: string;
  hint: string;
  amount: number;
  kind: "start" | "subtract" | "subtotal" | "total" | "adjust" | "residual";
  /** The sum of the rows above this one. Never what is displayed. */
  running: number | null;
  /** Read independently − running. Non-zero is a real disagreement in the book. */
  drift: number | null;
}

export interface ReconDeal {
  invoice_number: string;
  client_name: string;
  completed_on: string;       // bare YYYY-MM-DD
  money_in: number;           // buyer_payment allocations behind the deal
  money_out: number;          // supplier_payment + fee allocations
  refunds: number;
  profit: number;             // refund-aware, the same figure as everywhere else
  true_net_share: number;     // profit less this deal's share of shipping and fees
  /** "No buyer link" / "No supplier link" — a closed deal missing bank evidence. */
  flags: string[];
}

// R-402: one category and one brand per closed deal. `*_from` says where a label came
// from: "you" (set on the deal), "learned" (words on deals you labelled), "reader" (the
// manifest reader on the product lines), "buyer" (the buyer's only category), "" (nothing).
export type LabelFrom = "you" | "learned" | "reader" | "buyer" | "";

export interface LabelRow {
  name: string;
  deals: number;
  revenue: number;
  profit: number;
  /** Deals in this row whose label is a guess, not set by you. */
  guessed: number;
}

export interface AnalyticsLabels {
  deals: number;
  revenue: number;
  profit: number;
  categories: LabelRow[];
  brands: LabelRow[];
  uncategorized: number;
  categories_guessed: number;
  unbranded: number;
  brands_guessed: number;
}

export interface DealLabel {
  id: string;
  day: string;
  number: string;
  buyer: string;
  revenue: number;
  profit: number;
  products: string[];
  category: string;
  category_from: LabelFrom;
  category_why: string;
  brand: string;
  brand_from: LabelFrom;
  brand_why: string;
}

export interface DealLabelList {
  deals: DealLabel[];
  categories: string[];
  brands: string[];
}

/** `undefined` leaves a field as it is; "" clears it so the deal is guessed again. */
export interface DealLabelInput {
  id: string;
  category?: string;
  brand?: string;
}

/** R-444: `analytics_refunds`'s payload: every refunded deal that closed in the range, what
 *  went back and when, and how it came out, on the same population as `get_analytics_range`. */
/** R-456: one side of a likely-duplicate pair, as `list_near_duplicates` describes it. */
export interface NearDupRow {
  id: string; account: string; date: string; amount: number; direction: string; description: string;
  source: string; pending: boolean; category: string; booked: boolean; counterparty: string;
  /** What the row is tied to, in words ("supplier payment on INV-2041 (12540.00)", "a bill payment"). */
  links: string[];
}
export interface NearDupPair {
  keep: NearDupRow;
  extra: NearDupRow;
  reason: "pending_and_posted" | "two_sources" | "two_connections" | "different_text";
  gap_days: number;
  automatic: boolean;
}
export interface AnalyticsRefundDeal {
  deal_flow_id: string;
  invoice_number: string;
  client_name: string;
  closed_on: string;
  /** The latest refund's date: the bank date of a linked one, the recorded date of a typed one. */
  refunded_on: string;
  sold: number;
  refunded: number;
  /** Refunded in full (within 50 cents of what it sold for). */
  full: boolean;
  /** Still to send back to the buyer. */
  remaining: number;
  cost: number;
  /** Supplier money back linked to the deal (`refund_in`). */
  supplier_back: number;
  /** Profit after the refund. */
  profit: number;
  invoice_id: string;
  status: "owed" | "cancelled" | "kept" | "cost_here" | "loss_kept" | "over";
}
export interface AnalyticsRefunds {
  deals: AnalyticsRefundDeal[];
  totals: {
    deals: number; refunded: number; refunded_deals: number; cancelled: number; loss_deals: number; loss_total: number;
    owed_back: number; owed_back_all: number; owed_back_deals: number;
  };
  supplier_back_unlinked: number;
  supplier_back_count: number;
}
export interface AnalyticsReconciliation {
  bridge: ReconRow[];
  /** Largest absolute drift across the bridge's subtotals, in cents. */
  bridge_drift: number;
  bridge_ties: boolean;
  bank: {
    rows: ReconRow[];
    money_in: number;
    money_out: number;
    bank_net: number;
    /** What is left after every named reason. Shown plainly when it is not zero. */
    residual: number;
    ties: boolean;
    orphan_allocations: number;
    orphan_amount: number;
    /** R-323: supplier reversals sitting in the ledger with no deal behind them. */
    supplier_back_unlinked: number;
    supplier_back_count: number;
  };
  deals: ReconDeal[];
  deals_capped: boolean;
  /** Taken over the whole population, never over the listed rows. */
  totals: {
    deal_count: number;
    money_in: number;
    money_out: number;
    refunds: number;
    profit: number;
    true_net_share: number;
    revenue: number;
    cost: number;
    supplier_refund_in: number;
    money_in_gap: number;   // banked buyer money − recorded revenue
    money_out_gap: number;  // banked supplier money − recorded cost
  };
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: string;
  invite_code: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Lot {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  quantity: number;
  total_cost: number;
  asking_price: number;
  status: string;
  linked_deal_id: string | null;
  photos_json: string;
  created_at: string;
  updated_at: string;
  notes: string | null;
  sent_whatsapp: boolean;
  sent_email: boolean;
  sent_facebook: boolean;
  supplier: string | null;
  location: string | null;
  manifest_path: string | null;
  price_type: string;
  details_json: string | null;
}

/** One city from the bundled US gazetteer, as the location picker sees it. */
export interface CityEntry {
  city: string;
  state: string;
  population: number;
}

/** A distinct value in use in `inventory.location`, and how many lots carry it. */
export interface LotLocationGroup {
  value: string;
  lot_count: number;
}

export interface LocationFixSummary {
  lots_updated: number;
  values_changed: number;
  /** Where the pre-change values were saved. Shown so the undo path is never a mystery. */
  backup_path: string;
}

/** Parsed shape of Lot.details_json — public structured extras. */
export interface LotDetails {
  pallets?: number | null;
  // How the quantity was entered. `quantity` on the lot is ALWAYS the total unit
  // count — the storefront, analytics and every report read it that way — but a
  // supplier usually quotes per pallet, so the form lets you type that figure and
  // records the basis here. `qty_per_pallet` is stored rather than re-derived by
  // division so re-opening the form shows exactly what was typed.
  qty_basis?: "total" | "per_pallet" | null;
  qty_per_pallet?: number | null;
  // Upper end of a quoted per-pallet RANGE ("450-500 units per pallet"). `quantity`
  // keeps the LOW end multiplied out, so stock is never overstated to a buyer; the
  // range itself is what gets displayed beside it.
  qty_per_pallet_max?: number | null;
  msrp?: number | null;
  avg_msrp?: number | null;
  moq?: number | null;
  // The quantity is a FLOOR, not an exact count — "20,000+". `quantity` still holds the
  // number typed, so nothing that sums stock changes; this only says how to read it.
  qty_approx?: boolean | null;
  // R-559: comes off the site this many days after its last renewal (updated_at). Absent = stays up.
  expire_days?: number | null;
  /** R-569: made from this delivery; the server keeps `quantity` at its live count. */
  load_id?: string;
  /** R-569: the storefront lists each brand with its pairs. */
  show_brands?: boolean;
  /** R-569: the count reached 0 and marked it sold; pairs coming back make it available. */
  sold_by_count?: boolean;
  /** R-714: made from a pallet count and kept off the storefront until Send to storefront. */
  off_site?: boolean;
  /** R-714: what each load's count put in (count_core::lot_details_after), so a load brought in again replaces it. */
  from_counts?: unknown[];
  /** R-745: the product's SKU. Private, never on the storefront. */
  sku?: string;
  // Volume price breaks, ascending, per-unit prices. Absent on a lot that sells at one
  // price. See LotPriceTier for why the last row needs no upper bound.
  price_tiers?: LotPriceTier[] | null;
  size_run?: { size: string; qty: number }[] | null;
  price_text?: string | null;   // free-text price shown verbatim when price_type === "custom"
  // How the PRICE was entered, mirroring `qty_basis`. `asking_price` is ALWAYS the
  // figure `price_type` describes — a per-pallet lot stores `price_type: "total"` and
  // the multiplied-out whole-load price — so every existing value/profit sum stays
  // correct. `price_per_pallet` is the figure the supplier actually quoted, kept so the
  // form shows it back and every surface can print "$1,500 per pallet · $3.16 / unit".
  price_basis?: "total" | "per_pallet" | null;
  price_per_pallet?: number | null;
  open_to_offers?: boolean | null;  // storefront shows a "Make an offer" form when true
  // Shopify-style variants: option TYPES (Color, Size…) each with their values, and
  // one variant row per combination the seller stocks, with its own qty + price.
  options?: LotOption[] | null;
  variants?: LotVariant[] | null;
  // Extra categories beyond the primary `category` column (multi-category lots). The
  // primary stays in the column for existing segment/newsletter matching; the full set
  // lives here and shows on the lot + storefront.
  categories?: string[] | null;
  // Brand / style tags (R-310) — a SECOND namespace, never categories. Categories are
  // buyer segments: they pick the newsletter audience and are published verbatim as
  // tiles on the BJM homepage, so "Nike" as a category would blast the wrong segment and
  // grow a brand tile. Tags only filter — on the storefront and on bjmdistributions.com.
  tags?: string[] | null;
  // Free-form / picked condition of the goods (New, Customer returns, Shelf pulls…).
  condition?: string | null;
  // The prior asking price, stamped when the price is DROPPED — powers the "reduced from
  // X" indicator on the card, detail, and storefront. Cleared when the price rises back.
  prev_price?: number | null;
  // Public manifest summary saved from the analyzer — the storefront renders a
  // "what's inside" panel from it. Internal pricing (retail/margin/bid) is NOT kept here.
  manifest?: LotManifestSummary | null;
}
/** Public-safe manifest summary persisted on a lot and shown on the storefront. */
export interface LotManifestSummary {
  units: number;        // total unit count (sum of the quantity column)
  lines: number;        // number of product-line rows
  categories: { name: string; quantity: number }[];  // per-category unit counts, desc
}

/** Facebook Page connection status for the Settings UI (never carries tokens). */
export interface FbStatus {
  has_app: boolean;          // App ID + secret saved
  connected: boolean;        // a Page is connected and postable
  page_name: string | null;  // the connected Page's name
  redirect_uri: string;      // exact URI to register in the Meta app
}
/** A Facebook Page the user manages, returned during connect for selection. */
export interface FbPageLite {
  id: string;
  name: string;
}
export interface Offer {
  id: string;
  lot_id: string;
  name: string;
  email: string;
  amount: number | null;
  message: string;
  status: string;      // new | accepted | declined
  offer_type: string;  // per_unit | lot
  created_at: string;
}
export interface LotOption { name: string; values: string[] }
export interface LotMatch {
  client_id: string;
  client_name: string;
  score: number;
  bought: string;
  unit_price: number;
  qty: number;
  invoice_id: string;
  invoice_number: string;
  issue_date: string;
  closed: boolean;
  price_close: boolean;
  shared: string[];
}

/** R-768: one row of a pallet manifest (pallet_manifest.rs `Row`). `listing` is its Inventory price a unit, `cost` its
 *  landed cost a unit; null when there is none. */
export interface PalletManifestRow { key: string; product: string; variant: string; sku: string; qty: number; listing: number | null; cost: number | null }
export interface PalletManifest { pallets: number; units: number; rows: PalletManifestRow[] }
/** R-768: a row as it goes on the sheet. */
export interface PalletManifestLine { product: string; variant: string; sku: string; qty: number; price: number | null }

export interface LotVariant {
  values: string[];              // one value per option, aligned to options order (e.g. ["Red","M"])
  qty: number;
  price?: number | null;         // per-variant price; null → falls back to the lot's asking price
}

/** One volume price break: "this many units and up, at this price PER UNIT". The rows are
 *  kept ascending by `min_qty` and the LAST one is open-ended by construction — every row
 *  runs until the next one starts, so the highest is the fixed rate. The first row's
 *  `min_qty` IS the lot's MOQ (`LotDetails.moq` is written from it), so the two cannot
 *  disagree. */
export interface LotPriceTier { min_qty: number; price: number }

export interface FollowUpRule {
  id: string;
  name: string;
  trigger_type: string;
  trigger_value: number;
  action_type: string;
  email_subject: string | null;
  email_body: string | null;
  is_active: boolean;
  created_at: string;
}

export interface FollowUpLogEntry {
  id: string;
  rule_id: string;
  client_id: string | null;
  triggered_at: string;
  action_taken: string;
  details: string | null;
}

export interface ManifestGroup {
  name: string;
  items: number;       // number of line rows in this group
  quantity: number;    // sum of the quantity column (units) in this group
  total_retail: number;
}

/** What the parser actually did — shown in the UI so a mis-read price column is visible. */
export interface ManifestDetection {
  format: string;                  // "csv" | "tsv" | "xlsx" | "pdf" | "pdf (AI)"
  sheet: string | null;            // spreadsheet tab the rows came from
  header_row: number;              // 1-based; 0 = header synthesised (the PDF paths)
  description_col: string | null;
  quantity_col: string | null;
  price_col: string | null;
  category_col: string | null;
  brand_col: string | null;
  price_is_extended: boolean;      // price already includes qty, so it wasn't multiplied
  code_col?: string | null;        // R-430: UPC/SKU/model column
  condition_col?: string | null;   // R-430: condition/grade column
  cost_col?: string | null;        // R-564: cost column, when the sheet has one
  note: string | null;             // caveats: what the reader noticed, qty defaulted to 1
}

/** R-430: one product line as read. Retail and sheet_price are extended (x units). */
export interface ManifestLine {
  row: number;            // 1-based sheet row; 0 when the file has no rows (a PDF)
  title: string;
  qty: number;
  retail: number;
  sheet_price: number | null;
  category: string;
  brand: string | null;
  guessed: boolean;       // category read from the title, not the sheet
  code: string;
  condition: string;
  // R-564: where the line sits and how its category and brand were settled.
  page: string;
  section: string;
  placed: ManifestPlaced;
  brand_from: "sheet" | "rule" | "known" | "none";
}

/** R-564: how a category was settled. sheet = the sheet's own column, rule = Jack's rule, list = the built-in word list (only a suggestion), none = not placed. */
export type ManifestPlaced = "sheet" | "rule" | "list" | "none";

/** How the sheet prices itself. pct = a % of retail, unit = a price per unit, line = per line. */
export interface ManifestSheetPricing {
  kind: "pct" | "unit" | "line" | "none";
  pct: number | null;
  unit: number | null;
  evidence: string;
  total: number | null;
}

export interface ManifestAnalysis {
  categories: ManifestGroup[];        // by the manifest's category column, else keyword guess
  brands: ManifestGroup[];            // by the manifest's brand column; empty if none
  categories_from_manifest: boolean;  // false = fell back to keyword guess
  total_retail: number;
  overall_margin_pct: number;   // completed deals' average margin: a hint only
  total_items: number;      // number of product line rows analyzed
  total_quantity: number;   // sum of the quantity column — the real unit count
  skipped_rows: number;
  detection: ManifestDetection;
  // R-396: how much of the breakdown is guesswork, and what was left out and why.
  uncategorized_lines: number;
  uncategorized_retail: number;
  categories_guessed: number;   // lines whose category was read from the title
  brands_from_titles: boolean;
  unpriced_lines: number;
  skipped_note: string | null;
  lines: ManifestLine[];
  sheet_pricing: ManifestSheetPricing | null;   // null for a PDF
  // R-564: the reader's extra fields.
  pages: ManifestPageInfo[];
  sections: ManifestSectionInfo[];
  columns: ManifestColumnInfo[];
  header_signature: string;
  needs_map: boolean;
  checks: ManifestCheck[];
  stated: ManifestStated | null;
  products: ManifestProduct[];
  review: ManifestReview;
  cost_only: boolean;
  /** R-640: the money columns are in this currency (a code like "EUR"), not dollars. */
  currency?: string | null;
}

// ── Manifest analyzer, R-564 ────────────────────────────────────────────────
// Mirrors src-tauri/src/manifest_split.rs (shared reader) and manifest_store.rs.

/** roles: description, quantity, retail_unit, retail_ext, cost, sheet_price, category, brand, code, condition, photo. Values are 0-based sheet columns. */
export interface ManifestColumnMap { header_row: number | null; roles: Record<string, number> }

export type ManifestRuleKind = "word" | "phrase" | "upc_prefix" | "sheet_category" | "brand_word";
export interface ManifestRule { id: string; kind: ManifestRuleKind; pattern: string; category: string | null; brand: string | null }
/** A rule as the store keeps it. */
export interface ManifestRuleRecord extends ManifestRule { source?: string | null; created_at?: string; updated_at?: string }

export interface ManifestReadOptions {
  pages: string[] | null;
  sections_off: string[];
  columns: ManifestColumnMap | null;
  rules: ManifestRule[];
  resolve_only: boolean;
  /** R-640: dollars for one unit of the sheet's currency; with it the reader turns every money cell into dollars. */
  fx_rate?: number | null;
  /** R-640, kept with the options only (the reader ignores them): the currency Jack read it as, and the day of a fetched rate (null when he typed it). */
  currency?: string | null;
  fx_date?: string | null;
}

export interface ManifestPageInfo {
  name: string; rows: number;
  kind: "lines" | "summary" | "pricing" | "totals" | "copy" | "empty";
  read: boolean; header_row: number | null; same_header_as: string | null;
}
export interface ManifestStated { units: number | null; retail: number | null; source: string }
export interface ManifestSectionInfo {
  key: string; page: string; name: string; first_row: number; last_row: number;
  lines: number; units: number; retail: number; read: boolean; stated: ManifestStated | null;
}
export interface ManifestColumnInfo { index: number; header: string; role: string | null; samples: string[] }
export interface ManifestCheck {
  severity: "red" | "amber"; code: string; text: string;
  fix: "columns" | "lines" | "pages" | "none"; rows: number[];
}
export interface ManifestProduct {
  key: string; title: string; code: string; brand: string | null; category: string; placed: ManifestPlaced;
  qty: number; retail: number; cost: number | null; rows: number[]; lines: number; picture: string | null;
}
export interface ManifestReviewGroup {
  key: string; kind: ManifestRuleKind; pattern: string; label: string;
  lines: number; units: number; retail: number; suggested: string | null;
}
export interface ManifestReview {
  groups: ManifestReviewGroup[]; brands: ManifestReviewGroup[];
  /** The built-in category names (manifest_category::category_names). */
  category_names?: string[];
}

/** One saved manifest as the list shows it. Lines and products live in `analysis` (get_manifest). */
export interface SavedManifest {
  id: string; name: string; supplier: string | null; source_name: string | null;
  ask: number | null; status: string;
  lot_id: string | null; load_id: string | null;
  /** Totals read: { lines, units, retail }. The desktop store hands the object; the server also sends the text. */
  totals?: { lines?: number; units?: number; retail?: number } | null;
  totals_json?: string | null;
  /** The options it was read with (ReadOptions): the object from the desktop store, the text from the server. */
  options?: Partial<ManifestReadOptions> | null;
  options_json?: string | null;
  /** The column map it was read with, JSON text (ManifestColumnMap). */
  column_map?: ManifestColumnMap | Record<string, never> | null;
  /** Absolute path of the kept file, or null when it is gone from this computer. */
  file_path: string | null;
  created_at: string; updated_at: string; archived: boolean;
}
/** get_manifest: the row with its lines and products parsed. The reading itself is not kept whole. */
export interface SavedManifestFull extends SavedManifest { lines: ManifestLine[]; products: ManifestProduct[] }
/** save_manifest keeps exactly what it is given; nothing is read again. id set replaces a manifest already saved. */
export interface SaveManifestRecord {
  id: string | null; path: string; name: string; supplier: string | null; source_name: string | null;
  ask: number | null; status: string;
  pages: ManifestPageInfo[]; sections: ManifestSectionInfo[]; column_map: ManifestColumnMap | null;
  options: ManifestReadOptions; totals: { lines: number; units: number; retail: number };
  stated: ManifestStated | null; lines: ManifestLine[]; products: ManifestProduct[];
}
/** R-653: one page of a manifest as the text of its cells, row by row (manifest_split::grid). */
export interface ManifestGridSheet { name: string; rows: string[][] }
export interface ManifestColumnMapRecord {
  id: string; signature: string; name: string;
  map?: ManifestColumnMap; map_json?: string; created_at: string; updated_at?: string;
}

// ── Manifest split (R-379) ──────────────────────────────────────────────────
// Mirrors src-tauri/src/manifest_split.rs. The plan is worked out in Rust on every
// call; nothing here computes a figure.

/** pct = a % of retail, unit = a price per unit, sheet = each line's own sheet price. */
export interface SplitPriceRule { mode: "pct" | "unit" | "sheet" | "none"; value?: number | null }

export interface SplitEdits {
  names?: Record<string, string>;
  combine?: Record<string, string>;        // split key -> the key it joins
  pricing?: Record<string, SplitPriceRule>;
  line_prices?: Record<string, number>;    // row -> unit price
  hidden_cols?: number[];
  show_cols?: number[];                    // cost-like columns (left out by default) put back
  skip?: string[];
}

export interface SplitChoice { id: string; label: string; input: "pct" | "money" | null }

export interface SplitQuestion {
  id: string;
  text: string;
  detail: string | null;
  choices: SplitChoice[];
  answer: string;        // Jack's answer, or the suggestion
  answered: boolean;
  value: number | null;  // the number beside a choice that takes one
}

export interface SplitColumn { index: number; header: string; role: string; hidden: boolean }

export interface SplitOut {
  key: string;
  name: string;
  lines: number;
  units: number;
  retail: number;
  sheet_price: number | null;
  price: number | null;
  rule: SplitPriceRule;
  photos: number;
  unpriced: number;      // lines the rule gives no price, so the total is short by them
  skipped: boolean;
  examples: string[];
  category: string | null;  // for a split by category: the category its lines share
}

export interface SplitPlan {
  file_name: string;
  format: string;
  sheet: string | null;
  header_row: number;
  questions: SplitQuestion[];
  notes: string[];
  columns: SplitColumn[];
  sheet_pricing: { kind: "pct" | "unit" | "line" | "none"; pct: number | null; unit: number | null; evidence: string; total: number | null };
  totals: {
    lines: number; units: number; retail: number; sheet_price: number | null; price: number | null;
    kept_lines: number; kept_units: number; kept_retail: number;  // the manifests not left out
  };
  splits: SplitOut[];
  photos: { in_cell: number; placed: number; web: number; lines_with_photo: number; link_column: string | null };
  reconciles: boolean;
  show_price: boolean;
}

export interface SplitLine {
  row: number;
  desc: string;
  qty: number;
  retail: number;
  sheet: number | null;
  unit: number | null;
  total: number | null;
  edited: boolean;
  photo: boolean;
}

export interface ExportedSplit {
  key: string;
  name: string;
  file: string;
  lines: number;
  units: number;
  retail: number;
  price: number | null;
  cost: number | null;
  photos: string[];
  categories: { name: string; quantity: number }[];
  category: string | null;  // the category a lot from this split files under
}

export interface ProfitForecast {
  actual_profit_mtd: number;
  projected_profit: number;
  total_forecast: number;
  pipeline_value: number;
  open_deal_count: number;
  overall_win_rate: number;
  win_rate_label: string;
}

// R-290 customer portal — buyer logins at portal.ecliptr.app. Server-only records,
// read and changed over REST (src-tauri/src/customer_portal.rs).
export interface CustomerPortalAccount {
  id: string;
  email: string;
  status: "active" | "suspended";
  created_at: string;
  last_login_at: string;
}
export interface CustomerPortalAccess {
  client_id: string;
  client_name: string;
  company: string;
  client_email: string;
  last_activity: string;
  accounts: CustomerPortalAccount[];
  invite: {
    link: string; email: string; created_at: string; expires_at: string;
    status?: "open" | "expired";
    email_status?: "" | "queued" | "sent" | "failed";
    email_error?: string;
    emailed_at?: string;
  } | null;
}
export interface CustomerPortalEligible {
  client_id: string;
  client_name: string;
  company: string;
  email: string;
  completed_deals: number;
  last_completed: string;
  has_login: boolean;
  open_invite: boolean;
  blocked: string | null;
}
export interface CustomerPortalInvite {
  ok: true;
  link: string;
  email: string;
  expires_at: string;
  sent: boolean;
  send_error: string | null;
}

export interface SyncStatus {
  events_applied: number;
  last_applied: string | null;
}

export interface OllamaModel {
  name: string;
  size?: number;
}

/** Public storefront configuration (synced; the server serves the catalog from it). */
export interface StorefrontConfig {
  enabled: boolean;
  token: string;
  url: string | null;
  show_prices: boolean;
  show_logo: boolean;
  title: string;
  subtitle: string;
  contact_wa: string;
  contact_email: string;
  accent: string;
  bg: string;
}

/** Fields from the free rule-based parser (server /api/tools/parse-loads). */
export interface ParsedLoad {
  title?: string | null;
  description?: string | null;
  category?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  total_cost?: number | null;
  asking_price?: number | null;
  price_type?: string | null;
  condition?: string | null;
  location?: string | null;
  supplier?: string | null;
  notes?: string | null;
  pallets?: number | null;
  msrp?: number | null;
  avg_msrp?: number | null;
  moq?: number | null;
  size_run?: { size: string; qty: number }[] | null;
  // Per-pallet quoting off a supplier message ("450-500 UNITS PER PALLET / $1,500 A
  // PALLET"). `quantity` and `asking_price` above are already multiplied out; these are
  // the quoted figures, so the form can show back what was actually said.
  qty_per_pallet?: number | null;
  qty_per_pallet_max?: number | null;
  price_per_pallet?: number | null;
}

/// A forwarded supplier post waiting to be turned into inventory. Lives on the
/// server (it can arrive while this computer is asleep); nothing exists as a lot
/// until it's approved. `photos` are server-relative `media/inbound/...` paths.
// R-810: Draft deals types (clienthub-api routes/draft_deals.rs).
export interface WhatsappLotInput {
  name: string;
  quantity?: number;
  asking_price?: number;
  category?: string | null;
  price_type?: string;
  details_json?: string | null;
}

export interface DraftDeal {
  /** R-829: on the answer to a save, the supplier the draft is now tied to and how it was found. */
  supplier_link?: { id: string; name: string; how: "id" | "name" | "email" | "phone" | "new" } | null;
  id: string;
  org_id: string;
  source: string;
  state: "pending" | "open" | "sent" | "private" | "dropped";
  name: string;
  description?: string | null;
  category?: string | null;
  location?: string | null;
  notes?: string | null;
  quantity?: number | null;
  price_type: string;
  details_json?: string | null;
  details?: Record<string, unknown>;
  supplier_total?: number | null;
  markup_kind: "per_unit" | "percent";
  markup_value?: number | null;
  asking_price?: number | null;
  can_blast: boolean;
  no_blast_reason?: string | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  contact_role?: string | null;
  photos_json: string;
  photos: string[];
  files_json: string;
  files: string[];
  fingerprint?: string | null;
  lot_id?: string | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  sent_by?: string | null;
  sent_at?: string | null;
  dropped_by?: string | null;
  dropped_at?: string | null;
  missing: ("price" | "photos" | "supplier_contact")[];
  stage: "missing_info" | "ready" | null;
  photos_loading?: boolean;
  photos_expected?: number;
  photos_failed?: number;
  photos_error?: string | null;
  lot: WhatsappLotInput & Record<string, unknown>;
  server?: string;
}

export interface DraftListResponse {
  drafts: DraftDeal[];
  counts: {
    pending?: number;
    missing_info: number;
    ready: number;
    open: number;
    dropped: number;
  };
  server?: string;
}

export interface DraftFeedSettings {
  on: boolean;
  made_at?: string | null;
  last_upload_at?: string | null;
  last_result?: Record<string, unknown> | null;
  key?: string;
  address?: string;
  server?: string;
}

// R-559: the Muse upload address, as the server answers it (clienthub-api routes/lot_feed.rs).
export interface LotFeedSettings {
  on: boolean;
  review: boolean;
  expire_days: number;
  made_at: string | null;
  last_upload_at: string | null;
  last_result: {
    rows: number; added: number; waiting_for_approval: number; already_listed: number;
    repeated_in_file: number; rows_with_photo_problems: number; refused: { row: number; why: string }[];
  } | null;
  address?: string;
  key?: string;
}

// R-675: one upload waiting for approval, as the server answers it. `photos` are paths on `server`;
// `photos_ready` is false while they are still being fetched from the links the sheet gave.
export interface LotFeedHeld {
  kind: "new" | "repeat";
  lot_id: string | null;
  draft: {
    name: string; description: string | null; category: string | null; quantity: number; total_cost: number;
    asking_price: number; price_type: string; notes: string | null; supplier: string | null; location: string | null;
    details: Record<string, unknown> | null;
  } | null;
  photo_links: number;
  photos: string[];
  photos_ready: boolean;
  photos_failed: number;
  server: string;
}

/** R-679: one upload in the list of every waiting upload (`server` is on the list). */
export type LotFeedWaiting = Omit<LotFeedHeld, "server"> & { approval_id: string; created_at: string };

/** R-679: the whole edit form of a waiting upload. Cost is per unit on a per-unit price, the load otherwise. */
export interface LotFeedDraftInput {
  name: string; price: number; price_type: string; price_text: string; quantity: number; cost: number;
  supplier: string; location: string; category: string; description: string; notes: string;
}

// R-562: the Google calendar, as the server answers it (clienthub-api routes/calendar.rs).
export interface CalendarPerson {
  staff_id: string; name: string; email: string;
  may_main: boolean; may_logistics: boolean;
  main: boolean; logistics: boolean;
  main_shared: boolean; logistics_shared: boolean;
  is_account: boolean;
}
export interface CalendarState {
  app_set: boolean;
  owner?: boolean;
  client_id: string;
  connected: boolean;
  account_email: string;
  connected_at: string;
  last_sync_at: string;
  last_error: string;
  events: { main?: number; logistics?: number };
  people: CalendarPerson[];
  callback?: string;
  url?: string;
}

export interface CalendarPlan {
  id: string;
  title: string;
  notes: string;
  week_of: string;
  due_day: string;
  due_time: string;
  remind: boolean;
  urgent: boolean;
  color: string;
  assignee_id: string;
  assignee_name: string;
  created_by: string;
  created_by_name: string;
  position: number;
  done: boolean;
  done_at: string;
  created_at: string;
  updated_at: string;
}

export type CalendarEventCategory = "plans" | "money" | "trucks" | "calls";
export type CalendarEventKind = "plan" | "bill" | "carrier" | "payday" | "invoice" | "repeat" | "pickup" | "delivery" | "call" | "task";

export interface CalendarEventItem {
  key: string;
  id: string;
  kind: CalendarEventKind;
  category: CalendarEventCategory;
  day: string;
  time: string;
  title: string;
  subtitle: string;
  notes?: string;
  location?: string;
  status?: string;
  amount?: number | null;
  tone?: "in" | "out" | "";
  color?: string;
  remind?: boolean;
  assignee_id?: string;
  done: boolean;
  urgent: boolean;
  scope?: "personal" | "company";
  companion?: boolean;
  editable?: boolean;
  target?: { tab: string; route: string; id: string };
  plan?: CalendarPlan;
}

export interface CalendarViewResponse {
  today: string;
  this_monday: string;
  focus_week: string;
  from: string;
  to: string;
  is_admin: boolean;
  google_connected: boolean;
  admins: { id: string; name: string }[];
  events: CalendarEventItem[];
  overdue_plans: CalendarPlan[];
  week_ideas: CalendarPlan[];
  ideas: CalendarPlan[];
  attention: {
    overdue_plans: number;
    overdue_money: number;
    unbooked_loads: { id: string; code: string; day: string; place: string; route: string }[];
    pending_calls: { id: string; name: string; company: string; best_time: string; urgent: boolean; route: string }[];
  };
}

export interface CalendarPlanInput {
  title?: string;
  notes?: string;
  week_of?: string;
  due_day?: string;
  due_time?: string;
  remind?: boolean;
  urgent?: boolean;
  color?: string;
  assignee_id?: string;
  position?: number;
  done?: boolean;
  archived?: boolean;
}

export interface InboundLoad {
  id: string;
  source: string;
  sender: string;
  body: string;
  photos: string[];
  parsed: ParsedLoad[];
  received_at: string;
}

/// One lot to create out of a candidate. Snake_case: this crosses to the server.
export interface ApproveLotInput {
  name: string;
  description?: string | null;
  category?: string | null;
  quantity?: number | null;
  total_cost?: number | null;
  asking_price?: number | null;
  price_type?: string | null;
  supplier?: string | null;
  location?: string | null;
  notes?: string | null;
  details_json?: string | null;
  photos: string[];
}

export interface CsvPreview {
  headers: string[];
  rows: string[][];
  total_rows: number;
}

export interface ColumnMapping {
  fields: Record<string, string>;
  metadata_keys: string[];
}

export interface LotMediaFile {
  path: string;
  lot_name: string;
}

export interface LotMediaFiles {
  photos: LotMediaFile[];
  manifests: LotMediaFile[];
}

export interface WhatsappSettings {
  template: string;
  lot_format: string;
  footer: string;
  phone: string;
}

export interface WelcomeEmail {
  enabled: boolean;
  since: string;   // when the switch was last turned on (RFC 3339), "" if never
  subject: string; // supports {first_name} {company} {sender_name}
  body: string;
}

export interface NewsletterProductTemplate {
  intro: string;      // wraps the top of the list (supports {first_name})
  outro: string;      // wraps the bottom
  lot_format: string; // per-product block: {title} {units} {price_per_unit} {price} {link}
}

export interface GoogleContact {
  resource_name: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  organization: string | null;
  street_address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
}

export interface ImportSummary {
  imported: number;
  skipped: number;
  errors: string[];
}

export interface BankRow {
  posted_at: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  memo_raw: string;
  rail: string;
  category: string;
  counterparty_name: string;
  fitid: string;
  wire_ref: string;
  check_num: string;
  balance: number;
}
/** R-579: what a statement says about itself; `ending - beginning` is its net. */
export interface StatementInfo {
  period_start: string;
  period_end: string;
  beginning: number;
  ending: number;
}
export interface BankPreview {
  format: "ofx" | "csv";
  total: number;
  has_fitid: boolean;
  sample: BankRow[];
  statement?: StatementInfo | null;
  rows_net?: number;
}
export interface BankImportSummary {
  imported: number;
  skipped: number;
  /** R-518: rows the bank feed already brought in on this account, skipped (counted in `skipped` too). */
  from_feed?: number;
  errors: string[];
  format: "ofx" | "csv";
  has_fitid: boolean;
  statement?: StatementInfo | null;
}
/** R-579: one period of one account on Check books. */
export interface CheckPeriod {
  start: string;
  end: string;
  statement: { beginning: number; ending: number; net: number; rows: number; imported_at: string; file_name: string } | null;
  ledger_net: number;
  ledger_rows: number;
  difference: number | null;
  duplicates: number;
  withdrawn: number;
}
export interface CheckAccount {
  account: string;
  mask: string;
  recon: ReconAccount | null;
  periods: CheckPeriod[];
}
export interface BankTxn {
  id: string;
  /** R-289: the bank has not posted this yet (Plaid's pending flag, stamped since v0.16.63). */
  pending?: boolean;
  /** R-289: the bank retracted this row; it was kept because it holds booked work. */
  retracted?: boolean;
  /** R-288: booked from history at this time (undoable), and the category it had before. */
  auto_booked_at?: string | null;
  auto_booked_from?: string | null;
  /** R-295: the deals this money is linked to (one entry per allocation). */
  links?: { deal_id: string; role: string; amount: number }[];
  posted_at: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  /** A MACHINE GUESS at the payment method, never a confirmation.
   *  `bank_import::classify` string-matches the raw memo and persists `rail` on
   *  every statement parse path (OFX, CSV, PDF); its own doc comment says "This is
   *  a SUGGESTION only". Replaying it over the live ledger's 1,342 rows sets a
   *  non-empty `rail` on 690 of them. So this may be shown as `likely` and must
   *  NEVER be read as `certain` or taught to the payee memory — use
   *  `confirmed_method` for that. */
  rail: string;
  /** The payment method a HUMAN confirmed — one of BANK_METHODS, or "" for not
   *  set. `set_bank_txn_review` is its only writer. Plaid supplies no payment_meta
   *  for this institution (0 of 1,342 rows, measured 2026-08-17), so this is the
   *  only certain answer the ledger holds. The memo classifier's guesses are
   *  computed at read time and never written, which is what keeps "certain" and
   *  "likely" apart. */
  confirmed_method: string;
  category: string;
  counterparty_name: string;
  counterparty_type: string;
  counterparty_id: string;
  wire_ref: string;
  reviewed: boolean;
  account_id: string;
  allocated: number;
  alloc_count: number;
  unallocated: number;
  balance?: number | null;      // running balance — populated for statement imports, not Plaid
  posted_dt?: string | null;    // exact timestamp from the bank when available (Plaid datetime)
  /** The bank's OWN payment method from raw_json.pm.payment_method, when it sends
   *  one. Null on every row today (Plaid sends no payment_meta for this
   *  institution) — read anyway so the method facet is field-first the day some
   *  institution starts supplying it. */
  bank_method?: string | null;
  /** A free-text note on the transaction itself (R-256) — not the deal
   *  allocation's note. `set_bank_txn_review` is its only writer. */
  note: string;
}
/// The fields a review save may change. Every one is optional because a save
/// sends only what the user actually edited (see setBankTxnReview).
/// `confirmed_method` is the human's payment method (R-157) — see BankMethod.
/// `rail` is deliberately NOT here: it is the importer's guess and no UI action
/// may overwrite it, or a guess and an answer become indistinguishable again.
export type BankTxnReviewPatch = Partial<
  Pick<BankTxn, "category" | "counterparty_name" | "counterparty_type" | "counterparty_id" | "confirmed_method" | "reviewed" | "note">
>;
/** R-314: a real money movement (wire/Zelle/real-time/cash) not yet tied to a deal —
 *  the "tie out" backlog. `kind` is `bank_import::rail_of(description)`, computed at
 *  read time same as the server's `kind_of` twin, never written to `bank_txn`. */
export interface TieOutRow {
  id: string;
  posted_at: string;
  direction: "in" | "out";
  amount: number;
  remaining: number;
  description: string;
  counterparty_name: string;
  account_id: string;
  category: string;
  reviewed: boolean;
  kind: "wire" | "zelle" | "rtp" | "cash";
  /** R-468: taken off the Tie out list by hand. Changes no figure. */
  hidden: boolean;
}
// R-282 accountant portal — one row per edit the accountant made on the web (ecliptr.app/staff)
// to a bank transaction. `field` is one of category|note|confirmed_method|reviewed; `old_value`/
// `new_value` are always strings (raw category key, "true"/"false", etc.) for the UI to translate.
export interface BooksChange {
  id: string;
  bank_txn_id: string;
  user_id: string;
  user_name: string;
  field: "category" | "note" | "confirmed_method" | "reviewed";
  old_value: string;
  new_value: string;
  created_at: string;
  seen_at: string | null;
  txn_posted_at: string;
  txn_description: string;
  txn_amount: number;
  txn_direction: "in" | "out";
  txn_account_id: string;
}
export interface BooksChangesResponse {
  changes: BooksChange[];
  total: number;
  unseen: number;
}
export interface BankTxnSummary {
  total: number;
  reviewed: number;
  sum_in: number;
  sum_out: number;
  unallocated_in: number;
  unallocated_out: number;
  unclassified: number;
}
export interface DedupeGroup {
  keep: string;
  ids?: string[];
  remove?: string[];
  account: string;
  date: string;
  amount: number;
  direction: string;
  description: string;
  count?: number;
  reason?: string;
  cross_account?: boolean;   // removal exists only because two account labels were merged
  kind?: "identical" | "same reference"; // same reference = the bank's reference matches, R-287
  date_moved?: boolean;
  kept_extras?: boolean;     // review note: booked extras stay, the bank's feed shows fewer
}
export interface AccountMerge { from: string; to: string; rows: number; proof?: string }
export interface DedupeResult {
  dry_run: boolean;
  total_transactions?: number;
  auto_groups?: number;
  auto_remove?: number;
  booked_duplicates?: number;  // booked copies whose kept twin is booked the same way
  reference_matches?: number;  // same bank reference, date moved
  removed?: number;
  booked_removed?: number;
  skipped_changed?: number;    // booked or linked while cleaning
  skipped_no_backup?: number;  // backup write failed, so not removed
  sync_write_failed?: number;  // removed here, sync log write failed
  skipped_now_referenced?: number;
  relabelled?: number;
  account_merges?: AccountMerge[];
  review: DedupeGroup[];
  review_count: number;
  sample?: DedupeGroup[];
  backup_table?: string;
}
export interface BankAllocation {
  id: string;
  deal_flow_id: string;
  amount: number;
  role: string;
  note: string;
  deal_name: string;
  invoice_number: string;
  client_name: string;
}
export interface DealAllocation {
  id: string;
  bank_txn_id: string;
  amount: number;
  role: string;
  note: string;
  posted_at: string;
  direction: "in" | "out";
  counterparty_name: string;
  description: string;
  wire_ref: string;
  rail: string;
  txn_amount: number;
  source_format: string; // "manual_cash" for a hand-entered line
  txn_note: string; // the linked bank transaction's own note, distinct from `note` above
}
export interface RefundRow {
  id: string;
  amount: number;
  method: string;
  source: string;
  source_supplier_ref: string;
  keep_rep_cut: boolean;
  reason: string;
  refunded_at: string;
  bank_txn_id: string; // "" when this refund is a custom amount (not from the bank feed)
  /** Which store this line came from. "refund" = a `refunds` row (remove with
   *  deleteRefund, which also tears down its allocation). "allocation" = a bare
   *  refund_out bank allocation booked from Financials with no refunds row
   *  (remove with removeBankAllocation). The two are unioned counted-once by
   *  list_refunds, so a line never appears twice. */
  origin: "refund" | "allocation";
}
export interface DealReceipt {
  id: string;
  amount: number;
  label: string;
  received_at: string;
}
/** A deal restated around a short shipment (R-163), off `dealFlowPayout().shortage`.
 *  The input is `shortage_units` — a COUNT. Every figure below is derived from it
 *  and the rates already on record, so nobody retypes a price.
 *
 *  `expected` is the deal if the supplier takes the short units back and pays what
 *  is owed. `actual` counts only money that has really moved. They are separate on
 *  purpose: when the supplier keeps our money, cost does not fall and the profit on
 *  the kept units is zero — never the figure the unit math alone suggests. */
export interface DealShortage {
  /** false when nobody has recorded a shortage yet — which is not the same as 0 short. */
  recorded: boolean;
  invoice_units: number;    // what the invoice says, and it is never rewritten
  shortage_units: number | null;
  kept_units: number;
  buyer_rate: number;
  buyer_rate_blended: boolean;      // averaged across several invoice lines
  supplier_rate: number;
  supplier_rate_estimated: boolean; // no supplier quantity on record; cost spread over invoice units
  suggested_buyer_refund: number;
  suggested_supplier_refund: number;
  supplier_refund_owed: number | null; // an explicit figure (0 = agreed, nothing owed)
  /** R-325: per-load charges (freight, wire fees) left out of the two rates above,
   *  counted across both the invoice lines and the cost lines. */
  charges_excluded: number;
  supplier_refund_expected: number;
  supplier_refund_actual: number;      // landed as a refund_in allocation with a live bank txn
  supplier_gap: number;                // never netted against what we owe the buyer
  expected: { units: number; revenue: number; cost: number; profit: number };
  actual: { units: number; revenue: number; cost: number; profit: number };
}
export interface UnallocatedTxn {
  id: string;
  posted_at: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  counterparty_name: string;
  wire_ref: string;
  rail: string;
  category: string;
  original: number;    // full transaction amount (never changes)
  mine: number;        // already allocated to THIS deal
  allocated: number;   // total claimed across all deals
  unallocated: number; // money still free to allocate anywhere (original − allocated)
}
/** R-488: a buy, what one warehouse product or one delivery cost (buy_core.rs works every share out). */
export type BuyKind = "goods" | "ship" | "refund";
/** R-596: one line of a supplier's invoice. */
export interface InvoiceLine { what: string; qty: number; price: number }
/** R-596: where a purchase order stands, read from facts and never set by hand. */
export type PurchaseState = "ordered" | "on_truck" | "received" | "refund_owed" | "done" | "sold_out";
export interface BuyInput {
  item_id?: string; load_id?: string; name?: string; supplier_id?: string; supplier_name?: string;
  units_bought?: number; goods_total?: number; ship_total?: number; notes?: string;
  /** R-596: the supplier's invoice. Lines make the total and the units; `[]` clears them. */
  invoice_no?: string; invoice_date?: string; lines?: InvoiceLine[];
  /** A number counts the units in (with `received_at`), null goes back to not counted. Absent keeps it. */
  units_received?: number | null; received_at?: string;
  /** A number types the refund owed over the worked-out one, null goes back to worked out. Absent keeps it. */
  refund_owed?: number | null; manifest_name?: string;
}
export interface BuyRollup {
  bought: number; sold: number; left: number; goods_total: number; ship_total: number; unit_cost: number;
  goods_paid: number; ship_paid: number; cost_sold: number; sales: number; received: number; other_cost: number;
  refunds: number; made_on_sold: number; made_so_far: number; sold_out: boolean; oversold: boolean;
  /** R-551: his markup on the trucks that brought it in. R-576: never in a cost or a Made figure, shown on its own. */
  markup_total: number;
  /** R-576: goods + shipping in, to the cent; `cost_on_hand` is the part no order has taken (the orders' shares plus it
   *  always come to `load_cost`); `markup_sold` is his markup on the orders so far. */
  load_cost: number; cost_on_hand: number; markup_sold: number;
  /** R-596: units ordered, units counted in (null until counted), the short, the refund owed (typed, else worked out from the
   *  short), received and still owed, what was spent (paid less refunds received), what the supplier is still owed, whether the
   *  cost each still leans on a refund not in yet, and the plain state. */
  units_ordered: number; units_received: number | null; short: number; refund_owed: number; refund_owed_typed: number | null;
  refund_received: number; refund_counted: number; refund_left: number; goods_net: number; spent: number; owed_supplier: number;
  cost_projected: boolean; state: PurchaseState;
}
export interface BuyOrder {
  id: string; invoice_id: string; number: string; client: string; stage: string; voided: boolean; count: number;
  undone: boolean; own_cost: boolean; typed: boolean; deal_flow_id?: string | null; goods: number; ship: number; markup: number;
  goods_paid: boolean; ship_paid: boolean; past_bought: boolean; cost: number; sales: number; received: number;
  other_cost: number; refunds: number; made: number; created_at: string;
  /** R-576: the buy's line as it stands on the deal now (0 when it is not there) and what the buy says it should be. */
  on_deal: number; wanted: number;
  /** R-715: the units its buyer came up short by, counted while the load is (or would be) sold out, and whether its deal
   *  has a refund. Additive: absent from an older desktop's reply. */
  short?: number; refunded?: boolean;
}
export interface BuyPayment {
  txn_id: string; kind: BuyKind; amount: number; posted_at: string; name: string; cash: boolean; booked_here: number; booked_elsewhere: number;
}
/** R-551: one truck that brings a buy in, as the screens list it. `rate` is what its carrier costs (paid, else the rate, else
 *  the quote's carrier cost); `paid` is null until its carrier is paid. `truck_no` is its place among the buy's live trucks
 *  (0 once cancelled) and `trucks` how many are live. */
export interface TruckRow {
  id: string; code: string; status: FreightStatus; truck_no: number; trucks: number; carrier: string; rate: number;
  paid: number | null; markup: number | null; quote_amount: number | null; bank_txn_id: string;
  pickup_date: string; delivery_date: string; delivery_window: string; delivery_appt_time: string; delivered_at: string; delivered_time: string;
}
/** R-551: what a buy's live trucks cost: how many, how many have a price, how many are paid, the carriers and his markup. */
export interface TruckCost { live: number; priced: number; paid: number; carrier: number; markup: number }
export interface BuyDetail {
  buy: {
    id: string; item_id: string; load_id: string; stock_name: string; name: string; supplier_id: string; supplier_name: string;
    units_bought: number; goods_total: number;
    /** The shipping in: what the trucks cost once the buy has one, else the typed figure (`ship_typed`). */
    ship_total: number; ship_typed: number; markup_total: number;
    notes: string; archived: boolean; on_the_way: boolean; created_at: string; updated_at: string;
    /** R-596 */
    invoice_no: string; invoice_date: string; lines: InvoiceLine[]; units_received: number | null; received_at: string;
    refund_owed_typed: number | null; manifest_name: string; from_deal_id: string; state: PurchaseState;
    /** R-715: when the load was marked sold out, "" while it is still selling. */
    sold_out_at?: string;
  };
  rollup: BuyRollup; unit_goods: number; unit_ship: number; unit_markup: number; trucks: TruckRow[]; truck_cost: TruckCost;
  orders: BuyOrder[]; payments: BuyPayment[];
  /** R-784: units sold off its pallets for cash, each with its share of the load's cost. */
  cash_sales?: CashSale[];
  missing: { invoice_id: string; number: string; count: number; own_cost: boolean }[];
  in_step: boolean; can_book_bank?: boolean;
  /** R-715: why the load cannot be marked sold out, on a sold-out read or a preview. */
  sold_out_error?: string | null;
}
/** R-552: a buy a payment can be tied to, with what each leg cost and what is booked on it. */
export interface BuyChoice {
  id: string; name: string; supplier_name: string; stock_name: string; on_the_way: boolean; trucks: number;
  goods_total: number; goods_paid: number; ship_total: number; ship_paid: number;
  /** R-596: the refund owed, the part that came in, and the supplier's invoice number. */
  refund_owed: number; refund_received: number; invoice_no: string;
}
export interface BuyBrief { id: string; name: string; units_bought: number; sold: number; unit_goods: number; unit_ship: number; unit_markup: number }
/** R-551: a buy started before its stock is here (On the way). */
/** R-596: one purchase order in the Purchases list. */
export interface PurchaseRow {
  id: string; name: string; supplier_id: string; supplier_name: string; item_id: string; load_id: string; on_the_way: boolean;
  buy: BuyDetail["buy"]; rollup: BuyRollup; truck_cost: TruckCost; orders: number; in_step: boolean;
}
export interface ComingBuy {
  id: string; name: string; supplier_id: string; supplier_name: string; goods_total: number; units_bought: number; created_at: string;
  truck_cost: TruckCost; trucks: TruckRow[]; goods_paid: number;
}
export interface StockWithBuy {
  kind: "item" | "load"; id: string; name: string; left: number; unit: "units" | "pairs"; updated_at: string;
  buy: { id: string; name: string; supplier_name: string; rollup: BuyRollup; orders: number; in_step: boolean; missing: number } | null;
}

export interface UnallocatedBankTxns {
  money_in: UnallocatedTxn[];
  money_out: UnallocatedTxn[];
}
/** R-435/R-438: a resold move as a deal records it in `metadata.resold_to` (on the refunded
 *  deal) or `metadata.resold_from` (on the deal the goods were sold again on). */
export interface ResoldMove {
  deal_flow_id: string;
  invoice_number?: string | null;
  amount: number;
  /** How much of the supplier's bank payment moved with the cost (absent on a move made before R-438). */
  moved_bank?: number;
  at: string;
  undone_at?: string;
  /** R-442: "refunds" when refund payments to the first buyer became the new deal's cost (a buy-back).
   *  R-443 retired making new ones; one made while it shipped still shows and can be undone. */
  kind?: "refunds";
  /** R-442: the first buyer, the payee of a buy-back. */
  buyer?: string;
}
/** R-757: a deal's invoice rows, units and what one unit cost, for the resell panel (`resale_core`). */
export interface ResaleInfo {
  deal_flow_id: string;
  invoice_number?: string | null;
  client_name?: string | null;
  rows: { description: string; qty: number; rate: number; amount: number; unit: boolean }[];
  units: number;
  units_away: number;
  units_available: number;
  unit_cost: number;
  /** True when no cost line carries a quantity: the goods cost over the units on the invoice. */
  unit_cost_estimated: boolean;
  goods: number;
  sale: number;
}
export interface ResaleChainDeal {
  id: string; invoice_number: string; client_name: string; stage: string;
  from_id: string | null; from_invoice: string | null;
  units: number; units_in: number; units_away: number; units_kept: number;
  sale: number; refunded: number; owed_left: number; owed_cancelled: number; refund: number; cost: number; profit: number;
  chain_complete: boolean;
}
export interface ResaleChainLink {
  from_id: string; to_id: string; from_invoice: string; to_invoice: string | null; to_client: string | null;
  units: number | null; amount: number; refund: number | null; at: string; cost_ok: boolean;
}
export interface ResaleChain {
  status: "complete" | "owed" | "ready";
  deals: ResaleChainDeal[];
  links: ResaleChainLink[];
  totals: { sale: number; refunded: number; owed_left: number; owed_cancelled: number; refund: number; cost: number; profit: number;
    goods_at_start: number; first_alone: number; vs_first_alone: number };
  checks: { adds_up: boolean; profit_sum: number; units_known: boolean; units_start: number; units_end: number; units_ok: boolean;
    cost_once: boolean; cost_issues: { from_invoice: string; to_invoice: string | null }[] };
}
/** R-757: the live cost moves joining deals into resale chains (a retired buy-back is not one). */
export const liveResale = (m: ResoldMove) => !m.undone_at && m.kind !== "refunds";

export function resoldMoves(flow: { metadata?: string | null } | null | undefined, key: "resold_to" | "resold_from"): ResoldMove[] {
  try { return (JSON.parse(flow?.metadata || "{}")[key] || []) as ResoldMove[]; } catch { return []; }
}
/** R-438: a cost line written by a resold move; one half of a pair, never edited alone. */
export const isResoldLine = (p: { notes?: string | null }) =>
  !!p.notes && (p.notes.startsWith("Resold: cost moved to ") || p.notes.startsWith("Resold from ") || p.notes.startsWith("Bought back from "));
/** R-488: a cost line a buy in the Warehouse wrote (`buy_core::LINE_NOTE_PREFIX`). */
export const isBuyLine = (p: { notes?: string | null }) => !!p.notes && p.notes.startsWith("Buy: ");
/** R-576: what Remove asks before it takes a line off a deal. A buy's line goes by putting its pairs back on the delivery. */
export const removeLineAsk = (p: { notes?: string | null; quantity?: number | null }) =>
  isBuyLine(p)
    ? `This cost is from the buy ${p.notes!.slice(5).replace(/, shipping in$/, "")}. Removing it puts ${p.quantity ? `its ${Math.round(p.quantity).toLocaleString("en-US")} pairs` : "its pairs"} back on the delivery and the cost back on the buy. Remove it?`
    : "Remove this cost line?";
/** R-438: open one deal in Deal Flow on one step, from anywhere (including Deal Flow itself). */
export function openDealFlow(invoiceNumber: string, section: string = "supplier") {
  try {
    localStorage.setItem("dealflow_invoice_filter", invoiceNumber);
    localStorage.setItem("dealflow_open_section", JSON.stringify({ invoice: invoiceNumber, section }));
  } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "dealflow" }));
  window.dispatchEvent(new CustomEvent("dealflow-open"));
}

export interface DealReconciliation {
  expected_profit: number;
  gross_revenue: number;
  total_cost: number;
  actual_profit: number;
  pieces: {
    buyer_paired: number;
    supplier_paired: number;
    fee_paired: number;
    refund_total: number;
    refund_in: number;
    /** R-400: bank money linked as shipping, the leg's target, and whether it is met. */
    shipping_paired?: number;
    shipping_target?: number;
    shipping_paid_paired?: boolean;
  };
  payment_received_paired: boolean;
  supplier_paid_paired: boolean;
  shipping_paid_paired?: boolean;
  fully_reconciled: boolean;
  /** R-438: the plan before refunds; `expected_profit` is after them. */
  expected_before_refunds?: number;
  /** R-438: this deal's goods cost moved to the deal it was resold on, so its supplier leg is there. */
  resold_away?: boolean;
  /** R-553: what `actual_profit` is built from (before refunds), leg by leg: each leg counts its linked payments once
   *  they are linked (the supplier's once they cover the typed cost), its projection until then. What Review & complete
   *  shows and records. `shipping_known` is the shipping a "No carrier to pay" answer records. Absent on an older backend. */
  record?: {
    gross: number; goods: number; shipping: number; shipping_known: number; cost: number; net: number;
    buyer_linked: boolean; supplier_linked: boolean; supplier_part_linked: boolean;
    shipping_projected: boolean; shipping_linked: boolean;
  };
  /** R-555: what the deal comes to if every payment is made as entered (after refunds), shown faded beside the profit
   *  from linked payments (`actual_profit`, what completion books, and `record` since R-555 is linked money only). */
  projected_profit?: number;
  projected?: { gross: number; goods: number; shipping: number; cost: number; net: number };
  /** R-555: each money leg: linked, part linked, missing, marked "No payment recorded" (with Jack's note), or nothing expected. */
  legs?: DealLegs;
}
export interface MoneyConfig {
  bank_balance: number;
  credit_card_balance: number;
  cash_floor: number;
  tax_sweep_pct: number;
  refund_reserve_pct: number;
  war_chest: number;
}
export interface BankAiPreview {
  total: number;
  ending_balance: number | null;
  sample: { date: string; description: string; amount: number; direction: "in" | "out"; category: string; counterparty: string }[];
}
export interface BankAiImportResult {
  imported: number;
  skipped: number;
  errors: string[];
  extracted: number;
  ending_balance: number | null;
}
export interface PlaidItem {
  id: string;
  institution: string;
  account_count: number;
  created_at: string;
}
export interface PlaidSyncResult {
  institution: string;
  env: string;
  imported: number;
  status: string; // "ok" | "preparing" | "error"
  error: string;
  /** R-518: Plaid's error code, and whether only signing in to the bank again fixes it. */
  code?: string;
  needs_login?: boolean;
}
/** R-518: one connected bank's health, kept on this device across every pull (background ones too). */
export interface PlaidHealthBank {
  id: string;
  institution: string;
  last_ok: string | null;
  last_try: string | null;
  error: string;
  code: string;
  needs_login: boolean;
  /** R-652: accounts this bank shared before and no longer does, with when they were first missed. */
  dropped?: { name: string; mask: string; since: string }[];
  /** Whether Plaid took this bank's instant-update webhook (null: not tried yet on this run). */
  webhook_ok: boolean | null;
  last_ring: string | null;
}
/** R-518 (F7): a bank row booked for more than it says, with its bookings newest first. */
export interface OverbookedTxn {
  id: string;
  posted_at: string;
  name: string;
  amount: number;
  booked: number;
  excess: number;
  allocations: { id: string; amount: number; role: string; deal: string }[];
}
export interface PlaidHealth {
  banks: PlaidHealthBank[];
  /** What background pulls raised for a person: a booking not moved, a row booked for more than it says, ... */
  warnings: { at: string; kind: string; text: string }[];
  last_sync: string | null;
}
/** What one run of the bank feed did. Every field that can destroy or defer booked
 *  work must be surfaced by EVERY caller — see surfaceSyncWarnings in FinancialsView. */
/** R-289: a posted transaction that can take over a booked copy the bank retracted or has not
 *  posted yet. `automatic` pairs are carried on the next bank sync without asking. */
export interface TakeoverSuggestion {
  to_id: string;
  from_id: string;
  automatic: boolean;
  from_date: string;
  from_amount: number;
  from_description: string;
  from_category: string;
  from_pending: boolean;
}
/** R-497: a row the bank retracted that is still on the books, with the posted copies that
 *  match it. `cancelled`: no posted copy arrived within ten days, so the bank cancelled it. */
export interface RetractedMatch {
  id: string;
  date: string;
  amount: number;
  description: string;
  category: string;
  booked: boolean;
  automatic: boolean;
  /** R-614: why Swap would be refused, in plain words; absent or null when it would go through. */
  blocked?: string | null;
}
export interface RetractedRow {
  /** R-701: when this computer last read the bank's own list for the row's account; null when it does not read it. */
  checked?: string | null;
  id: string;
  date: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  account: string;
  category: string;
  booked: boolean;
  cancelled: boolean;
  matches: RetractedMatch[];
  /** R-701: no posted copy of the same amount, so the posted rows on the account around then that could be it
   *  under its final amount, closest amount first. Empty when `matches` is not. Absent from an older build. */
  candidates?: RetractedMatch[];
}
/** R-614: one booking moved off a bank row onto another copy of the same payment, from this computer's backups. */
export interface MovedBooking {
  id: string;
  reason: "plaid_settled_inferred" | "plaid_settled" | "link_twin" | "not_at_bank_copy";
  moved_at: string;
  old: { date: string; amount: number; direction: string; description: string; category: string; account: string };
  /** The row that holds the booking now; null when that copy is gone too. */
  now: { id: string; date: string; amount: number; description: string; category: string } | null;
  deals: { deal_flow_id: string; invoice_number: string; client: string; role: string; amount: number }[];
  /** The copy is smaller than what was linked to deals. */
  short: boolean;
}
export interface PlaidSyncSummary {
  imported: number;
  removed: number;
  amended: number;
  /** R-289: retracted booked copies whose booking moved onto their one posted copy. */
  settled_inferred?: number;
  /** R-288: transactions booked from history after this sync. */
  auto_booked_history?: number;
  over_allocated: string[];
  /** Bookings carried from a pending row onto the posted twin that replaced it. */
  settled: number;
  /** A pending/posted pair was identified but the booking was NOT moved. Both rows
   *  kept, nothing changed — needs a human. */
  settle_refused: string[];
  /** Booked work the bank retracted with no replacement identified. The row is KEPT,
   *  not deleted (invariant 3). */
  retracted_kept: number;
  /** Added transactions carrying Plaid's `pending_transaction_id`. This is the canary:
   *  after a sync that imported anything, 0 means Plaid is not serving the pointer for
   *  these institutions and the automatic carry-forward is inert. */
  with_pending_ref: number;
  /** Always 0 since v0.15.137 — booked work is no longer deleted by a retraction.
   *  Kept so older callers still type-check. */
  unlinked: number;
  preparing: boolean;
  results: PlaidSyncResult[];
}
export interface FinancialsOverview {
  bank_balance: number;
  credit_card_balance: number;
  supplier_payables: number;
  refund_liability: number;
  tax_reserve: number;
  refund_reserve: number;
  /** Free cash if both reserve TARGETS were actually parked elsewhere. The headline
   *  `free_cash` no longer subtracts reserves — see financials_overview. */
  free_cash_after_reserves: number;
  refund_reserve_base: number;
  refund_reserve_pct: number;
  cash_floor: number;
  loan_outstanding: number;
  war_chest: number;
  free_cash: number;
  has_plaid: boolean;
  balance_source?: "live" | "synced" | "manual";
  balance_as_of?: string | null;
  status: "green" | "yellow" | "red";
  runway_months: number;
  alerts: { refund_deals: number; stale_unallocated_in: number };
  allocated_actuals: { buyer_in: number; supplier_paid: number; refunds_out: number };
}
export interface Loan {
  id: string;
  name: string;
  lender: string;
  principal: number;
  set_aside: number;
  received_at: string;
  bank_txn_id: string;
  status: string;
  paid_at: string;
  note: string;
  outstanding: number;
}
export interface LoanLedgerEntry {
  posted_at: string;
  description: string;
  amount: number;
  kind: "received" | "repayment";
}
export interface LoanLedger {
  entries: LoanLedgerEntry[];
  received_total: number;
  repaid_total: number;
}
export interface TxnRule {
  id: string;
  match_counterparty: string;
  category: string;
  target_type: "deal" | "loan" | "expense";
  target_id: string;
  role: string;
  loan_name: string;
  created_at: string;
  direction: string; // "" any, "in" money-in only, "out" money-out only
  // Per-rule opt-in: matched transactions are booked outright (reviewed set),
  // not just pre-filled. Synced org-wide with the rule.
  auto_book: boolean;
}

// ── Smart linking (R-150) — server-scored txn → deal suggestions ──
export interface BankSuggestCandidate {
  txn_id: string;
  deal_id: string;
  role: "buyer_payment" | "supplier_payment" | "shipping";
  client_name: string;
  client_id: string;
  supplier_name: string | null;
  supplier_id: string | null;
  invoice_number: string;
  invoice_total: number;
  /** What this leg still expects — one meaning everywhere since R-204. Buyer:
   *  the invoice's outstanding balance. Supplier: the leg's amount. It used to
   *  be three different things across the three server code paths. */
  leg_amount: number;
  score: number;
  tier: "certain" | "strong" | "weak";
  reason: string;
  // ── R-204 ranking metadata. Optional: a server older than deploy-49 omits
  // them and the picker falls back to the deal list's own stage field.
  /** The deal's stage verbatim (`invoiced`, `payment_received`, `complete`…). */
  stage?: string;
  /** Still in the pipeline — anything but `complete`. */
  active?: boolean;
  /** Its buyer money already looks accounted for by some route (invoice stamped
   *  paid, or recorded/bank payments cover the total). Ranked down, never
   *  hidden: a late supplier leg or a refund still books against it. */
  settled?: boolean;
  /** Invoice total less what is already bank-linked. Buyer candidates only. */
  outstanding?: number;
}

/// A PERSON the server thinks a transaction belongs to (R-156/W1-b) — the same
/// name match that nominates a deal, read as a party instead. Returned alongside
/// `candidates` on /api/bank/suggestions, additively: a server that predates
/// deploy-41 simply omits it and the picker falls back to search.
///
/// Identity, never accounting. Applying one writes counterparty_type/id and
/// moves no money figure. Never auto-applied — R-150's locked decision.
export interface BankPersonCandidate {
  type: "client" | "supplier";
  id: string;
  name: string;
  score: number;
  tier: "certain" | "strong" | "weak";
  reason: string;
}

export interface CounterpartyPaymentRow {
  txn_id: string;
  posted_at: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  counterparty_name: string;
  deal_flow_id: string;
  role: string;
  invoice_number: string;
  client_name: string;
  tagged: boolean;
}

export interface ReconciliationMissingDeal {
  deal_id: string;
  invoice_number: string;
  client_name: string;
  missing: {
    leg: "buyer_payment" | "supplier_payment";
    supplier_name?: string;
    target_amount: number;
    candidates: BankSuggestCandidate[];
  }[];
}

export interface SignupRule {
  id: string;
  name: string;
  sender_pattern: string | null;  subject_pattern: string | null;
  inbox_source: string | null;
  active: boolean;
  created_at: string;
}

export interface SignupRuleInput {
  name: string;
  sender_pattern?: string | null;
  subject_pattern?: string | null;
  inbox_source?: string | null;
  active: boolean;
}

// ── Form-capture preview (Settings → Email → Capture) ──
export interface CapturedCustomer {
  first_name: string | null;
  last_name: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  title: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
  tax_id: string | null;
  categories: string[];
  extra: Record<string, string>;
}
export interface FormCapturePreview {
  found: boolean;
  customer: CapturedCustomer | null;
  matched_from: string | null;
  matched_subject: string | null;
}

// ── Automations dashboard summary (Automation tab) ──
export interface IntakeSourceSummary {
  id: string;
  name: string;
  token: string;
  kind: string;
  captured_count: number;
  url: string;
}
export interface AutomationsSummary {
  followup_rules: { total: number; active: number };
  signup_rules: { total: number; active: number };
  intake_sources: IntakeSourceSummary[];
  intake_base_url: string;
}

export interface LineItemTemplate {
  id: string;
  description: string;
  rate: number;
  qty: number;
  sort_order: number;
}

export interface PaymentMethod {
  id: string;
  kind: string;
  label: string;
  details: string;
  active: boolean;
  sort_order: number;
}

export interface PaymentMethodInput {
  kind: string;
  label: string;
  details?: string;
}

export interface EmailDraft {
  id: string;
  client_id: string | null;
  in_reply_to_message_id: string | null;
  to_addr: string;
  subject: string;
  body: string;
  status: string;
  created_at: string;
  sent_at: string | null;
}

// Every show-packing route rides one Tauri command (`show_packing_request`) rather
// than one command per route — the route surface is still R-271/R-272, and a single
// proxy avoids a 1:1 command per endpoint. It rejects with the server's own error
// string (see `commands.rs`), so callers can toast the real message.
function showPackingRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  return invoke<T>("show_packing_request", { method, path, body: body ?? null });
}

/** R-400: one carrier charge that covers several deals' loads; confirming it links each part
 *  as a shipping payment. */
export interface ShippingSplitPart {
  deal_flow_id: string; invoice_number: string; client_name: string; amount: number;
  booking_id: string; booking_code: string; carrier: string;
}
export interface ShippingSplit { total: number; parts: ShippingSplitPart[] }

// ===== Logistics (R-400) =====
// A freight booking is one truck. The server owns the rows (Logistics-only accounts read and
// write them through `logistics_request`, which only reaches /api/logistics/*); a desktop that
// holds the workspace also has them synced locally, which is what `list_freight_bookings` reads.
// R-459: a load starts as a quote (`quote`: the team asked, `quoted`: logistics answered) and only
// becomes a truck once it is sent to book (`requested`). A quote-stage row is never a live truck.
export type FreightStatus = "quote" | "quoted" | "requested" | "booked" | "picked_up" | "delivered" | "cancelled";
export interface FreightTracking {
  stage: string;
  status: string;
  carrier: string;
  last_location: string;
  last_update_at: string;
}
export interface FreightBooking {
  id: string;
  /** What a person quotes on the phone: the load number ("LD-0012") once it has one (R-459), else
   *  "L-" and six characters of the id. */
  code: string;
  /** R-459: the server-minted load number, empty on a row from before numbering. */
  load_number?: string;
  status: FreightStatus;
  /** R-401: the day freight was first confirmed booked. Set once, never moved or cleared.
   *  Empty until then. The logistics pay is earned on this day. */
  booked_at: string;
  request_note: string;
  pickup_name: string; pickup_address: string; pickup_date: string; pickup_window: string;
  pickup_contact: string; pickup_phone: string; pickup_notes: string;
  delivery_name: string; delivery_address: string; delivery_date: string; delivery_window: string;
  delivery_contact: string; delivery_phone: string; delivery_notes: string; delivered_at: string;
  carrier: string; broker: string; service: string; equipment: string;
  bol: string; pro: string; pickup_number: string; reference: string; tracking_url: string;
  driver_name: string; driver_phone: string; truck_number: string; trailer_number: string;
  pallets: string; pieces: string; weight_lbs: string; freight_class: string;
  dimensions: string; commodity: string; accessorials: string;
  /** R-459: labelled "Carrier rate" in the UI: what the carrier is expected to charge. */
  quoted_cost: number | null;
  /** R-459: what logistics quoted for the invoice, and the server's stamps around it. null = hidden or none. */
  quote_amount?: number | null;
  quote_note?: string;
  quoted_at?: string; quoted_by_name?: string;
  quote_invoiced_at?: string; quote_invoiced_amount?: number | null;
  sent_to_book_at?: string;
  carrier_id?: string;
  /** R-459: wall-clock "HH:MM" (24 h) beside the day. The actuals fill the status in: a pickup day
   *  moves the load to On the way, a delivered day to Delivered. */
  pickup_appt_time?: string; picked_up_at?: string; picked_up_time?: string;
  delivery_appt_time?: string; delivered_time?: string;
  pickup_dock?: string; delivery_dock?: string;
  /** R-459: set by the server when someone ticks "driver has the pickup number, confirmed with the warehouse". */
  pickup_number_confirmed_at?: string; pickup_number_confirmed_by?: string;
  pay_due_date?: string;
  /** R-459: which paperwork is on file, derived from the live files. */
  paperwork?: { bol: boolean; pod: boolean; carrier_invoice: boolean };
  /** R-459: our own BOLs attached to this load. */
  bols?: { id: string; number: string }[];
  /** R-459: how the carrier gets paid (from the carrier record), "" without money. */
  carrier_pay_method?: string;
  /** R-459: true once the customer has paid the deal. false for a viewer who cannot see the deal. */
  deal_paid?: boolean;
  /** R-459: whether the bank payments linked to the deal cover this carrier payment. "" when unpaid. */
  bank_linked?: "" | "linked" | "partial" | "none";
  /** R-464: whether the deal's invoice has been sent. false for a viewer who cannot see the deal. Absent in the local copy. */
  invoice_sent?: boolean;
  /** R-464: the deal's invoice number, for the team. Absent in the local copy. */
  deal_invoice_number?: string;
  /** R-464: who pays for the shipping. "invoice" = on the customer's invoice, "own" = we pay it ourselves, "" = not decided. */
  shipping_charge?: "" | "invoice" | "own";
  /** R-464: the team sent it to book before the invoice was sent and paid. Server stamps: when, and who (a display name). */
  book_override_at?: string; book_override_by?: string;
  /** R-465: the carrier cost the quote was built on, the markup on top of it (a percent and the dollars), and who set it.
   *  null = hidden or none. Quote = cost + markup. */
  quote_cost?: number | null; markup_pct?: number | null; markup_amount?: number | null;
  markup_by_name?: string; markup_at?: string;
  /** R-465: the default markup percent, and whether the logistics person may change it on a load. */
  markup_default_pct?: number; markup_editable?: boolean;
  /** R-464: the server's answer to whether this caller may type the markup percent on this load. */
  can_set_markup?: boolean;
  /** null = not paid yet. R-470: a number here is shown as Paid only when `paid_state` says the bank payment is linked. */
  paid_amount: number | null;
  paid_at: string; paid_method: string; paid_note: string; notes: string;
  /** R-470: unpaid, marked (a typed payment that is not linked to the bank, shown as a warning), part (linked, but for less
   *  than the carrier rate) or paid (linked). "" = withheld from a viewer without the dollar switch.
   *  Absent on an older server and in the local copy: it is then worked out from `paid_amount` and `bank_linked`. */
  paid_state?: PaidState;
  created_by_name: string; updated_by_name: string; created_at: string; updated_at: string;
  /** Redacted values come back empty, never dropped: these say why a field is empty. */
  can_see_names: boolean;
  can_see_addresses: boolean;
  can_see_deal: boolean;
  /** false when the server withheld quoted_cost / paid_amount (a deal viewer without the dollar
   *  switch): null then means hidden, not unpaid. Absent (the local copy) means visible. */
  can_see_money?: boolean;
  /** R-415: what the customer was charged for shipping on this booking's deal. null = hidden
   *  from a deal viewer without the dollar switch. Absent on an older server. */
  shipping_billed?: number | null;
  /** Live trucks on the same deal: more than one means the charge covers all of them. */
  trucks_on_deal?: number;
  /** While on, our side fills in the freight and the logistics person only reads it. */
  freight_by_team?: boolean;
  /** R-521: whether a Logistics-only person may send a quoted load to book himself (Book anyway on With the team).
   *  On unless the owner switched it off; absent on an older server. */
  logistics_may_book?: boolean;
  /** R-452: the pickups after the first, on the same truck (one delivery). A name or address the
   *  viewer may not see comes back empty. Absent on an older server. */
  extra_pickups?: FreightStop[];
  /** R-458: marked urgent by the team: it leads the list until it is picked up. Absent on an older server. */
  urgent?: boolean;
  /** R-458: the files on the booking (BOLs, rate confirmations). Fetch one with logistics.files.get. */
  files?: FreightFile[];
  tracking: FreightTracking | null;
  /** Only for someone who may see deals. There is no deal_flow_id key for anyone else. */
  deal: { id: string; invoice_number: string; client_name: string; stage: string } | null;
  /** R-551: the buy this truck brings in (its name is the product's, never its money), null on a deal's load. `deal` is null then. */
  buy?: { id: string; name: string; truck_no: number; trucks: number; supplier_name: string } | null;
  /** R-584: a load sent with no deal and no buy (New load). Paid by us, no invoice or customer to wait for. Absent on an older server. */
  standalone?: boolean;
  /** Freight Customer Portal: external customer load metadata & customer payment state. */
  is_customer_portal?: boolean;
  portal_customer_id?: string;
  customer_name?: string;
  customer_company?: string;
  customer_email?: string;
  customer_phone?: string;
  customer_paid?: boolean;
  customer_paid_at?: string;
  customer_paid_amount?: number | null;
  customer_paid_method?: string;
  customer_paid_note?: string;
  customer_paid_by?: string;
  portal_require_payment?: boolean;
}
/** R-458: one file on a booking. The bytes stay on the server, sealed. */
export interface FreightFile { id: string; name: string; mime: string; size: number; by: string; at: string; kind?: FreightFileKind }
/** R-459: what a file is. A missing kind reads as `other`. */
export type FreightFileKind = "bol" | "pod" | "carrier_invoice" | "other";
/** R-452: one more pickup on a truck. The truck's one pickup date stays `pickup_date`. */
export interface FreightStop {
  name: string; address: string; window: string; contact: string; phone: string; notes: string;
  /** R-459: dock door and the driver's pickup number for this stop. The confirmed flag is what the
   *  client sends; `confirmed_at` and `confirmed_by` are the server's stamps. Absent on an older row. */
  dock?: string; pickup_number?: string; confirmed?: boolean; confirmed_at?: string; confirmed_by?: string;
}
/** The fields a person can write. Only the ones present are saved. */
export type FreightBookingPatch = Partial<Omit<FreightBooking,
  "id" | "code" | "booked_at" | "created_by_name" | "updated_by_name" | "created_at" | "updated_at" |
  "can_see_names" | "can_see_addresses" | "can_see_deal" | "can_see_money" | "tracking" | "deal" | "buy" |
  "shipping_billed" | "trucks_on_deal" | "freight_by_team" | "files" | "paid_amount" | "paid_at" | "paid_method" | "paid_note" | "paid_state" |
  "load_number" | "quoted_at" | "quoted_by_name" | "quote_invoiced_at" | "quote_invoiced_amount" | "sent_to_book_at" |
  "pickup_number_confirmed_at" | "pickup_number_confirmed_by" | "paperwork" | "bols" | "carrier_pay_method" | "deal_paid" | "bank_linked" |
  "invoice_sent" | "deal_invoice_number" | "shipping_charge" | "book_override_at" | "book_override_by" |
  "markup_amount" | "markup_by_name" | "markup_at" | "markup_default_pct" | "markup_editable" | "can_set_markup" |
  "is_customer_portal" | "portal_customer_id" | "customer_name" | "customer_company" | "customer_email" | "customer_phone" |
  "customer_paid" | "customer_paid_at" | "customer_paid_amount" | "customer_paid_method" | "customer_paid_note" | "customer_paid_by" | "portal_require_payment"
>> & {
  today?: string;
  /** R-470: the only payment write left is taking back a typed payment that was never linked to the bank.
   *  R-588: and the team marking a load with no deal paid (the server refuses an amount on any other load). */
  paid_amount?: number | null;
  paid_at?: string; paid_method?: string; paid_note?: string;
  /** R-459: tick or untick the pickup-number check. */
  pickup_number_confirmed?: boolean;
  /** R-464: "own" = we pay this shipping ourselves, "" = charge the customer instead. "invoice" is set only by the invoice-line route. */
  shipping_charge?: "own" | "";
  /** R-464: send to book before the invoice is sent and paid. The server stamps who and when. */
  override?: boolean;
  /** R-479: on a create only. The load is already moving: the server writes `status` (booked, picked_up or delivered)
   *  in place of a quote, for the team only, and stamps it as a catch-up. Needs a carrier and a carrier cost. */
  catch_up?: boolean;
};
/** R-538: a deal that completed in the last seven days with every truck paid in full: its loads as this person may see
 *  them (never the deal or money), for the Logistics screen's "Deal 100% complete" note and the Logistics desktop alert. */
export interface LogisticsCompletion { key: string; at: string; loads: { id: string; code: string; lane: string }[] }
/** R-415: the one Logistics setting. */
export interface LogisticsSettings {
  freight_by_team: boolean;
  /** R-521: logistics may book a load the team has not sent. On by default; absent on an older server. */
  logistics_may_book?: boolean;
  /** R-584: the team may send a load with no deal (New load on Logistics). Off by default; absent on an older server. */
  loads_without_deal?: boolean;
  /** Freight Customer Portal: require customer payment confirmation before booking outside customer loads. Off by default. */
  portal_require_payment?: boolean;
  /** R-459: load and BOL numbering, like the invoice numbers. Absent on an older server. */
  load_prefix?: string; load_next_number?: number; bol_prefix?: string; bol_next_number?: number;
  /** R-475: what a rate confirmation prints: where carriers send freight bills (blank: the company email) and our MC
   *  number (digits, blank when the company has none). Absent on an older server. */
  freight_bills_email?: string; broker_mc?: string;
  /** R-485: whether an OpenRouteService route key is stored. The key itself is never answered. Absent on an older server. */
  routes_key_set?: boolean;
  /** R-485: write only. A value stores the route key (trimmed) and "" clears it; leave it out to keep what is stored. */
  routes_key?: string;
  /** R-485, v0.16.153 only: the Google Maps browser key. A server on the free map answers it blank and ignores a write. */
  google_maps_key?: string;
  /** R-485, v0.16.153 only: a server on the free map answers false. */
  google_routes_key_set?: boolean;
  /** R-485, v0.16.153 only: a server on the free map ignores a write. */
  google_routes_key?: string;
}
/** R-485: how far back the delivered-freight map looks. */
export type FreightMapRange = "30d" | "90d" | "year" | "all";
/** R-485: where a load's road route stands. `ready` has a route, `pending` is still being fetched, `failed` has no road
 *  route between its addresses, `no_key` means the company has no route key yet (or the server said the key was refused). */
export type FreightMapRouteState = "ready" | "pending" | "failed" | "no_key";
/** R-485: one stop of a delivered load, labelled "City, ST". */
export interface FreightMapStop { kind: "pickup" | "delivery"; label: string }
/** R-485: a road route. `polyline` is an encoded polyline at precision 5; `points` is one [lat, lng] per stop, in order. */
export interface FreightMapRoute { polyline: string; miles: number; minutes: number; points: [number, number][] }
/** R-485: one delivered load on the map. `route` is null unless `route_state` is "ready". */
export interface FreightMapLoad {
  id: string; load_number: string; day: string; carrier: string; from: string; to: string; lane: string;
  stops: FreightMapStop[]; route_state: FreightMapRouteState; route: FreightMapRoute | null;
}
/** R-485: what /api/logistics/map answers. `key` is always "" now (the free map needs no browser key; the field stays for
 *  v0.16.153), `key_problem` is a sentence when the route service refused the route key, `pending` counts routes still
 *  being fetched (ask again in a few seconds). */
export interface FreightMapResponse { key: string; key_problem: string; pending: number; loads: FreightMapLoad[] }
/** R-459: what the invoice-line route answers. */
export interface FreightInvoiceLine {
  invoice_id: string; invoice_number: string; line: number; subtotal: number; tax: number; total: number;
}
/** R-470: a load is Paid only when its bank payment is linked. `marked` is a payment typed before this rule, `part` is a
 *  load whose named bank links add up to less than the carrier rate (more can be linked), and `hidden` is a payment the
 *  server withheld from a viewer without the dollar switch (the screen says nothing about it). */
export type PaidState = "unpaid" | "marked" | "paid" | "part" | "hidden";
/** R-459: how a carrier gets paid. Identical on every surface. */
export type CarrierPayMethod = "zelle" | "wire" | "ach" | "credit_card" | "check" | "other" | "";
/** R-459: one carrier in the directory. `last_rate` is null without the dollar switch. */
export interface FreightCarrier {
  id: string; name: string; mc_number: string; dot_number: string; contact_name: string; phone: string; email: string; address: string;
  pay_method: CarrierPayMethod; pay_terms_days: number | null; notes: string;
  load_count: number; last_used: string; last_rate: number | null;
  /** R-530: the two states of the load the last rate came from, "TX to NJ". Blank without money or addresses; absent on
   *  an older server. */
  last_rate_lane?: string;
}
/** R-459: one past load for a carrier. `rate` is null without money, `lane` blank without addresses. */
export interface CarrierHistoryRow { booking_id: string; load_number: string; day: string; lane: string; rate: number | null; paid: boolean }
/** R-459: a carrier with how it gets paid (decrypted, "" without money) and its last twenty loads. */
export interface FreightCarrierDetail extends FreightCarrier { pay_details: string; history: CarrierHistoryRow[] }
/** What a person can write. `pay_details` is sent only by someone who may see money. */
export interface FreightCarrierInput {
  name: string; mc_number?: string; dot_number?: string; contact_name?: string; phone?: string; email?: string; address?: string;
  pay_method?: CarrierPayMethod; pay_details?: string; pay_terms_days?: number | null; notes?: string;
}
/** R-459: one earlier load on a lane. */
export interface RateMatch {
  booking_id: string; load_number: string; day: string; carrier: string; carrier_id: string;
  rate: number | null; quote_amount: number | null; paid: boolean; equipment: string; pallets: string; weight_lbs: string; exact: boolean;
}
export interface RatesResponse { lane: { from: string; to: string }; last: RateMatch | null; matches: RateMatch[] }
/** R-459: one load in Pay carriers (and the Bills section). */
export interface CarrierPayRow {
  booking_id: string; load_number: string; deal_flow_id: string; deal_label: string; route: string;
  /** R-588: a load with no deal and no buy, paid by recording it (Mark paid). Absent on an older server. */
  standalone?: boolean;
  carrier: string; carrier_id: string; pay_method: CarrierPayMethod; pay_details: string;
  rate: number | null; quote_amount: number | null; pay_due_date: string; days_until: number | null; overdue: boolean;
  status: FreightStatus; delivered_at: string; paperwork: { bol: boolean; pod: boolean; carrier_invoice: boolean };
  carrier_invoice_file_id: string; paid_amount: number | null; paid_at: string; paid_method: string; paid_note: string;
  bank_linked: "" | "linked" | "partial" | "none";
  /** R-470: absent on an older server (read through paidStateOf). */
  paid_state?: PaidState;
  /** R-551: a truck that brings a buy in: `deal_label` then reads "Coming in: <name>" and these name the buy. */
  buy_id?: string; buy_name?: string;
}
/** R-470: `to_link` holds the loads marked paid but not linked to the bank. Absent on an older server. */
export interface CarrierPayResponse { to_pay: CarrierPayRow[]; to_link?: CarrierPayRow[]; paid: CarrierPayRow[] }
/** R-459: what the candidates route answers. The rows are read tolerantly (see carrierPayCandidates). */
export type CarrierPayCandidatesResponse = Record<string, unknown>;
/** R-459: a bill of lading we make. Every key is present on read. The numbers are kept as the text a
 *  person typed (the way a booking keeps pallets and weight). */
export type BolTerms = "prepaid" | "collect" | "third_party";
export interface BolParty { name: string; address: string; contact: string; phone: string }
export interface BolItem { units: string; unit_type: string; pieces: string; description: string; weight_lbs: string; class: string; nmfc: string; hazmat: boolean }
export interface BolData {
  ship_date: string; freight_terms: BolTerms;
  shipper: BolParty; consignee: BolParty; bill_to: { name: string; address: string };
  carrier: { name: string; scac: string; pro: string; trailer: string; seal: string };
  refs: { load_number: string; po: string; pickup_number: string; customer_ref: string };
  items: BolItem[]; special_instructions: string; cod_amount: string; declared_value: string;
}
/** One row of the BOL list. */
export interface BolRow { id: string; number: string; booking_id: string; load_number: string; ship_date: string; shipper: string; consignee: string; carrier: string; created_at: string }
/** R-459: what /api/logistics/search answers: at most eight of each. */
export interface LogisticsSearchResults {
  loads: { id: string; load_number: string; route: string; status: string; carrier: string; deal_label?: string }[];
  bols: { id: string; number: string; shipper: string; consignee: string; load_number: string }[];
  carriers: { id: string; name: string; mc_number: string }[];
}
/** R-415: one truck as the All shipments list shows it. */
export interface ShipmentTruck {
  id: string; code: string; status: FreightStatus; carrier: string; broker: string; bol: string; pro: string;
  pickup_date: string; delivery_date: string; delivered_at: string;
  paid_amount: number | null; paid_at: string; paid_method: string; booked_at: string; updated_by_name: string;
}
/** R-415: one deal with at least one booking. `surplus` is null while a live truck is unpaid. */
export interface ShipmentDeal {
  deal_flow_id: string; invoice_number: string; client_name: string; stage: string;
  billed: number; billed_source: "lines" | "field" | "none";
  paid: number; linked: number; freight: number; surplus: number | null;
  pay: number | null; rule: string; earned_on: string;
  trucks: ShipmentTruck[];
}
export interface ShipmentTotals {
  deals: number; trucks: number; billed: number; paid: number; surplus: number; pay: number;
  /** Deals with a live truck still waiting on its amount paid. */
  waiting?: number;
  mode?: "off" | "pay" | "track";
}
export interface Shipments { deals: ShipmentDeal[]; totals: ShipmentTotals }
export interface FreightPrefill {
  pickup_name: string;
  pickup_address: string;
  delivery_name: string;
  delivery_address: string;
  pickup_options: { name: string; address: string }[];
  /** R-651: places to offer, newest first: the supplier or buyer on the deal ("deal"), then earlier loads ("load").
   *  Missing from a server older than R-651. */
  pickup_suggestions?: FreightPlace[];
  delivery_suggestions?: FreightPlace[];
}
/** R-651: one place Send to logistics offers to fill in, and what came with it the last time it was used. */
export interface FreightPlace {
  source: "deal" | "load" | "own";
  load_number: string;
  day: string;
  name: string;
  address: string;
  phone: string;
  window: string;
  bol_to: string;
  notes: string;
  equipment: string;
  accessorials: string;
}
/** Live US street-address autocomplete suggestion from /api/logistics/address-suggest. */
export interface RemoteAddressSuggestion {
  address: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  name: string;
  source: string;
}
/** R-651: a deal's Send to logistics form saved before it is sent. `body` is the form as typed. */
export interface FreightDraft {
  id: string;
  deal_flow_id: string;
  body: Record<string, unknown>;
  updated_at: string;
  updated_by_name: string;
  files: { id: string; name: string; mime: string; size: number }[];
}
/** R-704: one load saved before it was sent, as the Drafts list on Logistics shows it. `key` is what the draft calls
 *  take ("new", a deal's id or a buy's id); `label` is the deal's invoice number or the buy's name. */
export interface FreightDraftRow {
  key: string; kind: "new" | "deal" | "buy"; label: string; updated_at: string; updated_by_name: string;
  pickup_name: string; pickup_address: string; delivery_name: string; delivery_address: string; pickup_date: string;
}
/** R-551: where a buy's trucks go (the supplier is the pickup, the company the delivery). */
export type BuyPrefill = Omit<FreightPrefill, "pickup_options">;

// ===== Logistics pay (R-401) =====
// The person doing logistics earns a share of the shipping profit (what the customer was charged
// for shipping, less what the carrier was paid). The rule is one org setting the server owns,
// and every figure below is worked out on the server, so a screen only ever prints them.
export type LogisticsPayFrequency = "weekly" | "biweekly" | "monthly";
export type LogisticsSurplusMode = "pay" | "track";
export interface LogisticsPaySettings {
  enabled: boolean;
  /** R-415: pay the surplus to the payee, or only track it in the Brief. Read anything else as pay. */
  surplus_mode: LogisticsSurplusMode;
  payee_id: string;
  payee_name: string;
  /** Percent of the shipping profit, 0 to 100. */
  share_pct: number;
  /** When on, a load that breaks even or loses money still pays `loss_pay_pct` of its freight. */
  cover_losses: boolean;
  loss_pay_pct: number;
  frequency: LogisticsPayFrequency;
  /** 0 = Monday ... 6 = Sunday. */
  pay_weekday: number;
  /** Every-two-weeks only: one real pay date. */
  anchor_date: string;
  /** Monthly only, 1 to 28. */
  pay_day_of_month: number;
  method: string;
  details: string;
  /** R-465: the default markup percent on freight, 0 to 100. His pay on a load is exactly its markup. */
  markup_pct?: number;
  /** R-465: the logistics person may change the markup percent on a load. */
  markup_editable?: boolean;
  updated_at?: string;
  updated_by_name?: string;
}
export type LogisticsPayRule = "share" | "loss_cover" | "loss_share" | "pending" | "tracked" | "markup";
export interface LogisticsPayTrackerLine {
  deal_flow_id: string;
  invoice_number: string;
  client_name: string;
  /** R-551: the buy's name when this line is a buy that trucks bring in (`client_name` then reads "Coming in: <name>"), "" on a deal. */
  buy_name?: string;
  booking_codes: string[];
  earned_on: string;
  due_date: string;
  charged: number;
  charged_source: "lines" | "field" | "none";
  freight: number;
  freight_source: "bank" | "paid" | "quote" | "mixed";
  surplus: number;
  rule: LogisticsPayRule;
  /** null = waiting on the freight amount. */
  pay: number | null;
  paid: number;
  owed: number;
  pending: boolean;
  /** True for a load that was paid and then lost its booking or its invoice: `owed` is what is taken back. */
  dropped?: boolean;
  /** R-465: the markup in dollars on the deal's trucks, null on a deal quoted before markups. */
  markup?: number | null;
  /** R-465: whether the carrier has been paid, so `freight` and `surplus` mean something. A markup deal is not
   *  `pending` while this is false, so read this, not `pending`. Absent on an older server. */
  freight_known?: boolean;
}
export interface LogisticsPayDate {
  pay_date: string;
  period_start: string;
  period_end: string;
  total: number;
  carried_in: number;
  status: "paid" | "due" | "upcoming";
  payout_id: string | null;
}
export interface LogisticsPayout {
  id: string;
  payee_id: string;
  payee_name: string;
  pay_date: string;
  period_start: string;
  period_end: string;
  amount: number;
  lines_json: string;
  method: string;
  reference: string;
  note: string;
  paid_at: string;
  created_by_name: string;
  created_at: string;
}
/** R-415: what the loads add up to. Only a load whose freight is known counts toward the three sums. */
export interface LogisticsPayTotals {
  charged: number; freight: number; surplus: number; loads: number; pending_loads: number;
  /** R-465: the markup earned over all the loads. Absent on an older server. */
  markup?: number;
}
export interface LogisticsPayTracker {
  settings: LogisticsPaySettings;
  /** R-415: absent on an older server, which only pays. */
  mode?: "off" | "pay" | "track";
  totals?: LogisticsPayTotals;
  today: string;
  next_pay_date: string;
  next_total: number;
  due_now_total: number;
  lines: LogisticsPayTrackerLine[];
  dates: LogisticsPayDate[];
  payouts: LogisticsPayout[];
}
/** His own view: his pay only, never what the customer was charged. */
export interface LogisticsPayMine {
  enabled: boolean;
  next_pay_date?: string;
  next_total?: number;
  due_now_total?: number;
  method?: string;
  dates?: { pay_date: string; total: number; status: "paid" | "due" | "upcoming"; paid_at: string }[];
  loads?: { code: string; buy_name?: string; pickup_name: string; delivery_name: string; earned_on: string; due_date: string; amount: number; status: "earned" | "pending" | "paid" }[];
}
/** R-542: one truck on the Logistics timeline: booked on `booked_on`, with his commission on it (null when the
 *  person viewing may not see his pay, or the load waits on the freight amount). `lane` is "" without the address switch. */
export interface LogisticsWeekLoad {
  id: string;
  code: string;
  /** R-551: the buy's name when the truck brings a buy in, "" on a deal's. */
  buy_name?: string;
  booked_on: string;
  lane: string;
  commission: number | null;
  paid: boolean;
}
/** R-542: one week of the Logistics timeline, off /api/logistics/pay/week. While he is paid weekly the week is the
 *  pay week (`pay_date` pays it), otherwise Monday to Sunday. The money fields are null unless `money`. */
export interface LogisticsWeek {
  start: string;
  end: string;
  pay_date: string;
  today: string;
  money: boolean;
  /** The person viewing is the one being paid. */
  mine: boolean;
  payee_name: string;
  /** How he is usually paid (Settings), for the admin's Record payment; "" for anyone else. */
  pay_method: string;
  loads: LogisticsWeekLoad[];
  commission: number | null;
  /** "paid", "due" (the pay date has come), "upcoming", or "" when nothing is owed for the week. */
  status: "" | "paid" | "due" | "upcoming";
  /** What a payment on the pay date would be (the commission plus anything carried), 0 once paid. */
  to_pay: number;
  /** The payment recorded on the pay date. `extra` is what was paid above the commission; `method` and
   *  `payout_id` are the admin's to read ("" for anyone else). */
  paid: { amount: number; extra: number; paid_at: string; method: string; payout_id: string } | null;
  /** Everything paid to him so far, and what is owed now. */
  paid_total: number | null;
  owed_now: number | null;
  /** An admin may record the payment now (the date has come and no earlier date still owes). */
  can_record: boolean;
}
/** One deal's pay line, off `get_deal_logistics_pay`. null when the rule is off, the deal is
 *  archived or voided, or no live booking is confirmed booked yet. */
export interface DealLogisticsPay {
  charged: number;
  charged_source: "lines" | "field" | "none";
  freight: number;
  freight_source: "bank" | "paid" | "quote" | "mixed";
  surplus: number;
  pay: number | null;
  rule: LogisticsPayRule;
  pending: boolean;
  earned_on: string;
  due_date: string;
  booking_codes: string[];
  payee_name: string;
  /** R-465: the markup the pay was worked from, or null when the deal is paid under the surplus-share rule. */
  markup?: number | null;
}

// The Logistics screen rides one Tauri command too. It refuses any path outside /api/logistics
// and rejects with the server's own sentence, which is written to be shown as it is.
function logisticsRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  return invoke<T>("logistics_request", { method, path, body: body ?? null });
}

// R-513: the deal's supplier invoice files ride the same shape of proxy, scoped to /api/deal-flows.
function dealFilesRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  return invoke<T>("deal_files_request", { method, path, body: body ?? null });
}

// ===== API =====
/** What analyzeManifest reads with when nothing was chosen. */
export const DEFAULT_READ_OPTIONS: ManifestReadOptions = { pages: null, sections_off: [], columns: null, rules: [], resolve_only: false };

/** R-566: a mass edit. Absent = leave as is; expire_days 0 = stays up, n = off n days from today (a renewal). */
// R-714: count_core.rs, as the screens read it.
export interface CountBox { pallet: number; number: number; qty: number; what: string; part: number }
export interface CountPalletSum { part: number; pallet: number; boxes: number; units: number; items: string[] }
export interface CountRead { layout: string; boxes: CountBox[]; pallets: CountPalletSum[]; units: number; warnings: string[] }
/** R-716: where one pallet of the sheet goes: a load ("" leaves it out) and the pallet of that load it fills. */
export interface CountAllot { part: number; pallet: number; load_id: string; to: number }
/** R-716: a load a sheet's pallet can go on, with its pallets and which stand on the map. */
export interface CountTarget { id: string; name: string; pallets: { number: number; location: string; on_map: boolean; boxes: number }[] }
/** R-751: what a sheet does to the count already on the load. Adjust: only the boxes it names change. Replace: it
 *  becomes the count. Add: its boxes go on after the ones there. */
export type CountMode = "adjust" | "replace" | "add";
/** R-751: one line of a load, with what the order expected, what was counted before, the sheet, and the count after. */
export interface CountAgainstLine { what: string; expected: number; before: number; sheet: number; after: number }
export interface CountReadAnswer {
  read: CountRead; new_lines: number; replaces: number;
  allot: CountAllot[]; loads: CountTarget[]; clash: string; moves: number;
  /** R-751: the choice as the rules read it; boxes Replace takes off, boxes it keeps because an invoice took from them. */
  mode: CountMode; removes: number; kept: number;
  against: { id: string; name: string; lines: CountAgainstLine[] }[];
}
export interface CountBoxesAnswer { made: number; changed: number; same: number; pallets_made: number; lines_added: number; moved: number; removed: number; loads: { id: string; name: string }[] }
export interface CountPlan { joins: Record<string, string>; names: Record<string, string> }
export interface CountProduct {
  key: string; name: string; members: string[]; options: string[];
  variants: { values: string[]; qty: number }[];
  items: { line_id: string; what: string; v: Record<string, string>; qty: number; boxes: number }[];
  qty: number; boxes: number;
}
export interface CountProductsAnswer {
  load: string; products: { product: CountProduct; into: { id: string; name: string } | null }[];
  /** R-717: what the load cost (goods less refunds plus shipping in), the units counted on it, and its cost a unit. */
  cost: { load: number; units: number; unit: number | null };
}
export interface CountInventoryAnswer { made: number; added: number; taken_back: number; lots: string[] }
export interface StockPlace { load_id: string; load: string; pallet: number; place: string; boxes: number; qty: number; /** R-784: the load's lines its units here are counted under. */ lines?: string[] }
/** R-784: a cash sale off a pallet. Kept in Warehouse only: it counts on its load and never in Financials. */
export interface CashSale { id: string; load_id: string; load?: string; units: number; cash: number; buyer: string; sold_on: string; created_at: string; what: string; pallet: number; cost?: number; made?: number }
export interface StockProduct {
  name: string; lot_id: string; listing: string; unit_price: number; photo: string; qty: number; boxes: number;
  variants: { label: string; qty: number; places: StockPlace[]; /** R-740: its SKU from the load, "" when none. */ sku?: string; /** R-768: its price a unit in Inventory, 0 when none. */ unit_price?: number }[];
}
export interface WarehouseStock {
  products: StockProduct[]; older: { name: string; kind: string; units: number }[]; units: number; boxes: number;
  /** R-784: each load's landed cost a unit, the category of each Inventory product by lot id, the cash sales of the last 30 days. */
  costs?: Record<string, number>; categories?: Record<string, string>; sales?: CashSale[];
}

export interface LotBulkEditFields {
  expire_days?: number;
  category?: string;
  add_tags?: string[];
  remove_tags?: string[];
  location?: string;
  condition?: string;
  supplier?: string;
  /** R-714: true sends a lot kept off the storefront to it (a renewal), false keeps it off. */
  on_site?: boolean;
  price_mode?: "add_dollars" | "add_percent" | "markup_cost_dollars" | "markup_cost_percent" | "set_price";
  price_value?: number;
}

export const api = {
  // Clients
  listClients: () => invoke<Client[]>("list_clients"),
  clientLastActivity: () => invoke<{ client_id: string; kind: string; at: string }[]>("client_last_activity"),
  getClient: (id: string) => invoke<Client | null>("get_client", { id }),
  createClient: (input: ClientInput) => invoke<Client>("create_client", { input }),
  updateClient: (id: string, input: ClientInput) =>
    invoke<void>("update_client", { id, input }),
  deleteClient: (id: string) => invoke<void>("delete_client", { id }),
  searchClients: (query: string) => invoke<Client[]>("search_clients", { query }),
  globalSearch: (query: string) => invoke<GlobalSearchResults>("global_search", { query }),
  listStaleClients: (days: number) => invoke<Client[]>("list_stale_clients", { days }),
  listClientsFiltered: (filter: ClientFilter) => invoke<Client[]>("list_clients_filtered", { filter }),
  listClientReps: () => invoke<string[]>("list_client_reps"),
  listClientSources: () => invoke<{ name: string; count: number }[]>("list_client_sources"),
  clientsMissingInfo: () => invoke<MissingInfoReport>("clients_missing_info"),
  updateClientStatus: (id: string, status: string) =>
    invoke<void>("update_client_status", { id, status }),
  toggleClientBlacklist: (id: string) =>
    invoke<boolean>("toggle_client_blacklist", { id }),
  toggleClientExclusive: (id: string) =>
    invoke<boolean>("toggle_client_exclusive", { id }),
  resubscribeClient: (id: string) =>
    invoke<void>("resubscribe_client", { id }),
  toggleClientHighValue: (id: string) =>
    invoke<boolean>("toggle_client_high_value", { id }),
  setClientCreditLimit: (id: string, limit: number) => invoke<void>("set_client_credit_limit", { id, limit }),
  getClientCreditStatus: (id: string) =>
    invoke<{ credit_limit: number; exposure: number; available: number; over: boolean }>("get_client_credit_status", { id }),
  getNewsletterIncludeRanked: () => invoke<boolean>("get_newsletter_include_ranked"),
  setNewsletterIncludeRanked: (value: boolean) => invoke<void>("set_newsletter_include_ranked", { value }),
  getNewsletterUnsubscribeEnabled: () => invoke<boolean>("get_newsletter_unsubscribe_enabled"),
  setNewsletterUnsubscribeEnabled: (value: boolean) => invoke<void>("set_newsletter_unsubscribe_enabled", { value }),
  approveClient: (id: string) =>
    invoke<void>("approve_client", { id }),
  rejectClient: (id: string) =>
    invoke<void>("reject_client", { id }),
  getPendingApprovals: () =>
    invoke<Client[]>("get_pending_approvals"),
  bulkDeleteClients: (ids: string[]) =>
    invoke<number>("bulk_delete_clients", { ids }),
  bulkUpdateCategory: (ids: string[], category: string) =>
    invoke<number>("bulk_update_category", { ids, category }),
  bulkUpdateLeadStatus: (ids: string[], leadStatus: string) =>
    invoke<number>("bulk_update_lead_status", { ids, leadStatus }),
  exportClientsCsv: (ids: string[], outputPath: string) =>
    invoke<number>("export_clients_csv", { ids, outputPath }),
  exportInvoicesCsv: (outputPath: string) =>
    invoke<number>("export_invoices_csv", { outputPath }),
  exportDealsCsv: (outputPath: string) =>
    invoke<number>("export_deals_csv", { outputPath }),
  exportDealRecords: (outputPath: string) =>
    invoke<number>("export_deal_records_xlsx", { outputPath }),
  exportInventoryCsv: (statusFilter: string | null, outputPath: string) =>
    invoke<number>("export_inventory_csv", { statusFilter, outputPath }),
  exportTaxYearPnlCsv: (year: number, outputPath: string) =>
    invoke<number>("export_tax_year_pnl_csv", { year, outputPath }),
  // The ids are the rows the Ledger is showing — the screen owns what "booked" and
  // "this year" mean (R-312), so the file can never disagree with the list.
  exportLedgerCsv: (ids: string[], outputPath: string) =>
    invoke<number>("export_ledger_csv", { ids, outputPath }),
  exportAnalyticsXlsx: (outputPath: string) =>
    invoke<void>("export_analytics_xlsx", { outputPath }),

  // Interactions
  listInteractions: (clientId: string) =>
    invoke<Interaction[]>("list_interactions", { clientId }),
  addInteraction: (input: { client_id: string; kind: string; subject?: string; body?: string }) =>
    invoke<string>("add_interaction", { input }),

  // Invoices
  listInvoices: () => invoke<Invoice[]>("list_invoices"),
  getInvoice: (id: string) => invoke<Invoice>("get_invoice", { id }),
  listInvoicesForClient: (clientId: string) => invoke<Invoice[]>("list_invoices_for_client", { clientId }),
  createInvoice: (input: InvoiceInput) => invoke<string>("create_invoice", { input }),
  // `return_policy` omitted (undefined) means "leave the stored clause alone" — it is NOT
  // the same as "", which explicitly clears it. See the merge-on-write rule in R-162.
  updateInvoice: (id: string, input: { due_date: string; line_items: LineItem[]; tax_rate: number; notes?: string; recurring?: string; return_policy?: string }) =>
    invoke<void>("update_invoice", { id, input }),
  deleteInvoice: (id: string) => invoke<void>("delete_invoice", { id }),
  generateInvoicePdf: (invoiceId: string) =>
    invoke<string>("generate_invoice_pdf", { invoiceId }),
  openInvoicePdf: (invoiceId: string) => invoke<string>("open_invoice_pdf", { invoiceId }),
  previewInvoicePdf: (input: InvoiceInput) =>
    invoke<string>("preview_invoice_pdf", { input }),
  sendInvoice: (invoiceId: string, from?: string) => invoke<void>("send_invoice", { invoiceId, from }),
  /** R-633: email the buyer the invoice stamped PAID; refused until the deal's linked payments cover it. */
  /** R-634: every supplier not archived as a CSV in the import template's columns; returns how many. */
  exportSuppliers: (path: string) => invoke<number>("export_suppliers", { path }),
  sendPaymentConfirmation: (dealFlowId: string) => invoke<string>("send_payment_confirmation", { dealFlowId }),

  // Quotes
  listQuotes: () => invoke<Quote[]>("list_quotes"),
  listQuotesForClient: (clientId: string) => invoke<Quote[]>("list_quotes_for_client", { clientId }),
  getQuote: (id: string) => invoke<Quote>("get_quote", { id }),
  createQuote: (input: QuoteInput) => invoke<string>("create_quote", { input }),
  updateQuote: (id: string, input: QuoteInput) => invoke<void>("update_quote", { id, input }),
  deleteQuote: (id: string) => invoke<void>("delete_quote", { id }),
  setQuoteStatus: (id: string, status: string) => invoke<void>("set_quote_status", { id, status }),
  generateQuotePdf: (quoteId: string) => invoke<string>("generate_quote_pdf", { quoteId }),
  sendQuote: (quoteId: string, thread?: boolean, from?: string) => invoke<void>("send_quote", { quoteId, thread: thread ?? false, from }),
  markQuoteConverted: (quoteId: string, invoiceId: string) => invoke<void>("mark_quote_converted", { quoteId, invoiceId }),
  getQuoteNumberingConfig: () => invoke<InvoiceNumberingConfig>("get_quote_numbering_config"),
  saveQuoteNumberingConfig: (prefix: string, nextNumber: number, padding: number) =>
    invoke<void>("save_quote_numbering_config", { prefix, nextNumber, padding }),

  // Release letter — one-page closeout authorization PDF on our invoice branding.
  generateReleaseLetter: (input: ReleaseLetterInput) =>
    invoke<string>("generate_release_letter", { input }),
  // Purchase order (R-585) — a letterhead PO PDF downloaded straight to Downloads.
  generatePurchaseOrder: (input: PurchaseOrderInput) =>
    invoke<string>("generate_purchase_order", { input }),
  // Client statement / receipt (R-190) — many deals, one client, one PDF.
  clientStatementData: (clientId: string) =>
    invoke<StatementData>("client_statement_data", { clientId }),
  generateClientStatement: (input: StatementInput) =>
    invoke<string>("generate_client_statement", { input }),
  /** Merge-on-write: an omitted field is left alone, never NULLed over. */
  saveStatementClientFills: (clientId: string, fills: {
    email?: string; streetAddress?: string; city?: string;
    state?: string; zipCode?: string; country?: string;
  }) => invoke<void>("save_statement_client_fills", { clientId, ...fills }),
  markInvoicePaid: (invoiceId: string, paidDate: string, paymentMethodLabel?: string, paymentReference?: string) =>
    invoke<void>("mark_invoice_paid", { invoiceId, paidDate, paymentMethodLabel, paymentReference }),
  // Void / un-void an invoice ("deal fell through"). Voided invoices drop out of
  // receivables and owed totals; nothing is deleted, so it can be reversed.
  setInvoiceVoid: (invoiceId: string, voided: boolean) =>
    invoke<void>("set_invoice_void", { invoiceId, void: voided }),
  saveInvoiceCosts: (invoiceId: string, costItems: CostItem[]) =>
    invoke<void>("save_invoice_costs", { invoiceId, costItems }),
  saveInvoiceShipping: (invoiceId: string, info: ShippingInfo) =>
    invoke<void>("save_invoice_shipping", { invoiceId, info }),
  setInvoiceSentDate: (invoiceId: string, sentDate: string) =>
    invoke<void>("set_invoice_sent_date", { invoiceId, sentDate }),

  // Invoice numbering
  getInvoiceNumberingConfig: () => invoke<InvoiceNumberingConfig>("get_invoice_numbering_config"),
  saveInvoiceNumberingConfig: (prefix: string, nextNumber: number, padding: number) =>
    invoke<void>("save_invoice_numbering_config", { prefix, nextNumber, padding }),

  // Recurring Invoices
  listRecurringInvoices: () => invoke<RecurringInvoice[]>("list_recurring_invoices"),
  createRecurringInvoice: (input: RecurringInvoiceInput) => invoke<string>("create_recurring_invoice", { input }),
  updateRecurringInvoice: (id: string, input: RecurringInvoiceInput) => invoke<void>("update_recurring_invoice", { id, input }),
  pauseRecurringInvoice: (id: string) => invoke<void>("pause_recurring_invoice", { id }),
  resumeRecurringInvoice: (id: string) => invoke<void>("resume_recurring_invoice", { id }),
  deleteRecurringInvoice: (id: string) => invoke<void>("delete_recurring_invoice", { id }),

  // Payments
  listPayments: (invoiceId?: string) => invoke<Payment[]>("list_payments", { invoiceId: invoiceId ?? null }),
  getPayment: (id: string) => invoke<Payment | null>("get_payment", { id }),
  createPaymentRequest: (invoiceId: string) => invoke<Payment>("create_payment_request", { invoiceId }),
  updatePaymentStatus: (id: string, status: string, stripeId?: string | null) =>
    invoke<void>("update_payment_status", { id, status, stripeId: stripeId ?? null }),
  markPaymentFailed: (id: string, error: string) => invoke<void>("mark_payment_failed", { id, error }),
  refundPayment: (id: string, reason?: string | null) => invoke<void>("refund_payment", { id, reason: reason ?? null }),
  saveStripeKeys: (publishable: string, secret: string, webhookSecret: string) =>
    invoke<void>("save_stripe_keys", { publishable, secret, webhookSecret }),
  getStripeConfig: () => invoke<StripeConfigStatus>("get_stripe_config"),
  deleteStripeKeys: () => invoke<void>("delete_stripe_keys"),

  // Deals
  listDeals: () => invoke<Deal[]>("list_deals"),
  listDealsByStage: (stage: string) => invoke<Deal[]>("list_deals_by_stage", { stage }),
  getDeal: (id: string) => invoke<Deal>("get_deal", { id }),
  createDeal: (input: DealInput) => invoke<string>("create_deal", { input }),
  updateDeal: (id: string, input: DealInput) => invoke<void>("update_deal", { id, input }),
  updateDealStage: (id: string, stage: string, lostReason?: string) =>
    invoke<void>("update_deal_stage", { id, stage, lostReason }),
  deleteDeal: (id: string) => invoke<void>("delete_deal", { id }),
  convertDealToInvoice: (dealId: string) => invoke<string>("convert_deal_to_invoice", { dealId }),
  supplierNameSuggestions: () => invoke<SupplierNameSuggestion[]>("supplier_name_suggestions"),

  // Deal Flows
  createDealFlow: (invoiceId: string, notes?: string | null, name?: string | null) =>
    invoke<string>("create_deal_flow", { invoiceId, notes, name }),
  getDealFlowByInvoice: (invoiceId: string) =>
    invoke<DealFlow | null>("get_deal_flow_by_invoice", { invoiceId }),
  getDealFlow: (id: string) => invoke<DealFlow>("get_deal_flow", { id }),
  listDealFlows: () => invoke<DealFlow[]>("list_deal_flows"),
  // R-435: the cost of goods refunded here and sold again on another deal moves to that deal.
  // R-443: `allocIds` are the supplier payments that paid for those goods, in the order ticked.
  moveResoldCost: (fromId: string, toId: string, amount: number, allocIds?: string[]) =>
    invoke<{ moved: number; moved_bank: number; refund_remaining: number }>("move_resold_cost", { fromId, toId, amount, allocIds: allocIds ?? null }),
  // R-438: take a resold move back (identified by the deal it went to and its `at` stamp).
  undoResoldCost: (fromId: string, toId: string, at: string) =>
    invoke<{ amount: number; links_back: number }>("undo_resold_cost", { fromId, toId, at }),
  // When the checked Undo refuses: take back whatever of the move still exists.
  forceUndoResold: (fromId: string, toId: string, at: string) =>
    invoke<{ undone: boolean; notes: string[] }>("force_undo_resold", { fromId, toId, at }),
  // R-757: resell a deal to another client. What the resell panel needs about a deal, the resale itself (units,
  // the refund Jack will pay the earlier buyer, the supplier payments that paid for the goods), and the chain.
  resaleInfo: (dealFlowId: string) => invoke<ResaleInfo>("resale_info", { dealFlowId }),
  resellUnits: (fromId: string, toId: string, units: number, refund: number, allocIds: string[]) =>
    invoke<{ moved: number; moved_bank: number; units: number; refund: number; refund_owed: number }>("resell_units", { fromId, toId, units, refund, allocIds }),
  resaleChain: (dealFlowId: string) => invoke<ResaleChain>("resale_chain", { dealFlowId }),
  completeResaleChain: (dealFlowId: string) => invoke<ResaleChain & { notes: string[] }>("complete_resale_chain", { dealFlowId }),
  reopenResaleChain: (dealFlowId: string) => invoke<ResaleChain>("reopen_resale_chain", { dealFlowId }),
  // R-277 freight tracking (Priority1 emails)
  listShipments: () => invoke<Shipment[]>("list_shipments"),
  linkShipment: (id: string, dealFlowId: string) => invoke<void>("link_shipment", { id, dealFlowId }),
  linkShipmentRef: (dealFlowId: string, reference: string) => invoke<Shipment>("link_shipment_ref", { dealFlowId, reference }),
  dismissShipment: (id: string) => invoke<void>("dismiss_shipment", { id }),
  suggestShipmentDeals: (id: string) => invoke<ShipmentDealSuggestion[]>("suggest_shipment_deals", { id }),
  scanPriority1Mail: (days: number) => invoke<{ emails: number; shipments: number; errors: string[] }>("scan_priority1_mail", { days }),
  // R-326 warehouse stock + truckload packer
  listWarehouseItems: () => invoke<WarehouseItem[]>("list_warehouse_items"),
  saveWarehouseItem: (input: WarehouseInput) => invoke<WarehouseItem>("save_warehouse_item", { input }),
  archiveWarehouseItem: (id: string, archived: boolean) => invoke<void>("archive_warehouse_item", { id, archived }),
  /** Stock moves (negative = out). With undoOf the server works the changes out from that logged move. */
  warehouseAdjust: (id: string, changes: WhChange[], opts: { reference?: string; note?: string; undoOf?: string; places?: { layout_id: string; place: string; item_id: string; section_id: string; boxes: Record<string, number> }[] } = {}) =>
    invoke<{ item: WarehouseItem; short: WhShort[] }>("warehouse_adjust", { id, changes, reference: opts.reference ?? null, note: opts.note ?? null, undoOf: opts.undoOf ?? null, places: opts.places ?? null }),
  // R-328 spreadsheet import: read -> map -> preview -> import
  warehouseReadSheet: (path: string) => invoke<SheetRead>("warehouse_read_sheet", { path }),
  warehouseGuess: (rows: string[][]) => invoke<Mapping>("warehouse_guess", { rows }),
  // R-330 warehouse map
  listWarehouseLayouts: () => invoke<WarehouseLayout[]>("list_warehouse_layouts"),
  saveWarehouseLayout: (input: LayoutInput) => invoke<WarehouseLayout>("save_warehouse_layout", { input }),
  archiveWarehouseLayout: (id: string, archived: boolean) => invoke<void>("archive_warehouse_layout", { id, archived }),
  /** R-340: the boxes on one pallet spot ("r:c") or shelf level ("r:c:L"). */
  setWarehousePlaceStock: (layoutId: string, place: string, itemId: string, sectionId: string, change: { set?: Record<string, number>; add?: Record<string, number> }) =>
    invoke<WarehouseLayout>("set_warehouse_place_stock", { layoutId, place, itemId, sectionId, boxes: change.set ?? null, add: change.add ?? null }),
  // R-346: fitting boxes onto pallets (pallet_fit.rs, the same fitter the phone's server runs)
  warehousePalletCapacity: (pallet: PalletSpec, types: FitType[]) => invoke<Capacity[]>("warehouse_pallet_capacity", { pallet, types }),
  warehouseFitPallets: (request: FitRequest) => invoke<FitResult>("warehouse_fit_pallets", { request }),
  // R-347/R-348: the pallets of each order
  listWarehousePallets: () => invoke<WarehousePallet[]>("list_warehouse_pallets"),
  addWarehousePallets: (invoiceId: string, itemId: string, pallets: NewPallet[]) => invoke<WarehousePallet[]>("add_warehouse_pallets", { invoiceId, itemId, pallets }),
  updateWarehousePallet: (id: string, lines: PalletLine[], notes?: string) => invoke<WarehousePallet>("update_warehouse_pallet", { id, lines, notes: notes ?? null }),
  combineWarehousePallets: (ids: string[]) => invoke<WarehousePallet[]>("combine_warehouse_pallets", { ids }),
  removeWarehousePallet: (id: string) => invoke<WarehousePallet[]>("remove_warehouse_pallet", { id }),
  setOrderPasscode: (invoiceId: string, passcode: string) => invoke<WarehousePallet[]>("set_order_passcode", { invoiceId, passcode }),
  warehousePalletLabels: (ids: string[]) => invoke<string>("warehouse_pallet_labels", { ids }),
  // R-519: a delivery read from its manifest, and the cases received onto its pallets (case_core.rs)
  /** `lean` (R-722): names only, for a picker. No manifest or case is read, so `totals` is empty and `sold_out` is false. */
  listWarehouseLoads: (lean?: boolean) => invoke<LoadSummary[]>("list_warehouse_loads", { lean: lean ?? null }),
  readLoadManifest: (path: string) => invoke<ManifestRead>("read_load_manifest", { path }),
  /** R-537: put a sheet's pictures on a saved delivery (same row and style, never a guess). */
  addLoadPictures: (loadId: string, path: string) => invoke<LoadDetail & { pictures: PicturesAdded }>("add_load_pictures", { loadId, path }),
  /** R-537: a new delivery with its sheet's pictures already on its lines (one write); `pictures_error` says why they did not come in. */
  createLoadWithPictures: (name: string, source: string, lines: LoadLine[], path: string) =>
    invoke<LoadDetail & { pictures?: PicturesAdded; pictures_error?: string }>("create_load_with_pictures", { name, source, lines, path }),
  /** R-537: fetch the delivery's pictures this computer does not have yet: how many arrived, how many are still not on the server. */
  ensureDeliveryPictures: (loadId: string) => invoke<{ arrived: number; missing: number }>("ensure_delivery_pictures", { loadId }),
  getWarehouseLoad: (id: string) => invoke<LoadDetail>("get_warehouse_load", { id }),
  /** R-568: `blank` makes a delivery received with no manifest (it may start with no lines); `unit` is "pairs" or "units". */
  createWarehouseLoad: (name: string, source: string, lines: LoadLine[], o?: { blank?: boolean; unit?: "pairs" | "units" }) =>
    invoke<LoadDetail>("create_warehouse_load", { name, source, lines, blank: o?.blank ?? null, unit: o?.unit ?? null }),
  /** R-648: a load (`buyId`) put on pallets by Receive a load: how many and where they stand, on the map. */
  createLoadPallets: (name: string, buyId: string, pallets: number, location?: string) =>
    invoke<LoadDetail>("create_load_pallets", { name, buyId, pallets, location: location ?? null }),
  /** R-711: a load's pallets (`buy_id`) take that load's order as their lines, to be counted box by box. Answers with the lines. */
  syncOrderLines: (loadId: string) => invoke<LoadDetail>("sync_order_lines", { loadId }),
  // R-714: a pallet count into a load's boxes and Inventory, and Warehouse > Stock.
  countRead: (loadId: string, rows: string[][], allot?: CountAllot[], mode?: CountMode) => invoke<CountReadAnswer>("count_read", { loadId, rows, allot: allot ?? null, mode: mode ?? null }),
  countBoxes: (loadId: string, rows: string[][], allot: CountAllot[], mode?: CountMode) => invoke<CountBoxesAnswer>("count_boxes", { loadId, rows, allot, mode: mode ?? null }),
  countProducts: (loadId: string, plan: CountPlan) => invoke<CountProductsAnswer>("count_products", { loadId, plan }),
  countInventory: (loadId: string, plan: CountPlan, leaveOut: string[], newKeys: string[]) =>
    invoke<CountInventoryAnswer>("count_inventory", { loadId, plan, leaveOut, new: newKeys }),
  warehouseStock: () => invoke<WarehouseStock>("warehouse_stock"),
  /** R-784: sell units off one pallet for cash. Answers with Stock as it stands after. */
  cashSale: (loadId: string, o: { pallet: number; lines: string[]; qty: number; cash: number; buyer: string; day: string }) =>
    invoke<WarehouseStock>("cash_sale", { loadId, pallet: o.pallet, lines: o.lines, qty: o.qty, cash: o.cash, buyer: o.buyer || null, day: o.day }),
  undoCashSale: (loadId: string, outId: string) => invoke<WarehouseStock>("undo_cash_sale", { loadId, outId }),
  updateWarehouseLoad: (id: string, patch: { name?: string; notes?: string; archived?: boolean; unit?: "pairs" | "units" }) =>
    invoke<LoadDetail>("update_warehouse_load", { id, name: patch.name ?? null, notes: patch.notes ?? null, archived: patch.archived ?? null, unit: patch.unit ?? null }),
  addWarehouseLoadLine: (id: string, line: NewLine) => invoke<LoadDetail>("add_warehouse_load_line", { id, line }),
  /** R-740: the product panel's save: a line's SKU, name, colour, cost, retail price and which pictures it keeps. */
  updateWarehouseLoadLine: (id: string, lineId: string, edit: LineEdit) => invoke<LoadDetail>("update_warehouse_load_line", { id, lineId, edit }),
  /** R-740: pictures put on one product from files on this computer. */
  addLoadLinePictures: (id: string, lineId: string, paths: string[]) => invoke<LoadDetail>("add_load_line_pictures", { id, lineId, paths }),
  /** A new case (with `copies` identical ones), or a change to one saved when caseId is given. Answers without the lines.
   *  R-568: `unmatched` is the units scanned whose barcode is not matched yet; with `create`, caseId names a box this
   *  computer chose (made when it is not there yet, so a save sent again lands once); `nextId` also makes the next box, empty. */
  saveWarehouseCase: (loadId: string, c: { caseId?: string | null; pallet: number; contents: CaseLine[]; notes?: string; copies?: number; kind?: "box" | "loose"; code?: string; unmatched?: Record<string, number>; create?: boolean; nextId?: string }) =>
    invoke<LoadDetail>("save_warehouse_case", { loadId, caseId: c.caseId ?? null, pallet: c.pallet, contents: c.contents, notes: c.notes ?? null, copies: c.copies ?? null, kind: c.kind ?? null, code: c.code ?? null, unmatched: c.unmatched ?? null, create: c.create ?? null, nextId: c.nextId ?? null }),
  /** R-568: every barcode the company knows, as it lands on this delivery (its line and size, or none). */
  getLoadCodes: (loadId: string) => invoke<{ codes: Resolved[] }>("get_load_codes", { loadId }),
  /** R-568: match a barcode once: a line and size of this delivery, or `item` for one it does not list (added as a size or a line). Every unit of it waiting in any box moves there. */
  matchLoadCode: (loadId: string, code: string, m: { lineId?: string; size?: string; item?: ItemCode }) =>
    invoke<LoadDetail & { resolved: Resolved; boxes_moved: number }>("match_load_code", { loadId, code, lineId: m.lineId ?? null, size: m.size ?? null, item: m.item ?? null }),
  /** R-554: how a pallet's boxes stack (rows stacked up, boxes in each row) and its empty boxes made, each with its code, until it has `count`. */
  setPalletBoxes: (loadId: string, number: number, rows: number, perRow: number, count?: number) =>
    invoke<LoadDetail>("set_pallet_boxes", { loadId, number, rows, perRow, count: count ?? null }),
  /** R-554: a row of a delivery's pallets drawn where it was measured; answers the whole floor plan. */
  drawPalletRow: (floorId: string, r: { loadId: string; name?: string; x: number; y: number; across: boolean; count: number; turned: boolean; gap: number }) =>
    invoke<FloorList>("draw_pallet_row", { floorId, loadId: r.loadId, name: r.name ?? null, x: r.x, y: r.y, across: r.across, count: r.count, turned: r.turned, gap: r.gap }),
  /** R-554: a row laid out again from a new corner, or removed (only when nothing is on it). */
  changePalletRow: (floorId: string, name: string, patch: { x?: number; y?: number; across?: boolean; turned?: boolean; gap?: number; remove?: boolean }) =>
    invoke<FloorList>("change_pallet_row", { floorId, name, x: patch.x ?? null, y: patch.y ?? null, across: patch.across ?? null, turned: patch.turned ?? null, gap: patch.gap ?? null, remove: patch.remove ?? null }),
  /** R-725: everything on a delivery's pallet goes onto one of its empty pallets on a floor plan; answers the whole floor plan. */
  moveOntoPallet: (loadId: string, from: number, to: number) => invoke<FloorList>("move_onto_pallet", { loadId, from, to }),
  /** R-752: every pallet of the load that waits off the map goes onto the floor where there is room. */
  sendPalletsToFloor: (loadId: string, floorId?: string) => invoke<FloorList>("send_pallets_to_floor", { loadId, floorId: floorId ?? null }),
  /** R-753: pallets (by id) come off the map with what is on them; `removed` in the answer is what Undo sends back. */
  removePallets: (pallets: string[]) => invoke<FloorList>("remove_pallets", { pallets }),
  /** R-754: undo a delete: the pallets and exactly the boxes it took off come back. */
  restorePallets: (pallets: string[], cases: string[]) => invoke<FloorList>("restore_pallets", { pallets, cases }),
  /** R-768: what the pallets picked (by id) hold now, a row per product and size, with prices to choose from. */
  palletManifest: (pallets: string[]) => invoke<PalletManifest>("pallet_manifest", { pallets }),
  /** R-768: the manifest as priced on the screen, saved as an .xlsx at `outputPath`. */
  exportPalletManifest: (pallets: number, lines: PalletManifestLine[], outputPath: string) => invoke<void>("export_pallet_manifest", { pallets, lines, outputPath }),
  /** R-535: start the next pallet, empty. R-550: with a `place` it starts standing on that floor plan; the answer names it as `started`. */
  startLoadPallet: (loadId: string, place?: PalletSpot) => invoke<LoadDetail>("start_load_pallet", { loadId, place: place ?? null }),
  /** R-535: where a pallet stands, its note, full or not; startNext also starts the next pallet. R-550: floorId, x, y and turned place it on a floor plan (all four together), floorId "" takes it off. */
  saveLoadPallet: (loadId: string, number: number, patch: { location?: string; note?: string; closed?: boolean; startNext?: boolean; archived?: boolean; floorId?: string; x?: number; y?: number; turned?: boolean }) =>
    invoke<LoadDetail>("save_load_pallet", { loadId, number, location: patch.location ?? null, note: patch.note ?? null, closed: patch.closed ?? null, startNext: patch.startNext ?? null, archived: patch.archived ?? null, floorId: patch.floorId ?? null, x: patch.x ?? null, y: patch.y ?? null, turned: patch.turned ?? null }),
  /** R-550: every building (removed ones too) and every pallet of every delivery, placed or not. */
  listWarehouseFloors: () => invoke<FloorList>("list_warehouse_floors"),
  /** R-648: Clear inventory takes every pallet on this building and every one waiting off the plan off the map; nothing on a
   *  pallet changes, and Undo (unclear) shows them again where they stood. */
  clearWarehouseFloor: (id: string, emptyOnly?: boolean) => invoke<FloorList>("clear_warehouse_floor", { id, emptyOnly }),
  unclearWarehouseFloor: (id: string) => invoke<FloorList>("unclear_warehouse_floor", { id }),
  createWarehouseFloor: (name: string, width: number, depth: number, shape: FloorShape) =>
    invoke<{ floor: Floor }>("create_warehouse_floor", { name, width, depth, shape }),
  updateWarehouseFloor: (id: string, patch: { name?: string; width?: number; depth?: number; shape?: FloorShape; archived?: boolean }) =>
    invoke<{ floor: Floor }>("update_warehouse_floor", { id, name: patch.name ?? null, width: patch.width ?? null, depth: patch.depth ?? null, shape: patch.shape ?? null, archived: patch.archived ?? null }),
  removeWarehouseCase: (loadId: string, caseId: string) => invoke<LoadDetail>("remove_warehouse_case", { loadId, caseId }),
  /** R-519 phase 2: an invoice's pairs leave the delivery (one out per invoice, so a retry takes nothing twice).
   *  R-565: `over` takes what no box holds yet too; `pairs` with no takes links an invoice by its pair count alone. */
  takeLoadPairs: (loadId: string, o: { invoiceId?: string; reference?: string; note?: string; takes: CaseLine[]; over?: boolean; pairs?: number }) =>
    invoke<LoadDetail>("take_load_pairs", { loadId, invoiceId: o.invoiceId ?? null, reference: o.reference ?? null, note: o.note ?? null, takes: o.takes, over: o.over ?? null, pairs: o.pairs ?? null }),
  undoLoadOut: (loadId: string, outId: string) => invoke<LoadDetail>("undo_load_out", { loadId, outId }),
  /** R-554: where to pick the pairs picked so far, box by box (case_core::allocate); writes nothing. */
  planLoadPick: (loadId: string, takes: CaseLine[]) => invoke<PickPlan>("plan_load_pick", { loadId, takes }),
  /** R-554: a sold order's pick list, from the boxes it recorded. */
  loadOutPick: (loadId: string, outId: string) => invoke<PickPlan>("load_out_pick", { loadId, outId }),
  /** R-488: every product and delivery, each with its buy when one is recorded. */
  listWarehouseBuys: () => invoke<{ stock: StockWithBuy[]; coming: ComingBuy[]; purchases: PurchaseRow[] }>("list_warehouse_buys"),
  /** R-596: a deal flow bought for the warehouse becomes a purchase order (the server does it). Returns the order's id. */
  buyFromDeal: (dealFlowId: string) => invoke<string>("buy_from_deal", { dealFlowId }),
  /** R-596: put a purchase order that came from a deal back as the deal. Returns the deal's id. */
  undoBuyFromDeal: (id: string) => invoke<string>("undo_buy_from_deal", { id }),
  /** R-488: the live buy on a product or a delivery (the invoice form's cost line). */
  warehouseBuyFor: (o: { itemId?: string; loadId?: string }) =>
    invoke<{ buy: BuyBrief | null }>("warehouse_buy_for", { itemId: o.itemId ?? null, loadId: o.loadId ?? null }),
  getWarehouseBuy: (id: string) => invoke<BuyDetail>("get_warehouse_buy", { id }),
  createWarehouseBuy: (input: BuyInput) => invoke<BuyDetail>("create_warehouse_buy", { input }),
  updateWarehouseBuy: (id: string, input: BuyInput) => invoke<BuyDetail>("update_warehouse_buy", { id, input }),
  archiveWarehouseBuy: (id: string) => invoke<void>("archive_warehouse_buy", { id }),
  /** R-551: a buy still on the way gets the delivery or product its manifest made. */
  attachWarehouseBuy: (id: string, o: { itemId?: string; loadId?: string }) =>
    invoke<BuyDetail>("attach_warehouse_buy", { id, itemId: o.itemId ?? null, loadId: o.loadId ?? null }),
  /** R-551: send what is queued to the server and wait for it, so a buy is there before its trucks are asked for. */
  pushAndWait: () => invoke<number>("netsync_push_wait"),
  /** R-552: `take` says how a payment past what is left books: all of it (the cost rises) or only what is left. */
  payWarehouseBuy: (id: string, kind: BuyKind, o: { txnId?: string; cashAmount?: number; cashDate?: string; take?: BuyTake }) =>
    invoke<BuyDetail>("pay_warehouse_buy", { id, kind, txnId: o.txnId ?? null, cashAmount: o.cashAmount ?? null, cashDate: o.cashDate ?? null, take: o.take ?? null }),
  /** R-552: the live buys a payment can be tied to (Financials), or the ones a deal's invoice took stock from. */
  warehouseBuyChoices: (dealFlowId?: string) => invoke<BuyChoice[]>("warehouse_buy_choices", { dealFlowId: dealFlowId ?? null }),
  unpayWarehouseBuy: (id: string, txnId: string) => invoke<BuyDetail>("unpay_warehouse_buy", { id, txnId }),
  /** R-574: `ownCost` true puts no cost on the deal; false puts it on unless the deal has a supplier cost typed by hand (`own_cost` in the reply says which). */
  addWarehouseBuyOrder: (id: string, invoiceId: string, count: number, goodsTyped?: number | null, ownCost?: boolean) =>
    invoke<{ order_id: string; own_cost: boolean }>("add_warehouse_buy_order", { id, invoiceId, count, goodsTyped: goodsTyped ?? null, ownCost: ownCost ?? null }),
  updateWarehouseBuyOrder: (id: string, orderId: string, patch: { goodsTyped?: number; clearTyped?: boolean; undone?: boolean }) =>
    invoke<BuyDetail>("update_warehouse_buy_order", { id, orderId, goodsTyped: patch.goodsTyped ?? null, clearTyped: patch.clearTyped ?? null, undone: patch.undone ?? null }),
  addMissingWarehouseBuyOrders: (id: string) => invoke<BuyDetail>("add_missing_warehouse_buy_orders", { id }),
  applyWarehouseBuy: (id: string) => invoke<BuyDetail>("apply_warehouse_buy", { id }),
  /** R-715: the load as it would read marked sold out, with the shorts typed on the screen (by order id). Writes nothing. */
  previewWarehouseBuySoldOut: (id: string, shorts: Record<string, number>) => invoke<BuyDetail>("preview_warehouse_buy_sold_out", { id, shorts }),
  /** R-715: mark the load sold out (each order's cost written at the exact cost a unit), or reopen it with `soldOut` false. */
  markWarehouseBuySoldOut: (id: string, soldOut: boolean, shorts?: Record<string, number>) =>
    invoke<BuyDetail>("mark_warehouse_buy_sold_out", { id, soldOut, shorts: shorts ?? null }),
  /** R-576: take a buy's line off its deal by putting the order's pairs back on the delivery. */
  putBackBuyOrder: (id: string, orderId: string) => invoke<BuyDetail>("put_back_buy_order", { id, orderId }),
  warehouseImportPreview: (rows: string[][], mapping: Mapping) => invoke<ImportResult>("warehouse_import_preview", { rows, mapping }),
  warehouseImport: (rows: string[][], mapping: Mapping, opts: { targetId?: string; name?: string; sectionLabel?: string; add?: boolean }) =>
    invoke<WarehouseItem>("warehouse_import", { rows, mapping, targetId: opts.targetId ?? null, name: opts.name ?? null, sectionLabel: opts.sectionLabel ?? null, add: !!opts.add }),
  listDealFlowsByStage: (stage: string) => invoke<DealFlow[]>("list_deal_flows_by_stage", { stage }),
  markPaymentReceived: (id: string, input: PaymentReceivedInput) =>
    invoke<void>("mark_payment_received", { id, input }),
  unmarkPaymentReceived: (id: string) =>
    invoke<void>("unmark_payment_received", { id }),
  setDeposit: (id: string, amount: number) =>
    invoke<void>("set_deposit", { id, amount }),
  addSupplierPayment: (id: string, input: SupplierPaymentInput) =>
    invoke<string>("add_supplier_payment", { id, input }),
  updateSupplierPayment: (id: string, paymentId: string, input: SupplierPaymentInput) =>
    invoke<void>("update_supplier_payment", { id, paymentId, input }),
  removeSupplierPayment: (id: string, paymentId: string) =>
    invoke<void>("remove_supplier_payment", { id, paymentId }),
  markSupplierPaymentPaid: (id: string, paymentId: string) =>
    invoke<void>("mark_supplier_payment_paid", { id, paymentId }),
  unmarkSupplierPaymentPaid: (id: string, paymentId: string) =>
    invoke<void>("unmark_supplier_payment_paid", { id, paymentId }),
  setSupplierPaymentKept: (id: string, paymentId: string, kept: boolean) =>
    invoke<void>("set_supplier_payment_kept", { id, paymentId, kept }),
  /** R-154 shipping lifecycle. Writes all five deal_flows columns in one upsert,
   *  and keeps the value a reschedule replaced in the matching `*_prev` column.
   *  Returns the refreshed deal. */
  setDealFlowShipping: (
    id: string, pickupDate: string | null, expectedDeliveryDate: string | null, shipsDirect: boolean,
  ) => invoke<DealFlow>("set_deal_flow_shipping", { id, pickupDate, expectedDeliveryDate, shipsDirect }),
  /** `overrideReason` is required only when the R-154 gate blocks — completing
   *  before the expected delivery (or, unset, the pickup) date. It is recorded on
   *  the deal with who overrode it and when. */
  completeDealFlow: (id: string, shippingStatus?: string | null, completedDate?: string | null, payoutIncluded?: boolean, overrideReason?: string | null, carrierReason?: string | null) =>
    invoke<CompleteDealResult>("complete_deal_flow", { id, shippingStatus, completedDate, payoutIncluded, overrideReason, carrierReason }),
  /** R-509: mark a deal done while a load's carrier is unpaid; it completes when the carrier payment is linked. */
  holdDealForCarrier: (id: string, completedDate?: string | null, payoutIncluded?: boolean, overrideReason?: string | null) =>
    invoke<{ held: boolean; loads: string[]; message: string }>("hold_deal_for_carrier", { id, completedDate, payoutIncluded, overrideReason }),
  uncompleteDealFlow: (id: string) => invoke<void>("uncomplete_deal_flow", { id }),
  recalcDealFromBank: (id: string) => invoke<any>("recalc_deal_from_bank", { id }),
  cleanupOrphanAllocations: () => invoke<number>("cleanup_orphan_allocations"),
  resyncAllCompletedDeals: () => invoke<number>("resync_all_completed_deals"),
  /** R-555: `notes` carries Jack's note per leg marked "No payment recorded" ({ supplier: "Paid on another deal" }). */
  setDealLinkNa: (id: string, noBuyer: boolean, noSupplier: boolean, noShipping?: boolean, notes?: Partial<Record<"buyer" | "supplier" | "shipping", string>>) =>
    invoke<void>("set_deal_link_na", { id, noBuyer, noSupplier, noShipping, notes: notes ?? null }),
  setRefundDone: (id: string, done: boolean) => invoke<void>("set_refund_done", { id, done }),
  // R-451: "it's a real loss" on the refund step (false takes the answer back).
  setRefundLossAck: (dealFlowId: string, ack: boolean) => invoke<void>("set_refund_loss_ack", { dealFlowId, ack }),
  setDealPayoutIncluded: (id: string, included: boolean) => invoke<void>("set_deal_payout_included", { id, included }),
  updateDealCompletedAt: (id: string, date: string) =>
    invoke<void>("update_deal_completed_at", { id, date }),
  updateDealFlowNotes: (id: string, notes: string | null) =>
    invoke<void>("update_deal_flow_notes", { id, notes }),
  updateDealFlowName: (id: string, name: string | null) =>
    invoke<void>("update_deal_flow_name", { id, name }),
  deleteDealFlow: (id: string) => invoke<void>("delete_deal_flow", { id }),
  // Mark a deal flow as "fell through" — voids its linked invoice and drops it
  // from the pipeline. Reversible via the Archive.
  setDealFlowFellThrough: (dealFlowId: string, fellThrough: boolean) =>
    invoke<void>("set_deal_flow_fell_through", { dealFlowId, fellThrough }),

  // Archive — soft-deleted invoices/deals/deal-flows, restorable.
  listArchive: () => invoke<ArchiveItem[]>("list_archive"),
  restoreArchived: (kind: ArchiveItem["kind"], id: string) =>
    invoke<void>("restore_archived", { kind, id }),
  recoverDeletedFromBackups: () =>
    invoke<{ deal_flows: number; invoices: number }>("recover_deleted_from_backups"),

  // Data safety (superadmin) — scan for cross-device integrity anomalies + converge one
  // to deleted everywhere via the sync path.
  scanDataIntegrity: () => invoke<IntegrityItem[]>("scan_data_integrity"),
  /// Writes this device permanently stopped trying to deliver. The local row is
  /// still correct here; what failed is reaching the server and the other devices.
  listStrandedWrites: () => invoke<StrandedWrite[]>("list_stranded_writes"),
  /// Does the ledger still tie out to the bank? Pass `rebaseline` to accept the
  /// current figures as correct after a deliberate change (cleanup, re-pull).
  reconcileAccounts: (rebaseline = false) => invoke<ReconAccount[]>("reconcile_accounts", { rebaseline }),
  /** R-622: why an account's books check is off, and starting it again from today's figures. */
  explainBankDrift: (account: string) => invoke<DriftExplain>("explain_bank_drift", { account }),
  /** R-667: one account as a statement, every row with the balance after it. */
  accountStatement: (account: string, card: boolean) => invoke<AccountStatementData>("account_statement", { account, card }),
  /** R-667: keep (or clear, with null) what the bank's site shows for the end of one day. */
  accountStatementMark: (account: string, date: string, balance: number | null, card: boolean) =>
    invoke<AccountStatementData>("account_statement_mark", { account, date, balance, card }),
  acceptBankFigures: (account: string) => invoke<ReconAccount[]>("accept_bank_figures", { account }),
  /** R-618: every connected account with its balance and books check. */
  bankBalances: () => invoke<{ accounts: BankBalance[]; last_sync: string | null; reserve_key: string }>("bank_balances"),
  bankBranding: () => invoke<Record<string, BankBrand>>("bank_branding"),
  accountLooks: () => invoke<Record<string, AccountLook>>("account_looks"),
  /** A field left out stays; "" takes it back to the bank's own; `logo` is any picture as base64; `reset` clears all. */
  setAccountLook: (key: string, patch: { color?: string; logo?: string; site?: string; finish?: string; art?: string; reset?: boolean }) =>
    invoke<Record<string, AccountLook>>("set_account_look", { key, ...patch }),
  siteLogo: (site: string) => invoke<string>("site_logo", { site }),
  // R-660: personal spending, for the workspace owner only.
  personalMe: () => invoke<{ owner: boolean; reason?: string }>("personal_me"),
  personalOverview: () => invoke<{ accounts: PersonalAccount[]; txns: PersonalTxn[]; candidates: PersonalCandidate[] }>("personal_overview"),
  personalMark: (accountKey: string, label: string, institution: string, kind: string) =>
    invoke<{ moved: number; not_moved: number; kept: { id: string; posted_at?: string; amount?: number; description?: string }[] }>("personal_mark", { accountKey, label, institution, kind }),
  personalUnmark: (accountKey: string) => invoke<{ back: number }>("personal_unmark", { accountKey }),
  /** R-828: take a card out of Ecliptr for good, on every computer. Rows tied to a deal or bill stay and are listed. */
  removeCard: (accountKey: string, label: string) =>
    invoke<{ removed: number; personal_removed: number; not_removed: number; linked: RemovedCardRow[] }>("remove_card", { accountKey, label }),
  // R-663: sort a personal transaction; and whether this computer says when new personal transactions arrive.
  personalSetCategory: (id: string, category: string) => invoke<void>("personal_set_category", { id, category }),
  personalNotifyGet: () => invoke<boolean>("personal_notify_get"),
  personalNotifySet: (on: boolean) => invoke<void>("personal_notify_set", { on }),
  // R-579: every account, period by period: statement posted, statement net against ledger net, duplicates, withdrawn.
  checkBooks: () => invoke<CheckAccount[]>("check_books"),
  convergeIntegrityItem: (kind: IntegrityItem["kind"], id: string) =>
    invoke<string[]>("converge_integrity_item", { kind, id }),

  // Profit Split
  getProfitSplit: () => invoke<ProfitSplit>("get_profit_split"),
  saveProfitSplit: (businessPct: number, jackPct: number, benPct: number, jackName: string, benName: string) =>
    invoke<void>("save_profit_split", { businessPct, jackPct, benPct, jackName, benName }),

  // Brief frequency + organization name (settings-backed, synced)
  getBriefFrequency: () => invoke<number>("get_brief_frequency"),
  setBriefFrequency: (days: number) => invoke<void>("set_brief_frequency", { days }),
  getOrganizationName: () => invoke<string>("get_organization_name"),
  setOrganizationName: (name: string) => invoke<void>("set_organization_name", { name }),

  // ── Unified accounts + RBAC (synced with web/mobile) ──
  employeeStatus: () => invoke<{ has_accounts: boolean; signed_in: boolean }>("employee_status"),
  employeeMe: () => invoke<Me | null>("employee_me"),
  localIsSuperadmin: () => invoke<boolean>("local_is_superadmin"),
  updateMyAccount: (p: { display_name?: string; title?: string; phone?: string; avatar?: string }) =>
    invoke<Me>("update_my_account", p),
  employeeLogout: () => invoke<void>("employee_logout"),
  employeeBootstrap: (displayName: string, email: string, password: string) =>
    invoke<Me>("employee_bootstrap", { displayName, email, password }),
  employeeLogin: (email: string, password: string) =>
    invoke<Me>("employee_login", { email, password }),
  // Unified sign-in: local-first, then server-hub sync (falls back to server auth
  // for a website-created account on a fresh device). See employees::login.
  login: (email: string, password: string) =>
    invoke<Me>("login", { email, password }),
  confirmWorkspaceSwitch: (email: string, password: string) =>
    invoke<void>("confirm_workspace_switch", { email, password }),
  resumeSwitchLogin: () => invoke<Me | null>("resume_switch_login"),
  // R-513: supplier invoice files on a deal. The list syncs on the deal; the bytes come
  // from the server's /api/deal-flows/:id/files routes through the one proxy command.
  dealFiles: {
    add: (dealFlowId: string, name: string, data: string) =>
      dealFilesRequest<DealFlow>("POST", `/api/deal-flows/${encodeURIComponent(dealFlowId)}/files`, { name, data }),
    get: (dealFlowId: string, fileId: string) =>
      dealFilesRequest<{ name: string; mime: string; size: number; data: string }>("GET", `/api/deal-flows/${encodeURIComponent(dealFlowId)}/files/${encodeURIComponent(fileId)}`),
    remove: (dealFlowId: string, fileId: string) =>
      dealFilesRequest<DealFlow>("DELETE", `/api/deal-flows/${encodeURIComponent(dealFlowId)}/files/${encodeURIComponent(fileId)}`),
    /** Writes the file to `dest`, a path from the save dialog. */
    saveAs: (dealFlowId: string, fileId: string, dest: string) =>
      invoke<void>("deal_files_save_as", { dealFlowId, fileId, dest }),
  },
  // Logistics (R-400)
  logistics: {    /** `includeDone` also returns delivered-and-paid and cancelled bookings. `dealFlowId` is
     *  honoured only for someone who may see deals. */
    list: (opts?: { includeDone?: boolean; dealFlowId?: string }) => {
      const q: string[] = [];
      if (opts?.includeDone) q.push("include_done=1");
      if (opts?.dealFlowId) q.push(`deal_flow_id=${encodeURIComponent(opts.dealFlowId)}`);
      // R-584: `can_send_load` says this person may use New load (the setting is on and they may send a deal).
      return logisticsRequest<{ bookings: FreightBooking[]; completed?: LogisticsCompletion[]; can_send_load?: boolean }>("GET", `/api/logistics/bookings${q.length ? `?${q.join("&")}` : ""}`);
    },
    get: (id: string) => logisticsRequest<FreightBooking>("GET", `/api/logistics/bookings/${encodeURIComponent(id)}`),
    prefill: (dealFlowId: string) =>
      logisticsRequest<FreightPrefill>("GET", `/api/logistics/prefill/${encodeURIComponent(dealFlowId)}`),
    /** R-551: where a buy's trucks go, and a buy sent to logistics: `trucks` (1 to 6) loads, each its own quote, all for `buyId` and no deal. */
    prefillBuy: (buyId: string) => logisticsRequest<BuyPrefill>("GET", `/api/logistics/prefill-buy/${encodeURIComponent(buyId)}`),
    /** R-692: New load's places to offer (every place earlier loads used); the names and addresses are blank. */
    prefillNew: () => logisticsRequest<BuyPrefill>("GET", "/api/logistics/prefill-new"),
    createForBuy: (buyId: string, trucks: number, fields: FreightBookingPatch, opts?: { fromDraft?: boolean }) =>
      logisticsRequest<{ bookings: FreightBooking[] }>("POST", "/api/logistics/bookings", {
        today: localDay(), buy_id: buyId, trucks, ...fields,
        // R-692: sent from the buy's saved draft: the server puts its files on every truck and archives it.
        ...(opts?.fromDraft ? { from_draft: true } : {}),
      }),
    /** R-648: a load already set up with no deal behind it brings this buy in ("" takes it off again). */
    linkBuy: (id: string, buyId: string) =>
      logisticsRequest<FreightBooking>("POST", `/api/logistics/bookings/${encodeURIComponent(id)}/buy`, { buy_id: buyId }),
    /** R-756: a load made with New load goes onto this deal and shows on its Deal Flow ("" takes it off again). */
    linkDeal: (id: string, dealFlowId: string) =>
      logisticsRequest<FreightBooking>("POST", `/api/logistics/bookings/${encodeURIComponent(id)}/deal`, { deal_flow_id: dealFlowId }),
    /** R-584: New load, a quote for a load with no deal behind it. Needs deal edit access and the org's setting on. */
    createLoad: (fields: FreightBookingPatch, opts?: { fromDraft?: boolean; draftSlot?: string }) =>
      logisticsRequest<FreightBooking>("POST", "/api/logistics/bookings", {
        today: localDay(), ...fields,
        // R-692: sent from this person's saved New load draft.
        ...(opts?.fromDraft ? { from_draft: true, ...(opts.draftSlot ? { draft_slot: opts.draftSlot } : {}) } : {}),
      }),
    /** "Send to logistics": needs deal edit access. Names and addresses left out are prefilled. */
    create: (dealFlowId: string, fields: FreightBookingPatch, opts?: { fromDraft?: boolean }) =>
      logisticsRequest<FreightBooking>("POST", "/api/logistics/bookings", {
        today: localDay(), deal_flow_id: dealFlowId, ...fields,
        // R-651: sent from the deal's saved draft: the server moves the draft's files onto the load and archives it.
        ...(opts?.fromDraft ? { from_draft: true } : {}),
      }),
    /** R-651: the deal's saved Send to logistics form (null when there is none), kept on the server for every device.
     *  R-692: the key is a deal's id, a buy's id, or "new" for this person's New load. */
    drafts: {
      /** R-704: every draft this person can open again, newest first. */
      list: () => logisticsRequest<{ drafts: FreightDraftRow[] }>("GET", "/api/logistics/drafts"),
      get: (dealFlowId: string) =>
        logisticsRequest<{ draft: FreightDraft | null }>("GET", `/api/logistics/drafts/${encodeURIComponent(dealFlowId)}`),
      save: (dealFlowId: string, body: object) =>
        logisticsRequest<{ draft: FreightDraft | null }>("PUT", `/api/logistics/drafts/${encodeURIComponent(dealFlowId)}`, { body }),
      discard: (dealFlowId: string) =>
        logisticsRequest<{ draft: FreightDraft | null }>("POST", `/api/logistics/drafts/${encodeURIComponent(dealFlowId)}/discard`),
      addFile: (dealFlowId: string, name: string, data: string) =>
        logisticsRequest<{ draft: FreightDraft | null }>("POST", `/api/logistics/drafts/${encodeURIComponent(dealFlowId)}/files`, { name, data }),
      removeFile: (dealFlowId: string, fileId: string) =>
        logisticsRequest<{ draft: FreightDraft | null }>("DELETE", `/api/logistics/drafts/${encodeURIComponent(dealFlowId)}/files/${encodeURIComponent(fileId)}`),
    },
    /** "Add another truck": the deal, the places and the note carry over, nothing else. */
    copy: (copyFrom: string) => logisticsRequest<FreightBooking>("POST", "/api/logistics/bookings", { copy_from: copyFrom, today: localDay() }),
    update: (id: string, patch: FreightBookingPatch) =>
      logisticsRequest<FreightBooking>("PATCH", `/api/logistics/bookings/${encodeURIComponent(id)}`, { today: localDay(), ...patch }),
    /** Archives it (deal edit access only). Logistics cancels with status "cancelled" instead. */
    remove: (id: string) => logisticsRequest<unknown>("DELETE", `/api/logistics/bookings/${encodeURIComponent(id)}`),
    /** R-458: files on a booking. `data` is the file in base64; add and remove return the booking.
     *  Removing archives the file on the server, it is never erased. */
    files: {
      add: (bookingId: string, name: string, data: string, kind?: FreightFileKind) =>
        logisticsRequest<FreightBooking>("POST", `/api/logistics/bookings/${encodeURIComponent(bookingId)}/files`, { name, data, ...(kind ? { kind } : {}) }),
      /** R-459: change what a file is (a signed BOL, a proof of delivery, a carrier invoice, other). */
      setKind: (bookingId: string, fileId: string, kind: FreightFileKind) =>
        logisticsRequest<FreightBooking>("PATCH", `/api/logistics/bookings/${encodeURIComponent(bookingId)}/files/${encodeURIComponent(fileId)}`, { kind }),
      get: (bookingId: string, fileId: string) =>
        logisticsRequest<{ name: string; mime: string; size: number; data: string }>("GET", `/api/logistics/bookings/${encodeURIComponent(bookingId)}/files/${encodeURIComponent(fileId)}`),
      remove: (bookingId: string, fileId: string) =>
        logisticsRequest<FreightBooking>("DELETE", `/api/logistics/bookings/${encodeURIComponent(bookingId)}/files/${encodeURIComponent(fileId)}`),
      /** Writes the file to `dest`, a path from the save dialog. */
      saveAs: (bookingId: string, fileId: string, dest: string) =>
        invoke<void>("logistics_save_file", { bookingId, fileId, dest }),
    },
    /** R-459: put a quote on the deal's invoice as its shipping line. Never sends the invoice. */
    invoiceLine: (id: string, amount: number) =>
      logisticsRequest<FreightInvoiceLine>("POST", `/api/logistics/bookings/${encodeURIComponent(id)}/invoice-line`, { amount }),
    /** R-459: GETs an /api/logistics path that answers {name, mime, data}, asks where to save it and
     *  writes it. Resolves to the saved path, or null when the person cancelled. */
    saveDownload: (path: string) => invoke<string | null>("logistics_save_download", { path }),
    /** R-459: the carriers directory. The server holds it, it is never synced. */
    carriers: {
      list: (q?: string) => logisticsRequest<{ carriers: FreightCarrier[] }>("GET", `/api/logistics/carriers${q && queryText(q) ? `?q=${queryText(q)}` : ""}`),      get: (id: string) => logisticsRequest<FreightCarrierDetail>("GET", `/api/logistics/carriers/${encodeURIComponent(id)}`),
      create: (c: FreightCarrierInput) => logisticsRequest<FreightCarrierDetail>("POST", "/api/logistics/carriers", c),
      update: (id: string, c: Partial<FreightCarrierInput>) => logisticsRequest<FreightCarrierDetail>("PATCH", `/api/logistics/carriers/${encodeURIComponent(id)}`, c),
      /** Archives it: loads that used it keep the name. */
      archive: (id: string) => logisticsRequest<unknown>("DELETE", `/api/logistics/carriers/${encodeURIComponent(id)}`),
    },
    /** R-459: what the last loads on this lane cost, by load or (for the send sheet) by the two ends. */
    rates: (by: { bookingId: string } | { pickup: string; delivery: string }) =>
      logisticsRequest<RatesResponse>("GET", `/api/logistics/rates?${"bookingId" in by
        ? `booking_id=${encodeURIComponent(by.bookingId)}`
        : `pickup=${queryText(by.pickup)}&delivery=${queryText(by.delivery)}`}`),
    /** R-459: pay carriers. Only someone who may pay (full deal access, money, deal edit, or an admin). */
    carrierPay: {
      list: (days = 60) => logisticsRequest<CarrierPayResponse>("GET", `/api/logistics/carrier-pay?days=${days}`),
      /** R-470: `q` narrows the bank rows by an amount or words. */
      candidates: (bookingId: string, q?: string) =>
        logisticsRequest<CarrierPayCandidatesResponse>("GET", `/api/logistics/carrier-pay/${encodeURIComponent(bookingId)}/candidates${q && queryText(q) ? `?q=${queryText(q)}` : ""}`),
      /** R-470: the only way a load becomes paid. Books `amount` (the server suggests one when it is left out) of the bank row. */
      link: (bookingId: string, txnId: string, amount?: number) =>
        logisticsRequest<unknown>("POST", `/api/logistics/carrier-pay/${encodeURIComponent(bookingId)}/link`, { txn_id: txnId, ...(amount != null ? { amount } : {}) }),
      /** R-470: takes the bank payment off the load. The load goes back to To pay. */
      unlink: (bookingId: string) =>
        logisticsRequest<unknown>("POST", `/api/logistics/carrier-pay/${encodeURIComponent(bookingId)}/unlink`, {}),
    },
    /** R-459: the BOLs we make. Answers are read through lib/logisticsBols (normalBol, bolRecordOf), because a BOL's
     *  data comes back with every key present and the names and addresses a viewer may not see blanked. */
    bols: {
      list: (q?: string) => logisticsRequest<{ bols: BolRow[] }>("GET", `/api/logistics/bols${q && queryText(q) ? `?q=${queryText(q)}` : ""}`),
      prefill: (bookingId: string) => logisticsRequest<unknown>("GET", `/api/logistics/bols/prefill?booking_id=${encodeURIComponent(bookingId)}`),
      get: (id: string) => logisticsRequest<unknown>("GET", `/api/logistics/bols/${encodeURIComponent(id)}`),
      create: (bookingId: string, data: BolData) =>
        logisticsRequest<unknown>("POST", "/api/logistics/bols", { ...(bookingId ? { booking_id: bookingId } : {}), data }),
      /** `bookingId` "" detaches the BOL from its load. */
      update: (id: string, bookingId: string, data: BolData) =>
        logisticsRequest<unknown>("PATCH", `/api/logistics/bols/${encodeURIComponent(id)}`, { booking_id: bookingId, data }),
      archive: (id: string) => logisticsRequest<unknown>("DELETE", `/api/logistics/bols/${encodeURIComponent(id)}`),
      /** The PDF as base64, for the in-app preview. Saving to disk goes through `saveDownload(bolPdfPath(id))`. */
      pdf: (id: string) => logisticsRequest<{ name: string; mime: string; data: string }>("GET", bolPdfPath(id)),
    },
    /** R-459: find a load, a BOL or a carrier by number or name. At most eight of each. */
    search: (q: string) => logisticsRequest<LogisticsSearchResults>("GET", `/api/logistics/search?q=${queryText(q)}`),
    /** Live US street-address autocomplete (Pelias primary with Photon fallback). */
    addressSuggest: (q: string, limit = 6) =>
      logisticsRequest<{ suggestions: RemoteAddressSuggestion[] }>(
        "GET",
        `/api/logistics/address-suggest?q=${queryText(q)}&limit=${limit}`,
      ),
    /** R-415: who fills in the freight. Anyone the Logistics routes let in reads it; saving is an admin's. */
    /** R-538: the person's own choices for the Logistics screens (24-hour time), kept on the server. */
    me: {
      get: () => logisticsRequest<{ time24: boolean | null }>("GET", "/api/logistics/me"),
      save: (p: { time24: boolean }) => logisticsRequest<{ time24: boolean }>("PUT", "/api/logistics/me", p),
    },
    settings: {
      get: () => logisticsRequest<LogisticsSettings>("GET", "/api/logistics/settings"),
      /** Only the keys present are written (the server keeps the rest), so a block saves its own keys and never another's. */
      save: (s: Partial<LogisticsSettings>) => logisticsRequest<LogisticsSettings>("PUT", "/api/logistics/settings", s),
    },
    portalLink: () => logisticsRequest<{ token: string; url: string; portal_require_payment: boolean }>("GET", "/api/logistics/portal-link"),
    rotatePortalLink: () => logisticsRequest<{ token: string; url: string; portal_require_payment: boolean }>("POST", "/api/logistics/portal-link/rotate", {}),
    setCustomerPayment: (id: string, body: { paid: boolean; amount?: number | null; paid_at?: string; method?: string; note?: string }) =>
      logisticsRequest<FreightBooking>("POST", `/api/logistics/bookings/${encodeURIComponent(id)}/customer-payment`, body),
    /** R-485: the delivered loads of a range with their road routes, for the map. `today` is the local day, which the
     *  server reads for "this year". Needs access to load addresses; the server answers 403 otherwise. */
    map: (range: FreightMapRange, today: string) =>
      logisticsRequest<FreightMapResponse>("GET", `/api/logistics/map?range=${range}&today=${today}`),
    /** R-415: every deal with a booking, with what was charged, paid and left over. An admin, or a
     *  deal viewer with the dollar switch. `from` and `to` are days (YYYY-MM-DD), both optional. */
    shipments: (range?: { from?: string; to?: string }) => {
      const q: string[] = [];
      if (range?.from) q.push(`from=${range.from}`);
      if (range?.to) q.push(`to=${range.to}`);
      return logisticsRequest<Shipments>("GET", `/api/logistics/shipments${q.length ? `?${q.join("&")}` : ""}`);
    },
    /** R-401: the logistics pay. Every logistics write (these and the bookings above) carries the
     *  local day, since the server's own clock is UTC and the evening is already tomorrow there. */
    pay: {
      /** Everything for the owner. The payee himself gets only the schedule and method. */
      settings: () => logisticsRequest<Partial<LogisticsPaySettings>>("GET", "/api/logistics/pay/settings"),
      // The server stamps who saved it and when, so those two are not sent back.
      saveSettings: (s: LogisticsPaySettings) => {
        const body: Record<string, unknown> = { ...s, today: localDay() };
        delete body.updated_at; delete body.updated_by_name;
        return logisticsRequest<LogisticsPaySettings>("PUT", "/api/logistics/pay/settings", body);
      },
      tracker: () => logisticsRequest<LogisticsPayTracker>("GET", `/api/logistics/pay/tracker?today=${localDay()}`),
      mine: () => logisticsRequest<LogisticsPayMine>("GET", `/api/logistics/pay/mine?today=${localDay()}`),
      /** The server adds up what is due on or before that date. R-542: `amount` is what was actually paid, at least
       *  that; anything above it is kept as extra. Left out, the commission owed is paid. */
      record: (payDate: string, opts: { method: string; reference?: string; note?: string; amount?: number }) =>
        logisticsRequest<LogisticsPayout>("POST", "/api/logistics/pay/payouts", {
          pay_date: payDate, method: opts.method, reference: opts.reference ?? "", note: opts.note ?? "", today: localDay(),
          ...(opts.amount != null ? { amount: opts.amount } : {}),
        }),
      /** R-542: the week `day` falls in, for the Logistics timeline and a pay day on Bills. */
      week: (day: string) => logisticsRequest<LogisticsWeek>("GET", `/api/logistics/pay/week?day=${encodeURIComponent(day)}&today=${localDay()}`),
      /** Undo: archives the payout, and what it covered is owed again. */
      undo: (id: string) => logisticsRequest<unknown>("DELETE", `/api/logistics/pay/payouts/${encodeURIComponent(id)}`),
    },
  },
  /** R-401: one deal's logistics pay line (charged, freight, surplus, pay), or null. */
  getDealLogisticsPay: (dealFlowId: string) => invoke<DealLogisticsPay | null>("get_deal_logistics_pay", { dealFlowId }),
  /** The local read Jack's deal pages use: every non-archived booking, cancelled ones included. */
  listFreightBookings: (dealFlowId?: string) =>
    invoke<FreightBooking[]>("list_freight_bookings", { dealFlowId: dealFlowId ?? null }),

  // Team management (admin only)
  /** `pickers` leaves logistics-only accounts out (a person picker is for people who get
   *  deals, emails or payouts). The Team screen calls it bare so it can still manage them. */
  listStaff: (pickers?: boolean) => invoke<StaffMember[]>("list_staff", pickers ? { pickers: true } : {}),
  updateStaff: (id: string, fields: Partial<{ roleId: string; status: string; commissionPct: number; hidePayCuts: boolean; payType: string }>) =>
    invoke<void>("update_staff", { id, ...fields }),

  // Refunds, customer credits, rep payouts
  createRefund: (dealFlowId: string, amount: number, opts?: { method?: string; source?: string; sourceSupplierRef?: string; keepRepCut?: boolean; reason?: string; bankTxnId?: string }) =>
    invoke<string>("create_refund", { dealFlowId, amount, ...(opts || {}) }),
  listRefunds: (dealFlowId: string) => invoke<RefundRow[]>("list_refunds", { dealFlowId }),
  /** Set what's owed back to the buyer. `opts` records the short-shipment behind
   *  it (R-163): the unit shortfall and what the supplier owes us for those units,
   *  saved in the same call so the deal never sits in a state where units say
   *  short and the money says nothing is owed. Omitting `opts` leaves both
   *  shortage columns exactly as they were. */
  setRefundOwed: (dealFlowId: string, amount: number, opts?: { shortageUnits?: number; supplierRefundOwed?: number }) =>
    invoke<void>("set_refund_owed", { dealFlowId, amount, ...(opts || {}) }),
  deleteRefund: (id: string) => invoke<void>("delete_refund", { id }),
  // Money received on a deal that isn't in the bank feed (custom lines). Bank-linked
  // receipts use allocateBankTxn(role="buyer_payment"); these are the manual side.
  addDealReceipt: (dealFlowId: string, amount: number, label?: string) =>
    invoke<string>("add_deal_receipt", { dealFlowId, amount, label }),
  listDealReceipts: (dealFlowId: string) =>
    invoke<DealReceipt[]>("list_deal_receipts", { dealFlowId }),
  deleteDealReceipt: (id: string) => invoke<void>("delete_deal_receipt", { id }),
  dealFlowPayout: (dealFlowId: string) => invoke<any>("deal_flow_payout", { dealFlowId }),
  listDealReps: () => invoke<{ id: string; display_name: string }[]>("list_deal_reps"),
  setDealLeadRep: (dealFlowId: string, leadRepId: string | null) => invoke<void>("set_deal_lead_rep", { dealFlowId, leadRepId }),
  /** R-577: the commission ledger on the server (admin). */
  payouts: {
    people: () => payoutsRequest<{ people: PayoutPerson[]; problems: { deal_flow_id?: string; error?: string }[]; ledger_since: string | null }>("GET", "/api/payouts"),
    person: (kind: PayeeKind, id: string) => payoutsRequest<PayoutPersonDetail>("GET", `/api/payouts/people/${enc(kind)}/${enc(id)}`),
    deal: (dealFlowId: string) => payoutsRequest<DealPayoutView>("GET", `/api/payouts/deals/${enc(dealFlowId)}`),
    /** Who the reps on a deal are and each one's share; shares add up to 100, none is allowed. */
    setReps: (dealFlowId: string, reps: { rep_id: string; share_pct: number }[]) =>
      payoutsRequest<{ ok: boolean; problem: string | null }>("PUT", `/api/payouts/deals/${enc(dealFlowId)}/reps`, { reps }),
    /** Type any amount over one line of a deal; null clears it and the rule's figure applies again. */
    setTyped: (dealFlowId: string, kind: PayeeKind, payeeId: string, amount: number | null) =>
      payoutsRequest<{ ok: boolean; problem: string | null }>("PUT", `/api/payouts/deals/${enc(dealFlowId)}/typed`, { kind, payee_id: payeeId, amount }),
    pay: (kind: PayeeKind, payeeId: string, amount: number, paidOn: string, method: string, note: string) =>
      payoutsRequest<{ ok: boolean; id: string }>("POST", "/api/payouts/payments", { kind, payee_id: payeeId, amount, paid_on: paidOn, method, note }),
    /** Undo a payment: it is kept, marked undone, and what it covered is owed again. */
    undo: (paymentId: string) => payoutsRequest<{ ok: boolean }>("DELETE", `/api/payouts/payments/${enc(paymentId)}`),
    restore: (paymentId: string) => payoutsRequest<{ ok: boolean }>("POST", `/api/payouts/payments/${enc(paymentId)}/restore`),
    settleBefore: (kind: PayeeKind, payeeId: string) =>
      payoutsRequest<{ ok: boolean; amount: number }>("POST", "/api/payouts/settle-before", { kind, payee_id: payeeId }),
    rules: () => payoutsRequest<{ people: PayRulePerson[]; today: string }>("GET", "/api/payouts/rules"),
    /** The Brief's "Where the profit went" from the ledger, and what the caller earned this week
     *  (null when their figures are hidden). Upper bounds exclusive, YYYY-MM-DD. */
    brief: (weekFrom: string, weekTo: string, monthFrom: string, monthTo: string) =>
      payoutsRequest<{ payout_totals: PayoutTotal[]; mine_this_week: number | null }>("GET",
        `/api/payouts/brief?week_from=${enc(weekFrom)}&week_to=${enc(weekTo)}&month_from=${enc(monthFrom)}&month_to=${enc(monthTo)}`),
    /** R-617: the tax set-aside month by month, worked out on the server (it holds the rep and logistics pay). */
    taxMonths: () => payoutsRequest<TaxMonths>("GET", "/api/payouts/tax-months"),
    /** A person's rule from today on; deals already done keep the rule they had. */
    saveRule: (staffId: string, payType: PayType, value: number) =>
      payoutsRequest<{ ok: boolean }>("POST", "/api/payouts/rules", { staff_id: staffId, pay_type: payType, value }),
  },
  addClientCredit: (clientId: string, amount: number, opts?: { kind?: string; note?: string; sourceDealFlowId?: string; appliedDealFlowId?: string }) =>
    invoke<string>("add_client_credit", { clientId, amount, ...(opts || {}) }),
  getClientCredit: (clientId: string) => invoke<any>("get_client_credit", { clientId }),
  listRepPayouts: (start?: string, end?: string) => invoke<any>("list_rep_payouts", { start, end }),
  markRepPayoutPaid: (repId: string, periodStart: string, periodEnd: string, amount: number) =>
    invoke<string>("mark_rep_payout_paid", { repId, periodStart, periodEnd, amount }),
  getRepPayoutSettings: () => invoke<any>("get_rep_payout_settings"),
  getShopifyConfig: () => invoke<any>("get_shopify_config"),
  getPayoutSplit: () => invoke<SplitShare[]>("get_payout_split"),
  /** R-577: the split is saved on the server first (it books every deal on the old split, then
   *  stamps each entry's id), then here as the server answered it. Refused when the server cannot be
   *  reached: a split changes pay, and only the server can book what came before it. */
  savePayoutSplit: async (shares: SplitShare[]): Promise<SplitShare[]> => {
    const r = await payoutsRequest<{ shares: SplitShare[] }>("PUT", "/api/payouts/split", { shares });
    await invoke<void>("save_payout_split", { shares: r.shares });
    return r.shares;
  },
  setShopifySecret: (secret: string) => invoke<void>("set_shopify_secret", { secret }),
  createIntakeSource: (name: string) => invoke<any>("create_intake_source", { name }),
  listIntakeSources: () => invoke<any[]>("list_intake_sources"),
  saveIntakeMapping: (id: string, mappingJson: string) => invoke<void>("save_intake_mapping", { id, mappingJson }),
  deleteIntakeSource: (id: string) => invoke<void>("delete_intake_source", { id }),
  getIntakeFields: () => invoke<{ value: string; label: string }[]>("get_intake_fields"),
  setRepPayoutSettings: (fields: Partial<{ enabled: boolean; period: string; anchor: string; customDays: number }>) =>
    invoke<void>("set_rep_payout_settings", { ...fields }),
  deleteStaff: (id: string) => invoke<void>("delete_staff", { id }),
  listRoles: () => invoke<{ roles: RoleDef[]; modules: string[] }>("list_roles"),
  createRole: (name: string) => invoke<RoleDef>("create_role", { name }),
  updateRole: (id: string, permissions: string[]) => invoke<void>("update_role", { id, permissions }),
  // Admin approval queue (rep client add/delete requests)
  listApprovalRequests: () => invoke<ApprovalRequest[]>("list_approval_requests"),
  approvalRequestsCount: () => invoke<number>("approval_requests_count"),
  resolveApprovalRequest: (id: string, approve: boolean) => invoke<void>("resolve_approval_request", { id, approve }),
  getApprovalPolicy: () => invoke<{ require_client_add_approval: boolean; require_client_delete_approval: boolean }>("get_approval_policy"),
  setApprovalPolicy: (requireAdd: boolean, requireDelete: boolean) => invoke<void>("set_approval_policy", { requireAdd, requireDelete }),
  // Resolved (approved/rejected) client_add requests — the Archive view. Server-backed
  // (Pass 2); commands don't exist yet, so this resolves to { unavailable: true } until then.
  listResolvedApprovalRequests: () => safe(invoke<Client[]>("list_resolved_approval_requests")),
  // R-263 lead programme — server proxy, see the Unavailable note at the top of this file.
  leadDashboardStats: () => safe(invoke<LeadDashboardStats>("lead_dashboard_stats")),
  listCallRequests: (archived: boolean) => safe(invoke<CallRequest[]>("list_call_requests", { archived })),
  confirmCallRequest: (id: string, scheduledAt: string, sendEmail: boolean) =>
    safe(invoke<void>("confirm_call_request", { id, scheduledAt, sendEmail })),
  cancelCallRequest: (id: string) => safe(invoke<void>("cancel_call_request", { id })),
  rescheduleCallRequest: (id: string, scheduledAt: string) =>
    safe(invoke<void>("reschedule_call_request", { id, scheduledAt })),
  archiveCallRequest: (id: string) => safe(invoke<void>("archive_call_request", { id })),
  /** R-594: mark a call urgent or not; answers the updated call. */
  markCallUrgent: (id: string, urgent: boolean) => safe(invoke<CallRequest>("call_mark_urgent", { id, urgent })),
  listLeadNotifications: (kind?: string, status?: string, limit?: number) =>
    safe(invoke<LeadNotification[]>("list_lead_notifications", { kind, status, limit })),
  /** R-741: Put back a notice a person cleared. */
  unackLeadNotification: (id: string) => safe(invoke<void>("unack_lead_notification", { id })),
  ackLeadNotification: (id: string) => safe(invoke<void>("ack_lead_notification", { id })),
  /** R-460: one operating-system notification. The caller decides what is new and whether they are switched on. */
  showDesktopNotification: (title: string, body: string, chimeOrSound: boolean | string = false) => {
    const chime = typeof chimeOrSound === "boolean" ? chimeOrSound : false;
    const sound = typeof chimeOrSound === "string" ? chimeOrSound : undefined;
    return safe(invoke<void>("show_desktop_notification", { title, body, chime, sound }));
  },
  /** R-496: the money chime now, with no pop-up (the person who completes a deal hears it at once). */
  playMoneyChime: (sound?: string) =>
    sound && sound !== "system" && sound !== "mute"
      ? safe(invoke<void>("play_notification_sound", { sound }))
      : sound === "system" || sound === "mute"
        ? Promise.resolve()
        : safe(invoke<void>("play_money_chime")),
  /** Play a specific allowlisted bundled notification sound immediately (Sound Lab preview & custom chimes). */
  playNotificationSound: (sound: string) => safe(invoke<void>("play_notification_sound", { sound })),
  listLeadClicks: (since?: string) => safe(invoke<LeadClick[]>("list_lead_clicks", { since })),
  // Show packing (R-271/R-272) — buyer bins for Whatnot-style live shows.
  showPacking: {
    addon: () => showPackingRequest<ShowAddonState>("GET", "/api/shows/addon"),
    setAddon: (enabled: boolean, config?: ShowAddonConfig) =>
      showPackingRequest<ShowAddonState>("POST", "/api/shows/addon", { enabled, config }),
    listShows: () => showPackingRequest<{ shows: ShowListRow[] }>("GET", "/api/shows"),
    createShow: (name: string, showDate?: string) =>
      showPackingRequest<Show>("POST", "/api/shows", { name, show_date: showDate }),
    getShow: (id: string) => showPackingRequest<ShowDetail>("GET", `/api/shows/${id}`),
    updateShow: (
      id: string,
      patch: Partial<{ name: string; show_date: string; status: string; fee_pct: number; processing_pct: number; processing_fixed: number; archived: boolean }>,
    ) => showPackingRequest<Show>("POST", `/api/shows/${id}/update`, patch),
    addItems: (id: string, items: { title: string; unit_cost?: number; start_price?: number; source_lot_id?: string }[]) =>
      showPackingRequest<{ items: ShowItem[] }>("POST", `/api/shows/${id}/items`, { items }),
    updateItem: (
      showId: string,
      itemId: string,
      patch: Partial<{ title: string; unit_cost: number; start_price: number; status: string }>,
    ) => showPackingRequest<ShowItem>("POST", `/api/shows/${showId}/items/${itemId}/update`, patch),
    sell: (id: string, body: { item_id?: string; item_number?: number; buyer?: string; sale_price?: number; giveaway?: boolean }) =>
      showPackingRequest<ShowSellResult>("POST", `/api/shows/${id}/sell`, body),
    unsell: (id: string, itemId: string) =>
      showPackingRequest<{ item: ShowItem }>("POST", `/api/shows/${id}/unsell`, { item_id: itemId }),
    importRows: (
      id: string,
      rows: { order_id?: string; item_number?: number; listing_title?: string; buyer?: string; sale_price?: number; fees?: number }[],
    ) => showPackingRequest<ShowImportResult>("POST", `/api/shows/${id}/import`, { rows }),
  },
  showPackingPdf: (kind: "bin_labels" | "run_sheet" | "packing_list", path: string, payload: unknown) =>
    invoke<void>("show_packing_pdf", { kind, path, payload }),
  submitFeedback: (kind: string, title: string, body: string, name?: string, email?: string) =>
    invoke<void>("submit_feedback", { kind, title, body, name, email }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  // Custom lead forms
  listForms: () => invoke<FormDef[]>("list_forms"),
  saveForm: (f: { id?: string; name: string; title: string; intro: string; fields_json: string; active: boolean; collects: "clients" | "suppliers" }) =>
    invoke<string>("save_form", f),
  deleteForm: (id: string) => invoke<void>("delete_form", { id }),
  // Checkup sessions
  createCheckup: (name?: string, category?: string) => invoke<{ id: string; total: number }>("create_checkup", { name, category }),
  listCheckups: () => invoke<CheckupSession[]>("list_checkups"),
  getCheckup: (id: string) => invoke<CheckupDetail>("get_checkup", { id }),
  setCheckupItemStage: (sessionId: string, itemId: string, stage: number, note: string) =>
    invoke<void>("set_checkup_item_stage", { sessionId, itemId, stage, note }),
  deleteCheckup: (id: string) => invoke<void>("delete_checkup", { id }),
  setCheckupVisibility: (visibility: string) => invoke<void>("set_checkup_visibility", { visibility }),
  listInvites: () => invoke<InviteRow[]>("list_invites"),
  createInvite: (roleId: string, email: string | null, expiresDays: number | null) =>
    invoke<{ token: string; signup_path: string; expires_at: string; live: boolean }>("create_invite", { roleId, email, expiresDays }),
  revokeInvite: (token: string) => invoke<void>("revoke_invite", { token }),
  reopenInvite: (token: string) => invoke<{ token: string; expires_at: string; live: boolean }>("reopen_invite", { token }),

  // Suppliers
  listSuppliers: () => invoke<Supplier[]>("list_suppliers"),
  getSupplier: (id: string) => invoke<Supplier>("get_supplier", { id }),
  createSupplier: (input: SupplierInput) => invoke<string>("create_supplier", { input }),
  updateSupplier: (id: string, input: SupplierInput) => invoke<void>("update_supplier", { id, input }),
  archiveSupplier: (id: string) => invoke<void>("archive_supplier", { id }),
  deleteSupplier: (id: string) => invoke<void>("delete_supplier", { id }),
  searchSuppliers: (query: string) => invoke<Supplier[]>("search_suppliers", { query }),
  getSupplierPriceHistory: (supplierId: string) =>
    invoke<SupplierPriceEntry[]>("get_supplier_price_history", { supplierId }),
  recordSupplierPrice: (supplierId: string, itemDescription: string, price: number, quantity?: number | null, dealFlowId?: string | null, notes?: string | null) =>
    invoke<void>("record_supplier_price", { supplierId, itemDescription, price, quantity, dealFlowId, notes }),
  checkPriceChanges: (dealFlowId: string) => invoke<PriceAlert[]>("check_price_changes", { dealFlowId }),
  revertSupplierPriceChange: (id: string, paymentId: string) =>
    invoke<void>("revert_supplier_price_change", { id, paymentId }),
  getDealFlowNodeMap: (dealFlowId: string) => invoke<DealFlowNodeMap>("get_deal_flow_node_map", { dealFlowId }),

  // ── The dual-role party link (R-175 / R-153) ──────────────────────────────
  // `linked_party_id` shipped on both `clients` and `suppliers` in v0.16.1 with
  // no readers and no writers. These are the readers and the writer.
  // A LINK, not a merge: the two records stay separate everywhere, and what we
  // pay them (cost) is never netted against what they pay us (revenue).
  //
  // The command names here are NOT `get_party_link`/`set_party_link`. Those were
  // never registered and every call rejected, unseen, through eleven published
  // tags. The Rust half is `link_party`, `unlink_party` and `linked_party_payments`
  // (main.rs, defined in commands.rs), whose first argument is `ctype`, not `ptype`.
  //
  // Callers MUST still tolerate a rejection — a build that predates the Rust half
  // has none of these — and the surface is expected to hide itself rather than
  // offer a control that cannot work.
  //
  // The getter is built from `linked_party_payments`, which is the only reader:
  // it takes the identity half of the envelope and drops both payment lists, which
  // the profile fetches per side so that nothing can arrive pre-combined.
  getPartyLink: async (ctype: "client" | "supplier", id: string): Promise<PartyLink | null> => {
    const r = await invoke<LinkedPartyEnvelope>("linked_party_payments", { ctype, id });
    if (r.linked) {
      return { linked_id: r.linked.id, linked_name: r.linked.name, linked_type: r.linked.ctype };
    }
    // Linked to a row this device has not pulled yet. Not an error and not "no
    // link" — the pointer is real, so the caller is told, and there is no name to
    // show because there is no row here to read one from.
    if (r.link_pending) {
      return { linked_id: "", linked_name: "", linked_type: ctype === "client" ? "supplier" : "client", link_pending: true };
    }
    return null;
  },
  /** `linkedId` null clears the link. Writes BOTH sides — a one-sided pointer is
   *  a link only one profile can see. Two commands, because `link_party` has no
   *  null path: clearing is `unlink_party`, which takes no counterpart at all. */
  setPartyLink: (ctype: "client" | "supplier", id: string, linkedId: string | null) =>
    linkedId === null
      ? invoke<void>("unlink_party", { ctype, id })
      : invoke<void>("link_party", { ctype, id, otherId: linkedId }),

  buyerTiers: () => invoke<BuyerTier[]>("buyer_tiers"),
  getBuyerTier: (clientId: string) => invoke<BuyerTier>("get_buyer_tier", { clientId }),
  generateWeeklyBrief: (forDate?: string | null, repName?: string | null, days?: number | null) =>
    invoke<WeeklyBrief>("generate_weekly_brief", { forDate: forDate ?? null, repName, days: days ?? null }),
  detectDuplicateClients: () => invoke<DuplicateGroup[]>("detect_duplicate_clients"),
  cleanupClients: () => invoke<{ duplicates_merged: number; ghosts_removed: number; remaining_clients: number }>("cleanup_clients"),

  // Email
  sendEmail: (to: string, subject: string, body: string, attachmentPath?: string, from?: string, inReplyTo?: string | null) =>
    invoke<void>("send_email", { to, subject, body, attachmentPath, from, inReplyTo }),
  /** Addresses this device can send as, for a compose-time "from" picker (R-194). */
  getSendFromOptions: () => invoke<FromOption[]>("get_send_from_options"),
  scanInbox: () => invoke<ParsedEmail[]>("scan_inbox"),
  /** R-278: the Inbox tab's list — recent mail every scan (the background watcher too) recorded. */
  listInboxMessages: (limit?: number) => invoke<ParsedEmail[]>("list_inbox_messages", { limit }),
  /** Process new mail, then read the last `days` of each mailbox into the Inbox. */
  refreshInbox: (days?: number) => invoke<ParsedEmail[]>("refresh_inbox", { days }),
  getEmailInboxes: () => invoke<EmailInbox[]>("get_email_inboxes"),
  /** `readFromNow` (default true) starts a NEW mailbox at its current head instead
   *  of importing its entire history as activity dated today. */
  saveEmailInbox: (p: { id?: string; label: string; host: string; port: number; user: string; password?: string; scope?: "org" | "me"; readFromNow?: boolean }) =>
    invoke<string>("save_email_inbox", p),
  deleteEmailInbox: (id: string) => invoke<void>("delete_email_inbox", { id }),
  /** Launch Google consent for ONE mailbox. Its owner signs in as themselves; no
   *  password is ever created. Reuses the primary account's Google client. */
  oauthStartConsentForInbox: (inboxId: string, clientId = "", clientSecret = "") =>
    invoke<void>("oauth_start_consent_for_inbox", { inboxId, clientId, clientSecret }),
  inboxGoogleConnected: (inboxId: string) => invoke<boolean>("inbox_google_connected", { inboxId }),
  // Org-shared vs personal send config (this device's choice).
  getEmailUseOrgDefault: () => invoke<boolean>("get_email_use_org_default"),
  setEmailUseOrgDefault: (on: boolean) => invoke<void>("set_email_use_org_default", { on }),
  // Reassign the shared inbox to a different email admin.
  transferOrgInbox: (targetStaffId: string) => invoke<void>("transfer_org_inbox", { targetStaffId }),
  // Live connection tests + Google OAuth status (Settings → Email).
  testSmtpConnection: () => invoke<{ ok: boolean; message: string }>("test_smtp_connection"),
  testInboxConnection: (id: string) => invoke<{ ok: boolean; message: string }>("test_inbox_connection", { id }),
  googleEmailStatus: () => invoke<{ connected: boolean; email: string; scopes: string }>("google_email_status"),
   oauthStartConsent: (clientId: string, clientSecret: string) =>
    invoke<void>("oauth_start_consent", { clientId, clientSecret }),
  googleContactsOauthStart: (clientId: string, clientSecret: string) =>
    invoke<void>("google_contacts_oauth_start", { clientId, clientSecret }),
  googleContactsList: () =>
    invoke<GoogleContact[]>("google_contacts_list"),
  googleContactsImport: (contacts: GoogleContact[]) =>
    invoke<ImportSummary>("google_contacts_import", { contacts }),

  // Email Drafts
  listDrafts: (status?: string) => invoke<EmailDraft[]>("list_drafts", { status }),
  /** Save (or with `id`, update) a reply draft so it lands in the Drafts tab (R-278). */
  saveDraft: (id: string | null, toAddr: string, subject: string, body: string, inReplyToMessageId: string | null) =>
    invoke<EmailDraft>("save_draft", { id, toAddr, subject, body, inReplyToMessageId }),
  updateDraft: (id: string, body: string, subject: string) =>
    invoke<void>("update_draft", { id, body, subject }),
  sendDraft: (id: string, from?: string) => invoke<void>("send_draft", { id, from }),
  discardDraft: (id: string) => invoke<void>("discard_draft", { id }),

  // AI
  aiDraftReply: (emailBody: string, context?: string, tone?: string) =>
    invoke<string>("ai_draft_reply", { emailBody, context, tone }),
  aiExtractData: (emailBody: string) => invoke<any>("ai_extract_data", { emailBody }),
  aiSuggestInvoice: (description: string) =>
    invoke<{ items: LineItem[]; suggested_due_days: number }>("ai_suggest_invoice", {
      description,
    }),
  aiSummarizeHistory: (clientId: string) =>
    invoke<string>("ai_summarize_history", { clientId }),
  aiHealthCheck: () => invoke<boolean>("ai_health_check"),
  aiListModels: () => invoke<OllamaModel[]>("ai_list_models"),
  aiSetModel: (model: string) => invoke<void>("ai_set_model", { model }),

  // Paste-to-load: parse a supplier load message (+ optional image) into lot fields
  parseLoad: (text: string, imageBase64?: string | null, imageMediaType?: string | null) =>
    invoke<ParsedLoad>("parse_load", { text, imageBase64: imageBase64 ?? null, imageMediaType: imageMediaType ?? null }),
  // Multi-load: parse a pasted blob (several messages) into a list of lot fields.
  parseLoads: (text: string, imageBase64?: string | null, imageMediaType?: string | null) =>
    invoke<ParsedLoad[]>("parse_loads", { text, imageBase64: imageBase64 ?? null, imageMediaType: imageMediaType ?? null }),
  loadAiStatus: () => invoke<boolean>("load_ai_status"),

  // Load inbox — supplier posts forwarded from a phone, waiting for approval.
  // `server` is the base URL the inbound photos are served from.
  getLoadInbox: () => invoke<{ token: string; url: string | null; server: string | null }>("get_load_inbox"),
  // R-559: the Muse upload address (server side). `key` is only on the answer to "key", once.
  googleCalendar: (action: "get" | "app" | "connect" | "share" | "sync" | "disconnect", body?: Record<string, unknown>) =>
    invoke<CalendarState>("google_calendar", { action, body: body ?? null }),
  calendarView: (params?: { from?: string; to?: string; week?: string }) =>
    invoke<CalendarViewResponse>("google_calendar", { action: "view", body: params ?? {} }),
  calendarCreatePlan: (input: CalendarPlanInput) =>
    invoke<{ ok: boolean; plan: CalendarPlan }>("google_calendar", { action: "create_plan", body: input }),
  calendarUpdatePlan: (id: string, input: CalendarPlanInput) =>
    invoke<{ ok: boolean; plan: CalendarPlan }>("google_calendar", { action: "update_plan", body: { id, ...input } }),
  calendarRollover: (toDay?: string) =>
    invoke<{ ok: boolean; moved: number; to_day: string }>("google_calendar", { action: "rollover", body: toDay ? { to_day: toDay } : {} }),
  lotFeed: (action: "get" | "set" | "key" | "off", body?: { review?: boolean; expire_days?: number }) =>
    invoke<LotFeedSettings>("lot_feed", { action, body: body ?? null }),
  lotFeedHeld: (approvalId: string) => invoke<LotFeedHeld>("lot_feed", { action: "held", body: { approval_id: approvalId } }),
  // R-676: the photos of a waiting upload in the order dragged; answers with them in that order.
  lotFeedOrder: (approvalId: string, photos: string[]) => invoke<{ photos: string[] }>("lot_feed", { action: "order", body: { approval_id: approvalId, photos } }),
  // R-679: every waiting upload at once, and an edit saved to one before it is added.
  lotFeedAll: () => invoke<{ lots: LotFeedWaiting[]; server: string }>("lot_feed", { action: "all" }),
  lotFeedDraft: (approvalId: string, input: LotFeedDraftInput) => invoke<LotFeedHeld>("lot_feed", { action: "draft", body: { approval_id: approvalId, ...input } }),
  // R-810 Step 3b: Draft deals server proxy & local-path upload wrappers.
  draftDeals: <T = Record<string, unknown>>(action: string, id?: string | null, body?: Record<string, unknown> | null) =>
    invoke<T>("draft_deals", { action, id: id ?? null, body: body ?? null }),
  listDraftDeals: (show?: "open" | "pending" | "dropped" | "all") =>
    invoke<DraftListResponse>("draft_deals", { action: "list", id: null, body: show ? { show } : null }),
  getDraftDeal: (id: string) =>
    invoke<DraftDeal>("draft_deals", { action: "get", id, body: null }),
  createDraftDeal: (body: Record<string, unknown>) =>
    invoke<DraftDeal>("draft_deals", { action: "create", id: null, body }),
  updateDraftDeal: (id: string, body: Record<string, unknown>) =>
    invoke<DraftDeal>("draft_deals", { action: "update", id, body }),
  reorderDraftDealPhotos: (id: string, photos: string[]) =>
    invoke<{ ok: boolean; photos: string[] }>("draft_deals", { action: "photos_order", id, body: { photos } }),
  markDraftDealsSent: (ids: string[]) =>
    invoke<{ results: Array<{ id: string; ok: boolean; lot?: Record<string, unknown>; error?: string; missing?: string[] }> }>("draft_deals", { action: "sent", id: null, body: { ids } }),
  undoDraftDealsSent: (ids: string[]) =>
    invoke<{ results: Array<{ id: string; ok: boolean; draft?: DraftDeal; error?: string }> }>("draft_deals", { action: "undo", id: null, body: { ids } }),
  moveDraftDealPrivate: (id: string) =>
    invoke<{ ok: boolean; lot: Record<string, unknown> }>("draft_deals", { action: "private", id, body: null }),
  approveDraftDeal: (id: string) =>
    invoke<{ ok: boolean; draft: DraftDeal }>("draft_deals", { action: "approve", id, body: null }),
  disapproveDraftDeal: (id: string) =>
    invoke<{ ok: boolean; draft: DraftDeal }>("draft_deals", { action: "disapprove", id, body: null }),
  dropDraftDeal: (id: string) =>
    invoke<{ ok: boolean; draft: DraftDeal }>("draft_deals", { action: "drop", id, body: null }),
  reopenDraftDeal: (id: string) =>
    invoke<{ ok: boolean; draft: DraftDeal }>("draft_deals", { action: "reopen", id, body: null }),
  batchDropDraftDeals: (ids: string[]) =>
    invoke<{ ok: boolean; results: Array<{ id: string; ok: boolean; draft?: DraftDeal; error?: string }> }>("draft_deals", { action: "batch_drop", id: null, body: { ids } }),
  batchApproveDraftDeals: (ids: string[]) =>
    invoke<{ ok: boolean; results: Array<{ id: string; ok: boolean; draft?: DraftDeal; error?: string }> }>("draft_deals", { action: "batch_approve", id: null, body: { ids } }),
  batchReopenDraftDeals: (ids: string[]) =>
    invoke<{ ok: boolean; results: Array<{ id: string; ok: boolean; draft?: DraftDeal; error?: string }> }>("draft_deals", { action: "batch_reopen", id: null, body: { ids } }),
  bulkUpdateDraftDeals: (body: {
    ids: string[];
    markup_kind?: "per_unit" | "percent";
    markup_value?: number;
    category?: string;
    location?: string;
    can_blast?: boolean;
    no_blast_reason?: string;
  }) =>
    invoke<{ ok: boolean; results: Array<{ id: string; ok: boolean; draft?: DraftDeal; error?: string }> }>("draft_deals", { action: "bulk_update", id: null, body }),
  rotateDraftPhoto: (id: string, name: string, degrees = 90) =>
    invoke<{ ok: boolean; path: string; photos: string[]; server?: string }>("draft_deals", { action: "photo_rotate", id, body: { name, degrees } }),
  deleteDraftPhoto: (id: string, name: string) =>
    invoke<{ ok: boolean; photos: string[]; server?: string }>("draft_deals", { action: "photo_delete", id, body: { name } }),
  draftFeedSettings: () =>
    invoke<DraftFeedSettings>("draft_deals", { action: "feed_settings", id: null, body: null }),
  draftFeedKey: () =>
    invoke<DraftFeedSettings>("draft_deals", { action: "feed_key", id: null, body: null }),
  draftFeedOff: () =>
    invoke<DraftFeedSettings>("draft_deals", { action: "feed_off", id: null, body: null }),
  draftFeedTemplate: () =>
    invoke<string>("draft_deals", { action: "feed_template", id: null, body: null }),
  draftUpload: (id: string, kind: "photo" | "file", path: string) =>
    invoke<{ ok: boolean; path: string; photos?: string[]; files?: string[] }>("draft_upload", { id, kind, path }),
  draftMediaFiles: (ids: string[]) =>
    invoke<LotMediaFiles>("draft_media_files", { ids }),
  listInboundLoads: () => invoke<InboundLoad[]>("list_inbound_loads"),
  approveInboundLoad: (id: string, lots: ApproveLotInput[]) => invoke<string[]>("approve_inbound_load", { id, lots }),
  rejectInboundLoad: (id: string) => invoke<void>("reject_inbound_load", { id }),
  setAnthropicKey: (key: string) => invoke<void>("set_anthropic_key", { key }),

  // Public storefront config
  getStorefrontConfig: () => invoke<StorefrontConfig>("get_storefront_config"),
  saveStorefrontConfig: (c: Omit<StorefrontConfig, "token" | "url">) =>
    invoke<StorefrontConfig>("save_storefront_config", {
      enabled: c.enabled, showPrices: c.show_prices, showLogo: c.show_logo,
      title: c.title, subtitle: c.subtitle, contactWa: c.contact_wa, contactEmail: c.contact_email, accent: c.accent, bg: c.bg,
    }),

  // Settings
  saveCredential: (key: string, value: string) =>
    invoke<void>("save_credential", { key, value }),
  deleteCredential: (key: string) => invoke<void>("delete_credential", { key }),
  saveEmailSettings: (settings: EmailSettings, scope: "org" | "me" = "org") =>
    invoke<void>("save_email_settings", { settings, scope }),
  sendTestEmail: () => invoke<string>("send_test_email"),
  getEmailSettings: () => invoke<EmailSettings | null>("get_email_settings"),
  saveCompanyInfo: (info: CompanyInfo) => invoke<void>("save_company_info", { info }),
  getCompanyInfo: () => invoke<CompanyInfo | null>("get_company_info"),
  // R-668: the EIN locked under a password (ein_lock.rs). The password is never stored.
  einLockStatus: () => invoke<{ locked: boolean; plain: string | null }>("ein_lock_status"),
  einLockOpen: (password: string) => invoke<string>("ein_lock_open", { password }),
  einLockSave: (ein: string, password: string, current: string | null) =>
    invoke<void>("ein_lock_save", { ein, password, current }),
  /** R-591: this device's copy of the company logo (downloaded when another device picked it), or null. */
  companyLogoFile: () => invoke<string | null>("company_logo_file"),
  // Invoice branding template + sample render (backend opens the PDF and returns its path).
  getInvoiceTemplate: () => invoke<InvoiceTemplate>("get_invoice_template"),
  saveInvoiceTemplate: (template: InvoiceTemplate) => invoke<void>("save_invoice_template", { template }),
  renderSampleInvoicePdf: () => invoke<string>("render_sample_invoice_pdf"),
  getQuoteTemplate: () => invoke<InvoiceTemplate>("get_quote_template"),
  saveQuoteTemplate: (template: InvoiceTemplate) => invoke<void>("save_quote_template", { template }),
  renderSampleQuotePdf: () => invoke<string>("render_sample_quote_pdf"),

  getOnboardingStatus: () => invoke<boolean>("get_onboarding_status"),
  completeOnboarding: () => invoke<void>("complete_onboarding"),

  // Backup
  backupDatabase: (dir?: string) => invoke<string>("backup_database", { customDir: dir ?? null }),
  restoreDatabase: (path: string) => invoke<void>("restore_database", { path }),
  listBackups: () => invoke<{ filename: string; size: number; date: string; is_valid: boolean }[]>("list_backups"),
  getBackupStatus: () => invoke<{ last_backup: string | null; backup_dir: string }>("get_backup_status"),

  // Sync
  syncReplay: () => invoke<number>("sync_replay"),
  syncStatus: () => invoke<SyncStatus>("sync_status"),
  syncSetPassphrase: (passphrase: string) =>
    invoke<void>("sync_set_passphrase", { passphrase }),
  syncIsEncrypted: () => invoke<boolean>("sync_is_encrypted"),

  // Network sync (Phase 2 — central server push/pull)
  netsyncStatus: () =>
    invoke<{ connected: boolean; url: string; pending_push: number; pull_cursor: number;
             auth: "ok" | "auth_lost" | "offline"; auth_reason?: string; account_email?: string; last_pull_at: string; last_push_at: string;
             invariants: string[]; invariants_at: string }>("netsync_status"),
  netsyncConnect: (url: string, email: string, password: string) =>
    invoke<void>("netsync_connect", { url, email, password }),
  // R-560: sign this device back in to the server it is bound to, with the account's password.
  netsyncReconnect: (password: string) => invoke<void>("netsync_reconnect", { password }),
  netsyncDisconnect: () => invoke<void>("netsync_disconnect"),
  netsyncSyncNow: () => invoke<{ pushed: number; pulled: number }>("netsync_sync_now"),
  netsyncRepair: () => invoke<{ reapplied: number; pushed: number }>("netsync_repair"),
  netsyncRepairHard: () => invoke<{ reapplied: number; pushed: number }>("netsync_repair_hard"),
  netsyncRestoreSnapshot: () => invoke<Record<string, number>>("netsync_restore_snapshot"),
  netsyncDiagnostics: () => invoke<{
    version: string; connected: boolean; url: string; email: string; org: string;
    pull_cursor: number; local_counts: Record<string, number>;
    server_counts: Record<string, number> | null;
  }>("netsync_diagnostics"),
  getMyPlan: () => invoke<{ name: string; plan: string; members: number; member_limit: number | null; clients: number; client_limit: number | null; is_superadmin: boolean; entitlements?: Record<string, boolean> }>("get_my_plan"),
  getPlatformSignups: () => invoke<{ orgs: any[] }>("get_platform_signups"),
  // Superadmin admin console
  adminWaitlistAll: () =>
    invoke<{ id: string; first_name: string; email: string; features: string; created_at: string }[]>("admin_waitlist_all"),
  adminFeedbackAll: () =>
    invoke<{ id: string; org_id: string | null; submitter_name: string | null; submitter_email: string | null; kind: string; title: string; body: string; app: string; status: string; created_at: string }[]>("admin_feedback_all"),
  adminSetOrgPlan: (orgId: string, plan: string) =>
    invoke<{ ok: boolean }>("admin_set_org_plan", { orgId, plan }),
  adminDeleteWorkspace: (orgId: string) =>
    invoke<{ ok: boolean; deleted: string }>("admin_delete_workspace", { orgId }),
  adminOnboarding: () =>
    invoke<{ orgs: { org_id: string; name: string; plan: string; created_at: string | null; members: number; has_client: boolean; has_invoice: boolean; has_inventory: boolean; email_configured: boolean }[] }>("admin_onboarding"),
  adminPlatformUsers: () =>
    invoke<{ users: { id: string; email: string; display_name: string | null; org_id: string; org_name: string; plan: string; role: string; status: string; created_at: string | null; org_clients: number; org_invoices: number }[] }>("admin_platform_users"),
  adminBroadcastPreview: (includeAccounts: boolean, includeWaitlist: boolean) =>
    invoke<{ recipients: number; emails: string[] }>("admin_broadcast_preview", { includeAccounts, includeWaitlist }),
  adminBroadcastSend: (subject: string, body: string, includeAccounts: boolean, includeWaitlist: boolean, emails?: string[]) =>
    invoke<{ ok: boolean; id: string; recipients: number }>("admin_broadcast_send", { subject, body, includeAccounts, includeWaitlist, emails: emails ?? null }),
  adminBroadcastTest: (subject?: string, body?: string) =>
    invoke<{ ok: boolean; to: string }>("admin_broadcast_test", { subject: subject ?? null, body: body ?? null }),
  netsyncWhoami: () =>
    invoke<{ email: string; org_id: string; display_name: string | null; is_superadmin: boolean }>("netsync_whoami"),

  // Sticky notes
  // Pull remote sync events now (near-live) — used by the shared notes board.
  pullNow: () => invoke<number>("pull_now"),
  // Acquire/release the advisory edit-lock on a note (who's editing it right now).
  setNoteEditing: (id: string, editing: boolean) => invoke<void>("set_note_editing", { id, editing }),
  listNotes: () => invoke<Note[]>("list_notes"),
  createNote: (body: string, color?: string, x?: number, y?: number) => invoke<Note>("create_note", { body, color, x, y }),
  updateNote: (id: string, patch: { body?: string; color?: string; pinned?: boolean; x?: number; y?: number; w?: number; h?: number; urgency?: string }) =>
    invoke<void>("update_note", { id, ...patch }),
  keepNote: (id: string) => invoke<void>("keep_note", { id }),
  deleteNote: (id: string) => invoke<void>("delete_note", { id }),

  // Dashboard
  dashboardStats: () => invoke<DashboardStats>("dashboard_stats"),
  getMonthlyProfit: (month: string) => invoke<{ day: string; profit: number; revenue: number; shipping: number; fees: number }[]>("get_monthly_profit", { month }),
  getReceivablesAging: () => invoke<ReceivablesAging>("get_receivables_aging"),
  getPayablesAging: () => invoke<PayablesAging>("get_payables_aging"),
  getAnalyticsRange: (startDate: string, endDate: string) => invoke<AnalyticsRange>("get_analytics_range", { startDate, endDate }),
  analyticsRefunds: (startDate: string, endDate: string) => invoke<AnalyticsRefunds>("analytics_refunds", { startDate, endDate }),
  analyticsReconciliation: (startDate: string, endDate: string) =>
    invoke<AnalyticsReconciliation>("analytics_reconciliation", { startDate, endDate }),
  analyticsLabels: (startDate: string, endDate: string) =>
    invoke<AnalyticsLabels>("analytics_labels", { startDate, endDate }),
  listDealLabels: () => invoke<DealLabelList>("list_deal_labels"),
  listOpenDealLabels: () => invoke<{ deals: Pick<DealLabelList["deals"][number], "id" | "category" | "category_from" | "brand" | "brand_from">[] }>("list_open_deal_labels"),
  setDealLabels: (items: DealLabelInput[]) => invoke<number>("set_deal_labels", { items }),
  getDashboardPrefs: () => invoke<{ true_net: boolean }>("get_dashboard_prefs"),
  setDashboardPrefs: (trueNet: boolean) => invoke<void>("set_dashboard_prefs", { trueNet }),
  getDealsForSupplier: (supplierId: string) => invoke<any[]>("list_deals_for_supplier", { supplierId }),
  dueFollowups: () => invoke<Client[]>("due_followups"),

  // CSV import
  csvPreview: (path: string) => invoke<CsvPreview>("csv_preview", { path }),
  csvImport: (path: string, mapping: ColumnMapping) =>
    invoke<ImportSummary>("csv_import", { path, mapping }),

  // Bank statement import (financial engine)
  bankPreview: (path: string) => invoke<BankPreview>("bank_preview", { path }),
  bankImport: (path: string, accountId: string) =>
    invoke<BankImportSummary>("bank_import", { path, accountId }),
  bankPreviewAi: (path: string) => invoke<BankAiPreview>("bank_preview_ai", { path }),
  bankImportAi: (path: string, accountId: string) =>
    invoke<BankAiImportResult>("bank_import_ai", { path, accountId }),
  // Plaid live bank/card feed
  plaidSetKeys: (clientId: string, secret: string, env: string) => invoke<void>("plaid_set_keys", { clientId, secret, env }),
  plaidHasKeys: () => invoke<boolean>("plaid_has_keys"),
  plaidConfig: () => invoke<{ has_keys: boolean; env: string; last_sync?: string | null }>("plaid_config"),
  plaidTestKeys: () => invoke<string>("plaid_test_keys"),
  plaidLinkToken: () => invoke<string>("plaid_link_token"),
  plaidConnectStart: () => invoke<{ hosted_link_url: string; link_token: string }>("plaid_connect_start"),
  plaidConnectPoll: (linkToken: string) =>
    invoke<{ status: string; institution?: string }>("plaid_connect_poll", { linkToken }),
  plaidExchange: (publicToken: string, institution: string) =>
    invoke<void>("plaid_exchange", { publicToken, institution }),
  plaidListItems: () => invoke<PlaidItem[]>("plaid_list_items"),
  plaidRemoveItem: (id: string) => invoke<void>("plaid_remove_item", { id }),
  plaidSync: () => invoke<PlaidSyncSummary>("plaid_sync"),
  plaidResyncAll: () => invoke<PlaidSyncSummary>("plaid_resync_all"),
  plaidRefreshSync: () => invoke<PlaidSyncSummary & { refresh_refused?: string[] }>("plaid_refresh_sync"),
  plaidHealth: () => invoke<PlaidHealth>("plaid_health"),
  plaidHealthDismiss: () => invoke<void>("plaid_health_dismiss"),
  listOverbookedTxns: () => invoke<OverbookedTxn[]>("list_overbooked_txns"),
  // R-586/R-587: bank transactions not in the ledger as the bank states them, and Check against bank.
  listBankDeclined: () => invoke<BankDeclinedList>("list_bank_declined"),
  resolveBankDeclined: (id: string, action: BankDeclinedAction, by?: string) =>
    invoke<{ ok: boolean; status?: string; handed_over?: boolean; already?: BankAlready; delete?: { needs_unlink?: { id: string; deals: string[] }[]; skipped_booked?: number } }>("resolve_bank_declined", { id, action, by }),
  checkAgainstBank: () => invoke<BankCheck>("check_against_bank"),
  // R-590: one link per account feeds the books.
  bankFeedOwners: () => invoke<{ accounts: BankFeedAccount[]; this_computer: string }>("bank_feed_owners"),
  setBankFeedHere: (key: string) => invoke<void>("set_bank_feed_here", { key }),
  autostartGet: () => invoke<boolean>("autostart_get"),
  autostartSet: (on: boolean) => invoke<boolean>("autostart_set", { on }),
  trimTxnBookings: (id: string) => invoke<{ trimmed: number }>("trim_txn_bookings", { id }),
  plaidReconnectStart: (id: string) => invoke<{ hosted_link_url: string; link_token: string }>("plaid_reconnect_start", { id }),
  plaidReconnectPoll: (linkToken: string, id: string) =>
    invoke<{ status: "pending" | "done" | "exited" }>("plaid_reconnect_poll", { linkToken, id }),
  listBankTxns: () => invoke<BankTxn[]>("list_bank_txns"),
  listTieOutBacklog: () => invoke<TieOutRow[]>("list_tie_out_backlog"),
  setTieOutHidden: (ids: string[], hidden: boolean) => invoke<number>("set_tie_out_hidden", { ids, hidden }),
  bankTxnSummary: () => invoke<BankTxnSummary>("bank_txn_summary"),
  // Takes a patch, not a full row: only the fields present are written. Sync is
  // per-column last-write-wins, so sending a field you aren't changing re-stamps
  // it and can clobber another device's newer edit (a category change used to
  // un-book a reviewed txn this way).
  setBankTxnReview: (id: string, patch: BankTxnReviewPatch) =>
    invoke<void>("set_bank_txn_review", {
      id,
      category: patch.category,
      counterpartyName: patch.counterparty_name,
      counterpartyType: patch.counterparty_type,
      counterpartyId: patch.counterparty_id,
      confirmedMethod: patch.confirmed_method,
      note: patch.note,
      reviewed: patch.reviewed,
    }),
  // R-282 accountant portal — the change feed for edits the accountant makes on the
  // web. Server-proxied like the leads section below; an old server answers 404,
  // which the command turns into `{ unsupported: true }` rather than an error, and
  // a disconnected desktop turns a rejected invoke into `{ unavailable: true }` —
  // either way the panel hides itself instead of toasting.
  listBooksChanges: (limit?: number) =>
    safe(invoke<BooksChangesResponse | { unsupported: true }>("list_books_changes", { limit })),
  markBooksChangesSeen: () =>
    safe(invoke<{ ok: true; marked: number } | { unsupported: true }>("mark_books_changes_seen")),
  allocateBankTxn: (bankTxnId: string, dealFlowId: string, amount: number, role: string, note: string, allowSplit?: boolean) =>
    invoke<string>("allocate_bank_txn", { bankTxnId, dealFlowId, amount, role, note, allowSplit }),
  removeBankAllocation: (id: string) => invoke<void>("remove_bank_allocation", { id }),
  // R-579: a person says a posted row is not the retracted row's copy; the pair is never offered again.
  markTakeoverNotSame: (retractedId: string, postedId: string) =>
    invoke<{ marked: boolean }>("mark_takeover_not_same", { retractedId, postedId }),
  clearBankTxns: (scope: "statements" | "plaid" | "all", force = false) =>
    invoke<{ deleted: number; allocations_removed: number; kept: number }>("clear_bank_txns", { scope, force }),
  listBankTxnsByIds: (ids: string[]) => invoke<BankTxn[]>("list_bank_txns_by_ids", { ids }),
  getAutoBookEnabled: () => invoke<boolean>("get_auto_book_enabled"),
  setAutoBookEnabled: (enabled: boolean) => invoke<void>("set_auto_book_enabled", { enabled }),
  undoAutoBooking: (id: string) => invoke<void>("undo_auto_booking", { id }),
  listTakeoverSuggestions: () => invoke<TakeoverSuggestion[]>("list_takeover_suggestions"),
  // R-456: likely duplicates (same account, direction and amount, a few days apart, different text).
  listNearDuplicates: () => invoke<NearDupPair[]>("list_near_duplicates"),
  resolveNearDuplicate: (keepId: string, extraId: string, same: boolean) =>
    invoke<{ removed?: boolean; kept_both?: boolean; over_allocated?: string[] }>("resolve_near_duplicate", { keepId, extraId, same }),
  takeOverBooking: (fromId: string, toId: string) =>
    invoke<{ moved: boolean; over_allocated: string[] }>("take_over_booking", { fromId, toId }),
  // R-497: every row the bank retracted, with its matching posted copies; remove a cancelled one.
  listRetracted: () => invoke<RetractedRow[]>("list_retracted"),
  listMovedBookings: () => invoke<MovedBooking[]>("list_moved_bookings"),
  removeCancelledTxn: (id: string) => invoke<{ removed: boolean; deals: number }>("remove_cancelled_txn", { id }),
  dedupeBankTxns: (dryRun: boolean, aggressive = false) =>
    invoke<DedupeResult>("dedupe_bank_txns", { dryRun, aggressive }),
  /** Delete hand-picked bank transactions. Booked rows are skipped, not silently removed. */
  // R-579: `unlink` confirms removing rows tied to a deal with their links; without it those come back under
  // `needs_unlink` with the deals named.
  deleteBankTxns: (ids: string[], unlink = false) =>
    invoke<{ deleted: number; skipped_booked: number; deals?: number;
             needs_unlink?: { id: string; description: string; amount: number; date: string; deals: string[] }[] }>(
      "delete_bank_txns", { ids, unlink }),
  getBankBackupSettings: () =>
    invoke<{ sheet_url: string; enabled: boolean; last_at: string; last_total: string }>("get_bank_backup_settings"),
  setBankBackupSettings: (sheetUrl: string, enabled: boolean) =>
    invoke<void>("set_bank_backup_settings", { sheetUrl, enabled }),
  backupBankTxnsNow: () =>
    invoke<{ added: number; total: number; at: string }>("backup_bank_txns_now"),
  listBankAllocationsForTxn: (bankTxnId: string) =>
    invoke<BankAllocation[]>("list_bank_allocations_for_txn", { bankTxnId }),
  dealAllocations: (dealFlowId: string) =>
    invoke<DealAllocation[]>("deal_allocations", { dealFlowId }),
  // Re-point allocations stranded on a duplicate deal_flow row onto the survivor
  // the deal view shows. Idempotent; returns how many were fixed.
  reattachOrphanedDealAllocations: () =>
    invoke<number>("reattach_orphaned_deal_allocations"),
  // Archive duplicate/orphan deal_flow rows (re-pointing allocations first) so
  // aggregates stop counting rows the UI hides. Idempotent; returns rows archived.
  cleanupGhostDealFlows: () =>
    invoke<number>("cleanup_ghost_deal_flows"),
  // Trim allocations that exceed their txn amount (concurrent-device double-book).
  // Idempotent; returns how many allocations were removed.
  healOverallocatedTxns: () =>
    invoke<number>("heal_overallocated_txns"),
  unallocatedBankTxns: (dealFlowId?: string, withTransfers?: boolean) =>
    invoke<UnallocatedBankTxns>("unallocated_bank_txns", { dealFlowId, withTransfers: withTransfers ?? null }),
  addCashTransaction: (amount: number, direction: "in" | "out", postedAt: string, counterparty?: string, note?: string) =>
    invoke<string>("add_cash_transaction", { amount, direction, postedAt, counterparty: counterparty ?? null, note: note ?? null }),
  // A money line on a deal that never hit the bank statement (cash on the side, an
  // offset). Books a manual_cash transaction and allocates it to the leg in one go.
  addManualDealLine: (dealFlowId: string, role: "buyer_payment" | "supplier_payment" | "shipping" | "fee" | "refund_in", amount: number, postedAt?: string, counterparty?: string, note?: string) =>
    invoke<string>("add_manual_deal_line", { dealFlowId, role, amount, postedAt: postedAt ?? null, counterparty: counterparty ?? null, note: note ?? null }),
  dealReconciliation: (dealFlowId: string) =>
    invoke<DealReconciliation>("deal_reconciliation", { dealFlowId }),
  reconciliationStatusAll: () =>
    invoke<{ deal_flow_id: string; payment_received_paired: boolean; supplier_paid_paired: boolean; fully_reconciled: boolean; has_payment: boolean; has_financials: boolean; no_buyer_link: boolean; no_supplier_link: boolean; needs_financials: boolean; buyer_missing: boolean; supplier_missing: boolean; needs_review: boolean; shipping_paid_paired?: boolean; no_shipping_link?: boolean; shipping_missing?: boolean;
      /** R-479: what the bank links cover on each leg. `left` is 0 once the leg is settled or marked as having no bank record. */
      buyer_target: number; buyer_paired: number; buyer_left: number; supplier_target: number; supplier_paired: number; supplier_left: number;
      /** R-479: a supplier goods line is marked "Didn't pay, kept it" (kept lines are not in the target). */
      cost_kept?: boolean;
      /** R-486: what a viewer without deal numbers still needs to read. Not money, so never redacted. */
      buyer_due?: boolean; supplier_due?: boolean; supplier_cost_missing?: boolean;
      /** R-486: the supplier cost was entered and all of it kept, so there is nothing to pay. Not money, never redacted. */
      supplier_kept?: boolean }[]>("reconciliation_status_all"),
  refundStatusAll: () =>
    invoke<{ deal_flow_id: string; refund_owed: number; refunded: number; remaining: number; done: boolean; done_at?: string | null }[]>("refund_status_all"),
  getMoneyConfig: () => invoke<MoneyConfig>("get_money_config"),
  /// `publishManual` must be true ONLY when this device's manual balance is the figure
  /// actually in use here (Free Cash showing `balance_source === "manual"`). It is what
  /// stops a device that is displaying someone else's synced balance from republishing
  /// its own stale manual number over the live one.
  setMoneyConfig: (bankBalance: number, creditCardBalance: number, cashFloor: number, taxSweepPct: number, refundReservePct: number, warChest: number, publishManual = false) =>
    invoke<void>("set_money_config", { bankBalance, creditCardBalance, cashFloor, taxSweepPct, refundReservePct, warChest, publishManual }),
  financialsOverview: () => invoke<FinancialsOverview>("financials_overview"),
  aiCategorizeBankTxns: () => invoke<{ updated: number; remaining: number }>("ai_categorize_bank_txns"),
  listLoans: () => invoke<Loan[]>("list_loans"),
  createLoan: (name: string, lender: string, principal: number, receivedAt: string, bankTxnId: string, note: string) =>
    invoke<string>("create_loan", { name, lender, principal, receivedAt, bankTxnId, note }),
  updateLoan: (id: string, name: string, lender: string, principal: number, setAside: number, status: string, note: string, receivedAt?: string) =>
    invoke<void>("update_loan", { id, name, lender, principal, setAside, status, note, receivedAt }),
  /** Returns how many tagged transactions were untagged and returned to the queue. */
  deleteLoan: (id: string) => invoke<number>("delete_loan", { id }),
  tagBankTxnToLoan: (bankTxnId: string, loanId: string) =>
    invoke<void>("tag_bank_txn_to_loan", { bankTxnId, loanId }),
  untagBankTxnLoan: (bankTxnId: string) => invoke<void>("untag_bank_txn_loan", { bankTxnId }),
  loanLedger: (loanId: string) => invoke<LoanLedger>("loan_ledger", { loanId }),
  applyLoanRepaymentsToSetAside: (loanId: string) =>
    invoke<number>("apply_loan_repayments_to_set_aside", { loanId }),
  listTxnRules: () => invoke<TxnRule[]>("list_txn_rules"),
  // R-736: his own bookkeeping categories (src-tauri/src/chart.rs). The group is fixed once a category exists.
  chartCustom: () => invoke<{ value: string; label: string; group: string; hint: string }[]>("chart_custom"),
  chartCustomSave: (value: string | null, group: string, label: string, hint: string) =>
    invoke<string>("chart_custom_save", { value, group, label, hint }),
  chartCustomRemove: (value: string) => invoke<void>("chart_custom_remove", { value }),
  // R-735: the Whatnot year-end count (cost of unsold stock) and the fees Whatnot kept, by year. null clears a figure.
  whatnotYears: () => invoke<Record<string, { end?: number; fees?: number }>>("whatnot_years"),
  whatnotSetYear: (year: number, end: number | null, fees: number | null) =>
    invoke<void>("whatnot_set_year", { year, end, fees }),
  // Rules are synced org-wide since v0.15.139. autoBook: matched transactions are
  // booked outright (category + reviewed) instead of only pre-filled — per-rule opt-in.
  createTxnRule: (matchCounterparty: string, category: string, targetType: "deal" | "loan" | "expense", targetId: string, role: string, direction: string, autoBook?: boolean) =>
    invoke<string>("create_txn_rule", { matchCounterparty, category, targetType, targetId, role, direction, autoBook: autoBook ?? false }),
  deleteTxnRule: (id: string) => invoke<void>("delete_txn_rule", { id }),
  setTxnRuleAuto: (id: string, autoBook: boolean) => invoke<void>("set_txn_rule_auto", { id, autoBook }),
  applyTxnRules: () => invoke<{ updated: number; auto_booked: number }>("apply_txn_rules"),
  // Smart linking (R-150): the server's read-only matching engine scores unbooked
  // transactions against deals (names, amounts, dates, invoice-number-in-memo) and
  // returns ranked candidates per txn. `source: "local"` means the server was
  // unreachable — the UI keeps its own matcher. Nothing here books money.
  // `counterparty_candidates` (R-156/W1-b) names the PERSON rather than the deal,
  // so a payment that belongs to nobody's deal can still be tagged. Optional: a
  // server older than deploy-41 omits it and the person picker falls back to
  // searching clients/suppliers by hand.
  // `scanned`/`eligible`/`truncated` (R-204) describe scan scope: the sweep takes
  // the newest N rows, so without them a transaction older than that cut-off is
  // indistinguishable from one the engine looked at and found nothing for.
  // Optional — an older server omits all three, which reads as not truncated.
  suggestBankTxnLinks: () =>
    invoke<{
      suggestions: {
        txn_id: string;
        candidates: BankSuggestCandidate[];
        counterparty?: BankPersonCandidate | null;
        counterparty_candidates?: BankPersonCandidate[];
        /** R-400: one carrier charge that covers several deals' loads. Null or absent when none. */
        shipping_split?: ShippingSplit | null;
      }[];
      source?: "server" | "local";
      scanned?: number;
      eligible?: number;
      truncated?: boolean;
    }>("suggest_bank_txn_links"),
  // `checked`/`truncated` describe scan scope: the server caps at the 30 newest
  // completed deals and flags when older ones were left unscanned. Optional —
  // an old server omits both, which means not truncated.
  suggestReconciliationMissing: () =>
    invoke<{ deals: ReconciliationMissingDeal[]; source?: "server" | "local"; checked?: number; truncated?: boolean }>("suggest_reconciliation_missing"),
  // R-150 phase 4: stamp the supplier/client identity on a transaction so
  // profiles show payment history even for money never tied to a deal.
  tagBankTxnCounterparty: (bankTxnId: string, ctype: "supplier" | "client", counterpartyId: string) =>
    invoke<void>("tag_bank_txn_counterparty", { bankTxnId, ctype, counterpartyId }),
  // Clears only the supplier/client link — never category (a counterparty tag
  // never set one). Loan tags go through untagBankTxnLoan instead.
  untagBankTxnCounterparty: (bankTxnId: string) =>
    invoke<void>("untag_bank_txn_counterparty", { bankTxnId }),
  // R-150: every bank transaction a supplier or client touches — directly
  // tagged rows plus role allocations on their deals, deduped per txn.
  counterpartyPayments: (ctype: "supplier" | "client", id: string, name: string) =>
    invoke<CounterpartyPaymentRow[]>("counterparty_payments", { ctype, id, name }),

  // Signup rules
  listSignupRules: () => invoke<SignupRule[]>("list_signup_rules"),
  createSignupRule: (input: SignupRuleInput) =>
    invoke<string>("create_signup_rule", { input }),
  updateSignupRule: (id: string, input: SignupRuleInput) =>
    invoke<void>("update_signup_rule", { id, input }),
  deleteSignupRule: (id: string) => invoke<void>("delete_signup_rule", { id }),
  toggleSignupRule: (id: string, active: boolean) =>
    invoke<void>("toggle_signup_rule", { id, active }),
  previewFormCapture: (inboxId: string, senderPattern?: string | null, subjectPattern?: string | null) =>
    invoke<FormCapturePreview>("preview_form_capture", { inboxId, senderPattern, subjectPattern }),

  // Payment methods
  listPaymentMethods: () => invoke<PaymentMethod[]>("list_payment_methods"),
  createPaymentMethod: (input: PaymentMethodInput) =>
    invoke<string>("create_payment_method", { input }),
  updatePaymentMethod: (id: string, input: PaymentMethodInput) =>
    invoke<void>("update_payment_method", { id, input }),
  deletePaymentMethod: (id: string) => invoke<void>("delete_payment_method", { id }),
  reorderPaymentMethods: (ids: string[]) =>
    invoke<void>("reorder_payment_methods", { ids }),

  // Line item templates
  /** R-236: buyers whose purchase history is genuinely close to this lot.
   *  An empty array is a real answer — no history is close — not a failure. */
  findLotMatches: (lotId: string) => invoke<LotMatch[]>("find_lot_matches", { lotId }),
  listLineItemTemplates: () => invoke<LineItemTemplate[]>("list_line_item_templates"),
  createLineItemTemplate: (description: string, rate: number, qty: number) =>
    invoke<string>("create_line_item_template", { description, rate, qty }),
  deleteLineItemTemplate: (id: string) => invoke<void>("delete_line_item_template", { id }),
  reorderLineItemTemplates: (ids: string[]) =>
    invoke<void>("reorder_line_item_templates", { ids }),

  // Newsletters
  listNewsletters: () => invoke<Newsletter[]>("list_newsletters"),
  saveNewsletter: (id: string | null, subject: string, body: string) =>
    invoke<Newsletter>("save_newsletter", { id, subject, body }),
  deleteNewsletter: (id: string) => invoke<void>("delete_newsletter", { id }),
  sendNewsletter: (newsletterId: string, clientIds: string[], subjectTemplate: string, bodyTemplate: string, attachmentPath?: string | null, from?: string, lotId?: string | null) =>
    invoke<NewsletterSendResult>("send_newsletter", {
      newsletterId, clientIds, subjectTemplate, bodyTemplate, attachmentPath, from, lotId: lotId ?? null,
    }),
  aiDraftNewsletter: (prompt: string, tone: string) =>
    invoke<string>("ai_draft_newsletter", { prompt, tone }),

  // Scheduled Sends
  scheduleNewsletterSend: (subject: string, body: string, clientIds: string[], intervalSeconds: number, scheduledAt: string, attachmentPath?: string | null, batchPerHour?: number) =>
    invoke<ScheduledSend>("schedule_newsletter_send", { subject, body, clientIds, intervalSeconds, scheduledAt, attachmentPath, batchPerHour }),
  cancelScheduledSend: (id: string) =>
    invoke<void>("cancel_scheduled_send", { id }),
  listScheduledSends: () =>
    invoke<ScheduledSend[]>("list_scheduled_sends"),
  getScheduledSendProgress: (id: string) =>
    invoke<ScheduledSendProgress>("get_scheduled_send_progress", { id }),

  // Recurring newsletter schedules
  listNewsletterSchedules: () =>
    invoke<NewsletterSchedule[]>("list_newsletter_schedules"),
  createNewsletterSchedule: (
    name: string,
    subject: string,
    body: string,
    recipientFilter: string,
    intervalType: string,
    intervalValue: number,
    sendHour: number,
    sendWeekday: number,
    sendMinute: number,
    batchPerHour: number,
  ) =>
    invoke<NewsletterSchedule>("create_newsletter_schedule", {
      name, subject, body, recipientFilter, intervalType, intervalValue, sendHour, sendWeekday, sendMinute, batchPerHour,
    }),
  updateNewsletterSchedule: (
    id: string,
    fields: Partial<{
      name: string; subject: string; body: string; recipientFilter: string;
      intervalType: string; intervalValue: number; sendHour: number; active: number;
      sendWeekday: number; sendMinute: number; batchPerHour: number;
    }>,
  ) =>
    invoke<NewsletterSchedule>("update_newsletter_schedule", { id, ...fields }),
  deleteNewsletterSchedule: (id: string) =>
    invoke<void>("delete_newsletter_schedule", { id }),
  saveSmtpSettingsForPi: (settings: Record<string, string>) =>
    invoke<void>("save_smtp_settings_for_pi", { settings }),
  pushDesktopSmtpToPi: (fromName: string) =>
    invoke<boolean>("push_desktop_smtp_to_pi", { fromName }),
  pushEmailLoginToServer: () =>
    invoke<boolean>("push_email_login_to_server"),
  shareConnectionsWithTeam: () =>
    invoke<string>("share_connections_with_team"),
  getSmtpSettingsForPi: () =>
    invoke<Record<string, string>>("get_smtp_settings_for_pi"),

  // Categories
  listCategories: () => invoke<Category[]>("list_categories"),
  createCategory: (input: CategoryInput) => invoke<string>("create_category", { input }),
  updateCategory: (id: string, input: CategoryInput) => invoke<void>("update_category", { id, input }),
  deleteCategory: (id: string) => invoke<void>("delete_category", { id }),
  reorderCategories: (ids: string[]) => invoke<void>("reorder_categories", { ids }),
  sortCategories: (desc: boolean) => invoke<void>("sort_categories", { desc }),
  dedupeCategories: () => invoke<number>("dedupe_categories"),
  importCategories: (labels: string[]) => invoke<number>("import_categories", { labels }),
  csvDistinctColumn: (path: string, column: number) => invoke<string[]>("csv_distinct_column", { path, column }),
  sheetCategoryValues: () => invoke<string[]>("sheet_category_column_values"),

  // Sheet Sync
  getSheetSyncConfig: () => invoke<SheetSyncConfig>("get_sheet_sync_config"),
  saveSheetSyncConfig: (config: SheetSyncConfig) => invoke<void>("save_sheet_sync_config", { config }),
  sheetWritebackStatus: () => invoke<SheetWritebackStatus>("sheet_writeback_status"),
  syncAllClientsToSheet: () =>
    invoke<{ added: number; skipped: number; total: number; dedup: boolean }>("sync_all_clients_to_sheet"),
  syncFromSheet: () => invoke<SheetSyncResult>("sync_from_sheet"),
  getSheetSyncLog: () => invoke<SheetSyncLogEntry[]>("get_sheet_sync_log"),
  listCustomFields: () => invoke<CustomField[]>("list_custom_fields"),
  saveCustomField: (id: string | null, fieldKey: string, label: string, fieldType: string, optionsJson: string | null) =>
    invoke<CustomField>("save_custom_field", { id, fieldKey, label, fieldType, optionsJson }),
  deleteCustomField: (id: string) => invoke<void>("delete_custom_field", { id }),
  getSheetHeaders: (sheetUrl: string) => invoke<SheetHeader[]>("get_sheet_headers", { sheetUrl }),
  // Read-and-rebuild a view-only supplier sheet into a fresh sheet the user owns (Unlimited plan).
  cloneGoogleSheet: (url: string) =>
    invoke<{ title: string; newUrl: string; sheetCount: number; warnings: string[] }>("clone_google_sheet", { url }),

  // Geocoding
  geocodeClient: (clientId: string) => invoke<{ lat: number; lng: number }>("geocode_client", { clientId }),
  geocodeAllClients: () => invoke<{ total: number; matched: number; skipped: number; not_found: number; removed: number; message: string }>("geocode_all_clients"),

  // Users
  listUsers: () => invoke<User[]>("list_users"),
  createOwnerUser: (name: string, email: string) => invoke<User>("create_owner_user", { name, email }),
  inviteUser: (name: string, email: string, role: string) => invoke<User>("invite_user", { name, email, role }),
  claimInvite: (code: string) => invoke<User>("claim_invite", { code }),
  removeUser: (id: string) => invoke<void>("remove_user", { id }),
  updateUserRole: (id: string, role: string) => invoke<void>("update_user_role", { id, role }),
  getCurrentUser: () => invoke<User | null>("get_current_user"),
  setCurrentUser: (id: string) => invoke<void>("set_current_user", { id }),

  // Inventory
  listInventory: (status?: string) => invoke<Lot[]>("list_inventory", { status: status ?? null }),
  createLot: (lot: { name: string; quantity: number; totalCost: number; askingPrice: number; description?: string; category?: string; photos?: string[]; notes?: string; supplier?: string; location?: string; priceType?: string; detailsJson?: string }) =>
    invoke<Lot>("create_lot", { ...lot }),
  updateLot: (id: string, fields: Record<string, any>) => invoke<void>("update_lot", { id, ...fields }),
  // R-566: one edit across many lots (src-tauri/src/lot_bulk.rs). Returns how many changed.
  bulkEditLots: (ids: string[], edit: LotBulkEditFields) => invoke<number>("bulk_edit_lots", { ids, edit }),

  // Lot locations (FOB)
  suggestCity: (prefix: string, limit?: number) =>
    invoke<CityEntry[]>("suggest_city", { prefix, limit: limit ?? null }),
  statesForCity: (city: string) => invoke<CityEntry[]>("states_for_city", { city }),
  listLotLocations: () => invoke<LotLocationGroup[]>("list_lot_locations"),
  applyLocationNormalization: (changes: { from: string; to: string }[]) =>
    invoke<LocationFixSummary>("apply_location_normalization", { changes }),
  setLotStatus: (id: string, status: string) => invoke<void>("set_lot_status", { id, status }),
  deleteLot: (id: string) => invoke<void>("delete_lot", { id }),
  deleteLots: (ids: string[]) => invoke<number>("delete_lots", { ids }),
  listOffers: () => invoke<Offer[]>("list_offers"),
  listStaleServerLots: () => invoke<{ id: string; name: string; status: string }[]>("list_stale_server_lots"),
  setOfferStatus: (id: string, status: string) => invoke<void>("set_offer_status", { id, status }),
  deleteOffer: (id: string) => invoke<void>("delete_offer", { id }),
  resyncInventory: () => invoke<number>("resync_inventory"),
  // Two-way media reconcile: download photos/manifests this device is missing and
  // upload any the server lacks. Returns how many files moved each way.
  reconcileInventoryMedia: () => invoke<{ downloaded: number; uploaded: number }>("reconcile_inventory_media"),
  // Lots whose media hasn't fully synced (a file missing on this device, or still uploading).
  listMediaSyncIssues: () => invoke<{ lot_id: string; missing_local: boolean; pending_upload: boolean }[]>("list_media_sync_issues"),
  importLotPhotos: (lotId: string, paths: string[]) => invoke<string[]>("import_lot_photos", { lotId, paths }),
  // R-557: lots from a spreadsheet. The template, a dropped sheet as text, and a row's
  // photo or manifest references turned into files on this computer.
  saveLotImportTemplate: (path: string) => invoke<void>("save_lot_import_template", { path }),
  readLotImportSheet: (path: string) => invoke<{ sheet: string; rows: string[][] }>("read_lot_import_sheet", { path }),
  fetchLotImportFiles: (refs: string[], baseDir: string, kind: "photo" | "manifest") =>
    invoke<{ reference: string; path: string | null; error: string | null }[]>("fetch_lot_import_files", { refs, baseDir, kind }),
  // Clipboard-pasted image -> temp file path, so it can then go through importLotPhotos
  // like any picked or dragged file. Used by paste-a-load (copy an image in WhatsApp Web).
  stagePastedImage: (dataBase64: string, ext?: string | null) =>
    invoke<string>("stage_pasted_image", { dataBase64, ext: ext ?? null }),
  removeLotPhoto: (lotId: string, photoPath: string) => invoke<string[]>("remove_lot_photo", { lotId, photoPath }),
  rotateLotPhoto: (lotId: string, photoPath: string, degrees = 90) => invoke<string[]>("rotate_lot_photo", { lotId, photoPath, degrees }),
  attachLotManifest: (lotId: string, filePath: string) => invoke<string>("attach_lot_manifest", { lotId, filePath }),
  removeLotManifest: (lotId: string) => invoke<void>("remove_lot_manifest", { lotId }),
  mediaBaseDir: () => invoke<string>("media_base_dir"),
  generateWhatsappMessage: (lotIds: string[]) => invoke<string>("generate_whatsapp_message", { lotIds }),
  generateWhatsappMessageForDrafts: (lots: WhatsappLotInput[]) =>
    invoke<string>("generate_whatsapp_message_for_drafts", { lots }),
  getLotMediaFiles: (lotIds: string[]) => invoke<LotMediaFiles>("get_lot_media_files", { lotIds }),
  saveWhatsappFooter: (footer: string) => invoke<void>("save_whatsapp_footer", { footer }),
  getWhatsappFooter: () => invoke<string>("get_whatsapp_footer"),
  saveWhatsappDescription: (description: string) => invoke<void>("save_whatsapp_description", { description }),
  getWhatsappDescription: () => invoke<string>("get_whatsapp_description"),
  getWhatsappSettings: () => invoke<WhatsappSettings>("get_whatsapp_settings"),
  // R-162 policy clauses. Both texts are Jack's wording and ship empty; an enabled
  // toggle with empty text renders nothing anywhere.
  getPolicyClauseSettings: () => invoke<PolicyClauseSettings>("get_policy_clause_settings"),
  savePolicyClauseSettings: (settings: PolicyClauseSettings) =>
    invoke<void>("save_policy_clause_settings", { settings }),
  saveWhatsappSettings: (s: WhatsappSettings) =>
    invoke<void>("save_whatsapp_settings", { template: s.template, lotFormat: s.lot_format, footer: s.footer, phone: s.phone }),
  // Editable inventory-newsletter template: intro/outro wrap the list, lot_format is the
  // per-product block ({title} {units} {price_per_unit} {price} {link}).
  getNewsletterProductTemplate: () => invoke<NewsletterProductTemplate>("get_newsletter_product_template"),
  saveNewsletterProductTemplate: (t: NewsletterProductTemplate) =>
    invoke<void>("save_newsletter_product_template", { intro: t.intro, outro: t.outro, lotFormat: t.lot_format }),
  // R-718: the welcome email sent once to each customer approved after the switch went on.
  getWelcomeEmail: () => invoke<WelcomeEmail>("get_welcome_email"),
  saveWelcomeEmail: (w: { enabled?: boolean; subject?: string; body?: string }) =>
    invoke<WelcomeEmail>("save_welcome_email", { enabled: w.enabled ?? null, subject: w.subject ?? null, body: w.body ?? null }),
  openLotFolder: (lotId: string) => invoke<void>("open_lot_folder", { lotId }),
  whatsappWebReachable: () => invoke<boolean>("whatsapp_web_reachable"),
  openWhatsappWindow: () => invoke<void>("open_whatsapp_window"),
  closeWhatsappWindow: () => invoke<void>("close_whatsapp_window"),
  whatsappEmbedShow: (x: number, y: number, width: number, height: number) =>
    invoke<void>("whatsapp_embed_show", { x, y, width, height }),
  whatsappEmbedClose: () => invoke<void>("whatsapp_embed_close"),
  // Facebook Page auto-post. Meta blocks app-posting to groups, so this targets a Page.
  fbStatus: () => invoke<FbStatus>("fb_status"),
  fbSetApp: (appId: string, appSecret: string) => invoke<void>("fb_set_app", { appId, appSecret }),
  fbConnect: () => invoke<FbPageLite[]>("fb_connect"),
  fbSelectPage: (pageId: string) => invoke<string>("fb_select_page", { pageId }),
  fbDisconnect: () => invoke<void>("fb_disconnect"),
  fbPostLot: (message: string, photoRels: string[]) => invoke<string>("fb_post_lot", { message, photoRels }),
  archiveLot: (id: string) => invoke<void>("archive_lot", { id }),
  linkLotToDeal: (lotId: string, dealId: string) => invoke<void>("link_lot_to_deal", { lotId, dealId }),

  // Follow-up rules
  listFollowupRules: () => invoke<FollowUpRule[]>("list_followup_rules"),
  createFollowupRule: (r: { name: string; trigger_type: string; trigger_value: number; action_type: string; email_subject?: string | null; email_body?: string | null }) =>
    invoke<FollowUpRule>("create_followup_rule", { ...r }),
  updateFollowupRule: (id: string, fields: Record<string, any>) => invoke<void>("update_followup_rule", { id, ...fields }),
  deleteFollowupRule: (id: string) => invoke<void>("delete_followup_rule", { id }),
  toggleFollowupRule: (id: string) => invoke<void>("toggle_followup_rule", { id }),
  processFollowupRules: () => invoke<FollowUpLogEntry[]>("process_followup_rules"),
  getFollowupLog: () => invoke<FollowUpLogEntry[]>("get_followup_log"),
  automationsSummary: () => invoke<AutomationsSummary>("automations_summary"),

  // R-290 customer portal. Reads go through safe(): a disconnected desktop or an old
  // server ({ unsupported }) hides the panel rather than erroring. Writes reject with
  // the server's own message so the panel can show it.
  customerPortalList: () =>
    safe(invoke<{ portal_url: string; clients: CustomerPortalAccess[] } | { unsupported: true }>("customer_portal_list")),
  customerPortalClient: (clientId: string) =>
    safe(invoke<CustomerPortalAccess | { unsupported: true }>("customer_portal_client", { clientId })),
  customerPortalInvite: (clientId: string, email: string | null, send: boolean) =>
    invoke<CustomerPortalInvite>("customer_portal_invite", { clientId, email, send }),
  customerPortalRevokeInvite: (clientId: string) => invoke<{ ok: true }>("customer_portal_revoke_invite", { clientId }),
  customerPortalSetStatus: (accountId: string, status: "active" | "suspended") =>
    invoke<{ ok: true }>("customer_portal_set_status", { accountId, status }),
  customerPortalPreview: (clientId: string) => invoke<{ url: string }>("customer_portal_preview", { clientId }),
  // R-294: invite everyone with a completed deal, and payment QR codes for the portal.
  customerPortalEligible: () =>
    safe(invoke<{ clients: CustomerPortalEligible[] } | { unsupported: true }>("customer_portal_eligible")),
  customerPortalInviteBulk: (clientIds: string[]) =>
    invoke<{ ok: true; queued: number; skipped: { client_id: string; client_name: string; reason: string }[] }>("customer_portal_invite_bulk", { clientIds }),
  customerPortalUploadQr: (methodId: string, dataBase64: string, contentType: string) =>
    invoke<{ ok: true }>("customer_portal_upload_qr", { methodId, dataBase64, contentType }),
  customerPortalRemoveQr: (methodId: string) => invoke<{ ok: true }>("customer_portal_remove_qr", { methodId }),
  customerPortalQrImage: (methodId: string) => invoke<string | null>("customer_portal_qr_image", { methodId }),

  // Manifest
  // forceAi re-reads a PDF through Claude when the text-layer heuristic got it wrong.
  analyzeManifest: (path: string, options: ManifestReadOptions = DEFAULT_READ_OPTIONS) =>
    invoke<ManifestAnalysis>("analyze_manifest", { path, options }),
  /** R-640: today's European Central Bank rate, dollars for one unit of `currency`. */
  manifestFxRate: (currency: string) => invoke<{ rate: number; date: string }>("manifest_fx_rate", { currency }),
  /** R-653: every page of a manifest as the text of its cells, for the spreadsheet view. */
  manifestGrid: (path: string) => invoke<ManifestGridSheet[]>("manifest_grid", { path }),
  // R-564: saved manifests, rules and remembered column maps.
  saveManifest: (record: SaveManifestRecord) => invoke<SavedManifest>("save_manifest", { record }),
  listManifests: () => invoke<SavedManifest[]>("list_manifests"),
  listManifestsDeleted: () => invoke<SavedManifest[]>("list_manifests_deleted"),
  getManifest: (id: string) => invoke<SavedManifestFull>("get_manifest", { id }),
  updateManifest: (id: string, patch: { name?: string; ask?: number | null; archived?: boolean }) =>
    invoke<SavedManifest>("update_manifest", { id, name: patch.name, ask: patch.ask, archived: patch.archived }),
  deleteManifest: (id: string) => invoke<void>("delete_manifest", { id }),
  restoreManifest: (id: string) => invoke<void>("restore_manifest", { id }),
  listManifestRules: () => invoke<ManifestRuleRecord[]>("list_manifest_rules"),
  saveManifestRules: (rules: ManifestRule[]) => invoke<ManifestRuleRecord[]>("save_manifest_rules", { rules }),
  deleteManifestRule: (id: string) => invoke<void>("delete_manifest_rule", { id }),
  findColumnMap: (signature: string) => invoke<ManifestColumnMapRecord | null>("find_column_map", { signature }),
  saveColumnMap: (signature: string, name: string, map: ManifestColumnMap) =>
    invoke<ManifestColumnMapRecord>("save_column_map", { signature, name, mapJson: map }),
  /** One delivery per manifest; attaches to the buy when given. */
  manifestToLoad: (manifestId: string, buyId: string | null) =>
    invoke<{ id: string; name: string }>("manifest_to_load", { manifestId, buyId }),
  setManifestLinks: (id: string, lotId: string | null, loadId: string | null) =>
    invoke<void>("set_manifest_links", { id, lotId, loadId }),
  manifestSplitPlan: (path: string, answers: Record<string, string>, edits: SplitEdits) =>
    invoke<SplitPlan>("manifest_split_plan", { path, answers, edits }),
  manifestSplitLines: (path: string, answers: Record<string, string>, edits: SplitEdits, key: string) =>
    invoke<SplitLine[]>("manifest_split_lines", { path, answers, edits, key }),
  // folder null = files for new lots, written to a temp folder with a few photos each.
  manifestSplitExport: (path: string, answers: Record<string, string>, edits: SplitEdits, folder: string | null) =>
    invoke<ExportedSplit[]>("manifest_split_export", { path, answers, edits, folder }),

  // Forecast
  getProfitForecast: () => invoke<ProfitForecast>("get_profit_forecast"),

  // ===== Lot engine (R-200) =====
  // A warehouse sheet becomes priced, pickable lots. Every number below is computed in
  // Rust by `src-tauri/src/lot_engine/`, which is shared byte-for-byte with the server so
  // the phone and the desktop cannot disagree. Nothing here re-implements the maths.
  importLotSheet: (path: string, name?: string) =>
    invoke<LotImportResult>("import_lot_sheet", { path, name: name ?? null }),
  listLotSheets: (includeArchived?: boolean) =>
    invoke<LotSheet[]>("list_lot_sheets", { includeArchived: includeArchived ?? false }),
  lotSheetReport: (sheetId: string) => invoke<LotSheetReport>("lot_sheet_report", { sheetId }),
  renameLotSheet: (sheetId: string, name: string) =>
    invoke<void>("rename_lot_sheet", { sheetId, name }),
  archiveLotSheet: (sheetId: string, archived: boolean) =>
    invoke<void>("archive_lot_sheet", { sheetId, archived }),
  lotSheetFacets: (sheetId: string) => invoke<LotFacets>("lot_sheet_facets", { sheetId }),
  // Called on every keystroke behind a debounce. Ranks every available slot, returns the top
  // `limit` — the ranking itself always runs over the whole pool.
  // `exclude` is the slots already picked into the lot on screen but not yet saved — they
  // leave the pool the moment they are picked.
  rankLotSlots: (sheetId: string, want: LotWant, allow: LotAllow, opts: LotRankOpts, exclude?: string[]) =>
    invoke<LotRankResult>("rank_lot_slots", { sheetId, want, allow, opts, exclude: exclude ?? null }),
  // Running totals for a lot being built. Goes to Rust rather than adding prices up here, so
  // the figures on screen are the ones the manifest will carry.
  previewLotTotals: (
    sheetId: string,
    slots: string[],
    pricePct: number,
    priceOverrides?: string,
    costPct?: number,
    costOverrides?: string,
  ) =>
    invoke<LotTotals>("preview_lot_totals", {
      sheetId,
      slots,
      pricePct,
      priceOverrides: priceOverrides ?? null,
      costPct: costPct ?? 0,
      costOverrides: costOverrides ?? null,
    }),
  lotSlotContents: (sheetId: string, location: string) =>
    invoke<LotStack[]>("lot_slot_contents", { sheetId, location }),
  setLotSlotState: (
    sheetId: string,
    locations: string[],
    state: "available" | "staged" | "removed",
    lotId?: string,
    note?: string,
  ) =>
    invoke<number>("set_lot_slot_state", {
      sheetId,
      locations,
      state,
      lotId: lotId ?? null,
      note: note ?? null,
    }),
  listLotSlotStates: (sheetId: string) => invoke<LotSlotState[]>("list_lot_slot_states", { sheetId }),
  saveLotBuild: (p: {
    sheetId: string;
    buildId?: string;
    name: string;
    slots: string[];
    pricePct: number;
    priceOverrides?: string;
    costPct?: number;
    costOverrides?: string;
    notes?: string;
  }) =>
    invoke<LotBuild>("save_lot_build", {
      sheetId: p.sheetId,
      buildId: p.buildId ?? null,
      name: p.name,
      slots: p.slots,
      pricePct: p.pricePct,
      priceOverrides: p.priceOverrides ?? null,
      costPct: p.costPct ?? 0,
      costOverrides: p.costOverrides ?? null,
      notes: p.notes ?? null,
    }),
  lotBuildDetail: (buildId: string) => invoke<LotBuildDetail>("lot_build_detail", { buildId }),
  listLotBuilds: (sheetId?: string) =>
    invoke<LotBuild[]>("list_lot_builds", { sheetId: sheetId ?? null }),
  archiveLotBuild: (buildId: string, archived: boolean) =>
    invoke<void>("archive_lot_build", { buildId, archived }),

  // The lot tree (R-218): branch > combined > base lot, one spreadsheet per level.
  createLotBranch: (sheetId: string, name: string) =>
    invoke<LotBuild>("create_lot_branch", { sheetId, name }),
  /** Merges the picked lots into ONE new lot. The sources are untouched. */
  combineLotBuilds: (p: {
    sheetId: string;
    name: string;
    childIds: string[];
    pricePct: number;
    costPct?: number;
    branchId?: string | null;
  }) =>
    invoke<LotBuild>("combine_lot_builds", {
      sheetId: p.sheetId,
      name: p.name,
      childIds: p.childIds,
      pricePct: p.pricePct,
      costPct: p.costPct ?? null,
      branchId: p.branchId ?? null,
    }),
  /** One percentage and one cost across every lot in a branch. Overrides each lot's own. */
  setBranchPricing: (branchId: string, pricePct: number, costPct?: number) =>
    invoke<number>("set_branch_pricing", { branchId, pricePct, costPct: costPct ?? null }),
  /** The item lines a lot contains — the same rows that go on its workbook page. */
  lotBuildLines: (buildId: string) =>
    invoke<{ title: string; headers: string[]; rows: string[][] }>("lot_build_lines", { buildId }),
  /** A branch: one breakdown page, then one page per lot. xlsx only. */
  /** A level: 1 breakdown page + one page per lot. `branchId` null is the top level. */
  exportBranchWorkbook: (
    sheetId: string,
    branchId: string | null,
    title: string,
    path: string,
  ) =>
    invoke<LotExportResult>("export_branch_workbook", { sheetId, branchId, title, path }),
  /** One lot: breakdown, then all its items. Two pages. */
  exportLotWorkbook: (buildId: string, path: string) =>
    invoke<LotExportResult>("export_lot_workbook", { buildId, path }),
  setLotParent: (buildId: string, parentId: string | null) =>
    invoke<void>("set_lot_parent", { buildId, parentId }),
  /** Cascades: everything inside it goes with it. */
  markLotSold: (buildId: string, sold: boolean) =>
    invoke<number>("mark_lot_sold", { buildId, sold }),
  lotRosterLines: (sheetId: string, nodeId: string | null) =>
    invoke<LotLine[]>("lot_roster_lines", { sheetId, nodeId }),
  exportLotRoster: (p: { sheetId: string; nodeId: string | null; title: string; path: string }) =>
    invoke<LotExportResult>("export_lot_roster", {
      sheetId: p.sheetId,
      nodeId: p.nodeId,
      title: p.title,
      path: p.path,
    }),
  // The deliberate half: staging is automatic, taking stock off the master list is a button.
  removeLotFromMasterList: (buildId: string, removed: boolean) =>
    invoke<number>("remove_lot_from_master_list", { buildId, removed }),
  /** `destPath` is a complete path from a save dialog and beats `destDir`; `format` is
   *  "csv", "xlsx" or "pdf", all rendered from the same table (csv/xlsx by the shared
   *  engine, pdf by this app alone). */
  exportLotBuild: (
    buildId: string,
    kind: "manifest" | "brands" | "pull",
    opts?: { includeSlots?: boolean; destDir?: string; format?: "csv" | "xlsx" | "pdf"; destPath?: string },
  ) =>
    invoke<LotExportResult>("export_lot_build", {
      buildId,
      kind,
      includeSlots: opts?.includeSlots ?? false,
      destDir: opts?.destDir ?? null,
      format: opts?.format ?? "csv",
      destPath: opts?.destPath ?? null,
    }),
  /** Cut the qualifying pool into ~target-unit lots. A preview — nothing is written. */
  planLotBuilds: (
    sheetId: string,
    want: LotWant,
    allow: LotAllow,
    opts: LotRankOpts,
    plan: LotAutoPlan,
    exclude?: string[],
  ) =>
    invoke<LotAutoResult>("plan_lot_builds", { sheetId, want, allow, opts, plan, exclude: exclude ?? null }),
  lotBuildLocationCodes: (buildId: string) =>
    invoke<string>("lot_build_location_codes", { buildId }),
  // Re-emit every lot engine row so it replicates again. The escape hatch for a desktop
  // that pushed sheets to a server which did not yet accept the tables — those events are
  // rejected, and a rejection is treated as an acknowledgement, so nothing is left to retry.
  resyncLotEngine: () => invoke<number>("resync_lot_engine"),
  /** Rename a saved lot. The export filename is built from the name, so this renames the
   *  lot's downloads too — which is the point. */
  /** Distinct products on a sheet, biggest first — the ones worth correcting carry the units. */
  lotSheetProducts: (sheetId: string, query?: string, limit?: number) =>
    invoke<LotProduct[]>("lot_sheet_products", { sheetId, query: query ?? null, limit: limit ?? null }),
  /** Correct one product's retail, or pass null to go back to the sheet's own price. Applied
   *  wherever stacks are loaded, so every figure that mentions the product moves with it. */
  setLotRetail: (sheetId: string, title: string, msrp: number | null) =>
    invoke<void>("set_lot_retail", { sheetId, title, msrp }),
  /** One percentage across every line in a saved lot, and optionally what it cost. Drops any
   *  per-category overrides — this is the whole-lot number you quote a buyer. Recomputes the
   *  ask and the per-brand/per-category blocks, and touches nothing about what is IN the lot. */
  repriceLotBuild: (buildId: string, pricePct: number, costPct?: number) =>
    invoke<LotBuild>("reprice_lot_build", { buildId, pricePct, costPct: costPct ?? 0 }),
  getLotManifestOpts: () => invoke<LotManifestOpts>("get_lot_manifest_opts"),
  setLotManifestOpts: (opts: LotManifestOpts) => invoke<void>("set_lot_manifest_opts", { opts }),
  renameLotBuild: (buildId: string, name: string) =>
    invoke<void>("rename_lot_build", { buildId, name }),
  /** The same, for one sheet: its row, its slot states, its lots and its stacks artifact.
   *  The narrow escape hatch, and the one with a button — the failure it repairs (a push
   *  rejected before the server knew the table, then dropped instead of retried) happens
   *  per sheet, and nothing re-sends it on its own. */
  resyncLotSheet: (sheetId: string) => invoke<number>("resync_lot_sheet", { sheetId }),
  lotSheetConflicts: (sheetId: string, query?: string, limit?: number) =>
    invoke<LotUpcConflict[]>("lot_sheet_conflicts", {
      sheetId,
      query: query ?? null,
      limit: limit ?? null,
    }),
  /** The barcode-conflict list as a CSV. It is what the warehouse needs to fix the habit at
   *  source, which is why it leaves the app rather than only living on screen. */
  exportLotConflicts: (sheetId: string, destDir?: string) =>
    invoke<LotExportResult>("export_lot_conflicts", { sheetId, destDir: destDir ?? null }),
};

// ===== Lot engine types =====

/** One product sitting in one slot. The key is (location, box, upc, title) — INCLUDING the
 *  title, because two rows typed differently are two products. */
export interface LotStack {
  location: string;
  box: string;
  upc: string;
  title: string;
  units: number;
  msrp: number;
  brand: string | null;
  category: string | null;
  segment: string | null;
  size_us: number | null;
  /** 0 typed · 1 named from a clean barcode · 2 VERIFY · 3 no description in the source. */
  title_risk: number;
  upc_ambiguous: boolean;
}

export interface LotSheet {
  id: string;
  name: string;
  source_filename: string | null;
  imported_at: string;
  rows_in: number;
  stacks: number;
  products: number;
  units: number;
  locations: number;
  msrp_total: number;
  artifact_path: string | null;
  report_path: string | null;
  audit_map_path: string | null;
  archived: boolean;
  staged_slots: number;
  removed_slots: number;
  /** False when this sheet was imported elsewhere and its stacks have not arrived yet. */
  has_stacks: boolean;
}

export interface LotDropReason {
  reason: string;
  rows: number;
  units: number;
  examples: string[];
}

export interface LotQuality {
  rows_in: number;
  units_in: number;
  rows_dropped: number;
  units_dropped: number;
  drops: LotDropReason[];
  location_spellings: number;
  locations: number;
  locations_repaired: number;
  locations_unparsed: number;
  titles_blank: number;
  titles_backfilled: number;
  titles_unknown: number;
  title_risk_units: [number, number, number, number];
  upcs: number;
  upcs_multi_name: number;
  upcs_ambiguous: number;
  units_ambiguous: number;
  products: number;
  stacks: number;
  units: number;
  msrp_total: number;
  zero_price_stacks: number;
  zero_price_units: number;
  warnings: string[];
}

/** What the reader actually did — surfaced on purpose, because accepting every file format
 *  is worthless if a mis-detected location column is wrong in silence. */
export interface LotDetection {
  format: string;
  sheet: string | null;
  header_row: number;
  upc_col: string | null;
  location_col: string | null;
  box_col: string | null;
  units_col: string | null;
  title_col: string | null;
  msrp_col: string | null;
  flag_cols: string[];
  note: string | null;
}

export interface LotImportResult {
  sheet: LotSheet;
  quality: LotQuality;
  detection: LotDetection;
  report_text: string;
}

export interface LotSheetReport {
  sheet: LotSheet;
  quality: LotQuality | null;
  detection: LotDetection | null;
  report_text: string;
  report_path: string | null;
  audit_map_path: string | null;
}

export interface LotFacet {
  name: string;
  units: number;
  slots: number;
}

export interface LotFacets {
  brands: LotFacet[];
  categories: LotFacet[];
  segments: LotFacet[];
  size_min: number | null;
  size_max: number | null;
  msrp_min: number;
  msrp_max: number;
  pool_slots: number;
  pool_units: number;
  pool_msrp: number;
}

/** WANT ranks slots and excludes nothing. */
export interface LotWant {
  brands: string[];
  size_min: number | null;
  size_max: number | null;
  msrp_min: number | null;
  msrp_max: number | null;
}

/** ALLOW decides which slots qualify at all. WANT is always a subset of ALLOW. */
export interface LotAllow {
  categories: string[];
  segments: string[];
  described_only: boolean;
  brand_lock: string[];
}

export interface LotRankOpts {
  /** Share of a slot allowed to violate ALLOW, 0–1. Zero is strict. */
  slack: number;
  sort: "concentration" | "volume";
  min_units: number;
  /** Concentration floor, 0–1: the share of a slot that must be what you WANT. Not a brand
   *  lock — the rest of the slot still comes with it. Zero means no floor. */
  min_pct: number;
  limit: number;
}

export interface LotSlice {
  name: string;
  units: number;
}

export interface LotRankedSlot {
  location: string;
  total: number;
  allowed: number;
  want: number;
  breaks: number;
  pct: number;
  msrp: number;
  styles: number;
  brands: LotSlice[];
  /** What you did not ask for but are taking. The most important line on the card. */
  comes_with: LotSlice[];
  boxes: string[];
  unverified_units: number;
}

export interface LotRankResult {
  slots: LotRankedSlot[];
  matched_slots: number;
  pool_slots: number;
  matched_units: number;
  matched_want_units: number;
  matched_msrp: number;
  /** Units of something else per unit you wanted, across the whole match. */
  tagalong_ratio: number;
  rejected_by_allow: number;
  rejected_by_want: number;
  rejected_by_size: number;
  /** Slots holding what you want, just not enough of it. */
  rejected_by_pct: number;
  sort_note: string;
}

/** What to aim for when cutting the pool into lots. */
export interface LotAutoPlan {
  /** Roughly how many units per lot. A location is never split, so a lot lands a little
   *  over rather than exactly on it. */
  target_units: number;
  /** How many lots to cut. Zero means as many as the pool allows. */
  max_lots: number;
  /** Don't emit a final lot smaller than this. Zero means half the target. */
  min_lot_units: number;
}

/** One lot the planner would cut. Nothing is saved until a person says so. */
export interface LotPlannedLot {
  index: number;
  locations: string[];
  units: number;
  want_units: number;
  pct: number;
  msrp: number;
  styles: number;
  brands: LotSlice[];
  unverified_units: number;
}

export interface LotAutoResult {
  lots: LotPlannedLot[];
  total_units: number;
  total_want_units: number;
  total_msrp: number;
  leftover_slots: number;
  leftover_units: number;
  note: string;
}

/** One distinct product on a sheet, for the screen that corrects retail prices. */
export interface LotProduct {
  title: string;
  upc: string;
  brand: string | null;
  category: string | null;
  units: number;
  /** The price in force — the corrected one where there is a correction. */
  msrp: number;
  overridden: boolean;
  locations: number;
}

/** What a manifest shows. A hard setting, org-shared, not a per-export choice. */
export interface LotManifestOpts {
  lot_name: string;
  include_slots: boolean;
  /** The "Description check" column and the "Lines to check" total. Off by default — it
   *  reads as a defect to a buyer, and the grading still happens on screen regardless. */
  show_check: boolean;
  show_upc: boolean;
  show_brand: boolean;
  show_category: boolean;
  show_segment: boolean;
  show_size: boolean;
  show_msrp: boolean;
  show_summary: boolean;
  show_by_category: boolean;
}

export interface LotSlotState {
  location_code: string;
  state: string;
  lot_id: string | null;
  updated_at: string;
}

export interface LotGroupTotal {
  name: string;
  units: number;
  styles: number;
  locations: number;
  msrp: number;
  ask: number;
  /** Ask divided by units — $75 of retail at 26% reads as 19.50 here. */
  per_unit: number;
  share: number;
  /** What this slice costs and leaves. Both zero unless a cost was recorded — read
   *  `LotTotals.cost_known` before showing either as a fact. */
  cost: number;
  profit: number;
}

export interface LotTotals {
  locations: number;
  stacks: number;
  styles: number;
  units: number;
  msrp: number;
  ask: number;
  effective_pct: number;
  per_unit: number;
  /** What the lot costs you and what it leaves. All zero when no cost has been recorded. */
  cost: number;
  cost_per_unit: number;
  profit: number;
  /** Profit over the ask, 0–1. */
  margin: number;
  /** False when no cost was set, so "no profit" can be told from "not known". Every
   *  surface must check this before printing a margin — a lot with no cost showing 100%
   *  margin is a lie, not a default. */
  cost_known: boolean;
  by_brand: LotGroupTotal[];
  by_category: LotGroupTotal[];
  /**
   * Men's / Women's / GS / Kids / Unisex, and `Not stated` (R-223).
   *
   * `Not stated` is a row, never an omission — every breakdown table sums to the lot, so a
   * manifest can never look complete while failing to add up.
   */
  by_segment: LotGroupTotal[];
  title_risk_units: [number, number, number, number];
}

export interface LotBuild {
  id: string;
  sheet_id: string;
  sheet_name: string | null;
  name: string;
  status: string;
  price_pct: number;
  price_pct_json: string | null;
  /** What the lot COST, a share of MSRP per line. Zero means not recorded, not free. */
  cost_pct: number;
  cost_pct_json: string | null;
  locations: number;
  units: number;
  styles: number;
  msrp_total: number;
  ask_total: number;
  slots: string[];
  notes: string | null;
  archived: boolean;
  created_at: string;
  updated_at: string;
  /** The node this lot sits inside, or null at the top level (R-218). */
  parent_id: string | null;
  /** `lot` | `combined` | `branch`. Only a `lot` owns warehouse slots. */
  kind: string;
  /** Stamped when `status` became `sold`. */
  sold_at: string | null;
  /**
   * The lots this one was MERGED FROM (R-224). Empty for an ordinary lot.
   *
   * Not `parent_id`: that is which branch a lot is *displayed in*, this is which lots a
   * merge was *built out of*. The canvas draws a wire per entry, and the red strike
   * travels down this list — never up it.
   */
  merged_from: string[];
}

/** One row of a roster - the master spreadsheet, one line per lot rather than per product. */
export interface LotLine {
  reference: string;
  units: number;
  retail: number;
  sale: number;
}

export interface LotBuildDetail {
  build: LotBuild;
  totals: LotTotals;
  /** Walk-ordered slot codes, ready to paste into a message to the floor. */
  location_codes: string;
}

export interface LotExportResult {
  path: string;
  rows: number;
  /** True when the manifest, brand counts and pull sheet agree on the unit total. */
  reconciled: boolean;
}

export interface LotUpcConflictName {
  title: string;
  brand: string | null;
  units: number;
  share: number;
  locations: number;
  msrp: number;
}

export interface LotUpcConflict {
  upc: string;
  /** split · stray · same_brand · other */
  grade: string;
  units: number;
  names: LotUpcConflictName[];
  /** One price across every name — a barcode used as a price tier, not a product code. */
  one_price: boolean;
}
