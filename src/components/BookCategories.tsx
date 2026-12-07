import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { api, type BankTxn } from "../lib/api";
import { fmtAmount, localDay } from "../lib/format";
import { GROUP_TAX, isWriteOff, taxOf, type CustomCategory } from "../lib/chartOfAccounts";
import { CATEGORIES, CAT_GROUP_ORDER, customCategories, loadCustomCategories, useCustomCategories } from "./FinancialsView";
import { Button, Tabs } from "./ui";
import { TaxMark } from "./BooksParts";
import { toast } from "./Toast";

// R-736 (Jack, 2026-12-07): "a screen where it shows all my options for book keeping and have it indicate to me
// which is actually a write off for tax purposes. in the past i have mislabeled stuff and i need to be fully
// accurate. allow me to add new sections."
//
// Every category in the books, group by group: what belongs in it, what it does to the return, and what he has
// filed under it this year. He can add his own under any group; it takes that group's treatment.

const COLS = "grid grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_170px_150px_112px] gap-x-5 items-center";
const errText = (e: unknown) => (typeof e === "string" ? e : (e as Error)?.message || "That did not save");

export default function BookCategories({ txns }: { txns: BankTxn[] }) {
  useCustomCategories();
  const year = Number(localDay().slice(0, 4));
  const [show, setShow] = useState("all");
  const [q, setQ] = useState("");
  const [form, setForm] = useState<{ value: string | null; group: string; label: string; hint: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // What is filed under each category this year: [amount, rows]. A row tied to a deal counts under its own category.
  const used = useMemo(() => {
    const m = new Map<string, [number, number]>();
    for (const t of txns) {
      if (!t.category || t.retracted || (t.posted_at || "").slice(0, 4) !== String(year)) continue;
      const cur = m.get(t.category) ?? [0, 0];
      m.set(t.category, [cur[0] + t.amount, cur[1] + 1]);
    }
    return m;
  }, [txns, year]);

  const own = customCategories();
  const rows = CATEGORIES.filter((c) => c.value && !c.hidden).map((c) => {
    const mine = own.find((o) => o.value === c.value);
    const t = taxOf(c.value, c.group, mine?.hint);
    return { ...c, mine, tax: t.tax, line: t.line };
  });
  const s = q.trim().toLowerCase();
  const visible = rows.filter((c) =>
    (show === "all" || (show === "writeoff" ? isWriteOff(c.tax) : show === "not" ? !isWriteOff(c.tax) && c.tax !== "income" : c.tax === "income")) &&
    (!s || `${c.label} ${c.line} ${c.group}`.toLowerCase().includes(s)));

  const save = async () => {
    if (!form) return;
    setBusy(true);
    try {
      await api.chartCustomSave(form.value, form.group, form.label, form.hint);
      await loadCustomCategories();
      toast(form.value ? "Category changed" : `${form.label.trim()} added. It is in every category list now.`, "success");
      setForm(null);
    } catch (e) { toast(errText(e), "error"); }
    finally { setBusy(false); }
  };
  const remove = async (c: CustomCategory) => {
    if (!window.confirm(`Take ${c.label} off the list?`)) return;
    try { await api.chartCustomRemove(c.value); await loadCustomCategories(); toast(`${c.label} removed`, "success"); }
    catch (e) { toast(errText(e), "error"); }
  };

  const field = "h-9 px-3 rounded-lg border border-line bg-surface text-[13px] text-ink focus:outline-none focus:border-ink";
  const formTax = form ? GROUP_TAX[form.group] : null;

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 basis-40 grow">
          <h3 className="text-[15px] font-medium text-ink">Categories</h3>
          <p className="ui-note mt-0.5 max-w-[680px]">Every way money can be filed in your books, and what each one does to your tax return. File a transaction under the line that says what it really paid for.</p>
        </div>
        <Button variant="ink" icon={<Plus size={14} />} onClick={() => setForm({ value: null, group: "Operating expenses", label: "", hint: "" })}>Add a category</Button>
      </div>

      {form && (
        <div className="border-t border-line pt-4 pb-2 space-y-3">
          <h4 className="text-[14px] font-medium text-ink">{form.value ? "Change this category" : "A category of your own"}</h4>
          <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_260px] gap-3 max-w-[760px]">
            <label className="block">
              <span className="ui-label">Name</span>
              <input autoFocus value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} maxLength={60}
                placeholder="Phone plan" className={`${field} w-full mt-1`} />
            </label>
            <label className="block">
              <span className="ui-label">Group</span>
              <select value={form.group} disabled={!!form.value} onChange={(e) => setForm({ ...form, group: e.target.value })}
                className={`${field} w-full mt-1 disabled:opacity-60`}>
                {CAT_GROUP_ORDER.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </label>
            <label className="block md:col-span-2">
              <span className="ui-label">What goes in it</span>
              <input value={form.hint} onChange={(e) => setForm({ ...form, hint: e.target.value })} maxLength={200}
                placeholder="The business line on the family phone plan" className={`${field} w-full mt-1`} />
            </label>
          </div>
          {formTax && (
            <p className="text-[13px] text-ink-2 flex items-center gap-2 flex-wrap">
              <TaxMark tax={formTax.tax} /> <span className="min-w-0 basis-40 grow">{formTax.line}{form.value ? " The group cannot change once money is filed under it." : ""}</span>
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button variant="ink" onClick={save} disabled={busy || !form.label.trim()}>{form.value ? "Save" : "Add category"}</Button>
            <Button onClick={() => setForm(null)} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap border-t border-line pt-3">
        <Tabs label="Show" value={show} onChange={setShow} tabs={[
          { id: "all", label: "All", count: rows.length },
          { id: "writeoff", label: "Write-offs", count: rows.filter((c) => isWriteOff(c.tax)).length },
          { id: "not", label: "Not a write-off", count: rows.filter((c) => !isWriteOff(c.tax) && c.tax !== "income").length },
          { id: "income", label: "Income", count: rows.filter((c) => c.tax === "income").length },
        ]} />
        <label className="ui-search">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a category, like cash back" aria-label="Find a category" />
        </label>
      </div>

      {visible.length === 0 && <p className="ui-note pt-4">No category matches. Add one of your own with Add a category.</p>}

      {CAT_GROUP_ORDER.map((g) => {
        const list = visible.filter((c) => c.group === g);
        if (list.length === 0) return null;
        return (
          <section key={g} className="pt-6">
            <div className={`${COLS} pb-2.5`}>
              <div className="min-w-0">
                <h4 className="text-[14px] font-medium text-ink">{g} <span className="text-muted font-normal tabular-nums">{list.length}</span></h4>
                <p className="ui-note mt-0.5">{GROUP_TAX[g].line}</p>
              </div>
              <div className="hidden lg:block ui-label">On your return</div>
              <div className="hidden lg:block ui-label text-right">Filed in {year}</div>
              <div className="hidden lg:block" />
            </div>
            {list.map((c) => {
              const u = used.get(c.value);
              return (
                <div key={c.value} className={`${COLS} border-t border-line py-3`}>
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-ink">{c.label}{c.mine ? <span className="ml-2 text-[12px] font-normal text-muted">Yours</span> : null}</div>
                    <div className="text-[13px] text-muted leading-snug mt-0.5">{c.line}</div>
                    <div className="lg:hidden text-[12px] text-muted tabular-nums mt-1">{u ? `${fmtAmount(u[0])} in ${u[1]} ${u[1] === 1 ? "transaction" : "transactions"} this year` : "Nothing filed this year"}</div>
                  </div>
                  <div><TaxMark tax={c.tax} /></div>
                  <div className="hidden lg:block text-right">
                    <div className={`text-[14px] tabular-nums ${u ? "text-ink" : "text-faint"}`}>{u ? fmtAmount(u[0]) : "$0.00"}</div>
                    <div className="text-[12px] text-muted tabular-nums">{u ? `${u[1]} ${u[1] === 1 ? "transaction" : "transactions"}` : "Nothing filed"}</div>
                  </div>
                  <div className="hidden lg:flex justify-end gap-3">
                    {c.mine && <button type="button" className="ui-link" onClick={() => setForm({ value: c.value, group: c.group, label: c.label, hint: c.mine!.hint || "" })}>Edit</button>}
                    {c.mine && <button type="button" className="ui-link" onClick={() => remove(c.mine!)}>Remove</button>}
                  </div>
                  {c.mine && (
                    <div className="lg:hidden col-span-2 flex gap-3 mt-1">
                      <button type="button" className="ui-link" onClick={() => setForm({ value: c.value, group: c.group, label: c.label, hint: c.mine!.hint || "" })}>Edit</button>
                      <button type="button" className="ui-link" onClick={() => remove(c.mine!)}>Remove</button>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="border-t border-line" />
          </section>
        );
      })}

      <p className="ui-note pt-5 max-w-[680px]">These are the usual rules for a small US business. Where a line says part, personal return or over years, your accountant works out the exact figure. Ask them about anything unusual before you file.</p>
    </div>
  );
}
