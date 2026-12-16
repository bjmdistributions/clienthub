import { Check, CreditCard, Download, Edit2, ExternalLink, FileDown, type LucideIcon, MoreVertical, Package, Plus, RotateCcw, Search, Send, Trash2, Upload, X, XCircle } from "lucide-react";
import { isHeldDeleteActive } from "../lib/holdToDelete";
import { Fragment, useEffect, useRef, useState } from "react";
import { api, Client, Invoice, LineItem, PaymentMethod, LineItemTemplate, Payment, CompanyInfo, InvoiceTemplate, DealFlow, type BuyBrief, type ManifestGridSheet, type PurchaseRow } from "../lib/api";
import { buyerBalances, quickUpdate } from "../lib/outstanding";
import { can } from "../lib/permissions";
import { canSeePayments } from "../lib/dealPayments";
import { chargingOf, invoiceCost, invoiceCostLines } from "../lib/buyLoads";
import { useSessionMe } from "../lib/useSessionMe";
import { parseLineItems, queryTokens, matchesAllTokens, matchingItems, describeItem, isNoiseItem } from "../lib/itemSearch";
import { fmtAmount, localDay, projectedCostOf } from "../lib/format";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { type TakenLine } from "../lib/invoiceImport";
import { applyBulkPrice, groupGrabByBuy, type GrabLineItem, type WhGrabTag } from "../lib/invoiceWarehouse";
import InvoiceImport from "./InvoiceImport";
import InvoiceWarehousePicker from "./InvoiceWarehousePicker";

import RecurringView from "./RecurringView";
import InvoicePreview, { DEFAULT_INVOICE_TEMPLATE } from "./InvoicePreview";
import ReconciliationPanel from "./ReconciliationPanel";
import RefundWorkspace from "./RefundWorkspace";
import InvoiceCostSection from "./InvoiceCostSection";
import { toast } from "./Toast";
import { Button, Kpi, PageActions, Tabs } from "./ui";
import { LinkDeliveryModal } from "./LinkDelivery";
import NumberInput from "./NumberInput";
import StatusPill from "./StatusPill";
import Switch from "./Switch";
import { FromPicker, useSendFromOptions } from "./FromPicker";
import { changesForInvoice, INVOICE_PREFILL_KEY, plainLines, unitsOnInvoice, type DlTag, type InvoicePrefill, type WhTag } from "../lib/warehouse";
import { pendingTakeKey, pickKey } from "../lib/deliveries";
import { QUOTE_WAITING_WARNING, quoteWaitingOnInvoice } from "../lib/logisticsLoad";

/** R-459: true when the deal behind this invoice has a load whose quote is not on the invoice yet. A
 *  failed lookup says no: it must never be the reason an invoice cannot be sent. */
async function shippingWaitsOnQuote(invoiceId: string): Promise<boolean> {
  try {
    const flow = await api.getDealFlowByInvoice(invoiceId);
    return flow ? quoteWaitingOnInvoice(await api.listFreightBookings(flow.id)) : false;
  } catch { return false; }
}

const isVoided = (inv: Invoice): boolean => !!inv.voided;

const statusColor = (inv: Invoice): string => {
  const s = inv.status;
  const lo = s.toLowerCase();
  if (lo === "void")                    return "bg-surface-3 text-muted line-through";
  if (lo === "paid" && inv.is_complete) return "bg-surface-3 text-success-ink";
  if (lo === "paid")                    return "bg-surface-3 text-warning-ink";
  if (lo === "sent" || lo === "deposit_pending") return "bg-surface-3 text-muted";
  if (lo === "overdue")                 return "bg-surface-3 text-danger-ink";
  return "bg-surface-3 text-ink-2";
};

