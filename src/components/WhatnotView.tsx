import { useEffect, useMemo, useState } from "react";
import { api, type BankTxn, type BankTxnReviewPatch } from "../lib/api";
import { fmtAmount, localDay, parseAmount } from "../lib/format";
import { whatnotYear, type WhatnotYears } from "../lib/chartOfAccounts";
import { catLabel } from "./FinancialsView";
import { Button } from "./ui";
import { Figures, YearSelect, yearsOf } from "./BooksParts";
import { toast } from "./Toast";

// R-735 (Jack, 2026-12-07): "group all those payments and count them towards inventory for stuff on whatnot, and
// then put all whatnot payouts in a single category where i can see return on it."
//
// Stock bought for Whatnot cannot be traced piece by piece, so the year works on a count: stock on hand at the
// start, plus what was bought, less what is counted unsold at the end, is the cost of what sold. Sales are the
// payouts plus the fees Whatnot kept first. The count also feeds the tax report (chart.rs `whatnot_rows`).

const day = (d: string) => new Date(`${(d || "").slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const errText = (e: unknown) => (typeof e === "string" ? e : (e as Error)?.message || "That did not save");
const PARTS: [string, string, string][] = [
  ["whatnot_stock", "Stock bought", "File a buy as Whatnot stock bought, in To book, the Ledger or Zelle."],
  ["whatnot_payout", "Payouts", "File each deposit from Whatnot as Whatnot payout."],
  ["whatnot_fees", "Fees paid from the bank", "Charges Whatnot took from your bank or card, such as labels."],
];

export default function WhatnotView({ txns, years, onSaved, onSet, onOpenRow, onZelle }: {
  txns: BankTxn[];
  years: WhatnotYears;
  onSaved: () => void;
  onSet: (t: BankTxn, patch: BankTxnReviewPatch) => Promise<boolean>;
  onOpenRow: (id: string, amount: number) => void;
  onZelle: () => void;
}) {
  const thisYear = Number(localDay().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const y = useMemo(() => whatnotYear(txns.filter((t) => !t.retracted), years, year), [txns, years, year]);
  const saved = years[String(year)] ?? {};
  const [end, setEnd] = useState("");
  const [fees, setFees] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setEnd(typeof saved.end === "number" ? saved.end.toFixed(2) : "");
    setFees(typeof saved.fees === "number" ? saved.fees.toFixed(2) : "");
  }, [year, saved.end, saved.fees]);

  const inYear = (t: BankTxn) => !t.retracted && (t.posted_at || "").slice(0, 4) === String(year);
  // Bank rows that name Whatnot and are not filed anywhere yet: one press files each.
  const loose = useMemo(() => txns.filter((t) => inYear(t) && !t.category && (t.alloc_count ?? 0) === 0 &&
    /whatnot/i.test(`${t.description} ${t.counterparty_name}`)).sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [txns, year]);

  const num = (s: string) => (s.trim() === "" ? null : parseAmount(s, NaN));
  const dirty = (num(end) ?? -1) !== (saved.end ?? -1) || (num(fees) ?? -1) !== (saved.fees ?? -1);
  const save = async () => {
    const e = num(end), f = num(fees);
    if ((e !== null && !(e >= 0)) || (f !== null && !(f >= 0))) { toast("Enter an amount of 0 or more, or leave the box empty", "error"); return; }
    setBusy(true);
    try { await api.whatnotSetYear(year, e, f); onSaved(); toast(`${year} saved. The tax report reads it now.`, "success"); }
    catch (err) { toast(errText(err), "error"); }
    finally { setBusy(false); }
  };

  const allFees = y.feesKept + y.feesPaid;
  const pct = y.returnOn === null ? "" : `${(y.returnOn * 100).toFixed(1)}% on what it cost`;
  const field = "h-9 w-40 px-3 rounded-lg border border-line bg-surface text-[14px] text-ink text-right tabular-nums placeholder:text-faint focus:outline-none focus:border-ink";
  const line = "flex items-baseline justify-between gap-4 py-2.5 border-t border-line text-[14px]";

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 basis-40 grow">
          <h3 className="text-[15px] font-medium text-ink">Whatnot</h3>
          <p className="ui-note mt-0.5 max-w-[680px]">What you bought to sell on Whatnot, what Whatnot paid you, and what you made on it. You do not match each sale to a receipt: you count what is left at the end of the year.</p>
        </div>
        <YearSelect years={yearsOf(txns, thisYear)} value={year} onChange={setYear} />
      </div>

      <Figures items={[
        { label: `Sales in ${year}`, value: fmtAmount(y.gross), sub: `${fmtAmount(y.payouts)} paid out, ${fmtAmount(y.feesKept)} kept by Whatnot first` },
        { label: "Fees", value: fmtAmount(allFees), sub: y.gross > 0.004 ? `${((allFees / y.gross) * 100).toFixed(1)}% of sales` : "Kept from payouts and paid from the bank" },
        { label: "Cost of what sold", value: y.cost === null ? "Not counted" : fmtAmount(y.cost), sub: y.cost === null ? `${fmtAmount(y.begin + y.bought)} of stock so far. Enter the year-end count below.` : "Start stock, plus bought, less the count" },
        { label: "Made", value: y.profit === null ? "Not counted" : fmtAmount(y.profit), sub: y.profit === null ? "Shows once the year is counted" : pct || "Sales less fees and cost",
          tone: y.profit === null ? undefined : y.profit < -0.004 ? "danger" : "success" },
      ]} />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-12 gap-y-6 pt-4">
        <section className="min-w-0">
          <h4 className="text-[14px] font-medium text-ink pb-2">Stock in {year}</h4>
          <div className={line}><span className="text-ink-2 min-w-0">On hand on 1 January <span className="text-muted">(the {year - 1} count)</span></span><span className="tabular-nums text-ink">{fmtAmount(y.begin)}</span></div>
          <div className={line}><span className="text-ink-2">Bought in {year}</span><span className="tabular-nums text-ink">{fmtAmount(y.bought)}</span></div>
          <div className={line}><span className="text-ink-2">Still unsold at the year-end count</span><span className="tabular-nums text-ink">{y.end === null ? "Not counted" : `-${fmtAmount(y.end)}`}</span></div>
          <div className={`${line} font-medium`}><span className="text-ink">Cost of what sold</span><span className="tabular-nums text-ink">{y.cost === null ? "Not counted" : fmtAmount(y.cost)}</span></div>
          <div className="border-t border-line" />
          <p className="ui-note mt-2">This is the figure your return uses for Whatnot stock. Until the year is counted, the tax report treats everything bought as sold.</p>
        </section>

        <section className="min-w-0">
          <h4 className="text-[14px] font-medium text-ink pb-2">Year-end count and fees</h4>
          <label className="flex items-center justify-between gap-4 py-2 border-t border-line flex-wrap">
            <span className="min-w-0 basis-40 grow">
              <span className="block text-[14px] text-ink">Cost of stock still unsold on 31 December {year}</span>
              <span className="block text-[12.5px] text-muted leading-snug mt-0.5">What you paid for it, not what you hope to sell it for. For a mixed lot use the average: a $300 lot of 60 pieces is $5 a piece.</span>
            </span>
            <input value={end} onChange={(e) => setEnd(e.target.value)} inputMode="decimal" placeholder="Not counted" className={field} aria-label={`Cost of unsold stock at the end of ${year}`} />
          </label>
          <label className="flex items-center justify-between gap-4 py-2 border-t border-line flex-wrap">
            <span className="min-w-0 basis-40 grow">
              <span className="block text-[14px] text-ink">Fees Whatnot kept before paying out in {year}</span>
              <span className="block text-[12.5px] text-muted leading-snug mt-0.5">From your Whatnot seller reports. Your payouts are after these fees; adding them back shows sales in full, the way Whatnot reports them on its tax form.</span>
            </span>
            <input value={fees} onChange={(e) => setFees(e.target.value)} inputMode="decimal" placeholder="0.00" className={field} aria-label={`Fees Whatnot kept in ${year}`} />
          </label>
          <div className="border-t border-line pt-3 flex items-center gap-3 flex-wrap">
            <Button variant="ink" onClick={save} disabled={busy || !dirty}>Save {year}</Button>
            {!dirty && (typeof saved.end === "number" || typeof saved.fees === "number") && <span className="ui-note">Saved. Leave a box empty to clear it.</span>}
          </div>
        </section>
      </div>

      {loose.length > 0 && (
        <section className="pt-6">
          <h4 className="text-[14px] font-medium text-ink">Not filed yet <span className="text-muted font-normal tabular-nums">{loose.length}</span></h4>
          <p className="ui-note mt-0.5 pb-2">Bank rows in {year} that name Whatnot and sit in no category.</p>
          {loose.map((t) => {
            const cat = t.direction === "in" ? "whatnot_payout" : "whatnot_fees";
            return (
              <div key={t.id} className="border-t border-line py-2.5 flex items-center gap-x-4 gap-y-2 flex-wrap">
                <span className="w-14 text-[13px] text-muted tabular-nums">{day(t.posted_at)}</span>
                <span className="min-w-0 basis-40 grow text-[13px] text-ink-2 truncate" title={t.description}>{t.description}</span>
                <span className="text-[13.5px] text-ink tabular-nums">{t.direction === "in" ? "" : "-"}{fmtAmount(t.amount)}</span>
                <Button size="sm" onClick={() => onSet(t, { category: cat, reviewed: true })}>File as {catLabel(cat)}</Button>
              </div>
            );
          })}
          <div className="border-t border-line" />
        </section>
      )}

      {PARTS.map(([cat, title, how]) => {
        const rows = txns.filter((t) => inYear(t) && t.category === cat).sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
        const total = rows.reduce((s, t) => s + ((t.direction === "out") === (cat !== "whatnot_payout") ? t.amount : -t.amount), 0);
        return (
          <section key={cat} className="pt-6">
            <div className="flex items-baseline justify-between gap-4 flex-wrap pb-2">
              <h4 className="text-[14px] font-medium text-ink min-w-0 basis-40 grow">{title} <span className="text-muted font-normal tabular-nums">{rows.length}</span></h4>
              <span className="text-[14px] font-medium text-ink tabular-nums">{fmtAmount(total)}</span>
            </div>
            {rows.length === 0 && (
              <p className="ui-note border-t border-line pt-2.5">{how}{cat === "whatnot_stock" ? <> <button type="button" className="ui-link" onClick={onZelle}>Find the buys in Zelle</button></> : null}</p>
            )}
            {rows.map((t) => (
              <div key={t.id} className="border-t border-line py-2.5 flex items-center gap-x-4 gap-y-1 flex-wrap">
                <span className="w-14 text-[13px] text-muted tabular-nums">{day(t.posted_at)}</span>
                <span className="min-w-0 basis-40 grow text-[13px] text-ink-2 truncate" title={t.description}>{t.counterparty_name || t.description}{t.note ? <span className="text-muted">{`, ${t.note}`}</span> : null}</span>
                <span className="text-[13.5px] text-ink tabular-nums">{fmtAmount(t.amount)}</span>
                <button type="button" className="ui-link" onClick={() => onOpenRow(t.id, t.amount)}>Open</button>
              </div>
            ))}
            {rows.length > 0 && <div className="border-t border-line" />}
            {rows.length > 0 && cat === "whatnot_stock" && <p className="ui-note mt-2">Paid a seller by Zelle? <button type="button" className="ui-link" onClick={onZelle}>Find the buys in Zelle</button></p>}
          </section>
        );
      })}
    </div>
  );
}
