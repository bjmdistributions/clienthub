// R-734 (Jack, 2026-12-07: "i dont see a way when i link an invoice or try selling inventory from my warehouse that is
// mapped where it tells me where to grab and how many boxes to make the sale", then "Take them off"): a load counted
// box by box names the boxes an invoice takes, pallet by pallet in the order they stand, and the take comes off them.
// The plan and the take are the shoe deliveries' own (case_core::allocate / take, R-554) run on the delivery that holds
// the load's pallets; this file is the load's wording of it (units, not pairs and sizes). Phone twin: `grab*` in app.js.

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { CaseLine, LoadDetail, LoadLine, PickPlan } from "../lib/deliveries";
import { ORDER_SIZE, lineTitle } from "../lib/deliveries";
import { WH_CARD, n0 } from "./warehouseUi";

const some = (n: number, one: string, more: string) => `${n0(n)} ${n === 1 ? one : more}`;
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The delivery that holds a load's pallets and boxes, or null when the load is on no pallets. */
export async function boxesOfLoad(buyId: string): Promise<LoadDetail | null> {
  const mine = (await api.listWarehouseLoads(true)).find((l) => l.buy_id === buyId && !l.archived);
  return mine ? api.getWarehouseLoad(mine.id) : null;
}

/** The id of the take an invoice made on a delivery (one per invoice and delivery). */
export const outIdOf = (invoiceId: string, loadId: string) => `out-${invoiceId}-${loadId}`;

/** A product of the load with units still in boxes. */
export type GrabProduct = { line_id: string; size: string; name: string; left: number };

/** What can be grabbed: every product with units left in a box, in the load's own order. */
export function grabProducts(held: LoadDetail | null): GrabProduct[] {
  if (!held) return [];
  const lines = held.load.lines ?? [];
  const out: GrabProduct[] = [];
  for (const s of held.stock.lines) {
    const l = lines.find((x) => x.id === s.line_id);
    if (!l) continue;
    for (const z of s.sizes) {
      if (z.left > 0) out.push({ line_id: l.id, size: z.size, name: z.size === ORDER_SIZE ? lineTitle(l) : `${lineTitle(l)}, ${z.size}`, left: z.left });
    }
  }
  return out;
}

export const grabKey = (p: { line_id: string; size: string }) => `${p.line_id}/${p.size}`;

/**
 * How many of each product an invoice takes, guessed from its lines: a line whose words are the product's (either
 * holds the other) takes its quantity, as far as the boxes go. A load with one product takes the invoice's units.
 * Only a first guess: every figure can be changed on the card.
 */
export function guessGrab(products: GrabProduct[], lines: { description: string; qty: number }[], units: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (products.length === 1) {
    const n = Math.min(products[0].left, Math.max(0, Math.round(units)));
    if (n > 0) out[grabKey(products[0])] = n;
    return out;
  }
  for (const l of lines) {
    const a = fold(l.description);
    const q = Math.max(0, Math.round(l.qty));
    if (!a || !q) continue;
    const hits = products.filter((p) => { const b = fold(p.name); return !!b && (a === b || a.includes(b) || b.includes(a)); });
    if (hits.length !== 1) continue;
    const k = grabKey(hits[0]);
    out[k] = Math.min(hits[0].left, (out[k] ?? 0) + q);
  }
  return out;
}

export const grabTakes = (products: GrabProduct[], want: Record<string, number>): CaseLine[] =>
  products.map((p) => ({ line_id: p.line_id, size: p.size, pairs: Math.max(0, Math.floor(want[grabKey(p)] ?? 0)) })).filter((t) => t.pairs > 0);

/** The boxes to go to, pallet by pallet. */
export function GrabList({ plan, lines }: { plan: PickPlan; lines: LoadLine[] }) {
  const name = (t: CaseLine) => {
    const l = lines.find((x) => x.id === t.line_id);
    return l ? (t.size === ORDER_SIZE ? lineTitle(l) : `${lineTitle(l)}, ${t.size}`) : "A product no longer listed";
  };
  const groups: { pallet: number; location: string; boxes: PickPlan["boxes"] }[] = [];
  for (const b of plan.boxes) {
    let g = groups.find((x) => x.pallet === b.pallet);
    if (!g) { g = { pallet: b.pallet, location: b.location, boxes: [] }; groups.push(g); }
    g.boxes.push(b);
  }
  const nBoxes = plan.boxes.filter((b) => !b.loose).length;
  const short = plan.short.filter((x) => x.asked > x.taken);
  if (!plan.boxes.length && !short.length && !plan.unnamed.length) return <p className="text-[12.5px] text-muted">Nothing to grab.</p>;
  return (
    <div>
      {plan.boxes.length > 0 && <p className="text-[12.5px] text-ink-2 tabular-nums">{some(plan.pallets, "pallet", "pallets")}, {some(nBoxes, "box", "boxes")}, {some(plan.pairs, "unit", "units")}.</p>}
      {groups.map((g) => (
        <div key={g.pallet} className="mt-2.5">
          <div className="text-[13px] font-semibold text-ink">Go to {g.location || `pallet ${g.pallet}`}{g.location && <span className="font-normal text-muted"> pallet {g.pallet}</span>}</div>
          <div className={`${WH_CARD} mt-1 overflow-hidden`}>
            {g.boxes.map((b) => (
              <div key={b.case_id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2 border-b border-line last:border-b-0">
                <div className="min-w-0 basis-40 flex-1">
                  <div className="text-[13px] font-semibold text-ink">{b.loose ? "Loose on the pallet" : `Box ${b.code || b.number}`}</div>
                  {b.takes.map((t) => <div key={`${t.line_id}/${t.size}`} className="text-[12px] text-muted"><span className="text-ink-2">{name(t)}</span>: {n0(t.pairs)}</div>)}
                </div>
                <div className="text-[13px] font-semibold text-ink whitespace-nowrap tabular-nums">{b.whole ? `Take the whole box (${n0(b.pairs)})` : b.loose ? `Take ${n0(b.pairs)}` : `Open it, take ${n0(b.pairs)}`}</div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {short.length > 0 && (
        <div className="mt-2.5">
          <div className="text-[13px] font-semibold text-warning-ink">Not in any box</div>
          {short.map((x) => <div key={`${x.line_id}/${x.size}`} className="text-[12.5px] text-muted">{name({ line_id: x.line_id, size: x.size, pairs: 0 })}: {n0(x.asked - x.taken)} of {n0(x.asked)} not found</div>)}
        </div>
      )}
    </div>
  );
}

/** A sale already on a load: the boxes it took, each where it stands now. */
export function SaleGrab({ loadId, invoiceId, lines, title, onClose }: { loadId: string; invoiceId: string; lines: LoadLine[]; title: string; onClose: () => void }) {
  const [plan, setPlan] = useState<PickPlan | null | undefined>(undefined);
  useEffect(() => {
    setPlan(undefined);
    api.loadOutPick(loadId, outIdOf(invoiceId, loadId)).then(setPlan).catch(() => setPlan(null));
  }, [loadId, invoiceId]);
  return (
    <div className={`${WH_CARD} bg-surface p-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="text-[14px] font-semibold text-ink min-w-0 basis-40 flex-1">{title}</div>
        <button type="button" onClick={onClose} className="text-[12.5px] text-muted hover:text-ink-2">Close</button>
      </div>
      <div className="mt-2">
        {plan === undefined ? <p className="text-[12.5px] text-muted">Loading…</p>
          : plan === null ? <p className="text-[12.5px] text-muted">This sale named no boxes.</p>
          : <GrabList plan={plan} lines={lines} />}
      </div>
    </div>
  );
}
