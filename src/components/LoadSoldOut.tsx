// R-715: Mark it all sold, on a load's page and on an older delivery's Buy tab. Jack: "when i link the invoices and i mark the
// entire lot sold, we take all the counts on the invoices and subtract any shortages that were reported and marked refunded.
// to get the final count. then you take what we paid in total for the entire load plus shipping and thats how you get the
// updated exact cost per unit. that cost per unit then updates on all invoices". buy_core.rs (sold_out) works every figure out
// and the preview shows them before anything is written; this screen only asks for the shorts and draws the answer.
import { useEffect, useState } from "react";
import { api, type BuyDetail } from "../lib/api";
import { fmtAmount } from "../lib/format";
import { perUnit } from "../lib/buyLoads";
import { dayWord, shortsToAsk } from "../lib/purchases";
import { Notice } from "./BuyPanel";
import NumberInput from "./NumberInput";
import { toast } from "./Toast";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_CARD, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";

export default function LoadSoldOut({ d, numbers, canEdit, onChanged }: {
  d: BuyDetail; numbers: boolean; canEdit: boolean; onChanged: (v: BuyDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const b = d.buy;
  const r = d.rollup;
  const live = d.orders.filter((o) => !o.undone);

  const send = async (soldOut: boolean, shorts?: Record<string, number>) => {
    setBusy(true);
    try { onChanged(await api.markWarehouseBuySoldOut(b.id, soldOut, shorts)); setOpen(false); }
    catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };

  if (b.sold_out_at) {
    return (
      <div className={`${WH_CARD} px-4 py-3`}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-ink">Sold out{dayWord(b.sold_out_at.slice(0, 10)) ? ` on ${dayWord(b.sold_out_at.slice(0, 10))}` : ""}</div>
            <p className="text-[12.5px] text-muted mt-0.5">
              {n0(r.bought)} units sold, after what buyers came up short.
              {numbers && ` Every invoice carries ${perUnit(r.unit_cost)} a unit: ${fmtAmount(r.load_cost)} for the load and its shipping in, over those units.`}
            </p>
          </div>
          {canEdit && <button type="button" disabled={busy} className={WH_BTN_SECONDARY}
            onClick={() => { if (confirm("Reopen this load? Every invoice goes back to the cost it had before. What buyers came up short stays recorded.")) void send(false); }}>
            {busy ? "Reopening…" : "Reopen"}
          </button>}
        </div>
      </div>
    );
  }
  if (!canEdit) return null;
  if (open) return <Review d={d} numbers={numbers} busy={busy} onCancel={() => setOpen(false)} onConfirm={(s) => void send(true, s)} />;
  return (
    <div className={`${WH_CARD} px-4 py-3`}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">Mark it all sold</div>
          <p className="text-[12.5px] text-muted mt-0.5">
            {live.length === 0
              ? "Link the invoices you sold it on first. Then the units on them, less what buyers came up short, are the final count."
              : "When every unit is gone. The units on its invoices, less what buyers came up short, are the final count, and each invoice gets the exact cost a unit."}
          </p>
        </div>
        {live.length > 0 && <button type="button" onClick={() => setOpen(true)} className={WH_BTN_PRIMARY}>Mark it all sold</button>}
      </div>
    </div>
  );
}

/** Each linked invoice with its units, the units its buyer came up short (asked when a refund has none), and what it costs now
 *  and after; then the final count, the load's cost and the exact cost a unit. Nothing is written until Mark it all sold. */
function Review({ d, numbers, busy, onCancel, onConfirm }: {
  d: BuyDetail; numbers: boolean; busy: boolean; onCancel: () => void; onConfirm: (shorts: Record<string, number>) => void;
}) {
  const [typed, setTyped] = useState<Record<string, number>>({});
  const [pv, setPv] = useState<BuyDetail | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let gone = false;
    const t = window.setTimeout(() => {
      api.previewWarehouseBuySoldOut(d.buy.id, typed)
        .then((v) => { if (!gone) { setPv(v); setErr(""); } })
        .catch((e) => { if (!gone) setErr(String(e)); });
    }, 250);
    return () => { gone = true; window.clearTimeout(t); };
  }, [d.buy.id, typed]);

  if (!pv) return <div className={`${WH_CARD} px-4 py-6 text-[13px] text-muted text-center`}>{err || "Working it out…"}</div>;
  const rows = pv.orders.filter((o) => !o.undone && o.deal_flow_id);
  const ask = shortsToAsk(rows, typed);
  const r = pv.rollup;
  const blocked = !!pv.sold_out_error || ask.length > 0 || busy;
  const number = (id: string) => rows.find((o) => o.id === id)?.number || "an invoice";

  return (
    <div className={`${WH_CARD} overflow-hidden`}>
      <div className="px-4 py-3 border-b border-line">
        <div className="text-[13px] font-semibold text-ink">Mark it all sold</div>
        <p className="text-[12.5px] text-muted mt-0.5">Check each invoice's units and what its buyer came up short. Nothing changes until you press Mark it all sold.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-[12px] text-muted border-b border-line">
              <th className="font-medium px-4 py-2">Invoice</th>
              <th className="font-medium px-3 py-2">Buyer</th>
              <th className="font-medium px-3 py-2 text-right">Units</th>
              <th className="font-medium px-3 py-2 text-right">Short</th>
              <th className="font-medium px-3 py-2 text-right">Sold</th>
              {numbers && <th className="font-medium px-3 py-2 text-right">Cost now</th>}
              {numbers && <th className="font-medium px-3 py-2 text-right">Cost after</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => {
              const short = o.short ?? 0;
              const asking = ask.includes(o.id);
              return (
                <tr key={o.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2 text-ink-2 whitespace-nowrap">{o.number || "Invoice"}</td>
                  <td className="px-3 py-2 text-ink-2 truncate max-w-[200px]">{o.client || "No buyer"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n0(o.count)}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="w-24 ml-auto">
                      <NumberInput integer value={o.id in typed ? typed[o.id] : short || ""} placeholder={asking ? "How many?" : "0"}
                        onValue={(n, raw) => setTyped((t) => { const next = { ...t }; if (raw.trim() === "") delete next[o.id]; else next[o.id] = Math.max(0, n); return next; })}
                        aria-label={`Units short on ${o.number || "this invoice"}`}
                        className={`${WH_INPUT} text-right tabular-nums ${asking ? "ring-1 ring-warning" : ""}`} style={WH_INPUT_BG} />
                    </div>
                    {o.refunded && <div className="text-[11px] text-muted mt-0.5">Refunded</div>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums font-medium">{n0(Math.max(0, o.count - short))}</td>
                  {numbers && <td className="px-3 py-2 text-right tabular-nums text-muted">{o.own_cost ? "Its own" : fmtAmount(o.on_deal)}</td>}
                  {numbers && <td className="px-3 py-2 text-right tabular-nums text-ink">{o.own_cost ? "Keeps its own" : fmtAmount(o.wanted)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="px-4 py-3 border-t border-line space-y-3">
        {ask.length > 0 && (
          <Notice tone="warning">
            {ask.length === 1 ? `The buyer on ${number(ask[0])} got a refund, but no units short are recorded.` : `${ask.length} invoices have a refund but no units short recorded.`} Enter how many units were short, or 0 if the refund was for something else.
          </Notice>
        )}
        {pv.sold_out_error && <Notice tone="warning">{pv.sold_out_error}</Notice>}
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <dl className="grid grid-cols-3 gap-x-6 gap-y-1 text-[12.5px]">
            <dt className="text-muted">Final count</dt>
            {numbers && <dt className="text-muted">The load and shipping in</dt>}
            {numbers && <dt className="text-muted">Exact cost a unit</dt>}
            <dd className="text-[16px] font-semibold text-ink tabular-nums">{n0(r.bought)}</dd>
            {numbers && <dd className="text-[16px] font-semibold text-ink tabular-nums">{fmtAmount(r.load_cost)}</dd>}
            {numbers && <dd className="text-[16px] font-semibold text-ink tabular-nums">{r.bought > 0 ? perUnit(r.unit_cost) : "-"}</dd>}
          </dl>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onCancel} disabled={busy} className={WH_BTN_SECONDARY}>Cancel</button>
            <button type="button" onClick={() => onConfirm(typed)} disabled={blocked} className={WH_BTN_PRIMARY}>{busy ? "Marking…" : "Mark it all sold"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
