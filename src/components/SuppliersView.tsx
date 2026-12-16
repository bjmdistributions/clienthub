import { Fragment, ReactNode, useEffect, useMemo, useState } from "react";
import { Archive, ArrowLeft, Download, Package, Upload, Pencil, Plus, Save, Search, Trash2, ArrowUp, ArrowDown, User, CreditCard, CheckCircle2, History, StickyNote, Truck } from "lucide-react";
import { api, Client, DealFlow, Invoice, PartyLink, Supplier, SupplierInput, SupplierPriceEntry, CounterpartyPaymentRow, type PurchaseRow } from "../lib/api";
import { openBuyInDealFlow } from "../lib/buyLoads";
import { fromSupplier, loadResults, loadTotals } from "../lib/purchases";
import { fmtAmount, fmtPhone, localDay } from "../lib/format";
import SupplierDealsList from "./SupplierDealsList";
import StatusPill, { LoadStatus } from "./StatusPill";
import { AddressInput, Button, PageActions, Tabs } from "./ui";
import SupplierLeadsInbox, { LEAD_OPEN_KEY } from "./SupplierLeadsInbox";
import { openColdLead, outreach, type SupplierLink } from "../lib/outreach";
import { ProfileGrid, ProfileCard, Facts, Fact, KpiBand } from "./ProfileLayout";
import PersonPayments from "./PersonPayments";
import PersonPickerModal, { PersonRef } from "./PersonPicker";
import { PartyLinkPanel, StatTile, atMs, dedupeByInvoice } from "./ClientDetailView";
import { toast } from "./Toast";
import { useSubmit } from "../lib/useSubmit";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { parseSupplierRows, type ImportRow } from "../lib/supplierImport";
import SupplierImportModal from "./SupplierImportModal";

const emptyInput: SupplierInput = {
  name: "",
  contact_name: "",
  email: "",
  phone: "",
  address: "",
  payment_method: "",
  payment_details: "",
  payment_terms: "",
  typical_lead_time: "",
  notes: "",
};

const SPEND_RANGES = [
  { label: "Any spend",       min: -Infinity, max: Infinity },
  { label: "None",            min: 0,         max: 0 },
  { label: "$1 to $9.9k",      min: 1,         max: 9999 },
  { label: "$10k to $49.9k",   min: 10000,     max: 49999 },
  { label: "$50k to $199k",    min: 50000,     max: 199999 },
  { label: "$200k+",          min: 200000,    max: Infinity },
];

// Separate ladder from spend: a supplier's profit can be negative, and "None" is a
// meaningful state on its own (7 of 19 suppliers have never been on a completed deal).
const PROFIT_RANGES = [
  { label: "Any profit",      min: -Infinity, max: Infinity },
  { label: "At a loss",       min: -Infinity, max: -0.01 },
  { label: "None",            min: 0,         max: 0 },
  { label: "$1 to $4.9k",      min: 1,         max: 4999 },
  { label: "$5k to $19.9k",    min: 5000,      max: 19999 },
  { label: "$20k+",           min: 20000,     max: Infinity },
];

// These read `last_deal_date`, which is COMPLETED deal flows only — so a supplier wired
// $80,000 last week whose flow is still awaiting goods has no last_deal_date at all. The
// labels used to say "Never used" and "Used in 30 days", which asserted a relationship the
// figure does not measure. Say what is actually counted instead.
const ACTIVITY = [
  { label: "Any time",              days: 0 },
  { label: "Completed in 30 days",  days: 30 },
  { label: "Completed in 90 days",  days: 90 },
  { label: "No completed deals",    days: -1 },
];

type SortKey = "name" | "total_paid" | "total_profit" | "margin" | "deal_count" | "avg_deal_amount" | "last_deal_date" | "last_contact";

const selectCls = "ui-btn max-w-[190px]";

/** Margin only exists once we've recorded revenue on their deals — 0 revenue is "—", not "0%". */
const marginOf = (s: Supplier) => (s.total_revenue > 0 ? (s.total_profit / s.total_revenue) * 100 : null);

/** `deal_flows.completed_at` is a bare `YYYY-MM-DD`, which `new Date()` reads as UTC
 *  midnight — rendered in Central that lands on the *previous* day, so every date on
 *  this screen was one early. Parse date-only strings as local; leave real timestamps
 *  (price history `recorded_at`) to the normal parser. */
const parseDay = (d: string): Date => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(d);
};

