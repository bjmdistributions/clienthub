// R-714: Warehouse > Stock, everything held in one list. count_core::stock works it out (the same file on the server).
// R-785: the screen says what is held without opening anything: the totals, then each product with a large picture,
// its count, its sizes and colours as counts, and the pallets it stands on.
// R-784: Sell on a product records a cash sale off the pallet he names. It lowers that pallet's boxes and counts on
// the load (units sold, what it made). It is kept in Warehouse only: no invoice, and nothing goes to Financials.
import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Minus, Plus, Search, X } from "lucide-react";
import { api, type CashSale, type StockPlace, type StockProduct, type WarehouseStock as Stock } from "../lib/api";
import { fmtAmount, localDay } from "../lib/format";
import { dayWord } from "../lib/purchases";
import { canSeePayments } from "../lib/dealPayments";
import { useSessionMe } from "../lib/useSessionMe";
import StatusPill from "./StatusPill";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_CARD, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";
import {
  formatPalletName,
  matchesStockQuery,
  placesOf,
  planMultiPalletSale,
  sellableVariants,
  stockTotals,
} from "./stockSums";

// A photo is a path inside the synced folder ("media/<uuid>.jpg"), as Inventory stores it.
const photoSrc = (p: string, base: string) => convertFileSrc(/^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("/") || !base ? p.replace(/\\/g, "/") : `${base.replace(/\\/g, "/")}/${p}`);

const LISTING: Record<string, { word: string; tone: "success" | "neutral" | "warning" | "step" }> = {
  "on the storefront": { word: "On the storefront", tone: "success" },
  "off the storefront": { word: "Off the storefront", tone: "warning" },
  sold: { word: "Sold", tone: "neutral" },
  reserved: { word: "Reserved", tone: "step" },
  archived: { word: "Archived", tone: "neutral" },
};

const EMPTY: Stock = { products: [], older: [], units: 0, boxes: 0 };
const keyOf = (p: StockProduct) => p.lot_id || p.name;
const boxWord = (n: number) => (n === 1 ? "box" : "boxes");

