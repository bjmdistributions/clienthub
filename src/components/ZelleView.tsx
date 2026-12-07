import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { BankTxn, BankTxnReviewPatch } from "../lib/api";
import { fmtAmount, localDay } from "../lib/format";
import { taxOf, zelleFiledAs, zelleGroups, zelleTotals, type ZelleGroup } from "../lib/chartOfAccounts";
import { CategoryPicker, bookedByCategory, catGroup, catLabel, customCategories, useCustomCategories } from "./FinancialsView";
import StatusPill from "./StatusPill";
import { Tabs } from "./ui";
import { Figures, TaxMark, YearSelect, yearsOf } from "./BooksParts";
import { toast } from "./Toast";

// R-737 (Jack, 2026-12-07): "a screen where i can look at all zelle payments and determine how to write those off.
// i have a lot of zelle payments to my mom that are actually me paying her for a membership or a phone bill".
//
// Every Zelle payment of a year, grouped by person. A Zelle says who was paid, never what for, so each payment is
// filed here under what it really paid for, and the screen says what that does to the return.

const COLS = "grid grid-cols-[minmax(0,1fr)_auto_20px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_130px_20px] gap-x-5 items-center";
const day = (d: string) => new Date(`${(d || "").slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const filedName = (k: string) => (k === "" ? "not sorted" : k === "deal" ? "tied to a deal" : catLabel(k));

export default function ZelleView({ txns, onSet, onOpenRow, onCategories }: {
  txns: BankTxn[];
  onSet: (t: BankTxn, patch: BankTxnReviewPatch) => Promise<boolean>;
  onOpenRow: (id: string, amount: number) => void;
  onCategories: () => void;
}) {
  useCustomCategories();
  const thisYear = Number(localDay().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [dir, setDir] = useState<"out" | "in">("out");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");

  // A row the bank took back is not money that moved.
  const groups = useMemo(() => zelleGroups(txns.filter((t) => !t.retracted), year, dir), [txns, year, dir]);
  const all = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const tot = useMemo(() => zelleTotals(all, catGroup), [all]);
  const sent = dir === "out";

  const file = (t: BankTxn, category: string) =>
    onSet(t, bookedByCategory(category) ? { category, reviewed: true } : { category });
  const fileUnsorted = async (g: ZelleGroup<BankTxn>, category: string) => {
    const rows = g.rows.filter((t) => zelleFiledAs(t) === "");
    setBusy(g.person);
    let done = 0;
    for (const t of rows) { if (await file(t, category)) done += 1; }
    setBusy("");
    toast(`${done} ${done === 1 ? "payment" : "payments"} ${sent ? "to" : "from"} ${g.person} filed as ${catLabel(category)}`, "success");
  };
  const toggle = (p: string) => setOpen((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 basis-40 grow">
          <h3 className="text-[15px] font-medium text-ink">Zelle</h3>
          <p className="ui-note mt-0.5 max-w-[680px]">A Zelle shows who was paid, never what for. File each payment under what it really paid for, and this page says what that does to your tax return. <button type="button" className="ui-link" onClick={onCategories}>See what each category means</button></p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Tabs label="Direction" value={dir} onChange={(v) => setDir(v as "out" | "in")} tabs={[{ id: "out", label: "Sent" }, { id: "in", label: "Received" }]} />
          <YearSelect years={yearsOf(txns, thisYear)} value={year} onChange={setYear} />
        </div>
      </div>

      <Figures items={sent ? [
        { label: `Sent by Zelle in ${year}`, value: fmtAmount(tot.total), sub: `${all.length} ${all.length === 1 ? "payment" : "payments"} to ${groups.length} ${groups.length === 1 ? "person" : "people"}` },
        { label: "Write-off", value: fmtAmount(tot.writeoff), sub: "Filed as a business cost, or tied to a deal", tone: tot.writeoff >= 0.005 ? "success" : undefined },
        { label: "Not a write-off", value: fmtAmount(tot.not + tot.other), sub: "Owner draws, transfers, personal return" },
        { label: "Not sorted", value: fmtAmount(tot.unsorted), sub: tot.unsortedRows ? `${tot.unsortedRows} ${tot.unsortedRows === 1 ? "payment counts" : "payments count"} nowhere until filed` : "Every payment is filed", tone: tot.unsortedRows ? "danger" : undefined },
      ] : [
        { label: `Received by Zelle in ${year}`, value: fmtAmount(tot.total), sub: `${all.length} ${all.length === 1 ? "payment" : "payments"} from ${groups.length} ${groups.length === 1 ? "person" : "people"}` },
        { label: "Income", value: fmtAmount(tot.other), sub: "Filed as a sale or other income, or tied to a deal" },
        { label: "Not income", value: fmtAmount(tot.not + tot.writeoff), sub: "Money you put in, transfers, money back" },
        { label: "Not sorted", value: fmtAmount(tot.unsorted), sub: tot.unsortedRows ? `${tot.unsortedRows} ${tot.unsortedRows === 1 ? "payment counts" : "payments count"} nowhere until filed` : "Every payment is filed", tone: tot.unsortedRows ? "danger" : undefined },
      ]} />

      {groups.length === 0 && (
        <p className="ui-note pt-4">No Zelle payments {sent ? "sent" : "received"} in {year}. A payment shows here when the bank's own words say Zelle, or when you set its method to Zelle in the Ledger.</p>
      )}

      {groups.length > 0 && (
        <section className="pt-4">
          <div className={`${COLS} pb-2.5`}>
            <div className="ui-label">{sent ? "Paid to" : "Paid by"}</div>
            <div className="hidden lg:block ui-label">Filed as</div>
            <div className="ui-label text-right">Total</div>
            <div />
          </div>
          {groups.map((g) => {
            const isOpen = open.has(g.person);
            const unsorted = g.rows.filter((t) => zelleFiledAs(t) === "").length;
            return (
              <div key={g.person} className="border-t border-line">
                <div role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(g.person)}
                  onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(g.person); } }}
                  className={`${COLS} py-3 cursor-pointer`}>
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-ink truncate">{g.person}</div>
                    <div className="text-[12.5px] text-muted tabular-nums">{g.rows.length} {g.rows.length === 1 ? "payment" : "payments"}{unsorted ? <span className="text-danger-ink">{`, ${unsorted} not sorted`}</span> : null}</div>
                  </div>
                  <div className="hidden lg:block min-w-0 text-[13px] text-ink-2 leading-snug">
                    {g.filed.slice(0, 3).map(([k, amt], i) => (
                      <span key={k} className={k === "" ? "text-danger-ink" : ""}>{i > 0 ? ", " : ""}<span className="tabular-nums">{fmtAmount(amt)}</span> {filedName(k)}</span>
                    ))}
                    {g.filed.length > 3 ? `, and ${g.filed.length - 3} more` : ""}
                  </div>
                  <div className="text-right text-[14px] font-medium text-ink tabular-nums">{fmtAmount(g.total)}</div>
                  {isOpen ? <ChevronDown size={16} className="text-muted" /> : <ChevronRight size={16} className="text-muted" />}
                </div>
                {isOpen && (
                  <div className="pb-4 pl-0 lg:pl-5 pr-10">
                    {unsorted > 0 && (
                      <div className="flex items-center gap-2 flex-wrap pb-3 text-[13px] text-ink-2">
                        <span className="min-w-0">File the {unsorted} not sorted as</span>
                        <CategoryPicker value="" placeholder={busy === g.person ? "Filing" : "Choose a category"} onChange={(v) => { if (v && busy === "") fileUnsorted(g, v); }} />
                        <span className="ui-note basis-40 grow">Payments you already filed stay as they are.</span>
                      </div>
                    )}
                    {g.rows.map((t) => {
                      const k = zelleFiledAs(t);
                      const own = customCategories().find((c) => c.value === t.category);
                      const tax = k === "deal" || k === "" ? null : taxOf(t.category, catGroup(t.category), own?.hint);
                      return (
                        <div key={t.id} className="border-t border-line py-2.5 grid grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[64px_minmax(0,1fr)_minmax(0,1fr)_200px_150px_104px] gap-x-4 gap-y-2 items-center">
                          <div className="hidden xl:block text-[13px] text-muted tabular-nums">{day(t.posted_at)}</div>
                          <div className="min-w-0">
                            <div className="text-[13px] text-ink-2 truncate" title={t.description}><span className="xl:hidden text-muted tabular-nums">{day(t.posted_at)} </span>{t.description}</div>
                          </div>
                          <div className="xl:hidden text-right text-[13.5px] text-ink tabular-nums">{fmtAmount(t.amount)}</div>
                          <input defaultValue={t.note || ""} key={`${t.id}:${t.note || ""}`} placeholder="What it paid for" aria-label="What it paid for" maxLength={200}
                            onBlur={(e) => { const v = e.target.value.trim(); if (v !== (t.note || "").trim()) onSet(t, { note: v }); }}
                            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                            className="col-span-2 xl:col-span-1 h-8 px-2.5 rounded-lg border border-line bg-surface text-[13px] text-ink placeholder:text-faint focus:outline-none focus:border-ink min-w-0" />
                          <div className="min-w-0">
                            {k === "deal"
                              ? <button type="button" className="ui-link" onClick={() => onOpenRow(t.id, t.amount)}>Open in the Ledger</button>
                              : <CategoryPicker value={t.category || ""} placeholder="Choose a category" onChange={(v) => file(t, v)} />}
                          </div>
                          <div className="justify-self-end xl:justify-self-start">
                            {k === "deal" ? <StatusPill tone="success">Tied to a deal</StatusPill>
                              : tax ? <TaxMark tax={tax.tax} />
                              : <StatusPill tone="danger">Not sorted</StatusPill>}
                          </div>
                          <div className="hidden xl:block text-right text-[13.5px] text-ink tabular-nums">{fmtAmount(t.amount)}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          <div className="border-t border-line" />
        </section>
      )}

      <p className="ui-note pt-5 max-w-[680px]">A payment to a family member for a business bill is filed as that bill, for the business share only. Keep the bill itself: a Zelle to a relative is not proof of what it paid for. Money for yourself or your household is an owner draw.</p>
    </div>
  );
}
