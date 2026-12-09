// R-757: a deal resold to another client, and the chain of deals that makes.
//
// Jack, 2026-12-09: "can we create a separate view for when i resell a deal to another client? This would link them
// visually in deal flow to ensure it properly tracks all the correct numbers." His answers (vault
// requests/R-757-resale-chain): the refund to the earlier buyer is typed per resale; units can be split, by ticking
// invoice rows or typing units, and the cost follows the units; a chain can be any length; it stays open while a
// refund is owed, and Mark complete cancels what is still owed and closes the deals.
//
// The numbers come from `resale_core` (the same file on the desktop and the server); this only shows them.
import { ArrowRight, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, Client, DealAllocation, DealFlow, ResaleChain, ResaleInfo, openDealFlow } from "../lib/api";
import { fmtAmount, localDay, parseAmount } from "../lib/format";
import StatusPill from "./StatusPill";
import { toast } from "./Toast";

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmtUnits = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US");
const errText = (e: unknown) => (typeof e === "string" ? e : (e as any)?.message || String(e));

/** Ask Deal Flow to show the chain a deal is part of (DealFlowView listens). */
export function openResaleChain(dealFlowId: string) {
  window.dispatchEvent(new CustomEvent("open-resale-chain", { detail: dealFlowId }));
}
/** Ask Deal Flow to open the resell panel for a deal. */
export function openResell(dealFlowId: string) {
  window.dispatchEvent(new CustomEvent("open-resell", { detail: dealFlowId }));
}