const shortDate = (d?: string | null) =>
  d ? parseDay(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "-";

const daysSince = (d?: string | null) =>
  d ? (Date.now() - parseDay(d).getTime()) / 86400000 : Infinity;

export default function SuppliersView() {
  const [suppliers,     setSuppliers]     = useState<Supplier[]>([]);
  const [selected,      setSelected]      = useState<Supplier | null>(null);
  const [editing,       setEditing]       = useState(false);
  const [input,         setInput]         = useState<SupplierInput>(emptyInput);
  const [history,       setHistory]       = useState<SupplierPriceEntry[]>([]);
  const [payments,      setPayments]      = useState<CounterpartyPaymentRow[]>([]);
  // Both sides of the address book, for re-filing a payment under the party it
  // actually belongs to (R-175). Loaded once; failure only costs the picker.
  const [people,        setPeople]        = useState<PersonRef[]>([]);
  const [supplierDeals, setSupplierDeals] = useState<any[]>([]);
  const [query,         setQuery]         = useState("");
  const [filter,        setFilter]        = useState<"all" | "active" | "archived">("active");
  const [spendRange,    setSpendRange]    = useState(0);
  const [profitRange,   setProfitRange]   = useState(0);
  const [activity,      setActivity]      = useState(0);
  const [sortKey,       setSortKey]       = useState<SortKey>("total_paid");
  const [sortAsc,       setSortAsc]       = useState(false);
  const { busy: saving, run: runSave } = useSubmit();
  const [open,          setOpen]          = useState(false);
  // R-642: the Website leads tab (supplier leads from the website form), opened straight on a lead from Notifications.
  const [tab,           setTab]           = useState<"suppliers" | "leads">(() => { try { return localStorage.getItem(LEAD_OPEN_KEY) ? "leads" : "suppliers"; } catch { return "suppliers"; } });
  const [leadWaiting,   setLeadWaiting]   = useState(0);
  // R-643: which suppliers came from Cold calls (Link to supplier or Make supplier there), by supplier id.
  const [fromCold,      setFromCold]      = useState<Map<string, SupplierLink>>(new Map());
  useEffect(() => {
    outreach.supplierLeads().then((r) => setLeadWaiting(r.waiting)).catch(() => {});
    outreach.supplierLinks().then((r) => setFromCold(new Map(r.links.map((x) => [x.supplier_id, x])))).catch(() => {});
    const go = () => { setOpen(false); setTab("leads"); };
    window.addEventListener("supplier-lead-open", go);
    return () => window.removeEventListener("supplier-lead-open", go);
  }, []);

  // ── The party link (R-175) ───────────────────────────────────────────────
  // The buyer side of this panel already ships on the client profile; this is
  // the same component with the supplier config, so a supplier who also buys
  // from us can be linked to their client twin. LINKED, never merged: the two
  // sides render apart, nothing appears twice, and the two are NEVER summed
  // into one profit figure — the single combined number is a position. Buyer
  // tiers stay on the client record; the link is identity, never accounting.
  //
  // Capability-detected exactly like the client side: `get_party_link` is not
  // in every build, and a control that cannot work is worse than no control.
  const [linkSupported, setLinkSupported] = useState(false);
  const [link,          setLink]          = useState<PartyLink | null>(null);
  const [linkedClient,  setLinkedClient]  = useState<Client | null>(null);
  const [linkedInvoices,setLinkedInvoices]= useState<Invoice[]>([]);
  const [linkedFlows,   setLinkedFlows]   = useState<DealFlow[]>([]);
  const [linkedPayments,setLinkedPayments]= useState<CounterpartyPaymentRow[]>([]);
  const [linkPicker,    setLinkPicker]    = useState(false);
  const [linkBusy,      setLinkBusy]      = useState(false);

  const load = async () => setSuppliers(await api.listSuppliers());

  // R-634: suppliers out to a CSV in the template's columns, and back in with a duplicate check before saving.
  const [importing, setImporting] = useState<{ file: string; rows: ImportRow[] } | null>(null);
  const exportSuppliers = async () => {
    const path = await saveDialog({ filters: [{ name: "CSV", extensions: ["csv"] }], defaultPath: `suppliers-${localDay()}.csv` });
    if (!path) return;
    try {
      const n = await api.exportSuppliers(path as string);
      toast(`Exported ${n} supplier${n === 1 ? "" : "s"}`, "success");
    } catch (e) { toast(String(e), "error"); }
  };
  const importSuppliers = async () => {
    const path = await openDialog({ multiple: false, filters: [{ name: "Spreadsheet", extensions: ["csv", "xlsx", "xls"] }] });
    if (!path || Array.isArray(path)) return;
    try {
      const sheet = await api.readLotImportSheet(path);
      const rows = parseSupplierRows(sheet.rows, await api.listSuppliers());
      if (rows.length === 0) { toast("No suppliers were found in that file", "error"); return; }
      setImporting({ file: path.split(/[\\/]/).pop() || path, rows });
    } catch (e) { toast(e instanceof Error ? e.message : String(e), "error"); }
  };
  useEffect(() => {
    // A screen that wants a particular supplier open stashes its id and switches tab,
    // the same handoff Invoices reads (`invoices_open_id`). Cleared on first read.
    let handoff: string | null = null;
    try { handoff = localStorage.getItem("suppliers_open_id"); localStorage.removeItem("suppliers_open_id"); } catch { /* ignore */ }
    api.listSuppliers()
      .then((rows) => {
        setSuppliers(rows);
        const s = handoff ? rows.find((r) => r.id === handoff) : null;
        if (s) openSupplier(s);
      })
      .catch(console.error);
  }, []);
  useEffect(() => {
    Promise.all([api.listClients(), api.listSuppliers()])
      .then(([cs, ss]) => setPeople([
        ...cs.map((c): PersonRef => ({ type: "client", id: c.id, name: c.name })),
        ...ss.filter((x) => !x.archived).map((x): PersonRef => ({ type: "supplier", id: x.id, name: x.name })),
      ]))
      .catch(() => {});
  }, []);

  const inputFrom = (s: Supplier): SupplierInput => ({
    name:              s.name,
    contact_name:      s.contact_name      || "",
    email:             s.email             || "",
    phone:             s.phone             || "",
    address:           s.address           || "",
    payment_method:    s.payment_method    || "",
    payment_details:   s.payment_details   || "",
    payment_terms:     s.payment_terms     || "",
    typical_lead_time: s.typical_lead_time || "",
    notes:             s.notes             || "",
    // Kept as the pieces between commas, so the box shows what was typed; the save trims them.
    more_emails:       (s.more_emails || []).map((m, i) => (i ? " " + m : m)),
    more_phones:       (s.more_phones || []).map((m, i) => (i ? " " + m : m)),
  });

  // Opens the READ view. Editing is a deliberate second step — glancing at a
  // supplier's numbers used to mean sitting inside a form with a Save button.
  const openSupplier = (s: Supplier) => {
    setSelected(s);
    setInput(inputFrom(s));
    setEditing(false);
    setOpen(true);
    setSupplierDeals([]);
    setPayments([]);
    api.getSupplierPriceHistory(s.id).then(setHistory).catch(() => setHistory([]));
    api.getDealsForSupplier(s.id).then(setSupplierDeals).catch(() => setSupplierDeals([]));
    // Bank payments this supplier touches: tagged rows + supplier_payment legs.
    api.counterpartyPayments("supplier", s.id, s.name).then(setPayments).catch(() => setPayments([]));
    setLinkPicker(false);
    setLink(null);
    setLinkedClient(null);
    setLinkedInvoices([]);
    setLinkedFlows([]);
    setLinkedPayments([]);
    loadLink(s);
  };

  // The link, and when there is one the client side's own records. Every fetch
  // is separate on purpose: what they paid us comes from their invoices, what we
  // paid them from this supplier's totals, and the two are never added together.
  const loadLink = async (s: Supplier) => {
    try {
      const l = await api.getPartyLink("supplier", s.id);
      setLinkSupported(true);
      setLink(l);
      if (l) {
        api.getClient(l.linked_id).then(setLinkedClient).catch(() => setLinkedClient(null));
        api.listInvoicesForClient(l.linked_id).then(setLinkedInvoices).catch(() => setLinkedInvoices([]));
        api.listDealFlows()
          .then((all) => setLinkedFlows(dedupeByInvoice(all.filter((f) => f.client_id === l.linked_id))))
          .catch(() => setLinkedFlows([]));
        api.counterpartyPayments("client", l.linked_id, l.linked_name)
          .then(setLinkedPayments).catch(() => setLinkedPayments([]));
      } else {
        setLinkedClient(null);
        setLinkedInvoices([]);
        setLinkedFlows([]);
        setLinkedPayments([]);
      }
    } catch (e) {
      // The command is not in this build yet — offer nothing rather than a dead
      // control. Named, never silent: a bare catch on the client side of this
      // panel hid a wrong command name through eleven published tags.
      console.warn("[party link] linked_party_payments rejected — the panel stays hidden:", e);
      setLinkSupported(false);
    }
  };

  const setLinkedParty = async (p: PersonRef) => {
    if (!selected) return;
    setLinkBusy(true);
    try {
      await api.setPartyLink("supplier", selected.id, p.id);
      setLinkPicker(false);
      await loadLink(selected);
    } catch (e: any) {
      toast(String(e), "error");
    } finally { setLinkBusy(false); }
  };

  const clearLinkedParty = async () => {
    if (!selected) return;
    setLinkBusy(true);
    try {
      await api.setPartyLink("supplier", selected.id, null);
      await loadLink(selected);
    } catch (e: any) {
      toast(String(e), "error");
    } finally { setLinkBusy(false); }
  };

  // Create the missing client record and link it in one step — the company we
  // buy from that has never been entered as a buyer was otherwise a dead end.
  const createAndLink = async (name: string) => {
    if (!selected) return;
    setLinkBusy(true);
    try {
      const c = await api.createClient({ name });
      await api.setPartyLink("supplier", selected.id, c.id);
      setLinkPicker(false);
      toast(`Created ${name} and linked them`);
      setPeople((ps) => [...ps, { type: "client", id: c.id, name }]);
      await loadLink(selected);
    } catch (e: any) {
      toast(String(e), "error");
    } finally { setLinkBusy(false); }
  };

  // Remove a wrong client tag on the linked side. The payment itself stays booked.
  const untagLinkedPayment = async (txnId: string) => {
    if (!link) return;
    try {
      await api.untagBankTxnCounterparty(txnId);
      setLinkedPayments(await api.counterpartyPayments("client", link.linked_id, link.linked_name));
    } catch {}
  };

  // Remove a wrong supplier tag — the payment itself stays booked. Re-fetch so a
  // tag-only row disappears and a deal-linked row merely loses its badge.
  const reloadPayments = async () => {
    if (!selected) return;
    setPayments(await api.counterpartyPayments("supplier", selected.id, selected.name).catch(() => []));
  };

  const untagPayment = async (txnId: string) => {
    if (!selected) return;
    try {
      await api.untagBankTxnCounterparty(txnId);
      const rows = await api.counterpartyPayments("supplier", selected.id, selected.name);
      setPayments(rows);
    } catch {}
  };

  const createNew = () => {
    setSelected(null);
    setInput(emptyInput);
    setHistory([]);
    setSupplierDeals([]);
    setEditing(true);
    setOpen(true);
  };

  const closePanel = () => { setOpen(false); setSelected(null); setEditing(false); };

  const filtered = useMemo(() => {
    const rows = suppliers.filter((s) => {
      if (filter === "active"   && s.archived)  return false;
      if (filter === "archived" && !s.archived) return false;
      if (query) {
        const q = query.toLowerCase();
        // Phone matches on digits alone, so 8155932342 finds (815) 593-2342. It only
        // joins in from 3 digits up - one digit would match nearly every number.
        const qDigits = q.replace(/\D/g, "");
        const text = `${s.name} ${s.contact_name || ""} ${s.email || ""}`.toLowerCase();
        const phoneHit = qDigits.length >= 3 && (s.phone || "").replace(/\D/g, "").includes(qDigits);
        if (!text.includes(q) && !phoneHit) return false;
      }
      const sr = SPEND_RANGES[spendRange];
      if (s.total_paid < sr.min || s.total_paid > sr.max) return false;
      const pr = PROFIT_RANGES[profitRange];
      if (s.total_profit < pr.min || s.total_profit > pr.max) return false;
      const act = ACTIVITY[activity];
      if (act.days === -1 && s.last_deal_date) return false;
      if (act.days > 0 && daysSince(s.last_deal_date) > act.days) return false;
      return true;
    });
    const val = (s: Supplier): number | string => {
      switch (sortKey) {
        case "name":           return s.name.toLowerCase();
        case "margin":         return marginOf(s) ?? -Infinity;
        case "last_deal_date": return s.last_deal_date ? parseDay(s.last_deal_date).getTime() : -Infinity;
        case "last_contact": return s.last_contact ? parseDay(s.last_contact).getTime() : -Infinity;
        default:               return s[sortKey] as number;
      }
    };
    return rows.sort((a, b) => {
      const x = val(a), y = val(b);
      const cmp = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
      return sortAsc ? cmp : -cmp;
    });
  }, [suppliers, filter, query, spendRange, profitRange, activity, sortKey, sortAsc]);

  const totals = useMemo(() => {
    const live = suppliers.filter((s) => !s.archived);
    const spent  = live.reduce((n, s) => n + s.total_paid, 0);
    const profit = live.reduce((n, s) => n + s.total_profit, 0);
    const rev    = live.reduce((n, s) => n + s.total_revenue, 0);
    return { spent, profit, rev, count: live.length, used: live.filter((s) => s.deal_count > 0).length };
  }, [suppliers]);

  // The linked client's side of the panel. Their revenue and our cost are computed
  // from different records and are never netted; the panel prints one combined
  // number and calls it position, which is not profit and which no deal reads.
  // Voided invoices are out: a voided sent invoice is not outstanding and a voided
  // paid one is not revenue.
  const linkedLive = linkedInvoices.filter((i) => !i.voided);
  const linkedOpen = linkedLive
    .filter((i) => i.status === "sent" || i.status === "overdue")
    .reduce((n, i) => n + i.total, 0);
  // total_revenue is the authoritative refund-netted figure from the backend.
  const linkedRevenue = linkedClient?.total_revenue
    ?? linkedLive.filter((i) => i.status === "paid").reduce((n, i) => n + i.total, 0);
  // Deals of the linked client that THIS supplier supplied — the both-ends case
  // the link exists for. Kept legs are excluded, as they are everywhere else.
  const theirDeals = selected
    ? linkedFlows
        .map((flow) => {
          const legs = (flow.supplier_payments || []).filter((sp) => sp.supplier_id === selected.id && !sp.kept);
          const amount = legs.reduce((n, sp) => n + (sp.amount || 0), 0);
          const paidLegs = legs.filter((sp) => sp.paid).reduce((n, sp) => n + (sp.amount || 0), 0);
          return { flow, amount, paid: paidLegs, n: legs.length };
        })
        .filter((d) => d.n > 0)
        .sort((a, b) => atMs(b.flow.created_at) - atMs(a.flow.created_at))
    : [];
  // Nothing may appear twice: a transaction already listed on the supplier side is
  // not repeated under the client side.
  const supplierTxnIds = new Set(payments.map((p) => p.txn_id));
  const linkedPaymentsShown = linkedPayments.filter((p) => !supplierTxnIds.has(p.txn_id));

  const anyFilter = filter !== "active" || !!query || spendRange > 0 || profitRange > 0 || activity > 0;
  const clearFilters = () => {
    setFilter("active"); setQuery(""); setSpendRange(0); setProfitRange(0); setActivity(0);
  };

  const sortBy = (k: SortKey) => {
    if (k === sortKey) { setSortAsc(!sortAsc); return; }
    setSortKey(k);
    setSortAsc(k === "name");   // names read A→Z; every money column reads biggest-first
  };

  const save = async () => {
    if (!input.name.trim()) return;
    await runSave(async () => {
      if (selected) await api.updateSupplier(selected.id, input);
      else          await api.createSupplier(input);
      const rows = await api.listSuppliers();
      setSuppliers(rows);
      if (selected) {
        const fresh = rows.find((r) => r.id === selected.id);
        if (fresh) { setSelected(fresh); setInput(inputFrom(fresh)); }
        setEditing(false);          // back to the profile, not out of the panel
      } else {
        closePanel();
      }
    });
  };

  // Reopen/Delete/payout-toggle inside a breakdown → refresh supplier totals + its deals.
  const reloadDeal = async () => {
    const rows = await api.listSuppliers();
    setSuppliers(rows);
    const fresh = selected ? rows.find((r) => r.id === selected.id) : null;
    if (!fresh) return;
    setSelected(fresh);
    setSupplierDeals(await api.getDealsForSupplier(fresh.id).catch(() => []));
  };

  // R-425: an open supplier is a full page, like a client, not a side drawer over the list.
  if (open) {
    const backToProfile = editing && selected;
    return (
      <div>
        <button
          onClick={backToProfile ? () => { setInput(inputFrom(selected)); setEditing(false); } : closePanel}
          className="flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink mb-5 transition-colors"
        >
          <ArrowLeft size={14} /> {backToProfile ? `Back to ${selected.name}` : "Back to Suppliers"}
        </button>

        {selected && !editing ? (
          <SupplierPage
            s={selected}
            history={history}
            payments={payments}
            deals={supplierDeals}
            onReloadDeals={reloadDeal}
            onEdit={() => setEditing(true)}
            onUntagPayment={untagPayment}
            people={people}
            onPaymentsChanged={reloadPayments}
            fromCold={fromCold.get(selected.id)}
            partyLink={linkSupported ? (
              <PartyLinkPanel
                role="supplier"
                selfName={selected.name}
                link={link}
                linked={linkedClient}
                linkedPayments={linkedPaymentsShown}
                theirDeals={theirDeals}
                theirSide={{
                  revenue: linkedRevenue,
                  open: linkedOpen,
                  invoices: linkedLive.filter((i) => ["sent", "overdue", "paid"].includes(i.status)).length,
                }}
                ourSide={{ cost: selected.total_paid, deals: theirDeals.length, last: selected.last_deal_date || null }}
                position={linkedRevenue - selected.total_paid}
                onOpenPicker={() => setLinkPicker(true)}
                onUnlink={clearLinkedParty}
                onUntagLinked={untagLinkedPayment}
                busy={linkBusy}
              />
            ) : null}
          />
        ) : (
          <div className="max-w-[880px]">
            <div className="px-6 pt-5">
              <h2 className="text-[18px] font-semibold text-ink tracking-tight truncate">
                {selected ? `Editing ${selected.name}` : "New supplier"}
              </h2>
            </div>
            <div className="px-6 py-5 space-y-6">
              <Form input={input} setInput={setInput} />
            </div>
            <div className="sticky bottom-0 bg-surface border-t border-line px-6 py-4 flex items-center gap-2 rounded-b-2xl">
              <button
                onClick={save}
                disabled={saving || !input.name.trim()}
                className="flex-1 flex items-center justify-center gap-1.5 h-10 bg-accent hover:bg-accent-hover text-on-accent rounded-lg text-[13px] font-medium disabled:opacity-50 transition-colors"
              >
                <Save size={14} /> {saving ? "Saving…" : "Save supplier"}
              </button>
              {selected && (
                <>
                  <button
                    onClick={async () => { await api.archiveSupplier(selected.id); await load(); closePanel(); }}
                    className="flex items-center gap-1.5 h-10 px-3 border border-line text-muted hover:bg-surface-2 rounded-lg text-[12px] transition-colors"
                  >
                    <Archive size={13} /> Archive
                  </button>
                  <button
                    onClick={async () => {
                      if (confirm("Permanently delete this supplier?")) {
                        await api.deleteSupplier(selected.id);
                        await load();
                        closePanel();
                      }
                    }}
                    title="Delete supplier"
                    aria-label="Delete supplier"
                    className="flex items-center gap-1.5 h-10 px-3 border border-danger text-danger-ink hover:bg-danger-bg rounded-lg text-[12px] transition-colors"
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {linkPicker && selected && (
          <PersonPickerModal
            title={`Which client is ${selected.name}?`}
            subtitle="Links the two records. Nothing is merged, no money moves, and what they pay us stays revenue."
            only="client"
            people={people}
            candidates={[]}
            current={link ? { type: "client", id: link.linked_id, name: link.linked_name } : null}
            busy={linkBusy}
            onClose={() => setLinkPicker(false)}
            onPick={setLinkedParty}
            onCreate={createAndLink}
            createLabel="Add a new client"
          />
        )}
      </div>
    );
  }

  const tabsEl = (
    <Tabs label="Suppliers" value={tab} onChange={(v) => setTab(v as typeof tab)}
      tabs={[{ id: "suppliers", label: "Suppliers" }, { id: "leads", label: "Website leads", count: leadWaiting > 0 ? leadWaiting : undefined }]} />
  );
  if (tab === "leads") {
    return (
      <div className="space-y-5">
        {tabsEl}
        <SupplierLeadsInbox onCount={setLeadWaiting} />
      </div>
    );
  }

  return (
    <div className="space-y-5">

      {/* Header */}
      <PageActions>
        <Button icon={<Upload size={14} />} onClick={importSuppliers}>Import</Button>
        <Button icon={<Download size={14} />} onClick={exportSuppliers}>Export</Button>
        <Button variant="ink" icon={<Plus size={14} />} onClick={createNew}>New supplier</Button>
      </PageActions>
      {importing && (
        <SupplierImportModal file={importing.file} rows={importing.rows}
          onClose={(added) => { setImporting(null); if (added > 0) load(); }} />
      )}
      {tabsEl}
      <p className="text-[13px] text-muted -mt-1">
        Ranked by what you spend with them and what it earned.
      </p>

      {/* Summary — active suppliers only, so archiving actually changes the picture */}
      <div className="grid grid-cols-2 xl:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr] gap-x-6 gap-y-4 py-1">
        {[
          { label: "Spent with suppliers", value: fmtAmount(totals.spent) },
          { label: "Profit on their stock", value: fmtAmount(totals.profit) },
          { label: "Blended margin", value: totals.rev > 0 ? `${((totals.profit / totals.rev) * 100).toFixed(1)}%` : "-" },
          { label: "Suppliers used", value: `${totals.used} of ${totals.count}` },
        ].map((c, i) => (
          <Fragment key={c.label}>
            {i > 0 && <div className="vsep hidden xl:block" />}
            <div className="min-w-0">
              <div className="ui-label truncate">{c.label}</div>
              <div className="ui-fig mt-1 truncate">{c.value}</div>
            </div>
          </Fragment>
        ))}
      </div>
      <div className="hsep" />

      {/* Search + filters, in the order the columns appear */}
      <div className="flex items-center gap-2 flex-wrap">
        <label className="ui-search flex-1 min-w-[200px]">
          <Search size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search suppliers, contacts, email or phone"
            aria-label="Search suppliers"
          />
        </label>

        <select value={spendRange} onChange={(e) => setSpendRange(Number(e.target.value))} className={selectCls}>
          {SPEND_RANGES.map((r, i) => <option key={i} value={i}>{i === 0 ? r.label : `Spent ${r.label}`}</option>)}
        </select>

        <select value={profitRange} onChange={(e) => setProfitRange(Number(e.target.value))} className={selectCls}>
          {PROFIT_RANGES.map((r, i) => <option key={i} value={i}>{i === 0 ? r.label : `Profit ${r.label}`}</option>)}
        </select>

        <select value={activity} onChange={(e) => setActivity(Number(e.target.value))} className={selectCls}>
          {ACTIVITY.map((a, i) => <option key={i} value={i}>{a.label}</option>)}
        </select>

        <select value={filter} onChange={(e) => setFilter(e.target.value as any)} className={selectCls}>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </select>

        {anyFilter && (
          <button onClick={clearFilters} className="ui-link muted">
            Clear
          </button>
        )}
      </div>

      <div className="ui-note">
        Showing {filtered.length} of {suppliers.length} suppliers
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div className="text-center py-20">
          <Package size={20} className="text-faint mx-auto mb-3" />
          <p className="text-[14px] font-medium text-ink-2">
            {suppliers.length === 0 ? "No suppliers yet" : "No suppliers match these filters"}
          </p>
          {suppliers.length === 0 && (
            <>
              <p className="text-[12px] text-muted mt-1">Add your first supplier to get started</p>
              <Button className="mt-3" icon={<Plus size={14} />} onClick={createNew}>
                Add supplier
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="ui-table ui-table-click min-w-[1040px]">
            <thead>
              <tr>
                <Th label="Supplier"  k="name"             sortKey={sortKey} asc={sortAsc} onSort={sortBy} align="left" />
                <th>Contact</th>
                <Th label="Spent"     k="total_paid"       sortKey={sortKey} asc={sortAsc} onSort={sortBy} />
                <Th label="Profit"    k="total_profit"     sortKey={sortKey} asc={sortAsc} onSort={sortBy} />
                <Th label="Margin"    k="margin"           sortKey={sortKey} asc={sortAsc} onSort={sortBy} />
                <Th label="Deals"     k="deal_count"       sortKey={sortKey} asc={sortAsc} onSort={sortBy} align="center" />
                <Th label="Avg deal"  k="avg_deal_amount"  sortKey={sortKey} asc={sortAsc} onSort={sortBy} />
                <Th label="Last deal" k="last_deal_date"   sortKey={sortKey} asc={sortAsc} onSort={sortBy} align="left" />
                <Th label="Last contact" k="last_contact"  sortKey={sortKey} asc={sortAsc} onSort={sortBy} align="left" />
                <th>Payment</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s) => {
                const m = marginOf(s);
                return (
                  <tr
                    key={s.id}
                    onClick={() => openSupplier(s)}
                  >
                    <td>
                      <div className="text-[14px] font-medium text-ink truncate max-w-[220px]">{s.name}</div>
                      {(s.archived || fromCold.has(s.id)) && (
                        <div className="mt-0.5 flex items-center gap-1 flex-nowrap">
                          {s.archived && <StatusPill tone="warning">Archived</StatusPill>}
                          {fromCold.has(s.id) && <StatusPill tone="neutral">From Cold calls</StatusPill>}
                          {fromCold.get(s.id)?.status === "converted" && !s.archived && <StatusPill tone="success">Converted</StatusPill>}
                        </div>
                      )}
                    </td>
                    <td className="text-muted truncate max-w-[160px]">{s.contact_name || "-"}</td>
                    <td className="r font-medium text-ink">
                      {s.total_paid > 0 ? fmtAmount(s.total_paid) : "-"}
                    </td>
                    <td className={`r font-medium ${
                      s.total_profit < 0 ? "text-danger-ink" : "text-ink"
                    }`}>
                      {s.total_profit !== 0
                        ? <>{s.total_profit < 0 ? "−" : ""}{fmtAmount(Math.abs(s.total_profit))}</>
                        : "-"}
                    </td>
                    <td className="r">
                      {m === null ? (
                        <span className="text-faint">-</span>
                      ) : (
                        <StatusPill tone={m >= 25 ? "success" : m >= 10 ? "warning" : "danger"}>{m.toFixed(1)}%</StatusPill>
                      )}
                    </td>
                    <td className="text-center text-ink-2 tabular-nums">{s.deal_count || "-"}</td>
                    <td className="r text-ink-2">
                      {s.avg_deal_amount > 0 ? fmtAmount(s.avg_deal_amount) : "-"}
                    </td>
                    <td className="text-muted whitespace-nowrap">{shortDate(s.last_deal_date)}</td>
                    <td className="text-muted whitespace-nowrap">
                      {s.last_contact
                        ? `${s.last_contact_kind === "email_out" ? "Out" : "In"} · ${shortDate(s.last_contact)}`
                        : "-"}
                    </td>
                    <td className="text-muted truncate max-w-[140px]">{s.payment_method || "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

    </div>
  );
}

function Th({ label, k, sortKey, asc, onSort, align = "right" }: {
  label: string; k: SortKey; sortKey: SortKey; asc: boolean;
  onSort: (k: SortKey) => void; align?: "left" | "right" | "center";
}) {
  const active = sortKey === k;
  const just = align === "left" ? "justify-start" : align === "center" ? "justify-center" : "justify-end";
  return (
    <th className={align === "left" ? "text-left" : align === "center" ? "text-center" : "text-right"}>
      <button
        onClick={() => onSort(k)}
        className={`inline-flex items-center gap-1 w-full ${just} transition-colors duration-150 ${active ? "text-ink" : "text-muted hover:text-ink"}`}
      >
        {label}
        {active && (asc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </button>
    </th>
  );
}

function SupplierPage({ s, history, payments, deals, onReloadDeals, onEdit, onUntagPayment, people, onPaymentsChanged, partyLink, fromCold }: {
  s: Supplier; history: SupplierPriceEntry[]; payments: CounterpartyPaymentRow[];
  deals: any[]; onReloadDeals: () => Promise<void>; onEdit: () => void;
  onUntagPayment: (txnId: string) => void;
  people: PersonRef[]; onPaymentsChanged: () => void;
  /** The dual-role party link, rendered beside this supplier's own payments so the
   *  two sides sit together and stay visibly apart. Null when the build has no
   *  `get_party_link`. */
  partyLink?: ReactNode;
  /** R-643: the Cold calls warehouse this supplier came from, if any. */
  fromCold?: SupplierLink;
}) {
  const m = marginOf(s);
  const initials = s.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const terms = ([
    ["Method", s.payment_method],
    ["Terms", s.payment_terms],
    ["Lead time", s.typical_lead_time],
    ["Details", s.payment_details],
  ] as [string, string | null | undefined][]).filter(([, v]) => v && v.trim());
  return (
    <>
      {/* Identity */}
      <div className="pb-6 border-b border-line">
        <div className="cd-head flex items-start justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0">
            <div className="w-12 h-12 rounded-full bg-surface-3 text-ink-2 flex items-center justify-center text-[16px] font-bold flex-shrink-0">{initials}</div>
            <div className="min-w-0">
              <h2 className="text-[20px] font-bold text-ink truncate">{s.name}</h2>
              <div className="flex items-center gap-x-3 gap-y-0.5 mt-1 flex-wrap text-[13px] text-muted">
                <span className="inline-flex items-center gap-1.5"><User size={14} /> <span className={s.contact_name ? "text-ink-2 font-medium" : "text-faint"}>{s.contact_name || "No contact name"}</span></span>
                {s.payment_method && <span className="inline-flex items-center gap-1.5"><CreditCard size={14} /> {s.payment_method}</span>}
              </div>
              <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                {m !== null && (
                  <StatusPill className={m >= 25 ? "bg-success-bg text-success-ink border-success/25" : m >= 10 ? "bg-warning-bg text-warning-ink border-warning/30" : "bg-danger-bg text-danger-ink border-danger-ink/20"}>
                    {m.toFixed(1)}% margin
                  </StatusPill>
                )}
                {s.archived && <StatusPill tone="warning">Archived</StatusPill>}
                {fromCold && (
                  <button onClick={() => openColdLead(fromCold.lead_id)} title={`Open ${fromCold.company} in Cold calls`} className="rounded-full hover:opacity-80 transition-opacity duration-150">
                    <StatusPill tone="neutral">From Cold calls{fromCold.list ? `, ${fromCold.list}` : ""}</StatusPill>
                  </button>
                )}
                {fromCold?.status === "converted" && <StatusPill tone="success">Converted</StatusPill>}
              </div>
            </div>
          </div>
          <div className="cd-actions flex items-center justify-end gap-1.5 flex-wrap flex-shrink-0">
            <button
              onClick={onEdit}
              className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-line text-ink-2 text-[12px] font-medium hover:bg-surface-2 hover:border-line-3 transition-colors"
            >
              <Pencil size={13} /> Edit
            </button>
          </div>
        </div>
      </div>

      {/* Money first, every figure in one band */}
      <div className="mt-4">
        <KpiBand cols={7}>
          <StatTile label="Spent with them" value={s.total_paid > 0 ? fmtAmount(s.total_paid) : "-"} tone="ink" />
          <StatTile label="Profit on their stock"
            value={s.total_profit !== 0 ? `${s.total_profit < 0 ? "−" : ""}${fmtAmount(Math.abs(s.total_profit))}` : "-"}
            tone={s.total_profit < 0 ? "danger" : s.total_profit > 0 ? "success" : "muted"} />
          <StatTile label="Margin" value={m === null ? "-" : `${m.toFixed(1)}%`} tone={m === null ? "muted" : "ink"} />
          <StatTile label="Deals" value={String(s.deal_count)} tone="ink" />
          <StatTile label="Avg deal" value={s.avg_deal_amount > 0 ? fmtAmount(s.avg_deal_amount) : "-"} tone="ink" />
          <StatTile label="Last deal" value={shortDate(s.last_deal_date)} tone="muted" />
          <StatTile label="Last contact" tone="muted"
            value={s.last_contact ? `${s.last_contact_kind === "email_out" ? "Out" : "In"} · ${shortDate(s.last_contact)}` : "-"} />
        </KpiBand>
      </div>

      {/* The deals, full width: their columns need the room */}
      <div className="mt-4">
        <ProfileCard title="Completed deals" icon={<CheckCircle2 size={15} className="text-muted" />}
          right={<span className="text-[12px] text-muted tabular-nums flex-shrink-0">{deals.length} deal{deals.length === 1 ? "" : "s"}</span>}>
          <SupplierDealsList deals={deals} onReload={onReloadDeals} />
        </ProfileCard>
      </div>

      <SupplierLoads s={s} />

      <div className="mt-4">
        <ProfileGrid
          main={<>
            {/* Bank payments this supplier touches — tagged rows plus supplier legs on
                deals. THREE groups, never merged (R-156 W1-d, R-157/F2): booked to a deal
                that names them, which that deal already counts; booked to a deal that
                does not, which counts on that deal and not here at all; and tagged to
                them only, which no deal counts. The middle group is why the split is
                three and not two — one $279,500 supplier wire in this ledger is split
                across deals belonging to four different clients. */}
            {/* PersonPayments carries its own "Bank payments" heading, so the card adds none. */}
            <section className="min-w-0">
              <PersonPayments
                person={{ type: "supplier", id: s.id, name: s.name }}
                payments={payments}
                onUntag={onUntagPayment}
                people={people}
                onChanged={onPaymentsChanged}
              />
            </section>

            {partyLink}

            {history.length > 0 && (
              <ProfileCard title="Price history" icon={<History size={14} className="text-muted" />}>
                <div className="border border-line rounded-lg divide-y divide-line-2 overflow-hidden">
                  {history.map((h) => (
                    <div key={h.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-[12.5px] text-ink-2 truncate">{h.item_description}</div>
                        <div className="text-[11px] text-muted tabular-nums">
                          {shortDate(h.recorded_at)}{h.quantity ? ` · Qty ${h.quantity}` : ""}
                        </div>
                      </div>
                      <div className="text-[12.5px] font-medium text-ink tabular-nums flex-shrink-0">{fmtAmount(h.price)}</div>
                    </div>
                  ))}
                </div>
              </ProfileCard>
            )}
          </>}
          side={<>
            <ProfileCard title="Contact" icon={<User size={14} className="text-muted" />}>
              <Facts>
                <Fact label="Name">{s.contact_name || <span className="text-faint">None on file</span>}</Fact>
                <Fact label="Phone">{s.phone ? <a href={`tel:${s.phone}`} className="text-accent hover:text-accent-hover">{fmtPhone(s.phone)}</a> : <span className="text-faint">No phone</span>}</Fact>
                <Fact label="Email">{s.email ? <a href={`mailto:${s.email}`} className="text-accent hover:text-accent-hover break-all">{s.email}</a> : <span className="text-faint">No email</span>}</Fact>
                {(s.more_phones || []).map((p) => <Fact key={p} label="Other phone"><a href={`tel:${p}`} className="text-accent hover:text-accent-hover">{fmtPhone(p)}</a></Fact>)}
                {(s.more_emails || []).map((m) => <Fact key={m} label="Other email"><a href={`mailto:${m}`} className="text-accent hover:text-accent-hover break-all">{m}</a></Fact>)}
                <Fact label="Address">{s.address || <span className="text-faint">No address</span>}</Fact>
              </Facts>
            </ProfileCard>

            <ProfileCard title="Payment and logistics" icon={<Truck size={14} className="text-muted" />}>
              {terms.length > 0
                ? <Facts>{terms.map(([l, v]) => <Fact key={l} label={l}>{v}</Fact>)}</Facts>
                : <p className="text-[12.5px] text-muted">No terms on file. <button onClick={onEdit} className="text-accent hover:text-accent-hover font-medium">Add them</button></p>}
            </ProfileCard>

            {s.notes && (
              <ProfileCard title="Notes" icon={<StickyNote size={14} className="text-muted" />}>
                <div className="text-[13px] text-ink-2 whitespace-pre-wrap leading-relaxed">{s.notes}</div>
              </ProfileCard>
            )}
          </>}
        />
      </div>
    </>
  );
}

/** R-715: the loads bought from this supplier (Warehouse, Loads), and for each one marked sold out what it made. Nothing shows
 *  until they have a load. */
function SupplierLoads({ s }: { s: Supplier }) {
  const [rows, setRows] = useState<PurchaseRow[]>([]);
  const { id, name } = s;
  useEffect(() => {
    let gone = false;
    api.listWarehouseBuys().then((v) => { if (!gone) setRows((v.purchases ?? []).filter((p) => fromSupplier(p, { id, name }))); }).catch(() => {});
    return () => { gone = true; };
  }, [id, name]);
  if (rows.length === 0) return null;
  const done = loadResults(rows);
  const made = new Map(done.map((x) => [x.id, x]));
  const t = loadTotals(done);
  return (
    <div className="mt-4">
      <ProfileCard title="Loads bought from them" icon={<Package size={15} className="text-muted" />}
        right={<span className="text-[12px] text-muted tabular-nums flex-shrink-0">
          {rows.length} {rows.length === 1 ? "load" : "loads"}{t.loads > 0 ? `, ${t.loads} sold out, made ${t.made < 0 ? "−" : ""}${fmtAmount(Math.abs(t.made))}${t.margin === null ? "" : ` (${(t.margin * 100).toFixed(1)}%)`}` : ""}
        </span>}>
        <div className="border border-line rounded-lg divide-y divide-line-2 overflow-hidden">
          {rows.map((p) => {
            const x = made.get(p.id);
            return (
              <button key={p.id} type="button" onClick={() => openBuyInDealFlow(p.id)} title="Open this load"
                className="w-full text-left flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-surface-2 transition-colors">
                <div className="min-w-0">
                  <div className="text-[12.5px] text-ink-2 truncate">{p.buy.invoice_no ? `Invoice ${p.buy.invoice_no}` : p.name}</div>
                  <div className="text-[11px] text-muted tabular-nums">
                    {Math.round(p.rollup.bought).toLocaleString("en-US")} units, paid {fmtAmount(p.rollup.load_cost)}
                    {x ? `, sold for ${fmtAmount(x.sales)}` : `, ${Math.round(Math.max(0, p.rollup.left)).toLocaleString("en-US")} left`}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {x && <span className={`text-[12.5px] font-medium tabular-nums ${x.made < 0 ? "text-danger-ink" : "text-success-ink"}`}>{x.made < 0 ? "−" : ""}{fmtAmount(Math.abs(x.made))}</span>}
                  <LoadStatus r={p.rollup} />
                </div>
              </button>
            );
          })}
        </div>
      </ProfileCard>
    </div>
  );
}

function Form({ input, setInput }: { input: SupplierInput; setInput: (i: SupplierInput) => void }) {
  return (
    <>
      <div className="space-y-3">
        <p className="text-[12.5px] font-medium text-muted">Supplier info</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Supplier name *">
            <input value={input.name} onChange={(e) => setInput({ ...input, name: e.target.value })} className="field-input" />
          </Field>
          <Field label="Contact name">
            <input value={input.contact_name || ""} onChange={(e) => setInput({ ...input, contact_name: e.target.value })} className="field-input" placeholder="e.g. John Smith" />
          </Field>
          <Field label="Email">
            <input type="email" value={input.email || ""} onChange={(e) => setInput({ ...input, email: e.target.value })} className="field-input" />
          </Field>
          <Field label="Phone">
            <input type="tel" value={input.phone || ""} onChange={(e) => setInput({ ...input, phone: e.target.value })} className="field-input" />
          </Field>
          <Field label="Other emails">
            <input value={(input.more_emails || []).join(",")} onChange={(e) => setInput({ ...input, more_emails: e.target.value.split(",") })} className="field-input" placeholder="More than one, with a comma between" />
          </Field>
          <Field label="Other phones">
            <input value={(input.more_phones || []).join(",")} onChange={(e) => setInput({ ...input, more_phones: e.target.value.split(",") })} className="field-input" placeholder="More than one, with a comma between" />
          </Field>
        </div>
        <Field label="Address">
          <AddressInput value={input.address || ""} onChange={(v) => setInput({ ...input, address: v })} className="field-input" placeholder="Street, city, state ZIP" />
        </Field>
      </div>

      <div className="space-y-3">
        <p className="text-[12.5px] font-medium text-muted">Payment</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Payment method">
            <input value={input.payment_method || ""} onChange={(e) => setInput({ ...input, payment_method: e.target.value })} className="field-input" placeholder="e.g. Bank Transfer" />
          </Field>
          <Field label="Payment terms">
            <input value={input.payment_terms || ""} onChange={(e) => setInput({ ...input, payment_terms: e.target.value })} className="field-input" placeholder="e.g. Net 30" />
          </Field>
        </div>
        <Field label="Payment details">
          <textarea value={input.payment_details || ""} onChange={(e) => setInput({ ...input, payment_details: e.target.value })} rows={3} className="field-input resize-none" placeholder="Bank account, routing, etc." />
        </Field>
      </div>

      <div className="space-y-3">
        <p className="text-[12.5px] font-medium text-muted">Logistics</p>
        <Field label="Typical lead time">
          <input value={input.typical_lead_time || ""} onChange={(e) => setInput({ ...input, typical_lead_time: e.target.value })} className="field-input" placeholder="e.g. 3-5 business days" />
        </Field>
        <Field label="Notes">
          <textarea value={input.notes || ""} onChange={(e) => setInput({ ...input, notes: e.target.value })} rows={3} className="field-input resize-none" />
        </Field>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[11px] text-muted mb-1">{label}</span>
      {children}
    </label>
  );
}
