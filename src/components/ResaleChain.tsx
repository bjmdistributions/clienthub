// R-757: a deal resold to another client, and the chain of deals that makes.
//
// Jack, 2026-12-09: "can we create a separate view for when i resell a deal to another client? This would link them
// visually in deal flow to ensure it properly tracks all the correct numbers." His answers (vault
// requests/R-757-resale-chain): the refund to the earlier buyer is typed per resale; units can be split, by ticking
// invoice rows or typing units, and the cost follows the units; a chain can be any length; it stays open while a
// refund is owed, and Mark complete cancels what is still owed and closes the deals.
//
// The numbers come from `resale_core` (the same file on the desktop and the server); this only shows them.
import { ArrowDown, ArrowRight, ChevronRight, RotateCcw, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, Client, DealAllocation, DealFlow, ResaleChain, ResaleChainLink, ResaleInfo } from "../lib/api";
import { fmtAmount, localDay, parseAmount, primarySupplierLabel } from "../lib/format";
import StatusPill from "./StatusPill";
import { toast } from "./Toast";

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmtUnits = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US");
const errText = (e: unknown) => (typeof e === "string" ? e : (e as any)?.message || String(e));

/** Ask Deal Flow to jump to the inline chain a deal is part of (DealFlowView listens). */
export function openResaleChain(dealFlowId: string) {
  window.dispatchEvent(new CustomEvent("open-resale-chain", { detail: dealFlowId }));
}
/** Ask Deal Flow to open the resell panel for a deal. */
export function openResell(dealFlowId: string) {
  window.dispatchEvent(new CustomEvent("open-resell", { detail: dealFlowId }));
}

export type ChainReconFlags = {
  has_financials?: boolean;
  buyer_missing?: boolean;
  supplier_missing?: boolean;
  buyer_paid_paired?: boolean;
  supplier_paid_paired?: boolean;
};

export type ChainJumpSection = "supplier" | "link" | "refund";

function Shell({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={`bg-surface border border-line rounded-2xl shadow-2xl w-full ${wide ? "max-w-5xl h-[92vh]" : "max-w-xl max-h-[92vh]"} overflow-hidden flex flex-col`}>
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3 border-b border-line">
          <h2 className="text-[16px] font-semibold text-ink min-w-0">{title}</h2>
          <button onClick={onClose} title="Close" className="text-muted hover:text-ink-2 p-1 rounded-lg hover:bg-surface-3 flex-shrink-0"><X size={16} /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4 flex-1">{children}</div>
      </div>
    </div>
  );
}

function Line({ label, note, value, tone, strong }: { label: string; note?: string; value: number; tone?: "neg"; strong?: boolean }) {
  return (
    <div className={`flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 border-t border-line text-[13px] ${strong ? "font-medium" : ""}`}>
      <span className="flex-1 basis-40 min-w-0 text-ink-2">{label}{note && <span className="block text-[12px] text-muted font-normal">{note}</span>}</span>
      <span className={`tabular-nums whitespace-nowrap ${tone === "neg" ? "text-danger-ink" : value < -0.005 && strong ? "text-danger-ink" : "text-ink"}`}>{fmtAmount(value)}</span>
    </div>
  );
}

function chainStatusPill(done: boolean, owed: number) {
  if (done) return <StatusPill tone="success">Complete</StatusPill>;
  if (owed > 0.005) return <StatusPill tone="warning">Open · {fmtAmount(owed)} refund owed</StatusPill>;
  return <StatusPill tone="neutral">Ready to complete</StatusPill>;
}

type MoneyStep = {
  key: string;
  label: string;
  sub?: string;
  amount: number;
  dir: "in" | "out" | "net";
  status: string;
  tone: "success" | "warning" | "danger" | "neutral";
  onClick?: () => void;
};

// ── Inline Resale Chain Group (combined with Deal Flow) ─────────────────────────────────────────

