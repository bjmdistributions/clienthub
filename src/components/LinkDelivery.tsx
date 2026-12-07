// R-574: link an invoice to a shoe delivery, from the delivery's Sell tab, an invoice or a deal.
// Jack, 2026-10-29: "I select where the cost goes and the cost should include the shipping price combined ... its fully
// landed, that gets slapped on whatever line on the invoice i please. i keep shipping separate".
// The landed cost a pair (the buy's goods + shipping in) is offered, can be changed, and goes on the deal only for the
// invoice lines he ticks. Shipping lines are never offered: the buyer's shipping is never touched.
// R-719/R-721 (Jack, 2026-12-05: "i need to be able to link orders to loads because if i have preorders before i have the
// load its important. not everything is shoes"): the same card puts an invoice on a load (a purchase order, warehouse_buys),
// received or not, from the invoice, the deal or the load's page. The invoice becomes one of the load's orders, which is
// what its units left and its cost a unit are worked out from.
// R-734 (Jack, 2026-12-07: "where it tells me where to grab and how many boxes to make the sale", "Take them off"): a
// load counted box by box also says which boxes the invoice takes, pallet by pallet, and takes them off (WhereToGrab).

import { useEffect, useMemo, useState } from "react";
import { api, type BuyBrief, type Invoice, type PurchaseRow } from "../lib/api";
import { parseLineItems } from "../lib/itemSearch";
import { isShippingLine } from "../lib/format";
import { perUnit } from "../lib/buyLoads";
import type { CaseLine, LoadDetail, LoadSummary, PickPlan } from "../lib/deliveries";
import { toast } from "./Toast";
import { GrabList, boxesOfLoad, grabKey, grabProducts, grabTakes, guessGrab, outIdOf } from "./WhereToGrab";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_CARD, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";

const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = (x: number) => Math.round(x * 100) / 100;
const num = (s: string) => Number(String(s).replace(/[$,\s]/g, "")) || 0;

/** An invoice as the pickers name it: its number, who is buying, its date and total. */
export const invoiceLabel = (i: Invoice, buyer: string) => [i.number, buyer, i.issue_date, money(i.total)].filter(Boolean).join(" · ");

/** The landed cost a pair the buy works out: its goods and its shipping in. */
export const landedOf = (b: BuyBrief) => r2(b.unit_goods + b.unit_ship);

/** The goods share to type on the order so its one line comes to `landed` a pair: the shipping in stays the buy's. */
export function typedGoods(b: BuyBrief, landed: number, pairs: number): number | null {
  if (!(landed > 0) || Math.abs(landed - landedOf(b)) <= 0.005) return null;
  return Math.max(0, r2(landed * pairs - pairs * b.unit_ship));
}

/** A load as the picker names it: who from, its invoice number, whether it is here yet, and what is left. */
export const loadLabel = (p: PurchaseRow) =>
  [p.supplier_name || p.name, p.buy.invoice_no ? `Invoice ${p.buy.invoice_no}` : "", p.buy.units_received == null ? "not here yet" : "here", `${n0(Math.max(0, p.rollup.left))} left`].filter(Boolean).join(", ");

/** The loads an invoice can go on: every purchase order not removed and not marked sold out, here or still to come. */
export const linkableLoads = (ps: PurchaseRow[]) => ps.filter((p) => p.on_the_way && !p.buy.archived && !p.buy.sold_out_at);

