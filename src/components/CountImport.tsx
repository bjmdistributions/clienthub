/// R-714: a pallet count brought into a received load. Step one reads the sheet (the R-713 template, his own sheet with
// one box per cell like "2 King Mint MP", or a list) and puts it on the load's boxes. Step two puts the same product
// together with its sizes and colours and puts each in Inventory, off the storefront until it is sent. The rules are
// count_core.rs (the same file on the server); this screen draws what it answers and sends what was chosen.
// R-716: Jack, "i want it to allow me to select and allocate": each pallet of the sheet goes on the load and the pallet
// he chooses, a pallet drawn on the map first, so one sheet can count two loads. A sheet that starts again at Pallet 1
// further down reads as a second part. A pallet brought in before off the map moves instead of counting twice.
// R-717: each product goes in at the load's cost a unit: the load and its shipping in over the units counted on it.
import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FileSpreadsheet, X } from "lucide-react";
import { api, type CountAgainstLine, type CountAllot, type CountMode, type CountPalletSum, type CountPlan, type CountProductsAnswer, type CountReadAnswer, type CountTarget } from "../lib/api";
import { perUnit } from "../lib/buyLoads";
import { canSeePayments } from "../lib/dealPayments";
import { fmtAmount } from "../lib/format";
import { useSessionMe } from "../lib/useSessionMe";
import { rowsFromText } from "../lib/warehouse";
import StatusPill from "./StatusPill";
import { Seg } from "./WarehouseProduct";
import { toast } from "./Toast";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_CARD, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";

// WH_INPUT fills its row; these sit in a row of their own controls, so they keep their own width.
const INLINE_INPUT = WH_INPUT.replace("w-full ", "");
const SHEET_EXTS = ["xlsx", "xlsm", "xls", "ods", "csv", "tsv", "txt"];

type Load = { id: string; name: string };

// R-751: what the sheet does to a count already on the load. Asked only when the load holds a count.
const MODES: { key: CountMode; label: string }[] = [
  { key: "replace", label: "Replace the count" },
  { key: "add", label: "Add to the count" },
  { key: "adjust", label: "Adjust what the sheet names" },
];
const MODE_SAYS: Record<CountMode, string> = {
  replace: "The sheet becomes the count. What was counted before and is not on the sheet comes off the load.",
  add: "The sheet is more stock for this load. Its boxes go on after the ones already counted.",
  adjust: "Only the boxes the sheet names change to the sheet's count. Everything else stays as it was counted.",
};
/** A line's count after the sheet, against what the order expected. */
function againstOrder(l: CountAgainstLine): { text: string; off: boolean } {
  if (!l.expected) return { text: l.after ? "Not on the order" : "", off: l.after > 0 };
  if (l.after === l.expected) return { text: "Matches", off: false };
  return l.after < l.expected ? { text: `${n0(l.expected - l.after)} short`, off: true } : { text: `${n0(l.after - l.expected)} over`, off: true };
}

export default function CountImport({ loadId, start, onClose, onSaved }: {
  loadId: string;
  /** "sheet" reads a count sheet first; "products" goes straight to Inventory from the boxes counted. */
  start: "sheet" | "products";
  onClose: () => void;
  onSaved: () => void;
}) {
  const [step, setStep] = useState(start);
  // R-716: the loads the sheet went on, put in Inventory one after another.
  const [queue, setQueue] = useState<Load[]>([{ id: loadId, name: "" }]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] bg-black/25 backdrop-blur-[3px]" onClick={onClose}>
      <div className={`${WH_CARD} bg-surface w-[760px] max-w-[calc(100vw-32px)] max-h-[84vh] flex flex-col shadow-lg`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-line">
          <div>
            <div className="text-[15px] font-semibold text-ink">{step === "sheet" ? "Bring in a count" : "Put in Inventory"}</div>
            <p className="text-[12.5px] text-muted mt-0.5">
              {step === "sheet"
                ? "Choose the load and the pallet each pallet of your count goes on. Next you put it in Inventory."
                : "The same product is put together with its sizes and colours. Check each one, then put them in Inventory."}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted hover:text-ink p-1"><X size={16} /></button>
        </div>
        {step === "sheet"
          ? <SheetStep loadId={loadId} onCancel={onClose} onSaved={(loads) => { onSaved(); if (loads.length) setQueue(loads); setStep("products"); }} />
          : <><CountAsk key={`ask-${queue[0].id}`} loadId={queue[0].id} onSaved={onSaved} /><ProductsStep key={queue[0].id} loadId={queue[0].id} more={queue.length - 1} onCancel={onClose}
              onDone={() => { onSaved(); if (queue.length > 1) setQueue(queue.slice(1)); else onClose(); }} /></>}
      </div>
    </div>
  );
}