export default function WarehouseStock() {
  const [stock, setStock] = useState<Stock | null>(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [selling, setSelling] = useState<string | null>(null);
  const [base, setBase] = useState("");
  const [err, setErr] = useState("");
  const numbers = canSeePayments(useSessionMe());
  useEffect(() => { api.mediaBaseDir().then(setBase).catch(() => {}); }, []);
  const load = useCallback(async () => {
    try { setStock(await api.warehouseStock()); } catch { setStock(EMPTY); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const un = listen("netsync-applied", () => { load(); });
    return () => { un.then((f) => f()); };
  }, [load]);
  const totals = useMemo(() => stockTotals(stock ?? EMPTY), [stock]);
  if (!stock) return <div className="h-[120px] bg-surface-2 rounded-xl animate-pulse" />;
  const cats = stock.categories ?? {};
  const catOf = (p: StockProduct) => cats[p.lot_id] ?? "";
  const catCounts = new Map<string, number>();
  for (const p of stock.products) { const c = catOf(p); if (c) catCounts.set(c, (catCounts.get(c) ?? 0) + p.qty); }
  const term = q.trim().toLowerCase();
  const shown = stock.products.filter((p) => (!cat || catOf(p) === cat) && matchesStockQuery(p, q));
  const older = term ? stock.older.filter((o) => o.name.toLowerCase().includes(term)) : stock.older;
  const sales = stock.sales ?? [];
  if (stock.products.length === 0 && stock.older.length === 0 && sales.length === 0) {
    return (
      <div className={`${WH_CARD} px-6 py-10 text-center border-dashed`}>
        <div className="text-[14px] font-semibold text-ink">Nothing counted yet</div>
        <p className="text-[13px] text-muted mt-1 max-w-[460px] mx-auto">
          Open a load on Loads, then Count box by box or Bring in a count. What its boxes hold shows here, by product, size and colour.
        </p>
      </div>
    );
  }
  const sellingProduct = selling ? stock.products.find((p) => keyOf(p) === selling) : undefined;
  const undo = async (s: CashSale) => {
    try { setErr(""); setStock(await api.undoCashSale(s.load_id, s.id)); } catch (e) { setErr(String(e)); }
  };
  return (
    <div>
      <div className="flex flex-wrap gap-x-10 gap-y-3">
        <Total n={n0(totals.units)} word={totals.units === 1 ? "unit on the floor" : "units on the floor"} />
        <Total n={n0(stock.products.length)} word={stock.products.length === 1 ? "product" : "products"} />
        <Total n={n0(stock.boxes)} word={boxWord(stock.boxes)} />
        <Total n={n0(totals.pallets)} word={totals.pallets === 1 ? "pallet" : "pallets"} />
        {numbers && totals.cost > 0 && <Total n={fmtAmount(totals.cost)} word="what it cost you" />}
      </div>

      <div className="flex flex-wrap items-center gap-2 mt-5">
        <label className="relative block flex-1 basis-[220px] max-w-[360px] min-w-0">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a product, size, SKU, load, or pallet" aria-label="Find in stock"
            className={`${WH_INPUT} pl-8`} style={WH_INPUT_BG} />
        </label>
        {catCounts.size > 1 && (
          <>
            <button type="button" onClick={() => setCat("")} aria-pressed={!cat} className={!cat ? WH_BTN_PRIMARY : WH_BTN_SECONDARY}>All</button>
            {[...catCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([c, n]) => (
              <button key={c} type="button" onClick={() => setCat(cat === c ? "" : c)} aria-pressed={cat === c} className={cat === c ? WH_BTN_PRIMARY : WH_BTN_SECONDARY}>
                {c} <span className="tabular-nums opacity-70">{n0(n)}</span>
              </button>
            ))}
          </>
        )}
      </div>
      {err && <p className="text-[13px] text-danger mt-3">{err}</p>}

      <div className="border-t border-line mt-4">
        {shown.map((p) => <Row key={keyOf(p)} p={p} base={base} category={catOf(p)} onSell={() => setSelling(keyOf(p))} />)}
        {shown.length === 0 && stock.products.length > 0 && <p className="py-4 text-[13px] text-muted">No counted product matches.</p>}
      </div>

      {sales.length > 0 && (
        <div className="mt-7">
          <div className="text-[13px] font-semibold text-ink">Sold for cash</div>
          <p className="text-[12.5px] text-muted mt-0.5">The last 30 days. Kept here and on the load, never in Financials.</p>
          <div className="border-t border-line mt-2">
            {sales.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 border-b border-line text-[13px]">
                <span className="flex-1 basis-40 min-w-0">
                  <span className="block text-ink"><span className="tabular-nums">{n0(s.units)}</span> {s.what || "units"}</span>
                  <span className="block text-[12.5px] text-muted">
                    {dayWord(s.sold_on)}{s.pallet ? ` · ${formatPalletName(s.pallet)}` : ""}{s.load ? ` · ${s.load}` : ""} · {s.buyer || "Walk-in"}
                  </span>
                </span>
                <span className="text-ink font-semibold tabular-nums">{fmtAmount(s.cash)}</span>
                <button type="button" onClick={() => undo(s)} className={WH_BTN_SECONDARY}>Undo</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {older.length > 0 && (
        <div className="mt-7">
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

      {sellingProduct && (
        <SellPanel p={sellingProduct} onClose={() => setSelling(null)} onSold={(s) => { setStock(s); setSelling(null); setErr(""); }} />
      )}
    </div>
  );
}

function Total({ n, word }: { n: string; word: string }) {
  return (
    <div>
      <div className="text-[28px] font-medium leading-tight text-ink tabular-nums">{n}</div>
      <div className="text-[12.5px] text-muted">{word}</div>
    </div>
  );
}

function Row({ p, base, category, onSell }: { p: StockProduct; base: string; category: string; onSell: () => void }) {
  const l = p.lot_id ? LISTING[p.listing] : null;
  const named = p.variants.filter((v) => v.label);
  const places = placesOf(p);
  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-3 py-4 border-b border-line">
      {p.photo
        ? <img src={photoSrc(p.photo, base)} alt="" className="w-[88px] h-[88px] rounded-lg object-cover shrink-0 ring-1 ring-line" />
        : <span className="w-[88px] h-[88px] rounded-lg bg-surface-3 shrink-0 flex items-center justify-center text-[28px] font-semibold text-muted">{p.name.slice(0, 1).toUpperCase()}</span>}
      <div className="flex-1 basis-[260px] min-w-0">
        <div className="text-[15px] font-semibold text-ink">{p.name}</div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5 text-[12.5px] text-muted">
          {l ? <StatusPill tone={l.tone}>{l.word}</StatusPill> : <StatusPill tone="neutral">Not in Inventory</StatusPill>}
          {category && <span>{category}</span>}
          {p.unit_price > 0 && <span className="tabular-nums">{fmtAmount(p.unit_price)} each</span>}
        </div>
        {named.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-2 text-[13px] text-ink-2">
            {named.map((v) => <span key={v.label}>{v.label} <span className="font-semibold text-ink tabular-nums">{n0(v.qty)}</span></span>)}
          </div>
        )}
        <div className="mt-2 text-[12.5px] text-ink-2 space-y-0.5">
          {places.map((pl) => (
            <div key={`${pl.load_id}|${pl.pallet}`} className="flex flex-wrap gap-x-2">
              <span className="font-medium text-ink">{formatPalletName(pl.pallet, pl.place)}</span>
              <span className="text-muted">· {pl.load}</span>
              <span className="text-muted tabular-nums">· {n0(pl.qty)} in {n0(pl.boxes)} {boxWord(pl.boxes)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="w-[120px] shrink-0 text-right ml-auto">
        <div className="text-[26px] font-medium leading-tight text-ink tabular-nums">{n0(p.qty)}</div>
        <div className="text-[12.5px] text-muted">{p.qty === 1 ? "unit" : "units"}</div>
        <button type="button" onClick={onSell} className={`${WH_BTN_PRIMARY} mt-2`}>Sell</button>
      </div>
    </div>
  );
}

const placeKey = (pl: StockPlace) => `${pl.load_id}|${pl.pallet}`;

function SellPanel({ p, onClose, onSold }: { p: StockProduct; onClose: () => void; onSold: (s: Stock) => void }) {
  const places = placesOf(p);
  // "" = All pallets (auto-pull across pallets for any qty); otherwise restricted to one specific pallet key.
  const [at, setAt] = useState(places.length === 1 ? placeKey(places[0]) : "");
  const variants = useMemo(() => sellableVariants(p, at || undefined), [p, at]);
  const [label, setLabel] = useState<string | null>(null);
  const picked = variants.length === 1 ? variants[0] : variants.find((v) => v.label === label) ?? variants[0];
  const [qty, setQty] = useState(1);
  const [price, setPrice] = useState("");
  const [cash, setCash] = useState("");
  const [buyer, setBuyer] = useState("");
  const [day, setDay] = useState(localDay());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const max = picked?.qty ?? 0;
  const n = Math.min(Math.max(0, Math.round(qty) || 0), max);
  // The price a unit he has not typed: the variant's own, else the product's.
  const each = price !== "" ? Number(price) : (picked?.unit_price || p.unit_price || 0);
  const total = cash !== "" ? Number(cash) : Math.round(n * each * 100) / 100;
  const plan = useMemo(
    () => (picked && n > 0 ? planMultiPalletSale(picked.places, n, Number.isFinite(total) ? total : 0) : { slices: [], allocated: 0, short: 0 }),
    [picked, n, total],
  );
  const ok = !!picked && n > 0 && plan.slices.length > 0 && Number.isFinite(total) && total >= 0 && !!day;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const save = async () => {
    if (!picked || !ok) return;
    setBusy(true);
    setErr("");
    try {
      let latest: Stock | null = null;
      for (const slice of plan.slices) {
        latest = await api.cashSale(slice.load_id, {
          pallet: slice.pallet,
          lines: slice.lines,
          qty: slice.qty,
          cash: slice.cash,
          buyer: buyer.trim(),
          day,
        });
      }
      if (latest) onSold(latest);
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  };
  const pick = "px-3 py-2 rounded-lg border text-left text-[13px] transition-colors duration-150";
  const on = "border-ink bg-ink text-surface";
  const off = "border-line-3 text-ink-2 hover:border-ink";
  const totalAcrossPallets = places.reduce((a, pl) => a + pl.qty, 0);
  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-black/40" onClick={onClose}>
      <div role="dialog" aria-label={`Sell ${p.name}`} className="bg-surface border-l border-line w-[460px] max-w-full h-full overflow-y-auto p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-[18px] font-medium text-ink min-w-0">Sell {p.name}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted hover:text-ink shrink-0"><X size={18} /></button>
        </div>

        <div className="mt-5">
          <div className="text-[13px] font-semibold text-ink mb-1.5">Which pallet?</div>
          <div className="flex flex-wrap gap-2">
            {places.length > 1 && (
              <button
                type="button"
                aria-pressed={at === ""}
                onClick={() => { setAt(""); setCash(""); }}
                className={`${pick} ${at === "" ? on : off}`}
              >
                <span className="block font-medium">All {places.length} pallets (auto-pull)</span>
                <span className="block text-[12px] opacity-75"><span className="tabular-nums">{n0(totalAcrossPallets)}</span> total on floor</span>
              </button>
            )}
            {places.map((pl) => (
              <button key={placeKey(pl)} type="button" aria-pressed={at === placeKey(pl)} onClick={() => { setAt(placeKey(pl)); setCash(""); }}
                className={`${pick} ${at === placeKey(pl) ? on : off}`}>
                <span className="block font-medium">{formatPalletName(pl.pallet, pl.place)}</span>
                <span className="block text-[12px] opacity-75">{pl.load} · <span className="tabular-nums">{n0(pl.qty)}</span> on it</span>
              </button>
            ))}
          </div>
        </div>

        {variants.length > 1 && (
          <div className="mt-5">
            <div className="text-[13px] font-semibold text-ink mb-1.5">Which size / variant?</div>
            <div className="flex flex-wrap gap-2">
              {variants.map((v) => (
                <button key={v.label} type="button" aria-pressed={picked?.label === v.label} onClick={() => { setLabel(v.label); setCash(""); }} className={`${pick} ${picked?.label === v.label ? on : off}`}>
                  <span className="block font-medium">{v.label || "As counted"}</span>
                  <span className="block text-[12px] opacity-75"><span className="tabular-nums">{n0(v.qty)}</span> available</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {picked && (
          <>
            <div className="mt-5">
              <div className="text-[13px] font-semibold text-ink mb-1.5">
                How many? <span className="font-normal text-muted">{n0(max)} available{picked.places.length > 1 ? ` across ${picked.places.length} pallets` : ` on ${formatPalletName(picked.places[0].pallet, picked.places[0].place)}`}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" aria-label="One less" onClick={() => { setQty(Math.max(1, n - 1)); setCash(""); }} className={WH_BTN_SECONDARY}><Minus size={14} /></button>
                <input inputMode="numeric" aria-label="How many" value={qty || ""} onChange={(e) => { setQty(parseInt(e.target.value.replace(/\D/g, ""), 10) || 0); setCash(""); }}
                  className={`${WH_INPUT} !w-[92px] text-center tabular-nums`} style={WH_INPUT_BG} />
                <button type="button" aria-label="One more" onClick={() => { setQty(Math.min(max, n + 1)); setCash(""); }} className={WH_BTN_SECONDARY}><Plus size={14} /></button>
                <button type="button" onClick={() => { setQty(max); setCash(""); }} className={WH_BTN_SECONDARY}>All {n0(max)}</button>
              </div>
              {qty > max && <p className="text-[12.5px] text-muted mt-1">Only {n0(max)} available across selected pallets, so this sale is for {n0(max)}.</p>}
              {plan.slices.length > 1 && (
                <div className="mt-2.5 rounded-lg bg-surface-2 border border-line px-3 py-2 text-[12px] text-ink-2 space-y-0.5">
                  <div className="font-medium text-ink">Pulls across {plan.slices.length} pallets:</div>
                  {plan.slices.map((s) => (
                    <div key={`${s.load_id}|${s.pallet}`} className="flex justify-between gap-2 tabular-nums">
                      <span>{s.palletName} · {s.load}</span>
                      <span className="font-medium text-ink">{n0(s.qty)} of {n0(s.available)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-3 mt-5">
              <label className="flex-1 basis-[140px] min-w-0">
                <span className="block text-[13px] font-semibold text-ink mb-1.5">Price each</span>
                <input inputMode="decimal" value={price !== "" ? price : (each ? String(each) : "")} placeholder="0.00"
                  onChange={(e) => { setPrice(e.target.value.replace(/[^0-9.]/g, "")); setCash(""); }} className={`${WH_INPUT} tabular-nums`} style={WH_INPUT_BG} />
              </label>
              <label className="flex-1 basis-[140px] min-w-0">
                <span className="block text-[13px] font-semibold text-ink mb-1.5">Cash taken</span>
                <input inputMode="decimal" value={cash !== "" ? cash : (total ? total.toFixed(2) : "")} placeholder="0.00"
                  onChange={(e) => setCash(e.target.value.replace(/[^0-9.]/g, ""))} className={`${WH_INPUT} tabular-nums`} style={WH_INPUT_BG} />
              </label>
            </div>

            <div className="flex flex-wrap gap-3 mt-5">
              <label className="flex-1 basis-[140px] min-w-0">
                <span className="block text-[13px] font-semibold text-ink mb-1.5">Buyer <span className="font-normal text-muted">if you want it on record</span></span>
                <input value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="Walk-in" maxLength={120} className={WH_INPUT} style={WH_INPUT_BG} />
              </label>
              <label className="flex-1 basis-[140px] min-w-0">
                <span className="block text-[13px] font-semibold text-ink mb-1.5">Day</span>
                <input type="date" value={day} max={localDay()} onChange={(e) => setDay(e.target.value)} className={WH_INPUT} style={WH_INPUT_BG} />
              </label>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-2 mt-6 pt-4 border-t border-line">
              <span className="text-[15px] text-ink">Cash taken</span>
              <span className="text-[18px] font-semibold text-ink tabular-nums">{fmtAmount(Number.isFinite(total) ? total : 0)}</span>
            </div>
            <p className="text-[12.5px] text-muted mt-1">
              <span className="tabular-nums">{n0(max)}</span> on floor now, <span className="tabular-nums">{n0(max - n)}</span> after this sale. No invoice is made and nothing goes to Financials.
            </p>
          </>
        )}

        {err && <p className="text-[13px] text-danger mt-3">{err}</p>}
        <div className="flex flex-wrap gap-2 mt-5">
          <button type="button" onClick={onClose} className={`${WH_BTN_SECONDARY} flex-1 basis-[120px] justify-center`}>Cancel</button>
          <button type="button" onClick={save} disabled={!ok || busy} className={`${WH_BTN_PRIMARY} flex-1 basis-[120px] justify-center`}>{busy ? "Saving" : "Save sale"}</button>
        </div>
        <p className="text-[12.5px] text-muted mt-3">Need an invoice for this buyer? Open any invoice and click Pull from warehouse to add these items and deduct the pallets automatically.</p>
      </div>
    </div>
  );
}