export default function LinkDelivery({ loadId, buyId, invoice, exclude, pick, onLinked, onCancel }: {
  /** The delivery, when linking from its Sell tab. */
  loadId?: string;
  /** The load (purchase order), when linking from its page. */
  buyId?: string;
  /** The invoice, when linking from the Invoices or Deal Flow page. */
  invoice?: Invoice;
  /** Invoices already on this delivery or load, left out of the picker. */
  exclude?: Set<string>;
  /** The styles picked on the Sell tab, which can be linked instead of a pair count. */
  pick?: { pairs: number; takes: CaseLine[] };
  /** `d`: the delivery after the take, null when the invoice went on a load. `usedPick`: the picked styles were linked. */
  onLinked: (d: LoadDetail | null, usedPick: boolean) => void;
  onCancel: () => void;
}) {
  const fixed = !!(loadId || buyId);
  const [invoices, setInvoices] = useState<Invoice[]>(invoice ? [invoice] : []);
  const [buyers, setBuyers] = useState<Record<string, string>>({});
  const [loads, setLoads] = useState<LoadSummary[]>([]);
  const [pos, setPos] = useState<PurchaseRow[]>([]);
  const [invId, setInvId] = useState(invoice?.id ?? "");
  // What it goes on: "b:<id>" a load, "d:<id>" a delivery.
  const [target, setTarget] = useState(buyId ? `b:${buyId}` : loadId ? `d:${loadId}` : "");
  const onBuy = target.startsWith("b:");
  const lid = target.slice(2);
  const [onLoad, setOnLoad] = useState<number | null>(null);
  const [buy, setBuy] = useState<BuyBrief | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [basis, setBasis] = useState<number | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [pairsText, setPairsText] = useState("");
  const [landedText, setLandedText] = useState("");
  const [by, setBy] = useState<"count" | "pick">(pick && pick.pairs > 0 ? "pick" : "count");
  const [busy, setBusy] = useState(false);
  // R-734: the load's boxes (the delivery holding its pallets), how many of each product this invoice takes, the
  // boxes that makes, and, once linked, the list to go and grab.
  const [held, setHeld] = useState<LoadDetail | null>(null);
  const [want, setWant] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<PickPlan | null>(null);
  const [done, setDone] = useState<{ plan: PickPlan; number: string } | null>(null);

  useEffect(() => {
    api.listClients().then((cs) => setBuyers(Object.fromEntries(cs.map((c) => [c.id, c.name])))).catch(() => {});
    if (!invoice) api.listInvoices().then(setInvoices).catch((e) => toast(String(e), "error"));
    if (fixed) return;
    api.listWarehouseBuys().then((r) => setPos(linkableLoads(r.purchases ?? []))).catch((e) => toast(String(e), "error"));
    // R-711: a received load's pallets are never sold from: that load's sales come off the load itself, listed above.
    api.listWarehouseLoads(true).then((ls) => setLoads(ls.filter((l) => !l.archived && !l.buy_id))).catch((e) => toast(String(e), "error"));
  }, [invoice, fixed]);

  // The buy behind what was chosen, its landed cost each, and whether this invoice is already on it.
  useEffect(() => {
    setBuy(null); setOnLoad(null); setLeft(null); setBasis(null); setHeld(null);
    if (!lid) return;
    if (onBuy) {
      boxesOfLoad(lid).then(setHeld).catch(() => setHeld(null));
      api.getWarehouseBuy(lid).then((d) => {
        const b = { id: d.buy.id, name: d.buy.name, units_bought: d.rollup.bought, sold: d.rollup.sold, unit_goods: d.unit_goods, unit_ship: d.unit_ship, unit_markup: d.unit_markup };
        setBuy(b); setLandedText(landedOf(b) > 0 ? landedOf(b).toFixed(2) : "");
        setLeft(Math.max(0, d.rollup.left)); setBasis(d.rollup.bought);
        const o = invId ? d.orders.find((x) => !x.undone && x.invoice_id === invId) : undefined;
        setOnLoad(o ? o.count : null);
      }).catch((e) => toast(String(e), "error"));
      return;
    }
    api.warehouseBuyFor({ loadId: lid }).then((r) => { setBuy(r.buy); setLandedText(r.buy ? landedOf(r.buy).toFixed(2) : ""); }).catch(() => setBuy(null));
    if (invId && !loadId) api.getWarehouseLoad(lid).then((d) => {
      const o = d.outs.find((x) => !x.undone && x.invoice_id === invId);
      setOnLoad(o ? o.pairs : null);
    }).catch(() => {});
  }, [lid, onBuy, invId, loadId]);

  const inv = invoices.find((i) => i.id === invId);
  const items = inv ? parseLineItems(inv.line_items_json) : [];
  const goodsIdx = items.map((it, i) => (isShippingLine(it.description) ? -1 : i)).filter((i) => i >= 0);
  const shipLines = items.filter((it) => isShippingLine(it.description) && (Number(it.amount) || 0) !== 0);
  const chosenPairs = [...chosen].reduce((a, i) => a + Math.max(0, Math.round(Number(items[i]?.qty) || 0)), 0);

  // A new invoice ticks every line that is not shipping, and its pairs are theirs.
  useEffect(() => {
    const all = new Set(goodsIdx);
    setChosen(all);
    setPairsText(String([...all].reduce((a, i) => a + Math.max(0, Math.round(Number(items[i]?.qty) || 0)), 0) || ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invId, invoices]);
  const tick = (i: number) => {
    const next = new Set(chosen);
    if (next.has(i)) next.delete(i); else next.add(i);
    setChosen(next);
    setPairsText(String([...next].reduce((a, j) => a + Math.max(0, Math.round(Number(items[j]?.qty) || 0)), 0) || ""));
  };

  // Not everything is shoes: a load counts units, a delivery counts what it was set to count.
  const many = onBuy ? "units" : loads.find((l) => l.id === lid)?.unit === "units" ? "units" : "pairs";
  const one = many === "units" ? "unit" : "pair";
  const Many = many === "units" ? "Units" : "Pairs";
  const place = onBuy ? "load" : "delivery";

  const count = Math.max(0, Math.floor(num(pairsText)));
  const pairs = !onBuy && by === "pick" && pick ? pick.pairs : count;

  // R-734: a first guess at what comes out of the boxes, made again when the invoice, the load or the ticked lines change.
  const products = useMemo(() => (onBuy ? grabProducts(held) : []), [onBuy, held]);
  const chosenKey = [...chosen].sort((a, b) => a - b).join(",");
  useEffect(() => {
    const g = guessGrab(products, [...chosen].map((i) => ({ description: items[i]?.description ?? "", qty: Number(items[i]?.qty) || 0 })), chosenPairs);
    setWant(Object.fromEntries(Object.entries(g).map(([k, n]) => [k, String(n)])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, invId, chosenKey]);
  const takes = useMemo(() => grabTakes(products, Object.fromEntries(Object.entries(want).map(([k, v]) => [k, num(v)]))), [products, want]);
  const takesKey = takes.map((t) => `${t.line_id}/${t.size}/${t.pairs}`).join("|");
  const named = takes.reduce((a, t) => a + t.pairs, 0);
  useEffect(() => {
    if (!held || !takes.length) { setPlan(null); return; }
    let live = true;
    const id = setTimeout(() => { api.planLoadPick(held.load.id, takes).then((p) => { if (live) setPlan(p); }).catch(() => { if (live) setPlan(null); }); }, 200);
    return () => { live = false; clearTimeout(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, takesKey]);
  const overNamed = onBuy && named > pairs;
  const landed = r2(num(landedText));
  const costOn = !!buy && chosen.size > 0;
  // A load with no units typed has nothing to take from; one with fewer left than asked is refused by the buy.
  const noUnits = onBuy && basis !== null && basis <= 0;
  const tooMany = onBuy && left !== null && !noUnits && pairs > left + 1e-9;
  const ready = !!inv && !!lid && pairs > 0 && onLoad === null && !noUnits && !tooMany && !overNamed && (!onBuy || !!buy) && (!costOn || landed > 0 || onBuy);
  const linkable = invoices.filter((i) => !i.voided && !exclude?.has(i.id)).sort((a, b) => (b.issue_date || "").localeCompare(a.issue_date || ""));
  const lineName = (i: number) => items[i]?.description?.trim() || "Line " + (i + 1);

  const link = async () => {
    if (!inv || !ready) return;
    setBusy(true);
    try {
      const said = `${inv.number} linked: ${n0(pairs)} ${pairs === 1 ? one : many} off this ${place}.`;
      let d: LoadDetail | null = null;
      if (!onBuy) {
        const names = [...chosen].sort((a, b) => a - b).map(lineName).join(", ");
        const note = names ? `Linked: ${names}`.slice(0, 200) : "Linked";
        d = await api.takeLoadPairs(lid, { invoiceId: inv.id, reference: inv.number, note, takes: by === "pick" && pick ? pick.takes : [], over: true, pairs: by === "count" ? count : undefined });
        onLinked(d, by === "pick");
        if (!buy) { toast(`${said} No buy is recorded on this delivery, so no cost went on the deal. Record what you paid on its Cost and sales.`, "error"); return; }
      }
      if (!buy) return;
      const put = api.addWarehouseBuyOrder(buy.id, inv.id, pairs, costOn && landed > 0 ? typedGoods(buy, landed, pairs) : null, !costOn)
        .then((r) => toast(!costOn ? `${said} No cost went on the deal.`
          : r.own_cost ? `${said} Its deal already has a supplier cost you typed, so that was kept.`
          : landed > 0 ? `${inv.number} linked: ${n0(pairs)} ${many} at ${money(landed)} landed, ${money(r2(pairs * landed))} on its deal.`
          : `${said} The load has no cost yet, so the deal gets its cost once the load does.`));
      // A delivery's pairs are already out, so a cost that fails is said and not undone. A load is only its orders, so it fails whole.
      if (onBuy) {
        await put;
        // R-734: the boxes come off the pallets once the invoice is on the load, and the list stays up to go and grab.
        if (held && takes.length) {
          try {
            await api.takeLoadPairs(held.load.id, { invoiceId: inv.id, reference: inv.number, note: "Linked", takes });
            setDone({ plan: await api.loadOutPick(held.load.id, outIdOf(inv.id, held.load.id)), number: inv.number });
            return;
          } catch (e) { toast(`${inv.number} is on the load, but its boxes were not taken off the pallets (${e}).`, "error"); }
        }
        onLinked(null, false);
      }
      else await put.catch((e: any) => toast(`${inv.number} linked, but its cost did not reach the deal (${e}). The delivery's Cost and sales can add it.`, "error"));
    } catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };

  if (done) return (
    <div className={`${WH_CARD} bg-surface p-4 mb-3`}>
      <div className="text-[14px] font-semibold text-ink">{done.number} is on the load. Where to grab</div>
      <p className="text-[12.5px] text-muted mt-0.5">These boxes are off the pallets now. The same list stays on the load, beside this invoice under Sales from this load.</p>
      <div className="mt-3"><GrabList plan={done.plan} lines={held?.load.lines ?? []} /></div>
      <div className="flex gap-2 mt-3"><button onClick={() => onLinked(null, false)} className={WH_BTN_PRIMARY}>Done</button></div>
    </div>
  );

  return (
    <div className={`${WH_CARD} bg-surface p-4 mb-3`}>
      <div className="text-[14px] font-semibold text-ink">{buyId ? "Put an invoice on this load" : loadId ? "Link an invoice to this delivery" : "Put this invoice on a load"}</div>
      <p className="text-[12.5px] text-muted mt-0.5">{onBuy || (!fixed && !lid)
        ? "Its units come off the load, whether the load is here yet or not. The cost a unit, the goods and the shipping in, goes on the deal only for the lines you tick. The invoice itself is not changed."
        : `Its ${many} come off the delivery, even past what is in boxes. The landed cost a ${one} goes on the deal only for the lines you tick. The invoice itself is not changed.`}</p>

      {invoice ? (
        <div className="mt-3 text-[13px] text-ink">{invoiceLabel(invoice, buyers[invoice.client_id] || "")}</div>
      ) : (
        <label className="block mt-3 text-[12px] text-muted max-w-[520px]">Invoice
          <select value={invId} onChange={(e) => setInvId(e.target.value)} style={WH_INPUT_BG} className={`${WH_INPUT} mt-1`}>
            <option value="">Choose an invoice</option>
            {linkable.map((i) => <option key={i.id} value={i.id}>{invoiceLabel(i, buyers[i.client_id] || "")}</option>)}
          </select>
        </label>
      )}
      {!fixed && (
        <label className="block mt-3 text-[12px] text-muted max-w-[520px]">Goes on
          <select value={target} onChange={(e) => setTarget(e.target.value)} style={WH_INPUT_BG} className={`${WH_INPUT} mt-1`}>
            <option value="">Choose a load</option>
            {pos.length > 0 && <optgroup label="Loads">{pos.map((p) => <option key={p.id} value={`b:${p.id}`}>{loadLabel(p)}</option>)}</optgroup>}
            {loads.length > 0 && <optgroup label="Shoe deliveries">{loads.map((l) => <option key={l.id} value={`d:${l.id}`}>{l.name}</option>)}</optgroup>}
          </select>
        </label>
      )}
      {onLoad !== null && <p className="text-[12.5px] text-warning-ink mt-2">This invoice is already on that {place} ({n0(onLoad)} {onLoad === 1 ? one : many}).</p>}
      {noUnits && <p className="text-[12.5px] text-warning-ink mt-2">This load does not say how many units were bought yet. Open the load and enter them, then link the invoice.</p>}

      {inv && (
        <div className="mt-3">
          <div className="text-[12px] text-muted">Lines this cost goes on</div>
          {goodsIdx.length === 0 && <p className="text-[12.5px] text-muted mt-1">This invoice has no lines besides shipping.</p>}
          {goodsIdx.map((i) => (
            <label key={i} className="flex items-center gap-2 mt-1.5 text-[13px] text-ink-2">
              <input type="checkbox" checked={chosen.has(i)} onChange={() => tick(i)} />
              <span className="min-w-0 truncate">{lineName(i)}</span>
              <span className="text-[12px] text-muted tabular-nums whitespace-nowrap">{n0(Number(items[i].qty) || 0)} × {money(Number(items[i].rate) || 0)}</span>
            </label>
          ))}
          {shipLines.length > 0 && <p className="text-[12px] text-muted mt-1.5">Shipping on the invoice ({money(r2(shipLines.reduce((a, it) => a + (Number(it.amount) || 0), 0)))}) stays separate. No cost goes on it.</p>}
          {goodsIdx.length > 0 && chosen.size === 0 && <p className="text-[12px] text-muted mt-1.5">No line ticked: the {many} come off the {place} and no cost goes on the deal.</p>}
        </div>
      )}

      {!onBuy && pick && pick.pairs > 0 && (
        <div className="flex flex-wrap gap-4 mt-3 text-[13px] text-ink-2">
          <label className="flex items-center gap-2"><input type="radio" checked={by === "count"} onChange={() => setBy("count")} /> By the pair count</label>
          <label className="flex items-center gap-2"><input type="radio" checked={by === "pick"} onChange={() => setBy("pick")} /> The styles I picked ({n0(pick.pairs)} pairs)</label>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-4 mt-3">
        {(onBuy || by === "count") && (
          <label className="block text-[12px] text-muted w-[160px]">{Many}
            <input value={pairsText} onChange={(e) => setPairsText(e.target.value)} inputMode="numeric" placeholder={String(chosenPairs || 0)} style={WH_INPUT_BG} className={`${WH_INPUT} mt-1 tabular-nums`} />
          </label>
        )}
        {costOn && buy && (landedOf(buy) > 0 || !onBuy) && (
          <label className="block text-[12px] text-muted w-[180px]">Landed cost a {one}
            <input value={landedText} onChange={(e) => setLandedText(e.target.value)} inputMode="decimal" placeholder={landedOf(buy).toFixed(2)} style={WH_INPUT_BG} className={`${WH_INPUT} mt-1 tabular-nums`} />
          </label>
        )}
      </div>
      {onBuy && left !== null && !noUnits && <p className={`text-[12px] mt-1 ${tooMany ? "text-warning-ink" : "text-muted"}`}>{tooMany ? `Only ${n0(left)} ${left === 1 ? "is" : "are"} left on this load.` : `${n0(left)} left on this load before this invoice.`}</p>}
      {inv && products.length > 0 && (
        <div className="mt-4">
          <div className="text-[13px] font-semibold text-ink">Where to grab</div>
          <p className="text-[12.5px] text-muted mt-0.5">This load is counted in boxes. Say how many of each product this invoice takes: the boxes are listed below and come off the pallets when you link it.</p>
          <div className="mt-2 max-w-[520px]">
            {products.map((p) => (
              <label key={grabKey(p)} className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                <span className="min-w-0 basis-40 flex-1 text-[13px] text-ink-2">{p.name} <span className="text-[12px] text-muted tabular-nums whitespace-nowrap">{n0(p.left)} in boxes</span></span>
                <span className="w-[96px] flex-none">
                  <input value={want[grabKey(p)] ?? ""} onChange={(e) => setWant({ ...want, [grabKey(p)]: e.target.value })} inputMode="numeric" placeholder="0" aria-label={`How many ${p.name}`}
                    style={WH_INPUT_BG} className={`${WH_INPUT} tabular-nums`} />
                </span>
              </label>
            ))}
          </div>
          {overNamed && <p className="text-[12.5px] text-warning-ink mt-2">You named {n0(named)} to grab, but the invoice takes {n0(pairs)} {pairs === 1 ? "unit" : "units"}. Lower one or raise the units.</p>}
          {!overNamed && named > 0 && named < pairs && <p className="text-[12px] text-muted mt-2">{n0(pairs - named)} of the {n0(pairs)} units name no product, so no box goes down for them.</p>}
          {named === 0 && <p className="text-[12px] text-muted mt-2">No product named: the load's units go down, but no box does.</p>}
          {plan && named > 0 && <div className="mt-3"><GrabList plan={plan} lines={held?.load.lines ?? []} /></div>}
        </div>
      )}
      {!onBuy && lid && by === "count" && <p className="text-[12px] text-muted mt-1">No style is named, so the delivery's total goes down but no one style does.</p>}
      {!onBuy && lid && !buy && <p className="text-[12px] text-muted mt-1">No buy is recorded on this delivery, so there is no cost to put on. Record what you paid on the delivery's Cost and sales.</p>}
      {onBuy && costOn && buy && !(landedOf(buy) > 0) && <p className="text-[12px] text-muted mt-1">This load has no cost yet. The deal gets its cost a unit once the load's goods and shipping in are entered.</p>}
      {costOn && buy && landedOf(buy) > 0 && (
        <p className="text-[12.5px] text-ink-2 mt-2 tabular-nums">
          {money(r2(buy.unit_goods))} a {one} + {money(r2(buy.unit_ship))} shipping in = {money(landedOf(buy))} landed, from {buy.name}.
          {pairs > 0 && landed > 0 && <> On the deal: {n0(pairs)} {many} × {money(landed)} = <span className="font-semibold text-ink">{money(r2(pairs * landed))}</span>, one supplier line.</>}
        </p>
      )}
      {costOn && buy && buy.unit_markup > 0 && (
        <p className="text-[12px] text-muted mt-1 tabular-nums">Logistics markup on the trucks, {perUnit(buy.unit_markup)} a {one}, is not in this cost: it is his pay, taken off the deal's split.</p>
      )}
      <div className="flex gap-2 mt-3">
        <button onClick={() => { void link(); }} disabled={!ready || busy} className={WH_BTN_PRIMARY}>{busy ? "Linking" : "Link it"}</button>
        <button onClick={onCancel} className={WH_BTN_SECONDARY}>Cancel</button>
      </div>
    </div>
  );
}

/** The card over any page: from an invoice or a deal. */
export function LinkDeliveryModal({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-[640px] max-h-[88vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <LinkDelivery invoice={invoice} onLinked={() => onClose()} onCancel={onClose} />
      </div>
    </div>
  );
}