/** R-719: Jack, "i literally imported my sheet of inventory but it didnt update or properly link my count to the actual
 *  load". Boxes on a load's pallets never set the load's count by themselves, because the day it came in is a fact only he
 *  has. So the moment the boxes are on, this asks that one thing and sets the count here, in the same step. */
function CountAsk({ loadId, onSaved }: { loadId: string; onSaved: () => void }) {
  const [ask, setAsk] = useState<{ buyId: string; name: string; boxed: number; had: number | null } | null>(null);
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let off = false;
    (async () => {
      const d = await api.getWarehouseLoad(loadId);
      const boxed = d.tally.totals.received;
      if (!d.load.buy_id || !(boxed > 0)) return;
      const b = await api.getWarehouseBuy(d.load.buy_id);
      if (off || b.buy.units_received === boxed || b.buy.sold_out_at) return;
      setDay(b.buy.received_at || "");
      setAsk({ buyId: b.buy.id, name: b.buy.supplier_name || b.buy.name, boxed, had: b.buy.units_received });
    })().catch(() => {});
    return () => { off = true; };
  }, [loadId]);
  if (!ask) return null;
  const save = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { toast("Say the day it came in.", "error"); return; }
    setBusy(true);
    try {
      await api.updateWarehouseBuy(ask.buyId, { units_received: ask.boxed, received_at: day });
      toast(`${ask.name}: counted in at ${n0(ask.boxed)} ${ask.boxed === 1 ? "unit" : "units"}.`);
      setAsk(null); onSaved();
    } catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };
  return (
    <div className="px-5 py-3 border-b border-line bg-surface-2 flex items-end gap-3 flex-wrap">
      <p className="text-[13px] text-ink min-w-0 flex-1 basis-[280px]">
        The boxes on {ask.name || "this load"} hold <span className="font-semibold tabular-nums">{n0(ask.boxed)}</span> {ask.boxed === 1 ? "unit" : "units"}.{" "}
        <span className="text-muted">{ask.had == null ? "The load is not counted in yet, so it still reads as not here." : `The load's count says ${n0(ask.had)}.`}</span>
      </p>
      <label className="block">
        <span className="text-[12px] text-muted">The day it came in</span>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className={`${INLINE_INPUT} w-44 mt-1 block`} style={WH_INPUT_BG} />
      </label>
      <button type="button" onClick={() => { void save(); }} disabled={busy} className={WH_BTN_PRIMARY}>{busy ? "Saving…" : `Use ${n0(ask.boxed)} as the count`}</button>
      <button type="button" onClick={() => setAsk(null)} disabled={busy} className={WH_BTN_SECONDARY}>Not now</button>
    </div>
  );
}

