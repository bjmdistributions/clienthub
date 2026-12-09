// R-768: Export manifest on the Warehouse map. The pallets picked, as one list for a buyer: how many pallets, the
// total qty and value, and a row per product and size with a price. No pallet numbers. Prices start from the
// Inventory listing price or the landed cost plus a set amount (rounded up to the next whole dollar), or are typed,
// and any box can be typed over before the .xlsx is saved.
import { useEffect, useMemo, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { FileSpreadsheet, X } from "lucide-react";
import { api, type PalletManifest as Manifest } from "../lib/api";
import { priced, startPrice, totals, type PriceFrom } from "../lib/palletManifest";
import { toast } from "./Toast";
import { Seg } from "./WarehouseProduct";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_CARD, WH_INPUT, WH_INPUT_BG } from "./warehouseUi";

const CHOICES: { key: PriceFrom; label: string }[] = [
  { key: "listing", label: "Listing price" },
  { key: "cost", label: "My cost plus" },
  { key: "typed", label: "Type them" },
];
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const box = (n: number | null) => (n == null ? "" : n.toFixed(2));
const SMALL_INPUT = `${WH_INPUT.replace("w-full", "")} text-right tabular-nums`;

export default function PalletManifest({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [m, setM] = useState<Manifest | null>(null);
  const [err, setErr] = useState("");
  const [from, setFrom] = useState<PriceFrom>("listing");
  const [addText, setAddText] = useState("0");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.palletManifest(ids).then((r) => { if (live) setM(r); }).catch((e) => { if (live) setErr(String(e)); });
    return () => { live = false; };
  }, [ids]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  const add = Math.max(0, Number(addText.replace(/[$,\s]/g, "")) || 0);
  const lines = useMemo(() => (m ? priced(m.rows, from, add, typed) : []), [m, from, add, typed]);
  const t = totals(lines);
  const hasVariant = !!m?.rows.some((r) => r.variant.trim());
  const hasSku = !!m?.rows.some((r) => r.sku.trim());
  const choose = (k: PriceFrom) => { setFrom(k); setTyped({}); };

  const saveIt = async () => {
    if (!m || busy) return;
    const path = await saveDialog({ filters: [{ name: "Excel", extensions: ["xlsx"] }], defaultPath: `Manifest ${new Date().toLocaleDateString("en-CA")}.xlsx` });
    if (!path) return;
    setBusy(true);
    try {
      await api.exportPalletManifest(m.pallets, lines, path as string);
      toast(`Manifest saved: ${m.pallets} ${m.pallets === 1 ? "pallet" : "pallets"}, ${t.units.toLocaleString("en-US")} units`);
      onClose();
    } catch (e) { toast(String(e), "error"); }
    setBusy(false);
  };

  const why = from === "listing" ? "no listing price in Inventory" : from === "cost" ? "no landed cost yet" : "no price";
  const one = t.unpriced === 1;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] bg-black/25 backdrop-blur-[3px]" onClick={() => { if (!busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Export manifest" className={`${WH_CARD} bg-surface w-[760px] max-w-[calc(100vw-32px)] max-h-[84vh] flex flex-col shadow-lg`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-line">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-ink">Export manifest</div>
            <p className="text-[12.5px] text-muted mt-0.5">What these pallets hold now, one row per product and size. No pallet numbers go on it.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="text-muted hover:text-ink p-1"><X size={16} /></button>
        </div>
        {!m ? (
          <div className="px-5 py-8 text-[13px] text-muted">{err || "Reading the pallets…"}</div>
        ) : (
          <>
            <div className="px-5 pt-4 flex flex-wrap gap-x-8 gap-y-2">
              {([["Pallets", m.pallets.toLocaleString("en-US")], ["Total qty", t.units.toLocaleString("en-US")], ["Total value", money(t.value)]] as const).map(([k, v]) => (
                <div key={k}><div className="text-[12px] text-muted">{k}</div><div className="text-[17px] font-semibold text-ink tabular-nums">{v}</div></div>
              ))}
            </div>
            <div className="px-5 pt-4 pb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="text-[13px] text-ink-2">Prices</span>
              <Seg value={from} options={CHOICES} onChange={choose} size="md" />
              {from === "cost" && (
                <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
                  <span>$</span>
                  <input value={addText} onChange={(e) => { setAddText(e.target.value); setTyped({}); }} inputMode="decimal" aria-label="Amount added to my cost a unit"
                    className={`${SMALL_INPUT} w-20`} style={WH_INPUT_BG} />
                  <span className="text-muted">a unit, rounded up to the next whole dollar</span>
                </label>
              )}
            </div>
            {m.rows.length === 0 ? (
              <div className="px-5 py-6 text-[13px] text-muted border-t border-line">These pallets hold nothing to list.</div>
            ) : (
              <div className="flex-1 min-h-0 overflow-auto border-t border-line">
                <table className="w-full text-[13px] min-w-[520px]">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="text-left text-[12px] text-muted">
                      <th className="font-normal px-5 py-2">Product</th>
                      {hasVariant && <th className="font-normal px-2 py-2">Variant</th>}
                      {hasSku && <th className="font-normal px-2 py-2">SKU</th>}
                      <th className="font-normal px-2 py-2 text-right">Qty</th>
                      <th className="font-normal px-2 py-2 text-right">Price</th>
                      <th className="font-normal pl-2 pr-5 py-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.rows.map((r, i) => {
                      const l = lines[i];
                      return (
                        <tr key={r.key} className="border-t border-line">
                          <td className="px-5 py-1.5 text-ink">{r.product}</td>
                          {hasVariant && <td className="px-2 py-1.5 text-ink-2 whitespace-nowrap">{r.variant}</td>}
                          {hasSku && <td className="px-2 py-1.5 text-ink-2 whitespace-nowrap">{r.sku}</td>}
                          <td className="px-2 py-1.5 text-right tabular-nums text-ink">{r.qty.toLocaleString("en-US")}</td>
                          <td className="px-2 py-1 text-right">
                            <input value={r.key in typed ? typed[r.key] : box(startPrice(r, from, add))} onChange={(e) => setTyped({ ...typed, [r.key]: e.target.value })}
                              inputMode="decimal" placeholder="Price" aria-label={`Price a unit of ${r.product} ${r.variant}`.trim()}
                              className={`${SMALL_INPUT} w-24 ml-auto`} style={WH_INPUT_BG} />
                          </td>
                          <td className="pl-2 pr-5 py-1.5 text-right tabular-nums text-ink">{l?.price == null ? "" : money(l.qty * l.price)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-line">
          <span className="text-[12.5px] text-muted flex-1 basis-40 min-w-0">
            {m && t.unpriced > 0
              ? `${t.unpriced} ${one ? "line has" : "lines have"} ${why}. Type ${one ? "its price" : "their prices"} in, or ${one ? "it saves" : "they save"} without one.`
              : ""}
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <button onClick={onClose} disabled={busy} className={WH_BTN_SECONDARY}>Cancel</button>
            <button onClick={() => { void saveIt(); }} disabled={!m || busy || m.rows.length === 0} className={WH_BTN_PRIMARY}>
              <FileSpreadsheet size={13} /> {busy ? "Saving…" : "Save as .xlsx"}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