function Shell({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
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

function statusPill(c: ResaleChain) {
  if (c.status === "complete") return <StatusPill tone="success">Complete</StatusPill>;
  if (c.status === "owed") return <StatusPill tone="warning">Open: {fmtAmount(c.totals.owed_left)} refund owed</StatusPill>;
  return <StatusPill tone="neutral">Refunds paid, ready to complete</StatusPill>;
}

// ── The chain ───────────────────────────────────────────────────────────────────────────────────

export function ResaleChainView({ dealFlowId, onClose, onChanged }: { dealFlowId: string; onClose: () => void; onChanged: () => void }) {
  const [c, setC] = useState<ResaleChain | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.resaleChain(dealFlowId).then(setC).catch((e) => setErr(errText(e)));
  useEffect(() => { load(); }, [dealFlowId]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); await load(); onChanged(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  if (!c) return <Shell title="Resale chain" onClose={onClose} wide><div className="text-[13px] text-muted">{err || "Adding up the deals…"}</div></Shell>;
  const first = c.deals[0];
  const leaves = c.deals.filter((d) => !c.links.some((l) => l.from_id === d.id));
  const lastLink = [...c.links].sort((a, b) => a.at.localeCompare(b.at)).pop();
  const t = c.totals;
  const open = (inv: string | null, section = "supplier") => { if (inv) { onClose(); openDealFlow(inv, section); } };

  const markComplete = () => {
    const msg = t.owed_left > 0.005
      ? `Mark the chain complete? ${fmtAmount(t.owed_left)} of refund is still owed. It will be cancelled: each refund counts as what you paid, and the earlier deal keeps the rest as revenue. Each deal not complete yet is completed.`
      : "Mark the chain complete? Every refund is paid. Each deal not complete yet is completed.";
    if (!confirm(msg)) return;
    run(async () => {
      const r = await api.completeResaleChain(dealFlowId);
      toast(r.notes.length ? `Chain complete. ${r.notes.join(" ")}` : "Chain complete", r.notes.length ? "error" : "success");
    });
  };
  const undoLast = () => {
    if (!lastLink) return;
    const from = c.deals.find((d) => d.id === lastLink.from_id);
    if (!confirm(`Undo the resale to ${lastLink.to_client || lastLink.to_invoice || "the other deal"}? The units and their ${fmtAmount(lastLink.amount)} of cost go back to ${from?.invoice_number || "the earlier deal"}${lastLink.refund ? `, and the ${fmtAmount(lastLink.refund)} refund it added comes off` : ""}. The new deal's invoice stays; archive it on its own if it is not needed.`)) return;
    run(async () => { await api.undoResoldCost(lastLink.from_id, lastLink.to_id, lastLink.at); toast("Resale undone"); });
  };

  return (
    <Shell title={`Resale chain from ${first?.invoice_number || "this deal"}, ${fmtUnits(c.checks.units_start)} units`} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2 mb-1">
        {statusPill(c)}
        <span className="text-[12.5px] text-muted flex-1 basis-60">The cost follows the units from deal to deal. Each resale moved its units' cost to the new deal, so the goods are costed once.</span>
      </div>

      <h3 className="text-[14px] font-medium text-ink mt-5 mb-2">The deals in order</h3>
      <div className="flex gap-0 overflow-x-auto pb-1">
        {c.deals.map((d, i) => {
          const link = c.links.find((l) => l.to_id === d.id);
          return (
            <div key={d.id} className="flex flex-shrink-0">
              {i > 0 && (
                <div className="w-20 flex flex-col items-center pt-7 text-[11.5px] text-muted text-center">
                  <ArrowRight size={16} />
                  {link?.units != null ? `${fmtUnits(link.units)} units resold` : "resold"}
                  {d.from_invoice && c.deals[i - 1]?.id !== d.from_id && <span>from {d.from_invoice}</span>}
                </div>
              )}
              <div className="w-[260px] pr-2">
                <div className="text-[14px] font-medium text-ink truncate">{d.client_name || "Unknown"}</div>
                <div className="text-[12.5px] text-muted mb-2">{d.invoice_number} · {i === 0 ? "first sale" : `resale ${i}`}{d.stage === "complete" ? " · completed" : ""}</div>
                <Line label={`Sold ${fmtUnits(d.units)} units`} value={d.sale} />
                {(d.refund > 0.005 || d.owed_cancelled > 0.005) && (
                  <Line label={d.units_away > 0 ? `Refund for ${fmtUnits(d.units_away)} resold` : "Refund"} tone="neg" value={-d.refund}
                    note={d.owed_cancelled > 0.005 ? `${fmtAmount(d.refunded)} paid, ${fmtAmount(d.owed_cancelled)} cancelled at complete`
                      : `${fmtAmount(d.refunded)} paid${d.owed_left > 0.005 ? `, ${fmtAmount(d.owed_left)} still owed` : ""}`} />
                )}
                <Line label={`Cost of ${fmtUnits(d.units_kept)} units kept`} tone="neg" value={-d.cost}
                  note={d.units_away > 0 ? `${fmtUnits(d.units_away)} units' cost moved on` : d.units_in > 0 ? `came from ${d.from_invoice}` : undefined} />
                <Line label="Profit" value={d.profit} strong />
                <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-[12.5px]">
                  <button onClick={() => open(d.invoice_number)} className="text-accent hover:text-ink">Open deal</button>
                  {d.owed_left > 0.005 && <button onClick={() => open(d.invoice_number, "refund")} className="text-accent hover:text-ink">Link the refund payment</button>}
                  {c.status !== "complete" && leaves.some((x) => x.id === d.id) && <button onClick={() => { onClose(); openResell(d.id); }} className="text-accent hover:text-ink">Resell to another client</button>}
                  {c.status !== "complete" && lastLink && lastLink.to_id === d.id && <button onClick={undoLast} disabled={busy} className="text-accent hover:text-ink">Undo this resale</button>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <h3 className="text-[14px] font-medium text-ink mt-6 mb-1">All deals together</h3>
      <Line label="Every sale" note={c.deals.map((d) => fmtAmount(d.sale)).join(" + ")} value={t.sale} />
      <Line label="Refunds" tone="neg" value={-t.refund}
        note={t.owed_cancelled > 0.005 ? `${fmtAmount(t.refunded)} paid, ${fmtAmount(t.owed_cancelled)} cancelled when marked complete`
          : `${fmtAmount(t.refunded)} paid${t.owed_left > 0.005 ? `, ${fmtAmount(t.owed_left)} still owed` : ""}`} />
      <Line label="Cost, counted once" tone="neg" value={-t.cost} note={`Every deal's cost; the goods themselves cost ${fmtAmount(t.goods_at_start)} for ${fmtUnits(c.checks.units_start)} units`} />
      <Line label="Profit on the whole chain" value={t.profit} strong note={c.status === "complete" ? undefined : "Expected until the refunds are paid or you mark it complete"} />
      <Line label="Compared with the first sale alone" value={t.vs_first_alone}
        note={`${first?.invoice_number}: ${fmtAmount(first?.sale ?? 0)} less ${fmtAmount(t.goods_at_start)} of goods is ${fmtAmount(t.first_alone)}`} />

      <div className="mt-3 space-y-1.5 text-[13px]">
        <Check ok={c.checks.adds_up} title={c.checks.adds_up ? "Adds up" : "Does not add up"}
          text={`Each deal's profit, ${c.deals.map((d) => fmtAmount(d.profit)).join(" + ")} = ${fmtAmount(c.checks.profit_sum)}, against the chain's ${fmtAmount(t.profit)}.`} />
        <Check ok={c.checks.units_ok} title={c.checks.units_ok ? "Every unit accounted for" : c.checks.units_known ? "Units do not match" : "Units not recorded"}
          text={c.checks.units_known
            ? `${c.deals.map((d) => `${fmtUnits(d.units_kept)} with ${d.client_name || d.invoice_number}`).join(", ")} = ${fmtUnits(c.checks.units_end)} of ${fmtUnits(c.checks.units_start)}.${c.checks.units_ok ? "" : " A resale's invoice may carry more or fewer units than were resold to it; check its rows."}`
            : "A resale made before this view recorded a cost, not units, so the units cannot be checked."} />
        <Check ok={c.checks.cost_once} title={c.checks.cost_once ? "Cost counted once" : "A cost move is missing a half"}
          text={c.checks.cost_once ? "Every resale's cost is off the earlier deal and on the new one, the same amount."
            : `${c.checks.cost_issues.map((x) => `${x.from_invoice} to ${x.to_invoice || "another deal"}`).join(", ")}: one side of the moved cost is gone. Undo that resale and make it again.`} />
      </div>

      <h3 className="text-[14px] font-medium text-ink mt-6 mb-1">Where the money went</h3>
      <ul className="m-0 pl-5 text-[13px] text-ink-2 space-y-1">
        {first && <li>{first.client_name || first.invoice_number} paid {fmtAmount(first.sale)} for {fmtUnits(first.units)} units.</li>}
        {[...c.links].sort((a, b) => a.at.localeCompare(b.at)).map((l) => {
          const a = c.deals.find((d) => d.id === l.from_id)!;
          const b = c.deals.find((d) => d.id === l.to_id);
          const who = a.client_name || a.invoice_number;
          const agreed = l.refund ?? 0;
          return (
            <li key={l.at}>
              {b?.client_name || l.to_invoice} paid {fmtAmount(b?.sale ?? 0)}{l.units != null ? ` for ${fmtUnits(l.units)} units` : ""}.
              {agreed > 0.005 ? ` You agreed to pay ${who} back ${fmtAmount(agreed)} for them` : ` No refund to ${who} was added for them`}
              {agreed > 0.005 && b ? (agreed > b.sale + 0.005 ? `, ${fmtAmount(r2(agreed - b.sale))} more than ${b.client_name || "the new client"} paid, out of your pocket.` : agreed < b.sale - 0.005 ? `, ${fmtAmount(r2(b.sale - agreed))} less than ${b.client_name || "the new client"} paid.` : ", the same as the new client paid.") : "."}
            </li>
          );
        })}
        {c.deals.filter((d) => d.refund > 0.005 || d.owed_cancelled > 0.005).map((d) => (
          <li key={`r-${d.id}`}>
            {fmtAmount(d.refunded)} has gone back to {d.client_name || d.invoice_number}
            {d.owed_left > 0.005 ? `; ${fmtAmount(d.owed_left)} is still owed.` : d.owed_cancelled > 0.005 ? `; ${fmtAmount(d.owed_cancelled)} was cancelled when you marked the chain complete, and ${d.invoice_number} keeps it as revenue.` : "."}
          </li>
        ))}
      </ul>

      {err && <div className="text-[12.5px] text-danger-ink mt-3">{err}</div>}
      <div className="flex flex-wrap gap-2 mt-5">
        {c.status === "complete"
          ? <button onClick={() => run(async () => { await api.reopenResaleChain(dealFlowId); toast("Chain reopened"); })} disabled={busy} className="ui-btn">Reopen</button>
          : <button onClick={markComplete} disabled={busy || c.deals.length < 2} className="ui-btn ui-btn-ink">Mark complete</button>}
      </div>
    </Shell>
  );
}

function Check({ ok, title, text }: { ok: boolean; title: string; text: string }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-0.5 items-baseline border-t border-line pt-1.5">
      <span className={`font-medium ${ok ? "text-success-ink" : "text-danger-ink"}`}>{title}</span>
      <span className="text-ink-2 flex-1 basis-60">{text}</span>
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
