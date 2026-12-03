// R-714: a pallet count brought into a received load. Step one reads the sheet (the R-713 template, his own sheet with
// one box per cell like "2 King Mint MP", or a list) and puts it on the load's boxes. Step two puts the same product
// together with its sizes and colours and puts each in Inventory, off the storefront until it is sent. The rules are
// count_core.rs (the same file on the server); this screen draws what it answers and sends what was chosen.
import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FileSpreadsheet, X } from "lucide-react";
import { api, type CountPlan, type CountProductsAnswer, type CountReadAnswer } from "../lib/api";
import { rowsFromText } from "../lib/warehouse";
import StatusPill from "./StatusPill";
import { toast } from "./Toast";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_CARD, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";

// WH_INPUT fills its row; these sit in a row of their own controls, so they keep their own width.
const INLINE_INPUT = WH_INPUT.replace("w-full ", "");
const SHEET_EXTS = ["xlsx", "xlsm", "xls", "ods", "csv", "tsv", "txt"];

export default function CountImport({ loadId, start, onClose, onSaved }: {
  loadId: string;
  /** "sheet" reads a count sheet first; "products" goes straight to Inventory from the boxes counted. */
  start: "sheet" | "products";
  onClose: () => void;
  onSaved: () => void;
}) {
  const [step, setStep] = useState(start);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] bg-black/25 backdrop-blur-[3px]" onClick={onClose}>
      <div className={`${WH_CARD} bg-surface w-[760px] max-w-[calc(100vw-32px)] max-h-[84vh] flex flex-col shadow-lg`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-line">
          <div>
            <div className="text-[15px] font-semibold text-ink">{step === "sheet" ? "Bring in a count" : "Put in Inventory"}</div>
            <p className="text-[12.5px] text-muted mt-0.5">
              {step === "sheet"
                ? "Your pallet count goes on this load's boxes. Next you put it in Inventory."
                : "The same product is put together with its sizes and colours. Check each one, then put them in Inventory."}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted hover:text-ink p-1"><X size={16} /></button>
        </div>
        {step === "sheet"
          ? <SheetStep loadId={loadId} onCancel={onClose} onSaved={() => { onSaved(); setStep("products"); }} />
          : <ProductsStep loadId={loadId} onCancel={onClose} onDone={() => { onSaved(); onClose(); }} />}
      </div>
    </div>
  );
}