const statusLabel = (inv: Invoice): string => {
  const lo = inv.status.toLowerCase();
  if (lo === "void") return "Void";
  if (lo === "paid" && inv.is_complete) return "Completed";
  if (lo === "paid") return "Paid";
  if (lo === "deposit_pending") return "Sent";
  const s = inv.status.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const FLOW_STAGES = ["invoiced", "payment_received", "supplier_paid", "complete"];
function flowStageSi(stage?: string | null): number {
  if (!stage) return -1;
  return FLOW_STAGES.indexOf(stage);
}

const FLOW_LABELS = ["Invoiced", "Payment in", "Supplier paid", "Complete"];

// 4-bar deal flow progress indicator: the steps reached are lit, the rest empty.
function FlowDots({ stage }: { stage?: string | null }) {
  const cur       = flowStageSi(stage ?? null);
  const label     = cur >= 0 ? FLOW_LABELS[cur] : "No flow";
  return (
    <div
      className="flex items-center gap-[2px] ml-2"
      title={`Deal flow: ${label}`}
    >
      {FLOW_STAGES.map((_, i) => (
        <i
          key={i}
          className={`block w-3 h-[3px] rounded-sm transition-colors duration-200 ${i <= cur ? "bg-ink" : "bg-surface-3"}`}
        />
      ))}
    </div>
  );
}

const inp = "border border-line-3 bg-transparent px-3 h-10 rounded-lg text-[14px] w-full focus:outline-none focus:border-ink transition-colors duration-150";
// R-697: what a dropped invoice can be. Excel or a PDF with real text; CSV and the rest read the same way.
const IMPORT_EXTS = ["xlsx", "xlsm", "xlsb", "xls", "ods", "csv", "tsv", "txt", "pdf"];
const IMPORT_FILE = new RegExp(`\\.(${IMPORT_EXTS.join("|")})$`, "i");

export default function InvoicesView() {
  const [invoices, setInvoices]         = useState<Invoice[]>([]);
  const [refundMap, setRefundMap]       = useState<Record<string, { refund_owed: number; refunded: number; remaining: number }>>({});
  const [clients, setClients]           = useState<Client[]>([]);
  const [showForm, setShowForm]         = useState(false);
  const [editing, setEditing]           = useState<Invoice | null>(null);
  const [busy, setBusy]                 = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [viewTab, setViewTab]            = useState<"active" | "all" | "drafts" | "sent" | "paid" | "recurring">("active");
  const [search, setSearch]              = useState("");
  // Completed invoices are hidden by default to cut list bloat.
  const [showCompleted, setShowCompleted] = useState(false);
  const [payModal, setPayModal]         = useState<string | null>(null);
  const [payDate, setPayDate]           = useState(localDay());
  const [payMethod, setPayMethod]       = useState("");
  const [payRef, setPayRef]             = useState("");
  const [payMethods, setPayMethods]     = useState<PaymentMethod[]>([]);
  const [sendModal, setSendModal]       = useState<string | null>(null);
  const [sendFrom, setSendFrom]         = useState<string | undefined>(undefined);
  const fromOptions = useSendFromOptions();
  const [detailId, setDetailId]         = useState<string | null>(null);
  const [detailInvoice, setDetailInvoice] = useState<Invoice | null>(null);

  const openDetail = async (id: string) => {
    setDetailId(id);
    try { setDetailInvoice(await api.getInvoice(id)); } catch { setDetailInvoice(null); }
  };

  // invoice_id -> its deal, for the profit column and tile. R-392: profit is the deal's,
  // the figure Deal flow shows; invoices.profit is a completion snapshot that editing a
  // completed deal's costs does not rewrite.
  const loadId = useRef(0);
  const showBalance = canSeePayments(useSessionMe());
  const [balance, setBalance] = useState<ReturnType<typeof buyerBalances> | null>(null);
  const [flowMap, setFlowMap] = useState<Record<string, { id: string; stage: string; cost: number; net: number }>>({});

  const load = async () => {
    const sequence = ++loadId.current;
    const [inv, cli, all, refundList, links] = await Promise.all([
      api.listInvoices(), api.listClients(), api.listDealFlows().catch(() => null), api.refundStatusAll().catch(() => []),
      showBalance ? api.reconciliationStatusAll().catch(() => null) : null,
    ]);
    if (sequence !== loadId.current) return;
    const flows = all ?? [];
    setBalance(links && all ? buyerBalances(inv, all, links) : null);
    setInvoices(inv);
    setClients(cli);
    const fm: Record<string, { id: string; stage: string; cost: number; net: number }> = {};
    const stageIdx: Record<string, number> = { invoiced: 0, payment_received: 1, supplier_paid: 2, complete: 3 };
    for (const f of flows) {
      const prev = fm[f.invoice_id];
      if (prev && (stageIdx[prev.stage] ?? 0) >= (stageIdx[f.stage] ?? 0)) continue;   // the furthest-along deal wins
      fm[f.invoice_id] = { id: f.id, stage: f.stage, cost: projectedCostOf(f), net: f.net_profit ?? 0 };
    }
    setFlowMap(fm);
    setRefundMap(Object.fromEntries(refundList.map((r) => [r.deal_flow_id, r])));
  };
  useEffect(() => { load(); }, [showBalance]);

  // R-235: the client screen hands an invoice over by stashing its id, the same
  // way it hands a deal to Deal flow. Read it once and clear it, so returning to
  // this tab later does not reopen a drawer he already closed.
  useEffect(() => {
    let wanted: string | null = null;
    try {
      wanted = localStorage.getItem("invoices_open_id");
      if (wanted) localStorage.removeItem("invoices_open_id");
    } catch { /* ignore */ }
    if (wanted) openDetail(wanted);
  }, []);

  // R-326: the warehouse packer hands over a ready-made invoice the same way — one line
  // per section it picked. Read once and cleared; nothing leaves the shelf until the
  // invoice is actually created (InvoiceForm.submit).
  const [prefill, setPrefill] = useState<InvoicePrefill | null>(null);
  // R-744: a task in a team message opens the new invoice with its customer already picked.
  const [startClient, setStartClient] = useState<string | null>(null);
  useEffect(() => {
    let raw: string | null = null;
    try {
      // R-598: the Home New invoice button lands here with the form open.
      if (localStorage.getItem("invoices_open_new")) {
        localStorage.removeItem("invoices_open_new");
        setStartClient(localStorage.getItem("invoices_open_client"));
        localStorage.removeItem("invoices_open_client");
        setEditing(null);
        setShowForm(true);
      }
      raw = localStorage.getItem(INVOICE_PREFILL_KEY);
      if (raw) localStorage.removeItem(INVOICE_PREFILL_KEY);
    } catch { /* ignore */ }
    if (!raw) return;
    try {
      const p = JSON.parse(raw) as InvoicePrefill;
      if (Array.isArray(p?.lines) && p.lines.length && (p.warehouse?.item_id || p.delivery?.load_id)) {
        setPrefill(p);
        setEditing(null);
        setShowForm(true);
      }
    } catch { /* a malformed stash opens nothing */ }
  }, []);

  const handlePdf = async (id: string) => {
    setBusy(id);
    try {
      await api.generateInvoicePdf(id);
      toast("PDF saved. Check your invoices folder");
      load();
    } catch (e: any) { toast(String(e), "error"); }
    finally { setBusy(null); }
  };

  const handleSend = (id: string) => {
    setSendModal(id);
    setSendFrom(undefined);
  };

  const confirmSend = async () => {
    if (!sendModal) return;
    const id = sendModal;
    setBusy(id);
    try {
      // R-459: shipping on the invoice may still be waiting on the logistics quote. Say so before it goes out.
      if (await shippingWaitsOnQuote(id) && !confirm(QUOTE_WAITING_WARNING)) return;
      await api.sendInvoice(id, sendFrom); setSendModal(null); load();
    }
    catch (e: any) { toast(String(e), "error"); }
    finally { setBusy(null); }
  };

  const handleMarkPaid = (id: string) => {
    setPayModal(id);
    setPayDate(localDay());
    setPayMethod(""); setPayRef("");
    api.listPaymentMethods().then((m) => setPayMethods(m.filter((p) => p.active))).catch(() => {});
  };

  const confirmPay = async () => {
    if (!payModal) return;
    setBusy(payModal);
    try {
      await api.markInvoicePaid(payModal, payDate, payMethod || undefined, payRef || undefined);
      setPayModal(null);
      load();
    } catch (e: any) { toast(String(e), "error"); }
    finally { setBusy(null); }
  };

  // Delete is now a soft archive (restorable), so the confirm is reworded.
  const handleDelete = async (id: string) => {
    if (!isHeldDeleteActive() && confirmDelete !== id) {
      setConfirmDelete(id);
      setTimeout(() => setConfirmDelete(null), 3000);
      return;
    }
    setConfirmDelete(null);
    try { await api.deleteInvoice(id); toast("Moved to Archive"); load(); }
    catch (e: any) { toast(String(e), "error"); }
  };

  // Void ("deal fell through") — two-step confirm; un-void reverses it.
  const handleVoid = async (id: string, voided: boolean) => {
    if (voided && !confirm("Mark this deal as fallen through? The invoice is voided. It drops out of the owed totals, but nothing is deleted.")) return;
    try { await api.setInvoiceVoid(id, voided); toast(voided ? "Invoice voided" : "Invoice restored"); load(); }
    catch (e: any) { toast(String(e), "error"); }
  };

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? id;
  const q = search.trim().toLowerCase();
  // R-234: searching is a search of everything sold, not of the current tab.
  // A product sold months ago is by definition completed, and completed rows are
  // hidden on every tab but Paid/All — so honouring the tab here would make the
  // feature unable to find the exact thing it exists to find.
  const qTokens = queryTokens(search);
  const searching = qTokens.length > 0;
  // The status tab filters the table (recurring renders its own view). Voided
  // invoices only show under "all" so they stay out of the working lists.
  const visible = invoices.filter((i) => {
    const lo = i.status.toLowerCase();
    const inRefund = !!(i.deal_flow_id && refundMap[i.deal_flow_id]);
    // "Active" is the default working view: live deals only — hide fell-through
    // (voided) invoices and anything in a refund. They stay reachable under the
    // "All" tab (voided dimmed) and Deal Flow → Refunds.
    if (searching) {
      // Every non-archived invoice is in scope; voided rows still render dimmed.
    } else if (viewTab === "active") {
      if (isVoided(i) || inRefund) return false;
    } else if (isVoided(i)) {
      if (viewTab === "drafts" || viewTab === "sent" || viewTab === "paid") return false;
    } else if (viewTab === "drafts") { if (lo !== "draft") return false; }
    else if (viewTab === "sent")   { if (!(lo === "sent" || lo === "deposit_pending" || lo === "overdue")) return false; }
    else if (viewTab === "paid")   { if (lo !== "paid") return false; }
    // Completed invoices hidden unless the toggle is on (or on the paid/all tabs).
    // "All" is the see-everything archive — every invoice ever, always searchable.
    if (!searching && !showCompleted && viewTab !== "paid" && viewTab !== "all" && i.is_complete) return false;
    // Search by number / client / amount — and by what was actually sold. Every
    // token must appear somewhere, in any order, so "lego crocs" matches
    // "Crocs - Lego collab". Freight lines are not products and never match.
    if (searching) {
      // Freight lines are excluded here as well as in matchingItems below —
      // otherwise "shipping" matches the invoice but highlights nothing on it,
      // and the row appears with no reason attached.
      const goods = parseLineItems(i.line_items_json)
        .filter((it) => !isNoiseItem(it.description || ""))
        .map((it) => it.description || "")
        .join(" ");
      const hay = `${i.number} ${clientName(i.client_id)} ${i.total} ${goods}`;
      if (!matchesAllTokens(hay, qTokens)) return false;
    }
    return true;
  });
  // Voided invoices are excluded from all money totals.

  // R-131: past due is a date test, not a status label. Reading status === "overdue"
  // alone missed genuinely late "sent" rows (the overdue sweep is a job, not a
  // guarantee) and counted voided paper — mark_overdue_invoices has historically
  // stamped "overdue" onto rows that were later voided. Mirrors the mobile
  // isInvoicePastDue predicate so both surfaces show the same number. Archived rows
  // need no guard here: list_invoices already filters COALESCE(archived,0)=0.
  // Compare YYYY-MM-DD strings against localDay() — new Date on a bare date string
  // parses UTC midnight and reads a day early in Central (R-159).
  const todayLocal    = localDay();
  const overdueCount = balance ? balance.bills.filter(({invoice}) => invoice.due_date && invoice.due_date.slice(0,10) < todayLocal).length : invoices.filter((i) =>
    (i.status === "sent" || i.status === "overdue")
    && !isVoided(i)
    && !!i.due_date && i.due_date.slice(0, 10) < todayLocal
  ).length;
  const paidCount     = invoices.filter((i) => i.status === "paid").length;
  const completedCount = invoices.filter((i) => i.is_complete).length;
  const sentCount     = invoices.filter((i) => i.status === "sent").length;
  const draftCount    = invoices.filter((i) => i.status === "draft").length;
  // Only count profit once a deal is fully closed (is_complete = true); voided out. Each
  // one is the deal's recorded profit less what was refunded, as Deal flow counts it.
  const totalProfit   = invoices.filter((i) => i.is_complete && !isVoided(i)).reduce((s, i) => {
    const df = flowMap[i.id];
    return s + (df && df.stage === "complete" ? df.net - (refundMap[df.id]?.refunded ?? 0) : (i.profit ?? 0));
  }, 0);

  const handleExportInvoices = async () => {
    const path = await saveDialog({ filters: [{ name: "CSV", extensions: ["csv"] }], defaultPath: "invoices.csv" });
    if (!path) return;
    const count = await api.exportInvoicesCsv(path as string);
    toast(`Exported ${count} invoice${count !== 1 ? "s" : ""} to CSV`);
  };

  return (
    <div>
      <PageActions>
        {viewTab !== "recurring" && (
          <label className="ui-search">
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by item, number, client or amount"
              aria-label="Search invoices"
              style={{ width: 260 }}
            />
            {search && (
              <button onClick={() => setSearch("")} aria-label="Clear search" className="text-faint hover:text-ink transition-colors duration-150">
                <X size={12} />
              </button>
            )}
          </label>
        )}
        <Button onClick={handleExportInvoices} icon={<FileDown size={14} />}>Export CSV</Button>
        <Button variant="ink" onClick={() => { setEditing(null); setShowForm(true); }} icon={<Plus size={14} />}>New invoice</Button>
      </PageActions>

      <p className="m-0 mb-3.5 ml-1 text-[14px] text-muted">{invoices.length} total · {balance ? fmtAmount(balance.total) : "—"} outstanding</p>

      {/* Tabs */}
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <Tabs label="Invoices" value={viewTab} onChange={(id) => setViewTab(id as typeof viewTab)}
          tabs={(["active", "all", "drafts", "sent", "paid", "recurring"] as const).map((t) => ({ id: t, label: t.charAt(0).toUpperCase() + t.slice(1) }))} />
        {viewTab !== "recurring" && (
          <label className="flex items-center gap-2 text-[13px] text-ink-2 cursor-pointer select-none whitespace-nowrap">
            <input type="checkbox" className="accent-ink" checked={showCompleted} onChange={(e) => setShowCompleted(e.target.checked)} />
            Show completed
          </label>
        )}
      </div>

      {viewTab === "recurring" ? (
        <RecurringView />
      ) : (
        <>
      {/* R-234: a search deliberately ignores the tab, so say so rather than
          leaving him to wonder why completed and voided rows appeared. */}
      {searching && (
        <p className="mb-3 ml-1 text-[12px] text-muted">
          Searching every invoice: {visible.length} match{visible.length === 1 ? "" : "es"}, including completed and fell-through.
        </p>
      )}

      {/* Key figures */}
      <div className="hsep" />
      <div className="grid grid-cols-3 gap-y-1 py-1.5 lg:grid-cols-[repeat(6,minmax(0,1fr))]">
        <Kpi label="Total" value={invoices.length} />
        <Kpi label="Completed" value={completedCount} className={completedCount > 0 ? "[&_.ui-fig]:text-success-ink" : ""} />
        <Kpi label="Paid" value={paidCount - completedCount} className={(paidCount - completedCount) > 0 ? "[&_.ui-fig]:text-warning-ink" : ""} />
        <Kpi label="Sent" value={sentCount} />
        <Kpi label="Overdue" value={overdueCount} className={overdueCount > 0 ? "[&_.ui-fig]:text-danger-ink" : ""} />
        <Kpi label="Total profit" value={totalProfit} format={(n) => (n < 0 ? "−" : "") + fmtAmount(Math.abs(n))} className={totalProfit >= 0 ? "[&_.ui-fig]:text-success-ink" : "[&_.ui-fig]:text-danger-ink"} />
      </div>
      <div className="hsep mb-3" />

      {/* Invoice form */}
      {showForm && (
        <InvoiceForm clients={clients} initial={editing} prefill={editing ? null : prefill} startClient={editing ? null : startClient}
          onClose={() => { setShowForm(false); setEditing(null); setPrefill(null); setStartClient(null); load(); }} />
      )}

      {/* Mark paid modal */}
      {payModal && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh] bg-black/40 animate-fade-in" onClick={() => setPayModal(null)}>
          <div className="bg-surface rounded-2xl ring-1 ring-line-3 shadow-2xl w-[420px] max-w-[92vw] animate-fade-up" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4">
              <h3 className="text-[16px] font-medium text-ink m-0">Mark as paid</h3>
              <button onClick={() => setPayModal(null)} aria-label="Close" className="ui-ib">
                <X size={16} />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1.5">Date</label>
                <input type="date" className={inp} value={payDate} onChange={(e) => setPayDate(e.target.value)} />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1.5">Method</label>
                <select className={inp} value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  <option value="">Select a method</option>
                  {payMethods.map((m) => <option key={m.id} value={m.label}>{m.label}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1.5">Reference (optional)</label>
                <input className={inp} placeholder="e.g. check #1234" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={() => setPayModal(null)} className="ui-btn">Cancel</button>
                <button onClick={confirmPay} disabled={busy === payModal}
                  className="ui-btn ui-btn-ink">
                  {busy === payModal ? "Saving..." : "Confirm"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {sendModal && (() => {
        const inv = invoices.find((i) => i.id === sendModal);
        return (
          <div className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh] bg-black/40 animate-fade-in" onClick={() => setSendModal(null)}>
            <div className="bg-surface rounded-2xl ring-1 ring-line-3 shadow-2xl w-[420px] max-w-[92vw] animate-fade-up" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between px-5 py-4">
                <h3 className="text-[16px] font-medium text-ink m-0">Send invoice {inv?.number ?? ""}</h3>
                <button onClick={() => setSendModal(null)} aria-label="Close" className="ui-ib">
                  <X size={16} />
                </button>
              </div>
              <div className="px-5 py-4 space-y-3.5">
                <div className="text-[13px] text-ink-2">To <span className="font-medium text-ink">{inv ? clientName(inv.client_id) : ""}</span></div>
                <FromPicker options={fromOptions} value={sendFrom} onChange={setSendFrom} forInvoice />
                <div className="flex justify-end gap-2 pt-1">
                  <button onClick={() => setSendModal(null)} className="ui-btn">Cancel</button>
                  <button onClick={confirmSend} disabled={busy === sendModal}
                    className="ui-btn ui-btn-ink">
                    {busy === sendModal ? "Sending..." : "Send"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="ui-table ui-table-click [&_td]:px-2 [&_th]:px-2">
          <thead>
            <tr>
              <th>Number</th>
              <th>Client</th>
              <th className="hidden xl:table-cell">Issue</th>
              <th>Due</th>
              <th className="r">Total</th>
              <th className="r">Profit</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((inv) => {
              // The deal's profit, as its Deal flow card states it: recorded profit once
              // complete, else projected (revenue − supplier costs entered so far), less
              // anything refunded. An invoice with no deal falls back to its own figures.
              const df = flowMap[inv.id];
              const refundPaid = df ? (refundMap[df.id]?.refunded ?? 0) : 0;
              let profit: number | null;
              let projected = false;
              if (df && df.stage === "complete") {
                profit = df.net - refundPaid;
              } else if (df) {
                profit = inv.total - df.cost - refundPaid;
                projected = true;
              } else if (inv.profit != null) {
                profit = inv.profit;
              } else if (inv.total_cost != null) {
                profit = inv.total - inv.total_cost;
              } else {
                profit = null;
              }
              const voided = isVoided(inv);
              // R-234: when a search is running, show WHICH goods matched, with
              // what they fetched. That is the whole point of searching by item.
              const hits = searching ? matchingItems(parseLineItems(inv.line_items_json), qTokens) : [];
              // R-490: what the invoice is for, under the client, on every row. Freight is a charge, not an item.
              const goods = parseLineItems(inv.line_items_json).map((it) => (it.description || "").trim()).filter((d) => d && !isNoiseItem(d));
              return (
                <Fragment key={inv.id}>
                <tr className={voided ? "opacity-55" : ""} onClick={() => openDetail(inv.id)}>
                  <td className="text-[12.5px] text-muted tabular-nums whitespace-nowrap">{inv.number}</td>
                  <td className="max-w-[230px]">
                    <div className="text-[14px] font-medium text-ink truncate">{clientName(inv.client_id)}</div>
                    {goods.length > 0 && (
                      <div className="text-[12.5px] text-ink-2 truncate mt-0.5" title={goods.join(", ")}>
                        {goods.slice(0, 2).join(", ")}{goods.length > 2 ? ` and ${goods.length - 2} more` : ""}
                      </div>
                    )}
                  </td>
                  <td className="text-[13px] text-muted tabular-nums whitespace-nowrap hidden xl:table-cell">{inv.issue_date.slice(0, 10)}</td>
                  <td className="text-[13px] text-muted tabular-nums whitespace-nowrap">{inv.due_date.slice(0, 10)}</td>
                  <td className={`r font-medium text-ink ${voided ? "line-through" : ""}`}>{fmtAmount(inv.total)}</td>
                  <td className={`r font-medium ${voided ? "text-faint" : profit != null ? (profit >= 0 ? "text-success-ink" : "text-danger-ink") : "text-faint"}`}>
                    {profit != null ? (
                      <span className="inline-flex items-baseline gap-1" title={projected ? "Projected profit: revenue minus costs entered so far" : undefined}>
                        {fmtAmount(profit)}
                        {projected && <span className="text-[12px] font-normal text-muted">proj</span>}
                      </span>
                    ) : "-"}
                  </td>
                  <td>
                    <div className="flex items-center gap-y-1 flex-wrap max-w-[150px]">
                      <StatusPill className={statusColor(inv)}>{statusLabel(inv)}</StatusPill>
                      {/* Deal flow progress dots — a completed invoice always shows all stages filled. */}
                      <FlowDots stage={inv.is_complete ? "complete" : inv.deal_flow_stage} />
                      {inv.deal_flow_id && refundMap[inv.deal_flow_id] && (
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-danger-ink ml-2">
                          {refundMap[inv.deal_flow_id].remaining > 0 ? `Refund · ${fmtAmount(refundMap[inv.deal_flow_id].remaining)}` : "Refunded"}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="text-right" onClick={(e) => e.stopPropagation()}>
                    {/* Common actions inline; secondary and destructive ones live in the overflow menu. */}
                    <div className="inline-flex items-center gap-0.5">
                      <button title="Edit" aria-label="Edit" onClick={() => { setEditing(inv); setShowForm(true); }}
                        className="ui-ib">
                        <Edit2 size={16} />
                      </button>
                      {!voided && !inv.sent_at && (
                        <button title="Send invoice" aria-label="Send invoice" onClick={() => handleSend(inv.id)}
                          className="ui-ib"><Send size={16} /></button>
                      )}
                      {!voided && inv.status.toLowerCase() !== "paid" && (
                        <button title="Mark as paid" aria-label="Mark as paid" onClick={() => handleMarkPaid(inv.id)}
                          className="ui-ib hover:!text-success-ink"><Check size={16} /></button>
                      )}
                      <RowActionsMenu>
                        {(close) => (
                          <>
                            <MenuItem icon={FileDown} label="Save PDF" onClick={() => { handlePdf(inv.id); close(); }} />
                            <MenuItem icon={ExternalLink} label="View" onClick={() => { api.openInvoicePdf(inv.id).catch((e: any) => toast(String(e), "error")); close(); }} />
                            {!voided && inv.is_complete && inv.deal_flow_id && (
                              <MenuItem icon={RotateCcw} label="Reopen deal" onClick={async () => {
                                close();
                                if (!confirm("Reopen this deal? It will move back to active Deal Flow.")) return;
                                try { await api.uncompleteDealFlow(inv.deal_flow_id!); await load(); }
                                catch (e: any) { toast(String(e), "error"); }
                              }} />
                            )}
                            {voided ? (
                              <MenuItem icon={RotateCcw} label="Restore invoice" onClick={() => { handleVoid(inv.id, false); close(); }} />
                            ) : (
                              <MenuItem icon={XCircle} label="Mark deal fell through" onClick={() => { handleVoid(inv.id, true); close(); }} />
                            )}
                            <div className="my-1 border-t border-line-2" />
                            <MenuItem icon={Trash2} danger label={confirmDelete === inv.id ? "Confirm delete" : "Delete"}
                              onClick={() => { const confirming = confirmDelete === inv.id || isHeldDeleteActive(); handleDelete(inv.id); if (confirming) close(); }} />
                          </>
                        )}
                      </RowActionsMenu>
                    </div>
                  </td>
                </tr>
                {hits.length > 0 && (
                  <tr className={voided ? "opacity-55" : ""} onClick={() => openDetail(inv.id)}>
                    <td colSpan={8} className="!pt-0 !shadow-none">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-3 border-l border-line-3 ml-1">
                        {hits.map((it, n) => (
                          <span key={n} className="text-[12px] text-ink-2">
                            {it.description}
                            <span className="text-muted"> · {describeItem(it)}</span>
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
            {invoices.length === 0 ? (
              <tr>
                <td colSpan={8} className="!py-16 text-center">
                  <p className="text-[15px] font-medium text-ink mb-1">No invoices yet</p>
                  <p className="text-[13px] text-muted mb-4">Create your first invoice to send to a client</p>
                  <button onClick={() => { setEditing(null); setShowForm(true); }}
                    className="ui-btn ui-btn-ink">
                    <Plus size={14} /> Create invoice
                  </button>
                </td>
              </tr>
            ) : visible.length === 0 && (
              <tr>
                <td colSpan={8} className="!py-10 text-center text-[13px] text-muted">
                  {search ? "No invoices match your search" : `No ${viewTab === "drafts" ? "draft" : viewTab} invoices`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Detail panel */}
      {detailId && detailInvoice && (
        <InvoiceDetailPanel
          key={detailInvoice.id}
          due={balance?.bills.find(b => b.invoice.id === detailInvoice.id)?.due}
          invoice={detailInvoice}
          onReload={() => {
            api.getInvoice(detailInvoice.id).then((fresh) => { if (fresh) setDetailInvoice(fresh); }).catch(() => {});
            load();
          }}
          onClose={() => { setDetailId(null); setDetailInvoice(null); load(); }}
          onPdf={() => handlePdf(detailInvoice.id)}
          onResend={() => handleSend(detailInvoice.id)}
          onDelete={async () => {
            if (!confirm("Move to Archive? You can restore it anytime.")) return;
            try { await api.deleteInvoice(detailInvoice.id); toast("Moved to Archive"); } catch (e: any) { toast(String(e), "error"); }
            setDetailId(null); setDetailInvoice(null); load();
          }}
          onVoid={async (voided) => {
            await handleVoid(detailInvoice.id, voided);
            api.getInvoice(detailInvoice.id).then(setDetailInvoice).catch(() => {});
          }}
          clientName={clientName(detailInvoice.client_id)}
        />
      )}
        </>
      )}
    </div>
  );
}

function InvoiceForm({ clients, initial, prefill, startClient, onClose }: { clients: Client[]; initial?: Invoice | null; prefill?: InvoicePrefill | null; startClient?: string | null; onClose: () => void }) {
  const [clientId, setClientId]     = useState(initial?.client_id ?? clients[0]?.id ?? "");
  // R-744: the customer a task named is picked once the customers are read.
  const startKnown = !!startClient && clients.some((c) => c.id === startClient);
  useEffect(() => { if (startKnown && startClient) setClientId(startClient); }, [startKnown, startClient]);
  const [clientSearch, setClientSearch] = useState("");
  const [showClientPicker, setShowClientPicker] = useState(true);
  const [createNew, setCreateNew]   = useState(false);
  const [newClient, setNewClient]   = useState({ name: "", email: "", phone: "", company: "" });
  const [dueDate, setDueDate]       = useState(() => initial ? initial.due_date.slice(0, 10) : localDay());
  const [issueDate, setIssueDate]   = useState(() => initial ? initial.issue_date.slice(0, 10) : localDay());
  const [taxRate, setTaxRate]       = useState<number>(initial && initial.subtotal > 0 ? Math.round((initial.tax / initial.subtotal) * 10000) / 100 : 0);
  const [notes, setNotes]           = useState(initial?.notes ?? "");
  const [recurring, setRecurring]   = useState("");
  // R-162 policy clauses. An EXISTING invoice shows the wording it was actually sent
  // under (frozen on the row) — never today's settings default, or reopening an old
  // invoice would silently restate it. A NEW one prefills from the default below.
  const [policyOn, setPolicyOn]     = useState(!!(initial?.return_policy || "").trim());
  const [policyText, setPolicyText] = useState(initial?.return_policy ?? "");
  const [noticeClause, setNoticeClause] = useState<[string, string] | null>(null);
  // A line from the warehouse packer carries `wh` (which section it came from) while the
  // form is open, so saving can take exactly what the invoice ends up carrying off the
  // shelf. It never reaches the stored invoice — see plainLines.
  // `tick` (R-697) marks a line for a price change together; plainLines leaves it off the stored invoice.
  const [items, setItems]           = useState<(LineItem & { wh?: WhTag; dl?: DlTag; grab?: WhGrabTag; grabs?: WhGrabTag[]; tick?: boolean })[]>(() => {
    if (initial) {
      const parsed: LineItem[] = JSON.parse(initial.line_items_json || "[]");
      return parsed.length ? parsed : [{ description: "", qty: 1, rate: 0, amount: 0 }];
    }
    if (prefill?.lines.length) return prefill.lines.map((l) => ({ ...l }));
    return [{ description: "", qty: 1, rate: 0, amount: 0 }];
  });
  const [grabOpen, setGrabOpen]     = useState(false);
  const whOut = !initial && prefill?.warehouse ? changesForInvoice(items) : [];
  const whUnits = !initial && prefill?.warehouse ? unitsOnInvoice(items) : 0;
  // R-519 phase 2: a delivery line's pairs are fixed (qty is read-only); a deleted line takes none.
  const dlTakes = !initial && prefill?.delivery ? items.filter((it) => it.dl && it.qty > 0).flatMap((it) => it.dl!.takes) : [];
  const dlPairs = dlTakes.reduce((a, x) => a + x.pairs, 0);
  // R-488: the stock's buy. Once the stock has left, this order's share of what the stock cost goes on
  // its deal (worked out by buy_core.rs); the share can be typed here instead, never on the invoice.
  const me = useSessionMe();
  const seesCost = canSeePayments(me);
  const buyItem = !initial ? prefill?.warehouse?.item_id ?? "" : "";
  const buyLoad = !initial ? prefill?.delivery?.load_id ?? "" : "";
  const [buy, setBuy] = useState<BuyBrief | null>(null);
  const [buyCost, setBuyCost] = useState<number | null>(null);
  const [typingCost, setTypingCost] = useState(false);
  useEffect(() => {
    if (!buyItem && !buyLoad) return;
    api.warehouseBuyFor({ itemId: buyItem || undefined, loadId: buyLoad || undefined }).then((r) => setBuy(r.buy)).catch(() => setBuy(null));
  }, [buyItem, buyLoad]);
  const builtCount = !initial && prefill?.built ? (prefill.lines || []).reduce((a, l) => a + Math.max(0, Math.round(l.qty || 0)), 0) : 0;
  // R-596: an invoice can sell from a purchase order with no stock in the warehouse. Choosing one and how many gives the sale
  // its cost each (the goods and shipping in, less the refund counted) and the profit, and the order takes the count on save.
  const [orders, setOrders] = useState<PurchaseRow[]>([]);
  const [poId, setPoId] = useState("");
  const [poCount, setPoCount] = useState(0);
  const noStock = !initial && !buyItem && !buyLoad;
  useEffect(() => {
    if (!noStock) return;
    api.listWarehouseBuys().then((r) => setOrders((r.purchases ?? []).filter((p) => p.on_the_way && p.rollup.left > 0))).catch(() => setOrders([]));
  }, [noStock]);
  const po = orders.find((o) => o.id === poId) ?? null;
  useEffect(() => {
    if (!poId) { if (noStock) setBuy(null); return; }
    api.getWarehouseBuy(poId)
      .then((d) => setBuy({ id: d.buy.id, name: d.buy.name, units_bought: d.rollup.bought, sold: d.rollup.sold, unit_goods: d.unit_goods, unit_ship: d.unit_ship, unit_markup: d.unit_markup }))
      .catch(() => setBuy(null));
  }, [poId, noStock]);
  const buyCount = poId ? poCount : buyLoad ? dlPairs : whUnits > 0 ? whUnits : builtCount;
  const buyGoods = buyCost ?? (buy ? Math.round(buyCount * buy.unit_goods * 100) / 100 : 0);
  // R-551: the cost each (goods and shipping in; R-576: never his markup), what the order costs, and the profit against what the lines charge
  // (shipping lines left out: that truck's cost is not known yet), live as the lines change. Never on the PDF.
  const buyMath = buy ? invoiceCost({ unitGoods: buy.unit_goods, unitShip: buy.unit_ship, unitMarkup: buy.unit_markup ?? 0, count: buyCount, goodsTyped: buyCost, charging: chargingOf(items) }) : null;
  const buyLines = buy && buyMath ? invoiceCostLines(buyMath, { count: buyCount, unitShip: buy.unit_ship, unitMarkup: buy.unit_markup ?? 0, typed: buyCost !== null }) : null;
  const [submitting, setSubmitting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [templates, setTemplates]   = useState<LineItemTemplate[]>([]);
  // Company info + branding drive the live in-app preview (same sources as Settings).
  const [companyInfo, setCompanyInfo] = useState<CompanyInfo>({ name: "", address: "", email: "", phone: "", tax_id: "" });
  const [template, setTemplate]       = useState<InvoiceTemplate>(DEFAULT_INVOICE_TEMPLATE);

  useEffect(() => { api.listLineItemTemplates().then(setTemplates).catch(() => {}); }, []);
  useEffect(() => {
    api.getCompanyInfo().then((c) => { if (c) setCompanyInfo(c); }).catch(() => {});
    api.getInvoiceTemplate().then((t) => { if (t) setTemplate(t); }).catch(() => {});
  }, []);

  // Credit guardrail: for a NEW invoice, warn if it would push the buyer over limit.
  const [credit, setCredit] = useState<{ credit_limit: number; exposure: number } | null>(null);
  useEffect(() => {
    if (initial || createNew || !clientId) { setCredit(null); return; }
    api.getClientCreditStatus(clientId).then(setCredit).catch(() => setCredit(null));
  }, [clientId, createNew, initial]);

  // R-243 store credit: money already owed back to this buyer, spent as a negative line
  // on their next invoice. Same trigger as the limit guardrail above — a NEW invoice for
  // an existing client. `creditApplied` is what this form has drawn down so far; it is
  // clamped against the lines actually present before any drawdown is recorded, so
  // deleting the line by hand cannot spend a credit.
  const [storeCredit, setStoreCredit] = useState<{ balance: number; entries: any[] } | null>(null);
  const [creditApplied, setCreditApplied] = useState(0);
  useEffect(() => {
    setCreditApplied(0);
    if (initial || createNew || !clientId) { setStoreCredit(null); return; }
    api.getClientCredit(clientId).then(setStoreCredit).catch(() => setStoreCredit(null));
  }, [clientId, createNew, initial]);

  const updateItem = (i: number, field: keyof LineItem, val: any) => {
    const copy = [...items];
    (copy[i] as any)[field] = val;
    if (field === "qty" || field === "rate") copy[i].amount = (copy[i].qty || 0) * (copy[i].rate || 0);
    setItems(copy);
  };

  // R-697: lines from someone else's invoice. A dropped or chosen file opens as a sheet (InvoiceImport);
  // the lines he ticks there come in ticked, ready for a price change together.
  const [sheet, setSheet] = useState<{ title: string; sheets: ManifestGridSheet[] } | null>(null);
  const [reading, setReading] = useState(false);
  const [dragOn, setDragOn] = useState(false);
  const [changeBy, setChangeBy] = useState(0);
  const [changeUnit, setChangeUnit] = useState<"$" | "%">("$");
  const readFile = async (path: string) => {
    setReading(true);
    try {
      const sheets = await api.manifestGrid(path);
      setSheet({ title: (path.split(/[/\\]/).pop() || path).replace(/\.[^.]+$/, ""), sheets });
    } catch (e: any) { toast(String(e), "error"); }
    setReading(false);
  };
  const browseFile = async () => {
    const f = await openDialog({ multiple: false, filters: [{ name: "Invoice", extensions: IMPORT_EXTS }] });
    if (typeof f === "string") readFile(f);
  };
  useEffect(() => {
    let un: (() => void) | undefined;
    let cancelled = false;
    getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDragOn(true);
      else if (p.type === "leave") setDragOn(false);
      else if (p.type === "drop") {
        setDragOn(false);
        const file = p.paths.find((path) => IMPORT_FILE.test(path));
        if (file) readFile(file);
        else if (p.paths.length) toast("That file can't be read. Drop an Excel file or a PDF.", "error");
      }
    }).then((fn) => { if (cancelled) fn(); else un = fn; }).catch(() => {});
    return () => { cancelled = true; if (un) un(); };
  }, []);
  const addTaken = (taken: TakenLine[]) => {
    // The blank line a new invoice opens with gives way to them.
    const kept = items.filter((it) => it.description.trim() || it.amount || it.wh || it.dl || it.grab);
    setItems([...kept, ...taken.map((l) => ({ ...l, tick: true }))]);
    setSheet(null);
    toast(`${taken.length} ${taken.length === 1 ? "line" : "lines"} added`);
  };
  const addGrabbed = (grabbed: GrabLineItem[]) => {
    const kept = items.filter((it) => it.description.trim() || it.amount || it.wh || it.dl || it.grab);
    setItems([...kept, ...grabbed]);
    toast(`${grabbed.length} ${grabbed.length === 1 ? "line" : "lines"} grabbed from ${grabbed[0]?.grab?.buy_name ?? "warehouse"}`);
  };
  const grabGroups = groupGrabByBuy(items);
  const tickedCount = items.filter((it) => it.tick).length;
  const changePrice = (mode: "raise" | "lower" | "set") => {
    if (mode !== "set" && !(changeBy > 0)) { toast("Type how much to change the price by.", "error"); return; }
    if (mode === "set" && !(changeBy >= 0)) { toast("Type the price to set.", "error"); return; }
    setItems(applyBulkPrice(items, mode, changeBy, changeUnit));
  };

  // Standing clause config. The 24-hour notice is display-only here (it is a standing
  // term, set once in Settings); the return policy seeds a NEW invoice's editable box.
  useEffect(() => {
    api.getPolicyClauseSettings().then((c) => {
      if (c.notice_24h_enabled && c.notice_24h_text.trim()) setNoticeClause(["Notice", c.notice_24h_text]);
      if (!initial && c.return_policy_enabled && c.return_policy_text.trim()) {
        setPolicyOn(true);
        setPolicyText(c.return_policy_text);
      }
    }).catch(() => {});
  }, [initial]);

  const subtotal = items.reduce((s, it) => s + it.amount, 0);
  const tax = subtotal * (taxRate / 100);
  const total = subtotal + tax;
  const overLimit = !!(credit && credit.credit_limit > 0 && credit.exposure + total > credit.credit_limit);

  // The date the credit was raised, printed on the line so the invoice says what it is
  // for. Entries come back newest-first, so this is the most recent one still owed.
  const creditIssuedOn = (() => {
    const issued = (storeCredit?.entries || []).find((e: any) => e.amount > 0 && e.created_at);
    if (!issued) return "";
    const d = new Date(issued.created_at);
    return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  })();
  const creditLeft = Math.round(((storeCredit?.balance || 0) - creditApplied) * 100) / 100;

  // Never let the credit exceed what is being invoiced — a credit bigger than the goods
  // would make the invoice negative, and the remainder stays on the ledger for next time.
  const applyCredit = () => {
    const use = Math.round(Math.min(creditLeft, Math.max(subtotal, 0)) * 100) / 100;
    if (use <= 0) return;
    setItems([...items, {
      description: `Credit applied${creditIssuedOn ? `, issued ${creditIssuedOn}` : ""}`,
      qty: 1, rate: -use, amount: -use,
    }]);
    setCreditApplied(creditApplied + use);
  };

  // Feed the live in-app preview with the current edits; missing fields fall back
  // to sample content inside InvoicePreview.
  const selectedClient = clients.find((c) => c.id === clientId);
  const fmtPreviewDate = (d: string) => d ? new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "";
  const previewData = {
    clientName: createNew ? (newClient.name.trim() || "New client") : (selectedClient?.name || "-"),
    clientAddress: createNew ? "" : [selectedClient?.street_address, selectedClient?.city, selectedClient?.state, selectedClient?.zip_code].filter(Boolean).join(", "),
    number: initial?.number,
    issueDate: fmtPreviewDate(issueDate),
    dueDate: fmtPreviewDate(dueDate),
    items: items.filter((it) => it.description.trim() || it.amount),
    taxRate,
    notes,
    clauses: [
      ...(noticeClause ? [noticeClause] : []),
      ...(policyOn && policyText.trim() ? [["Return policy", policyText] as [string, string]] : []),
    ] as [string, string][],
  };

  // Opens the real generated PDF in the OS viewer. Disabled for a brand-new,
  // unsaved client (there is no client_id to render against yet).
  const handlePreview = async () => {
    if (items.length === 0) return;
    setPreviewing(true);
    try {
      await api.previewInvoicePdf({ client_id: clientId, due_date: dueDate, issue_date: issueDate, line_items: plainLines(items), tax_rate: taxRate / 100, notes: notes || undefined });
    } catch (e: any) { toast(`Preview failed: ${e}`, "error"); }
    finally { setPreviewing(false); }
  };

  const submit = async () => {
    if (items.length === 0) return;
    if (poId && po) {
      if (!(poCount > 0)) { toast("Say how many are sold from the purchase order.", "error"); return; }
      if (poCount > po.rollup.left + 1e-9) { toast(`Only ${Math.round(po.rollup.left).toLocaleString("en-US")} are left on that purchase order.`, "error"); return; }
    }
    setSubmitting(true);
    try {
      let cid = clientId;
      if (createNew) {
        if (!newClient.name.trim()) { toast("Client name required", "error"); setSubmitting(false); return; }
        const created = await api.createClient({ name: newClient.name.trim(), email: newClient.email.trim() || undefined, phone: newClient.phone.trim() || undefined, company: newClient.company.trim() || undefined });
        cid = created.id;
      }
      // "" (not undefined) when the toggle is off, so switching it off on an existing
      // invoice actually clears the stored clause instead of merging the old one back.
      const data = { due_date: dueDate, issue_date: issueDate, line_items: plainLines(items), tax_rate: taxRate / 100, notes: notes || undefined, recurring: recurring || undefined, return_policy: policyOn ? policyText : "" };
      let savedId = initial ? initial.id : "";
      if (initial) {
        await api.updateInvoice(initial.id, data);
      } else {
        const invId = await api.createInvoice({ ...data, client_id: cid });
        savedId = invId;
        // Draw the credit down only for what the invoice actually carries: if the line
        // was deleted again by hand, `negTotal` is 0 and nothing is spent.
        const negTotal = -items.reduce((sum, it) => sum + Math.min(it.amount, 0), 0);
        const draw = Math.round(Math.min(creditApplied, negTotal) * 100) / 100;
        if (draw > 0) {
          const number = await api.getInvoice(invId).then((v) => v?.number).catch(() => "");
          await api.addClientCredit(cid, -draw, { kind: "applied", note: number ? `Applied to invoice ${number}` : "Applied to an invoice" })
            .catch((e: any) => toast(`Invoice created, but the credit was not drawn down: ${e}`, "error"));
        }
        // R-326: the invoice exists, so its boxes leave the warehouse now — read from the
        // lines as saved, so an edited quantity or a deleted line is what counts.
        // R-488: what actually left (a shortfall takes less), for this order's share of the buy.
        let taken = prefill?.built && !whOut.length ? builtCount : 0;
        const wh = prefill?.warehouse;
        if (wh && whOut.length) {
          const number = await api.getInvoice(invId).then((v) => v?.number).catch(() => "");
          await api.warehouseAdjust(wh.item_id, whOut, { reference: number || undefined, note: "Invoiced" })
            .then((r) => {
              taken = Math.max(0, whUnits - r.short.reduce((a, x) => a + Math.max(0, x.wanted - x.taken), 0));
              if (r.short.length) toast(`Invoice created. Short on the shelf: ${r.short.map((x) => `${x.name} had ${x.taken} of ${x.wanted} units`).join(", ")}`, "error");
              else toast(`${whUnits.toLocaleString()} units of ${wh.item_name} taken out of the warehouse`);
            })
            .catch((e: any) => toast(`Invoice created, but the warehouse was not updated: ${e}`, "error"));
        }
        // R-519 phase 2: the invoice exists, so the pairs its delivery lines picked leave now. One
        // out per invoice and delivery, so finishing it again later never takes twice.
        const dl = prefill?.delivery;
        if (dl && dlTakes.length) {
          const number = await api.getInvoice(invId).then((v) => v?.number).catch(() => "");
          await api.takeLoadPairs(dl.load_id, { invoiceId: invId, reference: number || "", note: "Invoiced", takes: dlTakes, over: true })
            .then((d) => {
              const short = (d.short ?? []).reduce((a, x) => a + (x.asked - x.taken), 0);
              taken = Math.max(0, dlPairs - short);
              if (short > 0) toast(`Invoice created. ${(dlPairs - short).toLocaleString()} pairs taken off the delivery; ${short.toLocaleString()} were no longer there (sold on another device).`, "error");
              else toast(`Invoice created. ${dlPairs.toLocaleString()} pairs taken off the delivery ${dl.load_name}.`);
              try { localStorage.removeItem(pickKey(dl.load_id)); } catch { /* ignore */ }
            })
            .catch((e: any) => {
              // Kept on this device, one entry per invoice: the delivery's Sell tab offers to finish it.
              // The pick is dropped, since its pairs now live in that entry.
              try {
                const prev = JSON.parse(localStorage.getItem(pendingTakeKey(dl.load_id)) || "[]");
                const list = (Array.isArray(prev) ? prev : []).filter((x: { invoice_id?: string }) => x && x.invoice_id !== invId);
                list.push({ invoice_id: invId, reference: number || "", takes: dlTakes });
                localStorage.setItem(pendingTakeKey(dl.load_id), JSON.stringify(list));
                localStorage.removeItem(pickKey(dl.load_id));
              } catch { /* ignore */ }
              toast(`Invoice created, but the pairs have not left the delivery yet (${e}). Open the delivery, Sell, to finish.`, "error");
            });
        }
        if (poId) taken = poCount;
        if (buy && taken > 0) {
          await api.addWarehouseBuyOrder(buy.id, invId, taken, buyCost)
            .catch((e: any) => toast(`Invoice created, but its cost did not reach the deal (${e}). ${poId ? "Open the order in Purchases and add it there." : "The stock's Buy tab can add it."}`, "error"));
        }
        // R-348: the pallets that were built go onto this order, each with its label and link.
        if (prefill?.pallets && prefill.pallets.pallets.length) {
          await api.addWarehousePallets(invId, prefill.pallets.item_id, prefill.pallets.pallets)
            .then((ps) => toast(`${ps.length} ${ps.length === 1 ? "pallet" : "pallets"} saved to this order. Print their labels in Warehouse, Pallets.`))
            .catch((e: any) => toast(`Invoice created, but its pallets were not saved: ${e}`, "error"));
        }
      }
      // Multi-truckload warehouse grab: link each truckload independently, deduct its hard-counted boxes
      // off the floor, and let warehouse_buys write each truckload's own landed-cost line on Deal Flow.
      const grabs = groupGrabByBuy(items);
      if (savedId && grabs.length > 0) {
        const invNum = await api.getInvoice(savedId).then((v) => v?.number ?? "").catch(() => "");
        const linkedSummary: string[] = [];
        for (const g of grabs) {
          let unitsToLink = g.totalUnits;
          if (g.takes.length > 0 && g.load_id) {
            try {
              let takes = g.takes;
              if (initial) {
                const curLoad = await api.getWarehouseLoad(g.load_id).catch(() => null);
                const prevOut = curLoad?.outs.find((o) => !o.undone && o.invoice_id === savedId);
                if (prevOut) {
                  const merged = new Map<string, { line_id: string; size: string; pairs: number }>();
                  for (const t of [...prevOut.takes, ...g.takes]) {
                    const k = `${t.line_id}|${t.size}`;
                    const cur = merged.get(k);
                    if (cur) cur.pairs += t.pairs;
                    else merged.set(k, { line_id: t.line_id, size: t.size, pairs: t.pairs });
                  }
                  await api.undoLoadOut(g.load_id, prevOut.id);
                  takes = [...merged.values()];
                }
              }
              const res = await api.takeLoadPairs(g.load_id, {
                invoiceId: savedId,
                reference: invNum,
                note: "Invoiced",
                takes,
                over: true,
              });
              const short = (res.short ?? []).reduce((a, x) => a + Math.max(0, x.asked - x.taken), 0);
              if (short > 0) {
                unitsToLink = Math.max(0, g.totalUnits - short);
                toast(`${g.buy_name}: ${short.toLocaleString()} units were no longer on the floor.`, "error");
              }
            } catch (e: any) {
              toast(`Invoice saved, but boxes from ${g.buy_name} were not taken off the floor: ${e}`, "error");
            }
          }
          if (unitsToLink > 0) {
            try {
              if (initial) {
                const bd = await api.getWarehouseBuy(g.buy_id).catch(() => null);
                const prev = bd?.orders.find((o) => !o.undone && o.invoice_id === savedId);
                if (prev) {
                  await api.updateWarehouseBuyOrder(g.buy_id, prev.id, { undone: true });
                  unitsToLink = prev.count + unitsToLink;
                }
              }
              await api.addWarehouseBuyOrder(g.buy_id, savedId, unitsToLink);
              linkedSummary.push(`${g.buy_name} (${unitsToLink.toLocaleString()})`);
            } catch (e: any) {
              toast(`Invoice saved, but ${g.buy_name} was not linked to Deal Flow: ${e}`, "error");
            }
          }
        }
        if (linkedSummary.length > 0) {
          toast(`Linked to ${linkedSummary.join(" and ")}`);
        }
      }
      onClose();
    } catch (e: any) { toast(String(e), "error"); }
    finally { setSubmitting(false); }
  };

  const filteredClients = clientSearch ? clients.filter((c) => c.name.toLowerCase().includes(clientSearch.toLowerCase())) : clients;

  return (
    <div className="flex flex-col xl:flex-row gap-5 items-start mb-4">
      {dragOn && !sheet && (
        <div className="fixed inset-0 z-40 bg-surface/80 flex items-center justify-center pointer-events-none">
          <div className="rounded-2xl border-2 border-dashed border-ink bg-surface px-8 py-6 text-center">
            <p className="text-[15px] font-medium text-ink">Drop to take lines from this invoice</p>
            <p className="text-[12px] text-muted mt-1">Excel or a PDF. You pick the columns and rows next.</p>
          </div>
        </div>
      )}
      {sheet && <InvoiceImport sheets={sheet.sheets} title={sheet.title} onAdd={addTaken} onClose={() => setSheet(null)} />}
      {grabOpen && <InvoiceWarehousePicker existingItems={items} seesCost={seesCost} onAdd={addGrabbed} onClose={() => setGrabOpen(false)} />}
      <div className="w-full xl:flex-1 min-w-0 bg-surface border border-line rounded-xl p-6">
      <div className="flex justify-between items-center mb-5">
        <h3 className="text-[14px] font-medium text-ink">{initial ? "Edit invoice" : "New invoice"}</h3>
        <button onClick={onClose} aria-label="Close" className="ui-ib"><X size={16} /></button>
      </div>

      {/* New invoice: full header including client picker */}
      {!initial && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-5">
          <Field label="Client">
            {!createNew && !showClientPicker && clientId ? (
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-ink font-medium">{clients.find((c) => c.id === clientId)?.name ?? "Unknown"}</span>
                <button type="button" onClick={() => { setShowClientPicker(true); setClientSearch(""); }}
                  className="text-[12px] text-accent hover:text-ink underline">Change</button>
              </div>
            ) : (
              <>
                <input className={inp} placeholder="Type to search clients..." value={clientSearch}
                  onChange={(e) => { setClientSearch(e.target.value); }}
                  onFocus={() => setShowClientPicker(true)} />
                {showClientPicker && (
                  <div className="border border-line rounded-lg mt-1 max-h-[160px] overflow-y-auto bg-surface">
                    {filteredClients.map((c) => (
                      <button key={c.id} type="button"
                        onClick={() => { setClientId(c.id); setClientSearch(c.name); setShowClientPicker(false); setCreateNew(false); }}
                        className="w-full text-left px-3 py-2 text-[13px] hover:bg-surface-2 border-b border-line-2 last:border-0 transition-colors duration-150">
                        {c.name}
                      </button>
                    ))}
                    <button type="button"
                      onClick={() => { setCreateNew(true); setShowClientPicker(false); setClientSearch(""); }}
                      className="w-full text-left px-3 py-2 text-[13px] text-accent hover:bg-surface-2 transition-colors duration-150">
                      + Create new client
                    </button>
                  </div>
                )}
              </>
            )}
            {createNew && (
              <div className="mt-2 space-y-2 p-3 bg-surface-2 rounded-lg border border-line">
                <input className={inp} placeholder="Client name" value={newClient.name} onChange={(e) => setNewClient({ ...newClient, name: e.target.value })} />
                <input className={inp} placeholder="Email (optional)" value={newClient.email} onChange={(e) => setNewClient({ ...newClient, email: e.target.value })} />
                <input className={inp} placeholder="Phone (optional)" value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} />
                <button type="button" onClick={() => { setCreateNew(false); setShowClientPicker(true); }}
                  className="text-[12px] text-muted hover:text-ink-2 underline">Cancel</button>
              </div>
            )}
          </Field>
          <Field label="Due date"><input type="date" className={inp} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
          <Field label="Issue date"><input type="date" className={inp} value={issueDate} onChange={(e) => setIssueDate(e.target.value)} /></Field>
          <Field label="Tax %">
            <div className="relative">
              <NumberInput className={inp + " pr-8"} value={taxRate} onValue={(n) => setTaxRate(n)} />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted text-[13px]">%</span>
            </div>
          </Field>
        </div>
      )}

      {/* Edit mode: show dates + tax (no client change) */}
      {initial && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-5 p-4 bg-surface-2 border border-line rounded-xl">
          <div className="lg:col-span-3 text-[12px] text-warning-ink font-medium -mb-1">
            Editing a {initial.status.toLowerCase() === "paid" ? "paid" : "sent"} invoice. Amounts and dates can be adjusted.
          </div>
          <Field label="Due date"><input type="date" className={inp} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
          <Field label="Issue date"><input type="date" className={inp} value={issueDate} onChange={(e) => setIssueDate(e.target.value)} /></Field>
          <Field label="Tax %">
            <div className="relative">
              <NumberInput className={inp + " pr-8"} value={taxRate} onValue={(n) => setTaxRate(n)} />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted text-[13px]">%</span>
            </div>
          </Field>
        </div>
      )}

      {!initial && createNew && (
        <div className="grid grid-cols-2 gap-4 mb-5 p-4 bg-surface-2 border border-line rounded-xl">
          <Field label="Name *"><input className={inp} value={newClient.name} onChange={(e) => setNewClient({ ...newClient, name: e.target.value })} /></Field>
          <Field label="Email"><input className={inp} value={newClient.email} onChange={(e) => setNewClient({ ...newClient, email: e.target.value })} /></Field>
          <Field label="Phone"><input className={inp} value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} /></Field>
          <Field label="Company"><input className={inp} value={newClient.company} onChange={(e) => setNewClient({ ...newClient, company: e.target.value })} /></Field>
        </div>
      )}

      {/* R-243. Sits directly above the line items because that is where it writes, and
          it is always visible rather than behind a hover — an owed credit forgotten at
          invoice time is money given away twice. */}
      {!initial && storeCredit && storeCredit.balance > 0 && (
        <div className="mb-5 p-4 bg-surface-2 border border-line rounded-xl flex items-center justify-between gap-4 flex-wrap">
          <div className="text-[13px] text-ink min-w-0">
            <strong className="font-medium">You owe this buyer {fmtAmount(storeCredit.balance)} in credit.</strong>
            {creditIssuedOn ? ` Issued ${creditIssuedOn}.` : ""}
            {creditApplied > 0
              ? ` ${fmtAmount(creditApplied)} is on this invoice as a line below${creditLeft > 0 ? `, leaving ${fmtAmount(creditLeft)} for next time` : ""}.`
              : subtotal > 0
                ? " Apply it and it comes off this invoice as a line."
                : " Add a line item and you can apply it."}
          </div>
          {creditLeft > 0 && subtotal > 0 && (
            <button type="button" onClick={applyCredit}
              className="border border-line text-ink-2 hover:bg-surface-2 px-4 h-9 rounded-lg text-[13px] font-medium transition-colors duration-150 flex-shrink-0">
              Apply {fmtAmount(Math.min(creditLeft, subtotal))}
            </button>
          )}
        </div>
      )}

      {/* R-326: say what saving does to the warehouse, live, before it does it. */}
      {!initial && prefill?.delivery && (
        <div className="mb-5 p-4 bg-surface-2 border border-line rounded-xl text-[13px] text-ink">
          {dlPairs > 0 ? (
            <>
              <strong className="font-medium">From the delivery.</strong> Creating this invoice takes {dlPairs.toLocaleString()} {dlPairs === 1 ? "pair" : "pairs"} off {prefill.delivery.load_name}, the styles and sizes you picked.
              <span className="text-muted"> Quantities are fixed; delete a line to leave its pairs on the delivery.</span>
            </>
          ) : (
            <>No delivery lines are left on this invoice, so nothing will be taken off the delivery.</>
          )}
        </div>
      )}
      {!initial && prefill?.warehouse && (
        <div className="mb-5 p-4 bg-surface-2 border border-line rounded-xl text-[13px] text-ink">
          {whUnits > 0 ? (
            <>
              <strong className="font-medium">From the warehouse.</strong> Creating this invoice takes{" "}
              {whUnits.toLocaleString()} {whUnits === 1 ? "unit" : "units"} of {prefill.warehouse?.item_name} off the shelf, in the boxes each line names.
              <span className="text-muted"> Change a quantity and that many units are taken instead; delete a line and nothing is taken for it.</span>
            </>
          ) : prefill.built ? (
            <><strong className="font-medium">Built in the warehouse.</strong> These boxes came off the shelf as they were grabbed, so creating this invoice takes nothing more.</>
          ) : (
            <>No warehouse lines are left on this invoice, so nothing will be taken off the shelf.</>
          )}
        </div>
      )}

      {noStock && orders.length > 0 && (
        <div className="mb-5 p-4 bg-surface-2 border border-line rounded-xl text-[13px] text-ink">
          <div className="flex items-end gap-3 flex-wrap">
            <label className="block min-w-0">
              <span className="block text-[12.5px] font-medium text-muted mb-1">From purchase order</span>
              <select value={poId} onChange={(e) => { setPoId(e.target.value); setPoCount(0); setBuyCost(null); setTypingCost(false); }} aria-label="From purchase order"
                className="h-9 px-2 border border-line rounded-lg text-[13px] bg-surface max-w-[360px]">
                <option value="">None, nothing sold from an order</option>
                {orders.map((o) => (
                  <option key={o.id} value={o.id}>{[o.supplier_name || o.name, o.buy.invoice_no, `${Math.round(o.rollup.left).toLocaleString("en-US")} left`].filter(Boolean).join(", ")}</option>
                ))}
              </select>
            </label>
            {poId && (
              <label className="block">
                <span className="block text-[12.5px] font-medium text-muted mb-1">How many</span>
                <NumberInput integer value={poCount || ""} onValue={setPoCount}
                  className="w-28 h-9 px-2 border border-line rounded-lg text-[13px] tabular-nums bg-surface focus:outline-none focus:border-ink" />
              </label>
            )}
          </div>
          {!poId && <p className="text-[12.5px] text-muted mt-2">Selling stock you bought on a purchase order? Choose it and how many, and this sale gets its cost each and its profit.</p>}
        </div>
      )}

      {!initial && (buyItem || buyLoad || poId) && buyCount > 0 && (
        <div className="mb-5 p-4 bg-surface-2 border border-line rounded-xl text-[13px] text-ink">
          {!buy ? (
            <>No buy is recorded for this stock, so no cost goes on this order's deal. <span className="text-muted">Record what you paid on its Buy tab in the Warehouse.</span></>
          ) : !seesCost ? (
            <>This order's share of what {buy.name} cost goes on its deal.</>
          ) : (
            <span className="inline-flex items-center gap-x-2 gap-y-1 flex-wrap">
              <span className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 basis-full tabular-nums">
                <strong className="font-medium">Your cost</strong><span>{buyLines?.[0]}</span>
                <span aria-hidden />
                <span>{buyLines?.[1]}</span>
              </span>
              <span className="text-muted">From {buy.name}. It goes on this order's deal, never on the invoice.</span>
              {typingCost ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <NumberInput value={buyGoods} onValue={(v) => setBuyCost(v)} autoFocus
                    className="w-28 h-8 px-2 border border-line rounded-lg text-[13px] tabular-nums bg-surface focus:outline-none focus:border-ink" />
                  <button type="button" onClick={() => setTypingCost(false)} className="text-[12.5px] text-ink">Done</button>
                  {buyCost !== null && <button type="button" onClick={() => { setBuyCost(null); setTypingCost(false); }} className="text-[12.5px] text-muted">Use the buy's cost</button>}
                </span>
              ) : (
                <button type="button" onClick={() => setTypingCost(true)} className="text-[12.5px] text-ink hover:underline">Change it</button>
              )}
            </span>
          )}
        </div>
      )}

      {/* Multi-truckload Deal Flow cost summary (internal only, never on PDF) */}
      {grabGroups.length > 0 && seesCost && (
        <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-surface-2 border border-line text-[12.5px]">
          <div className="font-medium text-ink mb-1">
            {grabGroups.length === 1 ? "Truckload cost going to Deal Flow" : `${grabGroups.length} separate truckload costs going to Deal Flow`}
          </div>
          <div className="space-y-0.5 tabular-nums text-ink-2">
            {grabGroups.map((g) => (
              <div key={g.buy_id} className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="truncate">
                  <strong className="font-medium text-ink">{g.buy_name}</strong> · {g.totalUnits.toLocaleString()} {g.totalUnits === 1 ? "unit" : "units"}
                  {g.unit_cost > 0 ? ` × ${fmtAmount(g.unit_cost)} landed ea` : ""}
                </span>
                {g.unit_cost > 0 && (
                  <span className="font-medium text-ink shrink-0">{fmtAmount(Math.round(g.totalUnits * g.unit_cost * 100) / 100)}</span>
                )}
              </div>
            ))}
          </div>
          <div className="text-[11.5px] text-muted mt-1">Each truckload links independently and writes its own cost line in Deal Flow — never shown on the customer PDF.</div>
        </div>
      )}

      {/* Line items */}
      <div className="mb-5">
        <div className="flex items-center gap-2.5 mb-2">
          <input type="checkbox" className="cc-check flex-shrink-0" checked={items.length > 0 && tickedCount === items.length}
            onChange={() => { const all = tickedCount === items.length; setItems(items.map((it) => ({ ...it, tick: !all }))); }}
            aria-label={tickedCount === items.length ? "Untick every line" : "Tick every line"} />
          <div className="grid grid-cols-12 gap-2 text-[12.5px] font-medium text-muted px-1 flex-1 min-w-0">
            <div className="col-span-6">Description</div>
            <div className="col-span-1">Qty</div>
            <div className="col-span-2">Rate</div>
            <div className="col-span-2">Amount</div>
            <div className="col-span-1"></div>
          </div>
        </div>
        {items.map((it, i) => (
          <div key={i} className="mb-1.5">
          <div className="flex items-center gap-2.5">
          <input type="checkbox" className="cc-check flex-shrink-0" checked={!!it.tick}
            onChange={() => setItems(items.map((x, j) => (j === i ? { ...x, tick: !x.tick } : x)))} aria-label={`Tick line ${i + 1}`} />
          <div className="grid grid-cols-12 gap-2 flex-1 min-w-0">
            <input className="col-span-6 border border-line px-3 h-9 rounded-lg text-[13px] focus:outline-none focus:border-ink transition-colors duration-150"
              value={it.description} onChange={(e) => updateItem(i, "description", e.target.value)} />
            <NumberInput className="col-span-1 border border-line px-2 h-9 rounded-lg text-[13px] text-center focus:outline-none focus:border-ink transition-colors duration-150"
              value={it.qty || ""} onValue={(n) => updateItem(i, "qty", n)}
              readOnly={!!it.dl} title={it.dl ? "The pairs picked on the delivery. Delete the line to leave them out." : undefined} />
            <div className="col-span-2 relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-[13px]">$</span>
              <NumberInput className="w-full border border-line pl-7 pr-3 h-9 rounded-lg text-[13px] focus:outline-none focus:border-ink transition-colors duration-150"
                value={it.rate || ""} onValue={(n) => updateItem(i, "rate", n)} />
            </div>
            <input readOnly className="col-span-2 border border-line bg-surface-2 px-3 h-9 rounded-lg text-[13px] text-right text-muted tabular-nums"
              value={it.amount.toLocaleString("en-US", { minimumFractionDigits: 2 })} />
            <button onClick={() => setItems(items.filter((_, j) => j !== i))}
              className="col-span-1 text-faint hover:text-danger-ink flex items-center justify-center transition-colors duration-150">
              <Trash2 size={13} />
            </button>
          </div>
          </div>
          {(it.grab || (it.grabs && it.grabs.length > 0)) && (
            <div className="pl-7 mt-0.5 text-[11.5px] text-muted flex flex-wrap items-center gap-x-2">
              <span className="text-ink-2 font-medium">
                {it.grabs && it.grabs.length > 0
                  ? [...new Set(it.grabs.map((g) => g.buy_name))].join(" + ")
                  : it.grab!.buy_name}
              </span>
              <span>
                {it.grabs && it.grabs.length > 0
                  ? "Multi-pallet / load"
                  : it.grab!.source === "hard_count"
                    ? "From hard count"
                    : "From original invoice"}
              </span>
              {seesCost && (it.grab?.unit_cost ?? it.grabs?.[0]?.unit_cost ?? 0) > 0 && (
                <span className="tabular-nums">· Cost {fmtAmount(it.grab?.unit_cost ?? it.grabs?.[0]?.unit_cost ?? 0)} ea</span>
              )}
            </div>
          )}
          </div>
        ))}
        <div className="flex items-center gap-3 mt-2 flex-wrap">
          <button onClick={() => setItems([...items, { description: "", qty: 1, rate: 0, amount: 0 }])}
            className="text-[12px] font-medium text-accent hover:text-ink flex items-center gap-1 transition-colors duration-150">
            <Plus size={13} /> Add line
          </button>
          <button type="button" onClick={() => setGrabOpen(true)} title="Search warehouse inventory across all pallets and loads, or pick from a truckload."
            className="text-[12px] font-medium text-accent hover:text-ink flex items-center gap-1 transition-colors duration-150">
            <Package size={13} /> Pull from warehouse
          </button>
          <button onClick={browseFile} disabled={reading} title="Take lines from someone else's invoice. You can also drop the file onto this screen."
            className="text-[12px] font-medium text-accent hover:text-ink flex items-center gap-1 transition-colors duration-150 disabled:opacity-50">
            <Upload size={13} /> {reading ? "Reading..." : "Lines from a file"}
          </button>
          {templates.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[12px] text-muted">Templates:</span>
              {templates.map((t) => (
                <button key={t.id} onClick={() => setItems([...items, { description: t.description, qty: t.qty, rate: t.rate, amount: t.qty * t.rate }])}
                  className="text-[12px] bg-surface-3 hover:bg-surface-3 px-2.5 py-1 rounded-full text-ink-2 transition-colors duration-150">
                  {t.description}
                </button>
              ))}
            </div>
          )}
        </div>
        {/* R-697: the ticked lines' price changed together, by dollars, percent, or flat rate. */}
        {items.some((it) => it.description.trim() || it.rate || it.grab) && (
          <div className="flex items-center gap-2 flex-wrap mt-3 pt-3 border-t border-line-2 text-[13px]">
            <button
              type="button"
              className="ui-opt"
              onClick={() => { const all = tickedCount === items.length; setItems(items.map((it) => ({ ...it, tick: !all }))); }}
            >
              {tickedCount === items.length ? "Clear all" : `Select all (${items.length})`}
            </button>
            {grabGroups.length > 1 && grabGroups.map((g) => (
              <button
                key={g.buy_id}
                type="button"
                className="ui-opt"
                onClick={() => setItems(items.map((it) => ({ ...it, tick: it.grab?.buy_id === g.buy_id })))}
              >
                Only {g.buy_name}
              </button>
            ))}
            {tickedCount === 0 ? (
              <span className="text-muted">Tick lines to change their price together.</span>
            ) : (
              <>
                <span className="text-ink">Change {tickedCount} ticked {tickedCount === 1 ? "line" : "lines"} by</span>
                <NumberInput value={changeBy || ""} onValue={(n) => setChangeBy(n)} aria-label="How much"
                  className="w-20 h-8 px-2 border border-line rounded-lg text-[13px] tabular-nums bg-surface focus:outline-none focus:border-ink" />
                <button type="button" className={`ui-opt ${changeUnit === "$" ? "on" : ""}`} onClick={() => setChangeUnit("$")}>$ each</button>
                <button type="button" className={`ui-opt ${changeUnit === "%" ? "on" : ""}`} onClick={() => setChangeUnit("%")}>%</button>
                <button type="button" className="ui-btn" onClick={() => changePrice("raise")}>Raise</button>
                <button type="button" className="ui-btn" onClick={() => changePrice("lower")}>Lower</button>
                {changeUnit === "$" && (
                  <button type="button" className="ui-btn" onClick={() => changePrice("set")}>Set to $</button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Return policy (R-162). Sits directly above Notes because it is a term, not an
          instruction — and because the toggle has to be visible on the row, never hidden
          behind a hover or a drawer. The box is prefilled from the settings default on a
          new invoice and freely editable per deal before finalizing. */}
      <div className="mb-5">
        <div className="flex items-center gap-3 mb-1.5">
          <label className="text-[12px] font-medium text-muted">Return policy</label>
          {/* Same token treatment as the Settings clause switch: a white knob vanished
              against both the near-white OFF track and mono-dark's near-white accent,
              so an OFF toggle read as nothing at all. See ClauseSwitch in SettingsView.
              `left-0` is load-bearing: a button centres its content, so an absolute knob
              with no left anchors to the track's MIDPOINT, and translate-x-[22px] then
              threw it clean off the right edge — ON rendered as a solid accent blob with
              no knob at all. Same defect in the other button-based switches. */}
          <Switch on={policyOn} onToggle={() => setPolicyOn((v) => !v)} label="Include the return policy on this invoice" />
          {policyOn && !policyText.trim() && (
            <span className="text-[12px] text-muted">Add the wording in Settings, or type it here.</span>
          )}
        </div>
        {policyOn && (
          <textarea rows={3} className="border border-line px-3 py-2 rounded-lg text-[13px] w-full focus:outline-none focus:border-ink transition-colors duration-150"
            placeholder="Return policy wording that prints on this invoice and repeats in the send email"
            value={policyText} onChange={(e) => setPolicyText(e.target.value)} />
        )}
        {noticeClause && (
          <p className="text-[12px] text-muted mt-1.5">
            The 24-hour notice also prints on this invoice. Edit it in Settings under Email.
          </p>
        )}
      </div>

      {/* Notes + recurring */}
      <div className="mb-5">
        <div className="flex gap-4 items-end">
          <div className="flex-1">
            <label className="block text-[12px] font-medium text-muted mb-1.5">Notes</label>
            <textarea rows={3} className="border border-line px-3 py-2 rounded-lg text-[13px] w-full focus:outline-none focus:border-ink transition-colors duration-150"
              placeholder="Shipping instructions, payment terms..." value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div>
            <label className="block text-[12px] font-medium text-muted mb-1.5">Recurring</label>
            <select className="border border-line px-3 h-10 rounded-lg text-[13px] focus:outline-none focus:border-ink transition-colors duration-150"
              value={recurring} onChange={(e) => setRecurring(e.target.value)}>
              <option value="">One-time</option>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annually">Annually</option>
            </select>
          </div>
        </div>
      </div>

      {/* Totals */}
      <div className="border-t border-line pt-4 flex justify-end">
        <div className="w-60 text-[13px] space-y-1.5">
          <div className="flex justify-between tabular-nums text-ink-2">
            <span>Total Qty</span>
            <span>{Number(items.reduce((s, it) => s + (Number(it.qty) || 0), 0).toFixed(2)).toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>
          </div>
          <Row label="Subtotal" value={subtotal} />
          <Row label={`Tax (${taxRate}%)`} value={tax} />
          <Row label="Total" value={total} bold />
        </div>
      </div>
      {overLimit && credit && (
        <div className="mt-4 bg-danger-bg border border-danger-ink/25 rounded-lg px-4 py-3">
          <span className="text-[13px] text-danger-ink">
            <strong>Over credit limit.</strong> This invoice ({fmtAmount(total)}) puts this buyer's open exposure at {fmtAmount(credit.exposure + total)}, above their {fmtAmount(credit.credit_limit)} limit. You can still create it.
          </span>
        </div>
      )}
      <div className="flex justify-end gap-2 mt-4 flex-wrap">
        <button onClick={onClose} className="px-4 h-9 text-[13px] text-muted border border-line rounded-lg hover:bg-surface-2 transition-colors duration-150">Cancel</button>
        <button onClick={handlePreview} disabled={previewing || items.length === 0 || createNew}
          title={createNew ? "Save the new client first to open the real PDF" : undefined}
          className="border border-line text-ink-2 hover:bg-surface-2 px-4 h-9 rounded-lg text-[13px] flex items-center gap-1.5 disabled:opacity-40 transition-colors duration-150">
          <ExternalLink size={13} /> {previewing ? "Opening..." : "View actual PDF"}
        </button>
        <button onClick={submit} disabled={submitting || (!createNew && !clientId) || items.length === 0}
          className="ui-btn ui-btn-ink">
          {submitting ? "Saving..." : initial ? "Save changes" : "Create invoice"}
        </button>
      </div>
      </div>

      {/* Live in-app preview — reflects the current edits; the PDF stays the ground truth. */}
      <div className="w-full xl:w-[360px] xl:flex-shrink-0 xl:sticky xl:top-4">
        <div className="text-[12.5px] font-medium text-muted mb-2.5">Live preview</div>
        <InvoicePreview info={companyInfo} tpl={template} logoVersion={0} data={previewData} />
        <p className="text-[12px] text-muted mt-2 text-center">A close approximation. The PDF is the ground truth.</p>
      </div>
    </div>
  );
}

function InvoiceEditForm2({ invoice, onCancel, onSaved }: { invoice: Invoice; onCancel: () => void; onSaved: () => void }) {
  const [taxRate, setTaxRate] = useState(invoice.subtotal > 0 ? Math.round((invoice.tax / invoice.subtotal) * 10000) / 100 : 0);
  const [saving, setSaving] = useState(false);

  const items: any[] = JSON.parse(invoice.line_items_json || "[]");
  const subtotal = items.reduce((s: number, it: any) => s + it.amount, 0);
  const tax = subtotal * (taxRate / 100);
  const total = subtotal + tax;

  const save = async () => {
    setSaving(true);
    try {
      await api.updateInvoice(invoice.id, {
        due_date: invoice.due_date,
        line_items: items,
        tax_rate: taxRate,
        notes: invoice.notes || undefined,
      });
      onSaved();
    } catch (e: any) { toast(String(e), "error"); }
    setSaving(false);
  };

  return (
    <div className="border border-line rounded-xl p-5 mb-4">
      <div className="grid grid-cols-2 gap-4 mb-4">
        <Field label="Subtotal">
          <div className="border border-line px-3 h-9 rounded-lg text-[13px] text-muted bg-surface-2 flex items-center tabular-nums">{fmtAmount(subtotal)}</div>
        </Field>
        <Field label="Tax %">
          <div className="relative">
            <NumberInput className={inp + " pr-8"} value={taxRate} onValue={(n) => setTaxRate(n)} />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted text-[13px]">%</span>
          </div>
        </Field>
      </div>

      <div className="flex flex-wrap justify-between items-center py-3 border-t border-line mt-4">
        <div className="text-[14px] text-muted">Total: <span className="font-medium text-ink">{fmtAmount(total)}</span></div>
        <div className="flex gap-3">
          <button onClick={onCancel} className="px-4 h-9 rounded-lg text-[13px] text-muted hover:bg-surface-3 transition-colors duration-150">Cancel</button>
          <button onClick={save} disabled={saving} className="ui-btn ui-btn-ink">
            {saving ? "Saving..." : "Update tax"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, bold }: { label: string; value: number; bold?: boolean }) {
  return (
    <div className={`flex justify-between tabular-nums ${bold ? "font-medium text-[14px] pt-1.5 border-t border-line" : "text-ink-2"}`}>
      <span>{label}</span><span>{fmtAmount(value)}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[12px] font-medium text-muted mb-1.5">{label}</label>
      {children}
    </div>
  );
}

// Per-row overflow menu for secondary + destructive actions. Positioned with
// fixed coords so it escapes the table's overflow-x-auto clipping.
function RowActionsMenu({ children }: { children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos]   = useState<{ top: number; right: number }>({ top: 0, right: 0 });
  const btnRef  = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const onScroll = () => close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const toggle = () => {
    if (open) { close(); return; }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    setOpen(true);
  };

  return (
    <>
      <button ref={btnRef} title="More actions" onClick={toggle}
        className={`flex items-center justify-center w-8 h-7 rounded-md transition-colors duration-150 ${open ? "text-ink-2 bg-surface-3" : "text-faint hover:text-ink-2 hover:bg-surface-3"}`}>
        <MoreVertical size={13} />
      </button>
      {open && (
        <div ref={menuRef} className="fixed z-50 min-w-[184px] bg-surface border border-line rounded-lg shadow-[0_12px_32px_rgba(0,0,0,0.14)] py-1"
          style={{ top: pos.top, right: pos.right }}>
          {children(close)}
        </div>
      )}
    </>
  );
}

function MenuItem({ icon: Icon, label, onClick, danger }: {
  icon: LucideIcon; label: string; onClick: () => void; danger?: boolean;
}) {
  return (
    <button type="button" onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-3 h-8 text-[12.5px] text-left transition-colors duration-150 ${danger ? "text-danger-ink hover:bg-danger-bg" : "text-ink-2 hover:bg-surface-2"}`}>
      <Icon size={13} className="flex-shrink-0" /> {label}
    </button>
  );
}

function InvoiceDetailPanel({ invoice, due, clientName, onReload, onClose, onPdf, onResend, onDelete, onVoid }: {
  invoice: Invoice; due?: number; clientName: string; onReload: () => void; onClose: () => void;
  onPdf: () => void; onResend: () => void; onDelete: () => void;
  onVoid: (voided: boolean) => void;
}) {
  const employee = useSessionMe();
  const seesCost = canSeePayments(employee);
  const voided = isVoided(invoice);
  const items: LineItem[]  = JSON.parse(invoice.line_items_json || "[]");

  // Load the deal flow behind this invoice (if any) so bank payments can be paired
  // right here. Voided/draft invoices with no flow simply won't show the panel.
  const [dealFlow, setDealFlow] = useState<DealFlow | null>(null);
  // R-438: bumped when Link financials or the refund step changes this deal's money, so the other refreshes.
  const [moneyRev, setMoneyRev] = useState(0);
  // R-574: the Link to a delivery card, open over the panel.
  const [linking, setLinking] = useState(false);
  // Direct Pull from warehouse modal right on the invoice detail panel.
  const [pullOpen, setPullOpen] = useState(false);
  const [quick, setQuick] = useState(false);
  const [saving, setSaving] = useState(false);

  async function saveQuick(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const input = quickUpdate(invoice, items, new FormData(event.currentTarget));
      const fresh = await api.getInvoice(invoice.id);
      if (!fresh || isVoided(fresh) || fresh.line_items_json !== invoice.line_items_json ||
          fresh.notes !== invoice.notes || fresh.due_date !== invoice.due_date || fresh.tax !== invoice.tax)
        throw new Error("Invoice changed. Reopen it before editing.");
      await api.updateInvoice(invoice.id, input);
      setQuick(false);
      setMoneyRev(n => n+1);
      onReload();
      toast("Invoice saved");
    } catch (e) { toast(String(e), "error"); }
    finally { setSaving(false); }
  }

  const handlePullFromWarehouse = async (grabbed: GrabLineItem[]) => {
    if (!grabbed.length) return;
    const nextItems = [...items, ...plainLines(grabbed)];
    const taxRate = invoice.subtotal > 0 ? invoice.tax / invoice.subtotal : 0;
    await api.updateInvoice(invoice.id, {
      due_date: invoice.due_date,
      line_items: nextItems,
      tax_rate: taxRate,
      notes: invoice.notes || undefined,
    });
    const grabs = groupGrabByBuy(grabbed);
    const linkedSummary: string[] = [];
    for (const g of grabs) {
      let unitsToLink = g.totalUnits;
      if (g.takes.length > 0 && g.load_id) {
        try {
          let takes = g.takes;
          const curLoad = await api.getWarehouseLoad(g.load_id).catch(() => null);
          const prevOut = curLoad?.outs.find((o) => !o.undone && o.invoice_id === invoice.id);
          if (prevOut) {
            const merged = new Map<string, { line_id: string; size: string; pairs: number }>();
            for (const t of [...prevOut.takes, ...g.takes]) {
              const k = `${t.line_id}|${t.size}`;
              const cur = merged.get(k);
              if (cur) cur.pairs += t.pairs;
              else merged.set(k, { line_id: t.line_id, size: t.size, pairs: t.pairs });
            }
            await api.undoLoadOut(g.load_id, prevOut.id);
            takes = [...merged.values()];
          }
          const res = await api.takeLoadPairs(g.load_id, {
            invoiceId: invoice.id,
            reference: invoice.number,
            note: "Invoiced",
            takes,
            over: true,
          });
          const short = (res.short ?? []).reduce((a, x) => a + Math.max(0, x.asked - x.taken), 0);
          if (short > 0) {
            unitsToLink = Math.max(0, g.totalUnits - short);
            toast(`${g.buy_name}: ${short.toLocaleString()} units were no longer on the floor.`, "error");
          }
        } catch (e: any) {
          toast(`Invoice updated, but boxes from ${g.buy_name} were not taken off the floor: ${e}`, "error");
        }
      }
      if (unitsToLink > 0) {
        try {
          await api.addWarehouseBuyOrder(g.buy_id, invoice.id, unitsToLink, g.unit_cost > 0 ? g.unit_cost : undefined);
          linkedSummary.push(`${unitsToLink.toLocaleString()} from ${g.buy_name}`);
        } catch (e: any) {
          toast(`Invoice updated, but cost for ${g.buy_name} did not reach Deal Flow: ${e}`, "error");
        }
      }
    }
    toast(
      linkedSummary.length
        ? `Added ${grabbed.length} ${grabbed.length === 1 ? "line" : "lines"} · Pulled ${linkedSummary.join(" + ")}`
        : `Added ${grabbed.length} ${grabbed.length === 1 ? "line" : "lines"} to ${invoice.number}`,
    );
    setMoneyRev((n) => n + 1);
    api.getDealFlowByInvoice(invoice.id).then(setDealFlow).catch(() => {});
    onReload();
  };

  useEffect(() => {
    let alive = true;
    if (voided) { setDealFlow(null); return; }
    api.getDealFlowByInvoice(invoice.id).then((f) => { if (alive) setDealFlow(f); }).catch(() => {});
    return () => { alive = false; };
  }, [invoice.id, voided, invoice.total]);

  const statCol = (s: string) => {
    if (s === "void")    return "bg-surface-3 text-muted";
    if (s === "paid")    return invoice.is_complete ? "bg-surface-3 text-success-ink" : "bg-surface-3 text-warning-ink";
    if (s === "sent")    return "bg-surface-3 text-muted";
    if (s === "overdue") return "bg-surface-3 text-danger-ink";
    return "bg-surface-3 text-ink-2";
  };

  return (
    <>
      <div className="fixed inset-0 bg-black/20 backdrop-blur-[2px] z-40" onClick={quick ? undefined : onClose} />
      <div className="fixed inset-y-0 right-0 w-[480px] max-w-[92vw] bg-surface shadow-[0_0_50px_rgba(0,0,0,0.12)] h-full overflow-auto flex flex-col z-50 animate-slide-in-right" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-surface/95 backdrop-blur-sm border-b border-line px-6 py-4 flex items-center justify-between z-10">
          <h3 className="text-[16px] font-bold text-ink break-all">{invoice.number}</h3>
          <StatusPill className={statCol(invoice.status.toLowerCase())}>{statusLabel(invoice)}</StatusPill>
          <div className="flex items-center gap-2">
            {!voided && !quick && can(employee, "deal_flow:edit") && <button className="ui-ib" aria-label="Quick edit invoice" title="Quick edit invoice" onClick={() => setQuick(true)}><Edit2 size={16} /></button>}
            <button disabled={saving} onClick={quick ? () => setQuick(false) : onClose} aria-label={quick ? "Cancel edit" : "Close"} className="ui-ib"><X size={16} /></button>
          </div>
        </div>
        {quick ? (
          <form onSubmit={saveQuick} className="px-6 py-5 space-y-4 shrink-0">
            <div className="text-[16px] font-medium">{clientName}</div>
            <label className="block text-[13px]">Due date<input className={inp} type="date" required name="due" defaultValue={invoice.due_date.slice(0,10)} /></label>
            {items.map((it,i) => <div key={i} className="grid grid-cols-2 gap-2 border-t border-line pt-3 text-[13px]">
              <label className="col-span-2">Description<input className={inp} name={"desc"+i} required defaultValue={it.description} /></label>
              <label>Quantity<input className={inp} type="number" step="any" required name={"qty"+i} defaultValue={it.qty} /></label>
              <label>Rate<input className={inp} type="number" step="any" required name={"rate"+i} defaultValue={it.rate} /></label>
            </div>)}
            <label className="block text-[13px]">Notes<textarea className={inp + " !h-auto py-2"} name="notes" rows={3} defaultValue={invoice.notes || ""} /></label>
            <div className="sticky bottom-0 py-4 flex justify-end gap-2 bg-surface">
              <button type="button" disabled={saving} onClick={()=>setQuick(false)} className="ui-btn">Cancel</button>
              <button disabled={saving} className="ui-btn ui-btn-ink">{saving ? "Saving…" : "Save changes"}</button>
            </div>
          </form>
        ) : <>
        <div className="px-6 py-5 space-y-5 grow shrink-0">
          <div>
            <div className="flex items-center justify-between flex-wrap gap-2 tabular-nums">
              <span className="text-[32px] font-bold tracking-tight">{fmtAmount(invoice.total)}</span>
              {due != null && <span className="text-warning-ink text-[14px]">{fmtAmount(due)} due</span>}
            </div>
            <div className="text-[16px] font-medium">{clientName}</div>
          </div>
          {voided && (
            <div className="flex items-center gap-2 bg-surface-2 border border-line rounded-xl px-4 py-3 text-[12.5px] text-ink-2">
              <XCircle size={15} className="text-muted flex-shrink-0" />
              <span>This deal fell through. The invoice is voided and left out of the owed totals. Nothing was deleted; you can restore it.</span>
            </div>
          )}

          <div className="grid gap-2" style={{gridTemplateColumns:"repeat(auto-fit,minmax(90px,1fr))"}}>
            {[
              { label: "Issue date", val: invoice.issue_date.slice(0, 10) },
              { label: "Due date",   val: invoice.due_date.slice(0, 10) },
              ...(invoice.sent_at ? [{ label: "Sent", val: invoice.sent_at.slice(0, 10) }] : []),
            ].map((r) => (
              <div key={r.label}>
                <div className="text-[12.5px] font-medium text-muted">{r.label}</div>
                <div className="text-[13px] text-ink mt-0.5 tabular-nums">{r.val}</div>
              </div>
            ))}
          </div>

          {/* Line items */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="text-[12.5px] font-medium text-muted">Line items</div>
              {!voided && (
                <button
                  type="button"
                  onClick={() => setPullOpen(true)}
                  className="text-[12px] font-medium text-accent hover:text-ink flex items-center gap-1 transition-colors duration-150"
                >
                  <Package size={13} /> Pull from warehouse
                </button>
              )}
            </div>
            <div className="overflow-x-auto"><table className="w-full text-[13px]">
              <thead className="bg-surface-2 rounded-lg">
                <tr>
                  <th className="text-left px-3 py-2 text-[12px] font-medium text-muted rounded-l-lg">Description</th>
                  <th className="text-right px-3 py-2 text-[12px] font-medium text-muted">Qty</th>
                  <th className="text-right px-3 py-2 text-[12px] font-medium text-muted">Rate</th>
                  <th className="text-right px-3 py-2 text-[12px] font-medium text-muted rounded-r-lg">Amount</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i} className="border-t border-line-2">
                    <td className="px-3 py-2.5 text-ink-2">{it.description}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-muted">{it.qty}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-muted">{fmtAmount(it.rate)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-medium">{fmtAmount(it.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>

          {/* Totals */}
          <div className="border-t border-line pt-4 space-y-1.5 text-[13px]">
            <div className="flex justify-between text-ink-2">
              <span>Total Qty</span>
              <span className="tabular-nums">{Number(items.reduce((s, it) => s + (Number(it.qty) || 0), 0).toFixed(2)).toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>
            </div>
            <div className="flex justify-between text-ink-2"><span>Subtotal</span><span className="tabular-nums">{fmtAmount(invoice.subtotal)}</span></div>
            <div className="flex justify-between text-ink-2"><span>Tax</span><span className="tabular-nums">{fmtAmount(invoice.tax)}</span></div>
            <div className="flex justify-between font-medium text-[14px] text-ink pt-1.5 border-t border-line">
              <span>Total</span><span className="tabular-nums">{fmtAmount(invoice.total)}</span>
            </div>
          </div>

          {invoice.notes && (
            <div className="bg-surface-2 border border-line px-4 py-3 rounded-xl text-[12px] text-ink-2">
              {invoice.notes}
            </div>
          )}

          {/* Cost & profit — the DEAL's costs, with supplier search. Never stored on the
              invoice: `/costs` writes the same three columns the deal-flow pipeline owns,
              so a cost typed against an invoice fights the deal for them and is reverted
              the next time it recomputes. No deal yet → nothing to cost, and no editor. */}
          {dealFlow && (
            <details className="border-t border-line">
              <summary className="py-3 text-[14px] font-medium cursor-pointer">Cost &amp; profit</summary>
              <InvoiceCostSection
              flow={dealFlow}
              invoiceTotal={invoice.total}
              shippingCharged={invoice.shipping_charged}
              onReload={() => api.getDealFlowByInvoice(invoice.id).then(setDealFlow).catch(() => {})}
              />
            </details>
          )}

          {/* Pair the buyer payment to this invoice's deal, then run any refund. */}
          {/* R-438: a change in either panel (a payment, a refund, a resold move, closing it)
              reloads this deal and refreshes the other panel, so neither shows stale figures. */}
          {dealFlow && (
            <details className="border-t border-line">
              <summary className="py-3 text-[14px] font-medium cursor-pointer">Payment matching</summary>
              <ReconciliationPanel flow={dealFlow} reloadKey={moneyRev} onChange={() => {
                onReload();
                setMoneyRev(n => n + 1);
                api.getDealFlowByInvoice(invoice.id).then(setDealFlow).catch(() => {});
              }} />
            </details>
          )}
          {dealFlow && <RefundWorkspace dealFlowId={dealFlow.id} reloadKey={moneyRev}
            onChange={() => { setMoneyRev((n) => n + 1); api.getDealFlowByInvoice(invoice.id).then(setDealFlow).catch(() => {}); }} />}
        </div>

        <div className="sticky bottom-0 bg-surface border-t border-line px-5 py-4 flex flex-wrap items-center gap-2">
          <button className="ui-btn" onClick={()=>api.openInvoicePdf(invoice.id).catch(e=>toast(String(e),"error"))}><ExternalLink size={14}/> Open PDF</button>
          {voided ? <button className="ui-btn" onClick={()=>onVoid(false)}>Restore invoice</button> : <>
            <button className="ui-btn" onClick={onResend}><Send size={14}/> {invoice.sent_at ? "Resend" : "Send"}</button>
            <button className="ui-btn ui-btn-ink" title="Request payment via Stripe" onClick={()=>api.createPaymentRequest(invoice.id).catch(e=>toast(String(e),"error"))}><CreditCard size={14}/> Pay</button>
          </>}
          <details className="relative ml-auto">
            <summary className="ui-ib list-none" aria-label="More invoice actions"><MoreVertical size={16}/></summary>
            <div className="absolute bottom-full mb-2 right-0 w-56 bg-surface border border-line shadow-lg rounded-xl p-1" onClick={e=>e.currentTarget.closest("details")?.removeAttribute("open")}>
              <MenuItem icon={Download} label="Download PDF" onClick={onPdf} />
              {!voided && <>
                <MenuItem icon={Package} label="Pull from warehouse" onClick={()=>setPullOpen(true)} />
                <MenuItem icon={Package} label="Link to a load" onClick={()=>setLinking(true)} />
                <MenuItem icon={XCircle} label="Mark deal fell through" onClick={()=>onVoid(true)} />
              </>}
              <MenuItem icon={Trash2} label="Delete" danger onClick={onDelete} />
            </div>
          </details>
        </div>
        </>}
      </div>
      {pullOpen && (
        <InvoiceWarehousePicker
          existingItems={[]}
          seesCost={seesCost}
          onAdd={handlePullFromWarehouse}
          onClose={() => setPullOpen(false)}
        />
      )}
      {linking && <LinkDeliveryModal invoice={invoice} onClose={() => {
        setLinking(false); setMoneyRev((n) => n + 1);
        api.getDealFlowByInvoice(invoice.id).then(setDealFlow).catch(() => {});
      }} />}
    </>
  );
}
