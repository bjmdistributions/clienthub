// R-697: lines taken from someone else's invoice (Excel or a PDF with real text) onto ours, and the
// price of the ticked lines changed together. The sheet is read by manifestGrid.ts: Jack clicks the
// description, quantity and price headings and ticks the rows. Nothing is guessed and nothing is read
// by AI. The phone's copy is ivi* in clienthub-api www/app.js; keep the two the same.
import type { Line } from "./manifestGrid";

export interface TakenLine { description: string; qty: number; rate: number; amount: number }

const round = (n: number, places: number) => { const f = 10 ** places; return Math.round(n * f) / f; };

/** A line read off the sheet as an invoice line. No quantity picked or read is 1. The rate is the
 *  price each, else the line total over the quantity. */
export function toInvoiceLine(l: Line): TakenLine {
  const qty = l.qty ?? 1;
  const rate = l.each ?? (l.value != null ? round(qty ? l.value / qty : l.value, 4) : 0);
  return { description: l.name, qty, rate, amount: qty * rate };
}

/** A rate after "raise by 2 dollars" or "lower by 10 percent". Rounded to the cent, or to 4 places
 *  when the rate already had more than 2 (a bulk price like 0.125 keeps its precision). */
export function changeRate(rate: number, by: number, unit: "$" | "%", dir: 1 | -1): number {
  const next = unit === "%" ? rate * (1 + (dir * by) / 100) : rate + dir * by;
  const fine = Math.abs(round(rate, 2) - rate) > 1e-9;
  return round(next, fine ? 4 : 2);
}