function SheetStep({ loadId, onCancel, onSaved }: { loadId: string; onCancel: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [name, setName] = useState("");
  const [read, setRead] = useState<CountReadAnswer | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const take = async (r: string[][], label: string) => {
    setBusy(true);
    try { setRead(await api.countRead(loadId, r)); setRows(r); setName(label); }
    catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };
  const pick = async () => {
    const f = await openDialog({ multiple: false, filters: [{ name: "Spreadsheet", extensions: SHEET_EXTS }] });
    if (typeof f !== "string") return;
    setBusy(true);
    try { const s = await api.warehouseReadSheet(f); await take(s.rows, f.split(/[\\/]/).pop() || "Your sheet"); }
    catch (e) { toast(String(e), "error"); setBusy(false); }
  };
  const save = async () => {
    if (!rows) return;
    setBusy(true);
    try {
      const a = await api.countBoxes(loadId, rows);
      const boxes = a.made + a.changed + a.same;
      toast(`${n0(boxes)} ${boxes === 1 ? "box" : "boxes"} on the load${a.pallets_made ? `, ${a.pallets_made} ${a.pallets_made === 1 ? "pallet" : "pallets"} added` : ""}.`);
      onSaved();
    } catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };
  const r = read?.read;
  return (
    <>
      <div className="px-5 py-4 overflow-y-auto">
        {!r ? (
          <>
            <p className="text-[13px] text-ink-2">
              Choose your count sheet: the pallet count template, your own sheet where each box reads like 2 King Mint MP,
              or a list with Pallet, How many and What it is.
            </p>
            <div className="flex items-center gap-2 mt-3">
              <button type="button" onClick={pick} disabled={busy} className={WH_BTN_PRIMARY}><FileSpreadsheet size={14} /> Choose a file</button>
              <span className="text-[12.5px] text-muted">or paste the cells below</span>
            </div>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} style={WH_INPUT_BG}
              placeholder={"\tBox 1\tBox 2\nPallet 1\t2 King Mint MP\t2 Queen White MP"}
              className="w-full mt-3 border border-line px-3 py-2 rounded-lg text-[12.5px] font-mono text-ink placeholder:text-faint focus:outline-none focus:border-ink" />
            <div className="flex justify-end mt-2">
              <button type="button" disabled={busy || !text.trim()} onClick={() => take(rowsFromText(text), "Pasted cells")} className={WH_BTN_SECONDARY}>Read the pasted cells</button>
            </div>
          </>
        ) : (
          <>
            <p className="text-[13px] text-ink-2">
              <span className="font-semibold text-ink">{name}</span>: <span className="tabular-nums">{n0(r.pallets.length)}</span> {r.pallets.length === 1 ? "pallet" : "pallets"},{" "}
              <span className="tabular-nums">{n0(r.boxes.length)}</span> {r.boxes.length === 1 ? "box" : "boxes"},{" "}
              <span className="tabular-nums">{n0(r.units)}</span> units.
            </p>
            {(read.new_lines > 0 || read.replaces > 0) && (
              <p className="text-[12.5px] text-muted mt-1">
                {read.new_lines > 0 && `${read.new_lines} ${read.new_lines === 1 ? "item is" : "items are"} not on the order and will be added to the count. `}
                {read.replaces > 0 && `${read.replaces} ${read.replaces === 1 ? "box counted here already takes" : "boxes counted here already take"} the sheet's count.`}
              </p>
            )}
            {r.boxes.length === 0 && <p className="text-[13px] text-ink mt-3">Nothing on this sheet reads as a box with a count. Check that each pallet row starts with Pallet and a number.</p>}
            {r.pallets.length > 0 && (
              <div className="mt-3 border-t border-line">
                {r.pallets.map((p) => (
                  <div key={p.pallet} className="flex items-baseline gap-3 py-2 border-b border-line text-[13px]">
                    <span className="w-[72px] shrink-0 font-semibold text-ink">Pallet {p.pallet}</span>
                    <span className="w-[150px] shrink-0 text-muted tabular-nums">{n0(p.boxes)} {p.boxes === 1 ? "box" : "boxes"}, {n0(p.units)} units</span>
                    <span className="text-ink-2 min-w-0 truncate" title={p.items.join(", ")}>
                      {p.items.slice(0, 3).join(", ")}{p.items.length > 3 ? `, and ${p.items.length - 3} more` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {r.warnings.length > 0 && (
              <div className="mt-4">
                <div className="text-[12.5px] font-semibold text-ink">Left out</div>
                <ul className="mt-1 space-y-0.5">
                  {r.warnings.map((w, i) => <li key={i} className="text-[12.5px] text-muted">{w}</li>)}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
      <div className="flex justify-end gap-2 px-5 py-3 border-t border-line">
        {r ? <button type="button" onClick={() => { setRead(null); setRows(null); }} disabled={busy} className={WH_BTN_SECONDARY}>Choose another</button>
          : <button type="button" onClick={onCancel} className={WH_BTN_SECONDARY}>Cancel</button>}
        {r && <button type="button" onClick={save} disabled={busy || r.boxes.length === 0} className={WH_BTN_PRIMARY}>Put on the boxes</button>}
      </div>
    </>
  );
}

function ProductsStep({ loadId, onCancel, onDone }: { loadId: string; onCancel: () => void; onDone: () => void }) {
  const [plan, setPlan] = useState<CountPlan>({ joins: {}, names: {} });
  const [answer, setAnswer] = useState<CountProductsAnswer | null>(null);
  const [leave, setLeave] = useState<string[]>([]);
  const [fresh, setFresh] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (p: CountPlan) => {
    try { setAnswer(await api.countProducts(loadId, p)); }
    catch (e) { toast(String(e), "error"); }
  }, [loadId]);
  useEffect(() => { load(plan); }, [load, plan]);
  const rename = (key: string, name: string) => {
    if ((plan.names[key] || "") === name) return;
    setPlan({ ...plan, names: { ...plan.names, [key]: name } });
  };
  const join = (key: string, into: string) => setPlan({ ...plan, joins: { ...plan.joins, [key]: into } });
  const unjoin = (key: string) => {
    const joins = Object.fromEntries(Object.entries(plan.joins).filter(([, v]) => v !== key));
    setPlan({ ...plan, joins });
  };
  const toggle = (list: string[], set: (v: string[]) => void, key: string) => set(list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  const save = async () => {
    setBusy(true);
    try {
      const a = await api.countInventory(loadId, plan, leave, fresh);
      const parts = [
        a.made ? `${a.made} new ${a.made === 1 ? "product" : "products"}, off the storefront until you send ${a.made === 1 ? "it" : "them"}` : "",
        a.added ? `${a.added} ${a.added === 1 ? "product" : "products"} in Inventory updated` : "",
      ].filter(Boolean);
      toast(parts.length ? `${parts.join("; ")}.` : "Inventory is up to date.");
      onDone();
    } catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };
  if (!answer) return <div className="px-5 py-8 text-[13px] text-muted">Putting the products together…</div>;
  const ps = answer.products;
  const going = ps.filter((x) => !leave.includes(x.product.key));
  return (
    <>
      <div className="px-5 py-2 overflow-y-auto">
        {ps.length === 0 && <p className="py-6 text-[13px] text-ink">Nothing is counted on this load's boxes yet.</p>}
        {ps.map(({ product: p, into }) => {
          const out = leave.includes(p.key);
          const isNew = !into || fresh.includes(p.key);
          return (
            <div key={p.key} className={`py-3 border-b border-line ${out ? "opacity-50" : ""}`}>
              <div className="flex items-center gap-3 flex-wrap">
                <input defaultValue={p.name} key={p.name} onBlur={(e) => rename(p.key, e.target.value.trim())}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  aria-label="Product name" className={`${INLINE_INPUT} w-[240px] font-semibold`} style={WH_INPUT_BG} />
                <span className="text-[12.5px] text-muted tabular-nums">{n0(p.qty)} units in {n0(p.boxes)} {p.boxes === 1 ? "box" : "boxes"}</span>
                {!out && (isNew ? <StatusPill tone="neutral">New product</StatusPill> : <StatusPill tone="accent">Adds to {into!.name}</StatusPill>)}
              </div>
              {p.variants.length > 0 && (
                <div className="mt-2 text-[12.5px] text-ink-2">
                  <span className="text-muted">{p.options.join(", ")}: </span>
                  {p.variants.map((v, i) => (
                    <span key={i} className="whitespace-nowrap">{i > 0 && <span className="text-faint">, </span>}{v.values.join(" / ")} <span className="tabular-nums text-muted">{n0(v.qty)}</span></span>
                  ))}
                </div>
              )}
              {p.members.length > 1 && <div className="mt-1 text-[12px] text-muted">Joined from {p.items.map((i) => i.what).filter((w, i, a) => a.indexOf(w) === i).join(", ")}</div>}
              <div className="flex items-center gap-2 mt-2 flex-wrap">
                {ps.length > 1 && !out && (
                  <select value="" onChange={(e) => e.target.value && join(p.key, e.target.value)} aria-label="Join with another product"
                    className={`${INLINE_INPUT} w-auto h-7 text-[12.5px]`} style={WH_INPUT_BG}>
                    <option value="">Join with…</option>
                    {ps.filter((x) => x.product.key !== p.key).map((x) => <option key={x.product.key} value={x.product.key}>{x.product.name}</option>)}
                  </select>
                )}
                {p.members.length > 1 && <button type="button" onClick={() => unjoin(p.key)} className={`${WH_BTN_SECONDARY} h-7 text-[12.5px]`}>Undo join</button>}
                {into && !out && (
                  <button type="button" onClick={() => toggle(fresh, setFresh, p.key)} className={`${WH_BTN_SECONDARY} h-7 text-[12.5px]`}>
                    {fresh.includes(p.key) ? `Add to ${into.name} instead` : "Make a new product instead"}
                  </button>
                )}
                <button type="button" onClick={() => toggle(leave, setLeave, p.key)} className={`${WH_BTN_SECONDARY} h-7 text-[12.5px]`}>
                  {out ? "Put it back in" : "Leave out"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-line">
        <p className="text-[12.5px] text-muted">New products stay off the storefront until you add photos and a price and send them.</p>
        <div className="flex gap-2 shrink-0">
          <button type="button" onClick={onCancel} disabled={busy} className={WH_BTN_SECONDARY}>Not now</button>
          <button type="button" onClick={save} disabled={busy || (going.length === 0 && ps.length > 0)} className={WH_BTN_PRIMARY}>
            Put {going.length} in Inventory
          </button>
        </div>
      </div>
    </>
  );
}