export function ResaleChainGroup({
  chain,
  defaultOpen = true,
  forceExpanded = false,
  refreshKey = 0,
  recon = {},
  refundMap = {},
  onReload,
  onJumpDeal,
  renderDeal,
}: {
  chain: DealFlow[];
  defaultOpen?: boolean;
  forceExpanded?: boolean;
  refreshKey?: number;
  recon?: Record<string, ChainReconFlags | undefined>;
  refundMap?: Record<string, { refund_owed: number; refunded: number; remaining: number; done?: boolean } | undefined>;
  onReload: () => void;
  onJumpDeal: (dealId: string, section: ChainJumpSection) => void;
  renderDeal: (flow: DealFlow, index: number, roleLabel: string) => ReactNode;
}) {
  const rootId = chain[0]?.id;
  const [open, setOpen] = useState(defaultOpen);
  const [data, setData] = useState<ResaleChain | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (forceExpanded) setOpen(true); }, [forceExpanded]);

  const loadChain = () => {
    if (!rootId) return;
    api.resaleChain(rootId).then((res) => { setData(res); setErr(null); }).catch((e) => setErr(errText(e)));
  };
  useEffect(() => { loadChain(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [rootId, refreshKey]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); loadChain(); onReload(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const flowById = useMemo(() => new Map(chain.map((f) => [f.id, f])), [chain]);
  const done = data ? data.status === "complete" : chain.every((f) => { try { return !!JSON.parse(f.metadata || "{}").resale_chain?.complete_at; } catch { return false; } });
  const owed = data ? data.totals.owed_left : chain.reduce((s, f) => s + (refundMap[f.id]?.remaining ?? 0), 0);
  const linksSorted = useMemo(() => [...(data?.links ?? [])].sort((a, b) => a.at.localeCompare(b.at)), [data]);
  const lastLink = linksSorted[linksSorted.length - 1];
  const leaves = useMemo(() => {
    if (!data) return chain.length ? [chain[chain.length - 1].id] : [];
    return data.deals.filter((d) => !data.links.some((l) => l.from_id === d.id)).map((d) => d.id);
  }, [data, chain]);

  const linkTo = (dealId: string): ResaleChainLink | undefined => data?.links.find((l) => l.to_id === dealId);

  const markComplete = () => {
    if (!rootId) return;
    const msg = owed > 0.005
      ? `Mark the chain complete? ${fmtAmount(owed)} of refund is still owed. It will be cancelled: each refund counts as what you paid, and the earlier deal keeps the rest as revenue. Each deal not complete yet is completed.`
      : "Mark the chain complete? Every refund is paid. Each deal not complete yet is completed.";
    if (!confirm(msg)) return;
    run(async () => {
      const r = await api.completeResaleChain(rootId);
      toast(r.notes.length ? `Chain complete. ${r.notes.join(" ")}` : "Chain complete", r.notes.length ? "error" : "success");
    });
  };

  const undoLast = () => {
    if (!lastLink || !data) return;
    const from = data.deals.find((d) => d.id === lastLink.from_id);
    if (!confirm(`Undo the resale to ${lastLink.to_client || lastLink.to_invoice || "the other deal"}? The units and their ${fmtAmount(lastLink.amount)} of cost go back to ${from?.invoice_number || "the earlier deal"}${lastLink.refund ? `, and the ${fmtAmount(lastLink.refund)} refund it added comes off` : ""}. The new deal's invoice stays; archive it on its own if it is not needed.`)) return;
    run(async () => { await api.undoResoldCost(lastLink.from_id, lastLink.to_id, lastLink.at); toast("Resale undone"); });
  };

  // Build the step-by-step money flow: Supplier -> Sales -> Refunds -> Net profit
  const steps: MoneyStep[] = useMemo(() => {
    if (!data) return [];
    const out: MoneyStep[] = [];
    const t = data.totals;
    const rootFlow = flowById.get(data.deals[0]?.id);
    const supName = rootFlow ? primarySupplierLabel(rootFlow.supplier_payments) : null;
    const anySupMissing = data.deals.some((d) => recon[d.id]?.supplier_missing);
    const anySupLinked = data.deals.some((d) => recon[d.id]?.supplier_paid_paired || (recon[d.id]?.has_financials && !recon[d.id]?.supplier_missing));
    const supTargetId = data.deals.find((d) => recon[d.id]?.supplier_missing)?.id || data.deals[0]?.id;

    // 1. Supplier cost (counted once)
    out.push({
      key: "supplier",
      label: supName ? `Supplier · ${supName}` : "Supplier cost",
      sub: data.checks.units_start > 0 ? `${fmtUnits(data.checks.units_start)} units` : undefined,
      amount: t.cost,
      dir: "out",
      status: t.cost <= 0.005 ? "Needs cost" : anySupMissing ? "Not linked" : anySupLinked ? "Linked" : "Entered",
      tone: t.cost <= 0.005 || anySupMissing ? "warning" : anySupLinked ? "success" : "neutral",
      onClick: supTargetId ? () => onJumpDeal(supTargetId, t.cost <= 0.005 ? "supplier" : "link") : undefined,
    });

    // 2. Each sale in the chain
    data.deals.forEach((d, idx) => {
      const f = flowById.get(d.id);
      const rc = recon[d.id];
      const buyerLinked = !!rc?.buyer_paid_paired || (!!rc?.has_financials && !rc?.buyer_missing);
      const buyerMarkedPaid = f ? (f.stage === "payment_received" || f.stage === "supplier_paid" || f.stage === "complete" || (f.payment_received_amount ?? 0) > 0.005) : d.stage === "complete";
      const status = buyerLinked ? "Paid · linked" : buyerMarkedPaid ? (rc?.buyer_missing ? "Paid · not linked" : "Paid") : "Unpaid";
      const tone: MoneyStep["tone"] = buyerLinked ? "success" : buyerMarkedPaid && !rc?.buyer_missing ? "success" : "warning";
      out.push({
        key: `sale-${d.id}`,
        label: `${idx + 1}. ${d.client_name || d.invoice_number}`,
        sub: `${d.invoice_number}${d.units > 0 ? ` · ${fmtUnits(d.units)}u` : ""}`,
        amount: d.sale,
        dir: "in",
        status,
        tone,
        onClick: () => onJumpDeal(d.id, "link"),
      });
    });

    // 3. Refunds out
    data.deals.filter((d) => d.refund > 0.005 || d.owed_cancelled > 0.005).forEach((d) => {
      const status = d.owed_left > 0.005
        ? `${fmtAmount(d.refunded)} paid · ${fmtAmount(d.owed_left)} owed`
        : d.owed_cancelled > 0.005
          ? `${fmtAmount(d.refunded)} paid · ${fmtAmount(d.owed_cancelled)} cancelled`
          : "Paid";
      out.push({
        key: `refund-${d.id}`,
        label: `Refund → ${d.client_name || d.invoice_number}`,
        sub: d.invoice_number,
        amount: d.refund,
        dir: "out",
        status,
        tone: d.owed_left > 0.005 ? "warning" : "success",
        onClick: () => onJumpDeal(d.id, "refund"),
      });
    });

    // 4. Net profit
    out.push({
      key: "net",
      label: "Chain profit",
      sub: `vs ${fmtAmount(t.first_alone)} first sale`,
      amount: t.profit,
      dir: "net",
      status: done ? "Final" : "Projected",
      tone: t.profit >= 0 ? "success" : "danger",
    });

    return out;
  }, [data, flowById, recon, done, onJumpDeal]);

  const routeTitle = chain.map((f) => f.client_name || f.invoice_number || "Deal").join(" → ");

  return (
    <div id={`resale-chain-${rootId}`} className="rounded-2xl border border-line bg-surface-2/40 mb-3 last:mb-0 overflow-hidden">
      {/* Chain Header */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3 bg-surface border-b border-line">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="flex items-center gap-2 min-w-0 flex-1 basis-52 text-left">
          <ChevronRight size={16} className={`flex-shrink-0 text-muted transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
          <span className="text-[14px] font-semibold text-ink truncate">{routeTitle}</span>
          <span className="text-[12px] text-muted flex-shrink-0">· {chain.length} deals</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {chainStatusPill(done, owed)}
          {data && (
            <span className={`text-[13px] font-semibold tabular-nums whitespace-nowrap ${data.totals.profit >= 0 ? "text-success-ink" : "text-danger-ink"}`}
              title="Net profit across the whole chain">
              {data.totals.profit < 0 ? "−" : "+"}{fmtAmount(Math.abs(data.totals.profit))}
            </span>
          )}
          {!done && lastLink && (
            <button type="button" onClick={undoLast} disabled={busy}
              className="ui-btn ui-btn-sm !border-transparent text-muted hover:text-ink" title="Undo the most recent resale in this chain">
              <Undo2 size={13} /> Undo resale
            </button>
          )}
          {done ? (
            <button type="button" onClick={() => run(async () => { await api.reopenResaleChain(rootId); toast("Chain reopened"); })} disabled={busy}
              className="ui-btn ui-btn-sm">
              Reopen
            </button>
          ) : (
            <button type="button" onClick={markComplete} disabled={busy || chain.length < 2}
              className="ui-btn ui-btn-sm ui-btn-ink">
              Mark chain complete
            </button>
          )}
        </div>
      </div>

      {open && (
        <div className="p-3 space-y-3">
          {/* Step-by-step Money Flow Strip */}
          {steps.length > 0 ? (
            <div className="flex items-stretch gap-1.5 overflow-x-auto pb-1">
              {steps.map((s, i) => {
                const amtColor = s.dir === "in" ? "text-success-ink"
                  : s.dir === "out" ? "text-danger-ink"
                  : s.amount >= 0 ? "text-success-ink" : "text-danger-ink";
                const statusColor = s.tone === "success" ? "text-success-ink"
                  : s.tone === "warning" ? "text-warning-ink"
                  : s.tone === "danger" ? "text-danger-ink" : "text-muted";
                const prefix = s.dir === "in" ? "+" : s.dir === "out" ? "−" : s.amount < 0 ? "−" : "+";
                const body = (
                  <>
                    <div className="text-[11.5px] font-medium text-ink-2 truncate">{s.label}</div>
                    <div className={`text-[14px] font-semibold tabular-nums mt-0.5 ${amtColor}`}>
                      {prefix}{fmtAmount(Math.abs(s.amount))}
                    </div>
                    <div className={`text-[11px] truncate mt-0.5 ${statusColor}`}>{s.status}</div>
                    {s.sub && <div className="text-[10.5px] text-muted truncate">{s.sub}</div>}
                  </>
                );
                return (
                  <div key={s.key} className="flex items-center gap-1.5 flex-shrink-0">
                    {i > 0 && <ArrowRight size={13} className="text-faint flex-shrink-0" />}
                    {s.onClick ? (
                      <button type="button" onClick={s.onClick}
                        title="Open this step on its deal card"
                        className="text-left rounded-xl border border-line bg-surface hover:bg-surface-2 hover:border-line-3 transition-colors duration-150 px-3 py-2 min-w-[148px] max-w-[200px]">
                        {body}
                      </button>
                    ) : (
                      <div className="rounded-xl border border-line bg-surface px-3 py-2 min-w-[148px] max-w-[200px]">
                        {body}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : err ? (
            <div className="text-[12.5px] text-danger-ink px-1">{err}</div>
          ) : (
            <div className="h-[72px] rounded-xl bg-surface animate-pulse border border-line" />
          )}

          {/* Stacked interactive Deal Flow cards in chain order */}
          <div>
            {chain.map((f, idx) => {
              const link = idx > 0 ? linkTo(f.id) : undefined;
              const roleLabel = idx === 0 ? "First sale" : `Resale ${idx}`;
              const isLeaf = leaves.includes(f.id);
              return (
                <div key={f.id}>
                  {idx > 0 && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 py-1.5 text-[12px] text-muted">
                      <ArrowDown size={13} className="text-faint flex-shrink-0" />
                      <span>
                        {link?.units != null ? `${fmtUnits(link.units)} units resold` : "Resold"}
                        {link?.from_invoice ? ` from ${link.from_invoice}` : ""}
                        {link && link.amount > 0.005 ? ` · ${fmtAmount(link.amount)} cost moved` : ""}
                        {link && (link.refund ?? 0) > 0.005 ? ` · ${fmtAmount(link.refund!)} refund` : ""}
                      </span>
                    </div>
                  )}
                  {renderDeal(f, idx, roleLabel)}
                  {!done && isLeaf && idx === chain.length - 1 && (
                    <div className="flex justify-end pt-1">
                      <button type="button" onClick={() => openResell(f.id)}
                        className="ui-btn ui-btn-sm !border-transparent text-muted hover:text-ink">
                        <RotateCcw size={13} /> Resell to another client
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Resell to another client ────────────────────────────────────────────────────────────────────

export function ResellPanel({ fromId, onClose, onDone }: { fromId: string; onClose: () => void; onDone: (fromId: string) => void }) {
  const [info, setInfo] = useState<ResaleInfo | null>(null);
  const [links, setLinks] = useState<DealAllocation[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [deals, setDeals] = useState<DealFlow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticks, setTicks] = useState<boolean[]>([]);
  const [unitsTxt, setUnitsTxt] = useState("");
  const [unitsTyped, setUnitsTyped] = useState(false);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [clientQ, setClientQ] = useState("");
  const [client, setClient] = useState<Client | null>(null);
  const [priceTxt, setPriceTxt] = useState("");
  const [dealQ, setDealQ] = useState("");
  const [toDeal, setToDeal] = useState<DealFlow | null>(null);
  const [refundTxt, setRefundTxt] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    Promise.all([api.resaleInfo(fromId), api.dealAllocations(fromId), api.listClients(), api.listDealFlows()])
      .then(([i, a, cl, df]) => {
        setInfo(i); setTicks(i.rows.map(() => false));
        setLinks((a || []).filter((x) => x.role === "supplier_payment"));
        setClients(cl || []); setDeals((df || []).filter((d) => d.id !== fromId));
      })
      .catch((e) => setErr(errText(e)));
  }, [fromId]);

  const tickedRows = info ? info.rows.filter((_, k) => ticks[k]) : [];
  const units = unitsTyped ? parseAmount(unitsTxt, 0) : tickedRows.reduce((s, r) => s + (r.unit ? r.qty : 0), 0);
  const available = info?.units_available ?? 0;
  const amount = !info || !(units > 0) ? 0 : Math.abs(units - available) < 1e-9 ? info.goods : r2(Math.min(units * info.unit_cost, info.goods));
  const paidFor = !info || !(units > 0) ? 0
    : !unitsTyped && tickedRows.length ? r2(tickedRows.reduce((s, r) => s + r.amount, 0))
    : info.units > 0 ? r2(units * info.sale / info.units) : 0;
  const price = parseAmount(priceTxt, 0);
  const refundSet = refundTxt.trim() !== "";
  const refund = parseAmount(refundTxt, 0);
  const newSale = mode === "new" ? r2(units * price) : (toDeal ? (toDeal.gross_revenue > 0 ? toDeal.gross_revenue : toDeal.invoice_total) : 0);
  // R-443: the part of the cost the bank paid moves with the supplier payments ticked.
  const linked = links.reduce((s, a) => s + a.amount, 0);
  const bankPart = info ? Math.max(0, r2(amount - Math.max(0, info.goods - linked))) : 0;
  const tickedTotal = r2(links.filter((a) => picked.includes(a.id)).reduce((s, a) => s + a.amount, 0));
  const linksOk = !(bankPart > 0.005) || tickedTotal >= bankPart - 0.005;

  const clientMatches = useMemo(() => {
    const q = clientQ.trim().toLowerCase();
    return q ? clients.filter((c) => `${c.name} ${c.company || ""}`.toLowerCase().includes(q)).slice(0, 6) : [];
  }, [clientQ, clients]);
  const dealMatches = useMemo(() => {
    const q = dealQ.trim().toLowerCase();
    return deals.filter((d) => !q || `${d.invoice_number || ""} ${d.client_name || ""} ${d.name || ""}`.toLowerCase().includes(q)).slice(0, 6);
  }, [dealQ, deals]);

  const problem = !info ? "" : units > available + 1e-9 ? `Only ${fmtUnits(available)} units are still on ${info.invoice_number} to resell.`
    : !(units > 0) ? "Tick the rows being resold, or type the units."
    : mode === "new" && !client && !clientQ.trim() ? "Pick the new client, or type their name."
    : mode === "new" && !(price > 0) ? "Enter the new price a unit."
    : mode === "existing" && !toDeal ? "Pick the new client's deal."
    : !refundSet ? `Enter what you will pay ${info.client_name || "the first buyer"} back, 0 if nothing.`
    : !linksOk ? `${fmtAmount(bankPart)} of this cost was paid from the bank. Tick the supplier payment that paid for these units.`
    : "";

  const save = async () => {
    if (!info || problem) return;
    setBusy(true); setErr(null);
    try {
      let toId: string;
      if (mode === "new") {
        const who = client ?? await api.createClient({ name: clientQ.trim() });
        const desc = tickedRows.length && !unitsTyped ? null : (info.rows.find((r) => r.unit)?.description || "Goods");
        const items = desc === null
          ? tickedRows.filter((r) => r.unit).map((r) => ({ description: r.description, qty: r.qty, rate: price, amount: r2(r.qty * price) }))
          : [{ description: desc, qty: units, rate: price, amount: r2(units * price) }];
        const today = localDay();
        const invoiceId = await api.createInvoice({ client_id: who.id, issue_date: today, due_date: today, line_items: items, tax_rate: 0,
          notes: `Resold from ${info.invoice_number || "an earlier deal"}` });
        toId = await api.createDealFlow(invoiceId);
      } else {
        toId = toDeal!.id;
      }
      await api.resellUnits(fromId, toId, units, refund, picked.filter((id) => links.some((a) => a.id === id)));
      toast(`Resold ${fmtUnits(units)} units${mode === "new" ? ` on a new invoice for ${client?.name || clientQ.trim()}` : ` to ${toDeal?.invoice_number}`}`);
      onDone(fromId);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const inp = "bg-surface border border-line rounded-lg h-8 px-2 text-[13px] text-ink";
  return (
    <Shell title="Resell to another client" onClose={onClose}>
      {!info ? <div className="text-[13px] text-muted">{err || "Reading the deal…"}</div> : (<>
        <div className="text-[12.5px] text-muted">
          From {info.client_name || "the first buyer"}, {info.invoice_number}. {fmtUnits(info.units_available)} of {fmtUnits(info.units)} units are still on it to resell,
          at {fmtAmount(info.unit_cost)} a unit {info.unit_cost_estimated ? "(its goods cost over the units on its invoice)" : "(from its cost lines)"}.
        </div>

        <div className="text-[12.5px] font-medium text-ink-2 mt-4 mb-1">Tick the invoice rows being resold, or type the units</div>
        {info.rows.map((r, k) => (
          <label key={k} className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 border-t border-line text-[13px] ${r.unit ? "cursor-pointer" : "opacity-60"}`}>
            <input type="checkbox" disabled={!r.unit} checked={!!ticks[k]} className="accent-[rgb(var(--c-accent))]"
              onChange={(e) => { setUnitsTyped(false); setTicks((t) => t.map((v, j) => j === k ? e.target.checked : v)); }} />
            <span className="flex-1 basis-40 min-w-0 text-ink">{r.description || "Row"}{!r.unit && <span className="text-muted"> (a charge, not units)</span>}</span>
            <span className="tabular-nums text-ink-2 whitespace-nowrap">{fmtUnits(r.qty)} at {fmtAmount(r.rate)}</span>
          </label>
        ))}
        <Field label="Units being resold" note={`${fmtUnits(info.units_available)} left on ${info.invoice_number}`}>
          <input className={`${inp} w-32 text-right tabular-nums`} inputMode="decimal" value={unitsTyped ? unitsTxt : (units > 0 ? String(units) : "")}
            onChange={(e) => { setUnitsTyped(true); setUnitsTxt(e.target.value); }} />
        </Field>

        <div className="flex flex-wrap gap-2 mt-4 mb-1">
          <button onClick={() => setMode("new")} className={`ui-btn ui-btn-sm ${mode === "new" ? "ui-btn-ink" : ""}`}>New invoice for a client</button>
          <button onClick={() => setMode("existing")} className={`ui-btn ui-btn-sm ${mode === "existing" ? "ui-btn-ink" : ""}`}>A deal I already made</button>
        </div>
        {mode === "new" ? (<>
          <Field label="New client" note={client ? undefined : clientQ.trim() && clientMatches.length === 0 ? "A new client with this name is added" : undefined}>
            {client
              ? <span className="flex items-center gap-2 text-[13px] text-ink">{client.name}<button onClick={() => setClient(null)} className="text-faint hover:text-ink-2"><X size={13} /></button></span>
              : <input className={`${inp} w-56`} placeholder="Client name" value={clientQ} onChange={(e) => setClientQ(e.target.value)} />}
          </Field>
          {!client && clientMatches.length > 0 && (
            <div className="mb-1">{clientMatches.map((c) => (
              <button key={c.id} onClick={() => { setClient(c); setClientQ(""); }} className="block w-full text-left text-[13px] px-2 py-1 rounded hover:bg-surface-2 text-ink">{c.name}{c.company ? <span className="text-muted"> · {c.company}</span> : null}</button>
            ))}</div>
          )}
          <Field label="New price a unit"><input className={`${inp} w-32 text-right tabular-nums`} inputMode="decimal" placeholder="0.00" value={priceTxt} onChange={(e) => setPriceTxt(e.target.value)} /></Field>
        </>) : (<>
          {toDeal
            ? <Field label="New client's deal"><span className="flex items-center gap-2 text-[13px] text-ink">{toDeal.invoice_number} · {toDeal.client_name}<button onClick={() => setToDeal(null)} className="text-faint hover:text-ink-2"><X size={13} /></button></span></Field>
            : (<>
              <Field label="New client's deal"><input className={`${inp} w-56`} placeholder="Search invoice or client" value={dealQ} onChange={(e) => setDealQ(e.target.value)} /></Field>
              {dealMatches.map((d) => (
                <button key={d.id} onClick={() => setToDeal(d)} className="flex w-full gap-3 text-left text-[13px] px-2 py-1 rounded hover:bg-surface-2">
                  <span className="tabular-nums text-ink-2">{d.invoice_number}</span><span className="flex-1 truncate text-ink">{d.client_name}</span>
                  <span className="tabular-nums text-muted">{fmtAmount(d.gross_revenue > 0 ? d.gross_revenue : d.invoice_total)}</span>
                </button>
              ))}
            </>)}
        </>)}

        <Field label={`Refund to ${info.client_name || "the first buyer"}`}
          note={units > 0 ? `They paid ${fmtAmount(paidFor)} for these ${fmtUnits(units)} units. It can be more or less than that.` : "Type what you will pay them back."}>
          <span className="flex items-center gap-2">
            {units > 0 && <button onClick={() => setRefundTxt(paidFor.toFixed(2))} className="text-[12.5px] text-accent hover:text-ink whitespace-nowrap">Use {fmtAmount(paidFor)}</button>}
            <input className={`${inp} w-32 text-right tabular-nums`} inputMode="decimal" placeholder="0.00" value={refundTxt} onChange={(e) => setRefundTxt(e.target.value)} />
          </span>
        </Field>

        {bankPart > 0.005 && (<>
          <div className="text-[12.5px] font-medium text-ink-2 mt-3">Which supplier payment paid for these units?</div>
          <div className="text-[12px] text-muted mb-1">{fmtAmount(bankPart)} of their cost was paid from the bank; the payment ticked moves to the new deal with the cost.</div>
          {links.map((a) => (
            <label key={a.id} className="flex items-center gap-2 text-[13px] py-1 cursor-pointer">
              <input type="checkbox" checked={picked.includes(a.id)} className="accent-[rgb(var(--c-accent))]"
                onChange={(e) => setPicked((v) => e.target.checked ? [...v, a.id] : v.filter((x) => x !== a.id))} />
              <span className="flex-1 min-w-0 truncate text-ink">{a.counterparty_name || a.description || "Supplier payment"}</span>
              <span className="tabular-nums text-ink">{fmtAmount(a.amount)}</span>
            </label>
          ))}
        </>)}

        {units > 0 && units <= available + 1e-9 && (
          <div className="mt-3">
            <Line label={`New deal: ${fmtUnits(units)} units`} value={newSale} />
            <Line label="Cost moving with them" note={`${fmtUnits(units)} x ${fmtAmount(info.unit_cost)}${Math.abs(units - available) < 1e-9 ? ", all that is left on the deal" : ""}`} tone="neg" value={-amount} />
            <Line label="New deal's profit" value={r2(newSale - amount)} strong />
            {refundSet && <Line label={`${info.client_name || "The first buyer"} gets back`} tone="neg" value={-refund}
              note={newSale > 0 ? (refund > newSale + 0.005 ? `${fmtAmount(r2(refund - newSale))} more than the new client pays, out of your pocket` : refund < newSale - 0.005 ? `${fmtAmount(r2(newSale - refund))} less than the new client pays` : "the same as the new client pays") : undefined} />}
          </div>
        )}

        {(problem || err) && <div className={`text-[12.5px] mt-3 ${err ? "text-danger-ink" : "text-muted"}`}>{err || problem}</div>}
        <div className="flex flex-wrap justify-end gap-2 mt-4">
          <button onClick={onClose} className="ui-btn">Cancel</button>
          <button onClick={save} disabled={busy || !!problem} className="ui-btn ui-btn-ink">{busy ? "Reselling…" : "Resell"}</button>
        </div>
      </>)}
    </Shell>
  );
}

function Field({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 border-t border-line">
      <span className="flex-1 basis-40 min-w-0 text-[13px] text-ink-2">{label}{note && <span className="block text-[12px] text-muted">{note}</span>}</span>
      {children}
    </div>
  );
}
