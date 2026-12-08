// R-714: Warehouse > Stock, everything held in one list. Each product counted on a load's boxes, by variant, with how
// many and where (load, pallet and spot), and whether it is in Inventory and on the storefront at what price; then the
// older stock, one line each. count_core::stock works it out (the same file on the server); this screen only draws it.
import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ChevronRight, Search } from "lucide-react";
import { api, type StockProduct, type WarehouseStock as Stock } from "../lib/api";
import { fmtAmount } from "../lib/format";
import StatusPill from "./StatusPill";
import { WH_CARD, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";

// A photo is a path inside the synced folder ("media/<uuid>.jpg"), as Inventory stores it.
const photoSrc = (p: string, base: string) => convertFileSrc(/^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("/") || !base ? p.replace(/\\/g, "/") : `${base.replace(/\\/g, "/")}/${p}`);

const LISTING: Record<string, { word: string; tone: "success" | "neutral" | "warning" | "step" }> = {
  "on the storefront": { word: "On the storefront", tone: "success" },
  "off the storefront": { word: "Off the storefront", tone: "warning" },
  sold: { word: "Sold", tone: "neutral" },
  reserved: { word: "Reserved", tone: "step" },
  archived: { word: "Archived", tone: "neutral" },
};

export default function WarehouseStock() {
  const [stock, setStock] = useState<Stock | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [base, setBase] = useState("");
  useEffect(() => { api.mediaBaseDir().then(setBase).catch(() => {}); }, []);
  const load = useCallback(async () => {
    try { setStock(await api.warehouseStock()); } catch { setStock({ products: [], older: [], units: 0, boxes: 0 }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const un = listen("netsync-applied", () => { load(); });
    return () => { un.then((f) => f()); };
  }, [load]);
  if (!stock) return <div className="h-[120px] bg-surface-2 rounded-xl animate-pulse" />;
  const term = q.trim().toLowerCase();
  const shown = term
    ? stock.products.filter((p) => p.name.toLowerCase().includes(term) || p.variants.some((v) => v.label.toLowerCase().includes(term) || (v.sku ?? "").toLowerCase().includes(term)))
    : stock.products;
  const older = term ? stock.older.filter((o) => o.name.toLowerCase().includes(term)) : stock.older;
  if (stock.products.length === 0 && stock.older.length === 0) {
    return (
      <div className={`${WH_CARD} px-6 py-10 text-center border-dashed`}>
        <div className="text-[14px] font-semibold text-ink">Nothing counted yet</div>
        <p className="text-[13px] text-muted mt-1 max-w-[460px] mx-auto">
          Open a load on Loads, then Count box by box or Bring in a count. What its boxes hold shows here, by product, size and colour.
        </p>
      </div>
    );
  }
  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap mb-3">
        <p className="text-[13px] text-muted">
          <span className="text-ink-2 tabular-nums">{n0(stock.products.length)}</span> {stock.products.length === 1 ? "product" : "products"} counted
          <span className="text-faint"> · </span>
          <span className="text-ink-2 tabular-nums">{n0(stock.units)}</span> units
          <span className="text-faint"> · </span>
          <span className="text-ink-2 tabular-nums">{n0(stock.boxes)}</span> boxes
        </p>
        <label className="relative block w-[260px]">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a product, size, colour or SKU" aria-label="Find in stock"
            className={`${WH_INPUT} pl-8`} style={WH_INPUT_BG} />
        </label>
      </div>
      <div className="border-t border-line">
        {shown.map((p) => <Row key={p.lot_id || p.name} p={p} base={base} open={open === (p.lot_id || p.name)} onToggle={() => setOpen(open === (p.lot_id || p.name) ? null : (p.lot_id || p.name))} />)}
        {shown.length === 0 && <p className="py-4 text-[13px] text-muted">No counted product matches.</p>}
      </div>
      {older.length > 0 && (
        <div className="mt-6">
          <div className="text-[13px] font-semibold text-ink mb-1">Older stock</div>
          <div className="border-t border-line">
            {older.map((o, i) => (
              <div key={i} className="flex items-center gap-3 py-2 border-b border-line text-[13px]">
                <span className="text-ink min-w-0 truncate flex-1">{o.name}</span>
                <span className="text-muted w-[90px]">{o.kind === "Delivery" ? "A delivery" : "A product"}</span>
                <span className="text-ink tabular-nums w-[90px] text-right">{n0(o.units)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ p, base, open, onToggle }: { p: StockProduct; base: string; open: boolean; onToggle: () => void }) {
  const l = p.lot_id ? LISTING[p.listing] : null;
  const named = p.variants.filter((v) => v.label);
  return (
    <div className="border-b border-line">
      <button type="button" onClick={onToggle} aria-expanded={open} className="w-full flex items-center gap-3 py-2.5 text-left hover:bg-surface-2 transition-colors duration-150 px-1 rounded-md">
        <ChevronRight size={14} className={`text-faint shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        {p.photo
          ? <img src={photoSrc(p.photo, base)} alt="" className="w-9 h-9 rounded-md object-cover shrink-0 ring-1 ring-line" />
          : <span className="w-9 h-9 rounded-md bg-surface-3 shrink-0 flex items-center justify-center text-[13px] font-semibold text-muted">{p.name.slice(0, 1).toUpperCase()}</span>}
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-semibold text-ink truncate">{p.name}</span>
          <span className="block text-[12px] text-muted truncate">
            {named.length > 0 ? named.slice(0, 4).map((v) => `${v.label} ${n0(v.qty)}`).join(", ") + (named.length > 4 ? `, and ${named.length - 4} more` : "") : `${n0(p.boxes)} ${p.boxes === 1 ? "box" : "boxes"}`}
          </span>
        </span>
        <span className="shrink-0">
          {l ? <StatusPill tone={l.tone}>{l.word}</StatusPill> : <StatusPill tone="neutral">Not in Inventory</StatusPill>}
        </span>
        <span className="w-[90px] shrink-0 text-right text-[12.5px] text-muted tabular-nums">{p.unit_price > 0 ? `${fmtAmount(p.unit_price)} each` : ""}</span>
        <span className="w-[80px] shrink-0 text-right text-[14px] font-semibold text-ink tabular-nums">{n0(p.qty)}</span>
      </button>
      {open && (
        <div className="pl-9 pr-1 pb-3">
          {p.variants.map((v, i) => (
            <div key={i} className="flex items-start gap-3 py-1.5 text-[12.5px] border-t border-line first:border-t-0">
              <span className="w-[160px] shrink-0 text-ink-2 font-medium">{v.label || "As counted"}{v.sku && <span className="block text-muted font-normal break-words">SKU {v.sku}</span>}</span>
              <span className="w-[60px] shrink-0 text-ink tabular-nums text-right">{n0(v.qty)}</span>
              <span className="text-muted min-w-0">
                {v.places.map((pl, k) => (
                  <span key={k} className="block">
                    {pl.load}, pallet {pl.pallet}{pl.place ? ` at ${pl.place}` : ""}: <span className="tabular-nums">{n0(pl.qty)}</span> in {n0(pl.boxes)} {pl.boxes === 1 ? "box" : "boxes"}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