function SheetStep({ loadId, onCancel, onSaved }: { loadId: string; onCancel: () => void; onSaved: (loads: Load[]) => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [name, setName] = useState("");
  const [read, setRead] = useState<CountReadAnswer | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<CountMode>("adjust");
  const take = async (r: string[][], label: string) => {
    setBusy(true);
    try { setRead(await api.countRead(loadId, r, undefined, mode)); setRows(r); setName(label); }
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
  // R-716: a choice changed. The server gives a load chosen without a pallet its pallet and says what saving does.
  const choose = async (a: CountAllot) => {
    if (!rows || !read) return;
    const allot = read.allot.map((x) => (x.part === a.part && x.pallet === a.pallet ? a : x));
    setRead({ ...read, allot });
    try { setRead(await api.countRead(loadId, rows, allot, mode)); }
    catch (e) { toast(String(e), "error"); }
  };
  // R-751: the choice changed: read again, so the count after and what comes off are the rules' own figures.
  const chooseMode = async (m: CountMode) => {
    setMode(m);
    if (!rows || !read) return;
    try { setRead(await api.countRead(loadId, rows, read.allot, m)); }
    catch (e) { toast(String(e), "error"); }
  };
  const save = async () => {
    if (!rows || !read) return;
    setBusy(true);
    try {
      const a = await api.countBoxes(loadId, rows, read.allot, mode);
      const boxes = a.made + a.changed + a.same;
      toast(`${n0(boxes)} ${boxes === 1 ? "box" : "boxes"} on ${a.loads.length === 1 ? "the load" : `${a.loads.length} loads`}`
        + `${a.pallets_made ? `, ${a.pallets_made} ${a.pallets_made === 1 ? "pallet" : "pallets"} added` : ""}`
        + `${a.moved ? `, ${a.moved} brought in before moved onto the ${a.moved === 1 ? "pallet" : "pallets"} you chose` : ""}`
        + `${a.removed ? `, ${a.removed} counted before taken off` : ""}.`);
      onSaved(a.loads);
    } catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };
  const r = read?.read;
  const parts = r ? Math.max(1, ...r.pallets.map((p) => p.part || 1)) : 1;
  const going = read ? read.allot.filter((a) => a.load_id).length : 0;
  const against = read?.against ?? [];
  const hadCount = against.some((g) => g.lines.some((l) => l.before > 0));
  return (
    <>
      <div className="px-5 py-4 overflow-y-auto">
        {!r || !read ? (
          <>
            <p className="text-[13px] text-ink-2">
              Choose your count sheet: the pallet count template, your own sheet where each box reads like 2 King Mint MP,
              or a list with Pallet, How many and What it is. One sheet can count more than one load.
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
            {parts > 1 && (
              <p className="text-[12.5px] text-muted mt-1">The sheet starts again at Pallet 1 further down, so it reads as {parts} parts. Choose the load each part goes on.</p>
            )}
            {(read.new_lines > 0 || read.replaces > 0 || read.moves > 0) && (
              <p className="text-[12.5px] text-muted mt-1">
                {read.new_lines > 0 && `${read.new_lines} ${read.new_lines === 1 ? "item is" : "items are"} not on the order and will be added to the count. `}
                {read.replaces > 0 && `${read.replaces} ${read.replaces === 1 ? "box counted here already takes" : "boxes counted here already take"} the sheet's count. `}
                {read.moves > 0 && `${read.moves} ${read.moves === 1 ? "pallet" : "pallets"} you brought in before, off the map, move onto the ${read.moves === 1 ? "pallet" : "pallets"} chosen here, so nothing is counted twice.`}
              </p>
            )}
            {read.clash && <p className="text-[12.5px] text-warning-ink mt-2">{read.clash}</p>}
            {hadCount && (
              <div className="mt-3">
                <div className="text-[12.5px] font-semibold text-ink pb-1.5">This load already has a count. What should the sheet do to it?</div>
                <Seg value={mode} onChange={(k) => { void chooseMode(k as CountMode); }} options={MODES} />
                <p className="text-[12.5px] text-ink-2 mt-1.5">
                  {MODE_SAYS[mode]}
                  {read.removes > 0 && ` ${n0(read.removes)} ${read.removes === 1 ? "box" : "boxes"} counted before ${read.removes === 1 ? "comes" : "come"} off.`}
                  {read.kept > 0 && ` ${n0(read.kept)} ${read.kept === 1 ? "stays" : "stay"} because an invoice took units from ${read.kept === 1 ? "it" : "them"}.`}
                </p>
              </div>
            )}
            {r.boxes.length === 0 && <p className="text-[13px] text-ink mt-3">Nothing on this sheet reads as a box with a count. Check that each pallet row starts with Pallet and a number.</p>}
            {Array.from({ length: parts }, (_, i) => i + 1).map((part) => (
              <div key={part} className="mt-3">
                {parts > 1 && <div className="text-[12.5px] font-semibold text-ink pb-1">Part {part} of the sheet</div>}
                <div className="border-t border-line">
                  {r.pallets.filter((p) => (p.part || 1) === part).map((p) => (
                    <PalletRow key={`${part}-${p.pallet}`} p={p} loads={read.loads} onChange={choose}
                      a={read.allot.find((a) => a.part === (p.part || 1) && a.pallet === p.pallet)} />
                  ))}
                </div>
              </div>
            ))}
            {against.filter((g) => g.lines.length > 0).map((g) => (
              <div key={g.id} className="mt-4 overflow-x-auto">
                <div className="text-[12.5px] font-semibold text-ink pb-1">{against.length > 1 ? `${g.name}: the count against the order` : "The count against the order"}</div>
                <table className="w-full text-[12.5px]">
                  <thead>
                    <tr className="text-left text-muted border-y border-line">
                      <th className="font-medium py-1.5 pr-3">Product</th>
                      <th className="font-medium py-1.5 px-2 text-right">Order expected</th>
                      <th className="font-medium py-1.5 px-2 text-right">Counted before</th>
                      <th className="font-medium py-1.5 px-2 text-right">On this sheet</th>
                      <th className="font-medium py-1.5 px-2 text-right">Count after</th>
                      <th className="font-medium py-1.5 pl-2">Against the order</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map((l, i) => {
                      const a = againstOrder(l);
                      return (
                        <tr key={i} className="border-b border-line">
                          <td className="py-1.5 pr-3 text-ink">{l.what}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-ink-2">{l.expected ? n0(l.expected) : ""}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-ink-2">{n0(l.before)}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-ink-2">{l.sheet ? n0(l.sheet) : ""}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-ink">{n0(l.after)}</td>
                          <td className={`py-1.5 pl-2 whitespace-nowrap ${a.off ? "text-warning-ink" : "text-muted"}`}>{a.text}</td>
                        </tr>
                      );
                    })}
                    <tr>
                      <td className="py-1.5 pr-3 font-semibold text-ink">All of it</td>
                      <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-ink">{n0(g.lines.reduce((s, l) => s + l.expected, 0))}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-ink">{n0(g.lines.reduce((s, l) => s + l.before, 0))}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-ink">{n0(g.lines.reduce((s, l) => s + l.sheet, 0))}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-ink">{n0(g.lines.reduce((s, l) => s + l.after, 0))}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
            ))}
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
      <div className="flex flex-wrap justify-end gap-2 px-5 py-3 border-t border-line">
        {r ? <button type="button" onClick={() => { setRead(null); setRows(null); }} disabled={busy} className={WH_BTN_SECONDARY}>Choose another</button>
          : <button type="button" onClick={onCancel} className={WH_BTN_SECONDARY}>Cancel</button>}
        {r && <button type="button" onClick={save} disabled={busy || r.boxes.length === 0 || !!read?.clash || going === 0} className={WH_BTN_PRIMARY}>Put on the boxes</button>}
      </div>
    </>
  );
}

/** One pallet of the sheet: what is on it, and the load and pallet it goes on. */
function PalletRow({ p, a, loads, onChange }: { p: CountPalletSum; a: CountAllot | undefined; loads: CountTarget[]; onChange: (a: CountAllot) => void }) {
  const part = p.part || 1;
  const load = loads.find((l) => l.id === a?.load_id);
  const to = a?.to ?? 0;
  return (
    <div className="py-2 border-b border-line text-[13px]">
      <div className="flex items-baseline gap-3">
        <span className="w-[72px] shrink-0 font-semibold text-ink">Pallet {p.pallet}</span>
        <span className="w-[150px] shrink-0 text-muted tabular-nums">{n0(p.boxes)} {p.boxes === 1 ? "box" : "boxes"}, {n0(p.units)} units</span>
        <span className="text-ink-2 min-w-0 truncate" title={p.items.join(", ")}>
          {p.items.slice(0, 3).join(", ")}{p.items.length > 3 ? `, and ${p.items.length - 3} more` : ""}
        </span>
      </div>
      <div className="flex items-center gap-2 mt-1.5 pl-[84px] flex-wrap">
        <span className="text-[12.5px] text-muted">Goes on</span>
        <select value={a?.load_id ?? ""} onChange={(e) => onChange({ part, pallet: p.pallet, load_id: e.target.value, to: 0 })}
          aria-label={`Load for pallet ${p.pallet}`} className={`${INLINE_INPUT} w-auto max-w-[260px] h-7 text-[12.5px]`} style={WH_INPUT_BG}>
          <option value="">Leave out</option>
          {loads.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        {load && (
          <select value={to} onChange={(e) => onChange({ part, pallet: p.pallet, load_id: load.id, to: Number(e.target.value) })}
            aria-label={`Pallet of ${load.name} for pallet ${p.pallet}`} className={`${INLINE_INPUT} w-auto max-w-[280px] h-7 text-[12.5px]`} style={WH_INPUT_BG}>
            {palletChoices(load, to).map((o) => <option key={o.n} value={o.n}>{o.label}</option>)}
          </select>
        )}
      </div>
    </div>
  );
}

/** "Pallet 7, A1 on the map, empty": each pallet of the load, and a new one after the last. */
function palletChoices(load: CountTarget, to: number): { n: number; label: string }[] {
  const out = load.pallets.map((x) => ({
    n: x.number,
    label: `Pallet ${x.number}${x.location ? `, ${x.location}` : ""}${x.on_map ? " on the map" : ""}, ${x.boxes ? `${n0(x.boxes)} ${x.boxes === 1 ? "box" : "boxes"}` : "empty"}`,
  }));
  const last = Math.max(0, ...load.pallets.map((x) => x.number));
  if (to > 0 && !out.some((o) => o.n === to)) out.push({ n: to, label: `Pallet ${to}, new` });
  if (!out.some((o) => o.n === last + 1)) out.push({ n: last + 1, label: `Pallet ${last + 1}, new` });
  return out.sort((x, y) => x.n - y.n);
}

function ProductsStep({ loadId, more, onCancel, onDone }: { loadId: string; more: number; onCancel: () => void; onDone: () => void }) {
  const numbers = canSeePayments(useSessionMe());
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
  const unit = answer.cost?.unit ?? null;
  return (
    <>
      <div className="px-5 py-2 overflow-y-auto">
        {numbers && answer.cost && ps.length > 0 && (
          <p className="pt-2 pb-2 text-[12.5px] text-ink-2 border-b border-line">
            {unit != null
              ? <>{answer.load}: {fmtAmount(answer.cost.load)} for the load and shipping in, over {n0(answer.cost.units)} units counted, is <span className="font-semibold text-ink tabular-nums">{perUnit(unit)} a unit</span>. Each product goes in at that cost.</>
              : <>{answer.load} has no cost yet, so its products go in at no cost. Put the cost on its purchase, then put them in again.</>}
          </p>
        )}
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
                <span className="text-[12.5px] text-muted tabular-nums">
                  {n0(p.qty)} units in {n0(p.boxes)} {p.boxes === 1 ? "box" : "boxes"}{numbers && unit != null ? `, ${perUnit(unit)} a unit, ${fmtAmount(unit * p.qty)}` : ""}
                </span>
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
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-t border-line">
        <p className="text-[12.5px] text-muted">
          New products stay off the storefront until you add photos and a price and send them.{more > 0 ? ` Then the next load the sheet went on.` : ""}
        </p>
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
