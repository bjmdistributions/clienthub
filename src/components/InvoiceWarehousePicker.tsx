// Picker modal opened from New/Edit Invoice ("Grab warehouse inventory"):
// lists every active truckload, defaults to hard-counted floor stock when imported while preserving
// the original supplier invoice count & discrepancy, lets you revisit original invoice lines anytime,
// and multi-select items across truckloads onto the same invoice.
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Package, Search, X } from "lucide-react";
import { api, type BuyDetail, type PurchaseRow, type WarehouseStock } from "../lib/api";
import type { LoadDetail, LoadSummary } from "../lib/deliveries";
import { fmtAmount } from "../lib/format";
import {
  allocateGlobalStockTags,
  boxTakeKey,
  buildGlobalStockRows,
  discrepancyOf,
  draftReserved,
  initialGrabRate,
  palletProgress,
  palletsForProduct,
  priceMapFromStock,
  type GlobalStockRow,
  type GrabLineItem,
} from "../lib/invoiceWarehouse";
import { grabProducts, type GrabProduct } from "./WhereToGrab";
import { WH_BTN_PRIMARY, WH_BTN_SECONDARY, WH_INPUT, WH_INPUT_BG, n0 } from "./warehouseUi";

const r2 = (x: number) => Math.round(x * 100) / 100;

interface PickRow {
  key: string;
  description: string;
  available: number;
  defaultRate: number;
  subtitle: string;
  source: "hard_count" | "original_invoice";
  load_id?: string;
  line_id?: string;
  size?: string;
}

export default function InvoiceWarehousePicker({
  existingItems,
  seesCost,
  onAdd,
  onClose,
}: {
  existingItems: GrabLineItem[];
  seesCost: boolean;
  onAdd: (lines: GrabLineItem[]) => void | Promise<void>;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"search" | "truckloads">("search");
  const [buys, setBuys] = useState<PurchaseRow[]>([]);
  const [loadsByBuy, setLoadsByBuy] = useState<Record<string, LoadSummary>>({});
  const [stock, setStock] = useState<WarehouseStock | null>(null);
  const [q, setQ] = useState("");
  const [globalQ, setGlobalQ] = useState("");
  const [globalSel, setGlobalSel] = useState<Record<string, { qty: number; rate: number }>>({});

  // Opened truckload state
  const [openBuyId, setOpenBuyId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<BuyDetail | null>(null);
  const [held, setHeld] = useState<LoadDetail | null>(null);
  const [view, setView] = useState<"hard_count" | "original_invoice">("hard_count");
  const [itemQ, setItemQ] = useState("");
  const [selected, setSelected] = useState<Record<string, { qty: number; rate: number }>>({});

  const reserved = useMemo(() => draftReserved(existingItems), [existingItems]);
  const priceMap = useMemo(() => priceMapFromStock(stock), [stock]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.listWarehouseBuys(),
      api.listWarehouseLoads(true).catch(() => [] as LoadSummary[]),
      api.warehouseStock().catch(() => null),
    ])
      .then(([bRes, ls, st]) => {
        if (!alive) return;
        const active = (bRes.purchases ?? []).filter((p) => !p.buy.archived && !p.buy.sold_out_at);
        setBuys(active);
        const byBuy: Record<string, LoadSummary> = {};
        for (const l of ls) {
          if (l.buy_id && !l.archived && !byBuy[l.buy_id]) byBuy[l.buy_id] = l;
        }
        setLoadsByBuy(byBuy);
        setStock(st);
        if (!st?.products?.length && active.length > 0) {
          setMode("truckloads");
        }
      })
      .catch((e) => {
        if (alive) setErr(String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const openBuy = async (buyId: string) => {
    setOpenBuyId(buyId);
    setDetailLoading(true);
    setDetail(null);
    setHeld(null);
    setSelected({});
    setItemQ("");
    setErr("");
    try {
      const ld = loadsByBuy[buyId];
      const [d, h] = await Promise.all([
        api.getWarehouseBuy(buyId),
        ld ? api.getWarehouseLoad(ld.id).catch(() => null) : Promise.resolve(null),
      ]);
      setDetail(d);
      setHeld(h);
      const prog = palletProgress(h);
      setView(prog.hasHardCount ? "hard_count" : "original_invoice");
    } catch (e) {
      setErr(String(e));
    } finally {
      setDetailLoading(false);
    }
  };

  const progress = useMemo(() => palletProgress(held), [held]);
  const landedUnitCost = useMemo(
    () => (detail ? r2((detail.unit_goods || 0) + (detail.unit_ship || 0)) : 0),
    [detail],
  );

  // Build rows for whichever view is active (Hard count vs Original invoice).
  const rows: PickRow[] = useMemo(() => {
    if (!detail) return [];
    if (view === "hard_count" && held && progress.hasHardCount) {
      const products: GrabProduct[] = grabProducts(held);
      return products
        .map((p) => {
          const takenInDraft = reserved.byBox[boxTakeKey(held.load.id, p.line_id, p.size)] ?? 0;
          const avail = Math.max(0, p.left - takenInDraft);
          const pallets = palletsForProduct(held, p.line_id, p.size);
          const sfPrice = priceMap[`${held.load.id}|${p.line_id}`];
          return {
            key: `hc:${p.line_id}/${p.size}`,
            description: p.name,
            available: avail,
            defaultRate: initialGrabRate(sfPrice, landedUnitCost),
            subtitle: pallets.length ? pallets.join(", ") : "Counted on floor",
            source: "hard_count" as const,
            load_id: held.load.id,
            line_id: p.line_id,
            size: p.size,
          };
        })
        .filter((r) => r.available > 0);
    }

    // Original supplier invoice lines (preserved even after a hard count is imported).
    const buyLeft = Math.max(0, Math.round((detail.rollup.left || 0) - (reserved.byBuy[detail.buy.id] ?? 0)));
    const invLines = detail.buy.lines ?? [];
    if (invLines.length > 0) {
      return invLines
        .map((l, idx) => {
          const origQty = Math.max(0, Math.round(l.qty || 0));
          const avail = buyLeft > 0 ? Math.min(origQty || buyLeft, buyLeft) : 0;
          const rate = initialGrabRate(undefined, l.price > 0 ? l.price : landedUnitCost);
          return {
            key: `orig:${idx}`,
            description: l.what || detail.buy.name,
            available: avail,
            defaultRate: rate,
            subtitle: `Original invoice: ${n0(origQty)} ordered${l.price > 0 && seesCost ? ` · ${fmtAmount(l.price)} invoice ea` : ""}`,
            source: "original_invoice" as const,
          };
        })
        .filter((r) => r.available > 0);
    }
    if (buyLeft <= 0) return [];
    return [
      {
        key: "orig:all",
        description: detail.buy.name,
        available: buyLeft,
        defaultRate: initialGrabRate(undefined, landedUnitCost),
        subtitle: `Original invoice: ${n0(detail.rollup.units_ordered)} ordered`,
        source: "original_invoice" as const,
      },
    ];
  }, [detail, held, progress.hasHardCount, view, reserved, priceMap, landedUnitCost, seesCost]);

  const filteredRows = useMemo(() => {
    const term = itemQ.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((r) => r.description.toLowerCase().includes(term) || r.subtitle.toLowerCase().includes(term));
  }, [rows, itemQ]);

  const toggleRow = (r: PickRow) => {
    setSelected((cur) => {
      if (cur[r.key]) {
        const next = { ...cur };
        delete next[r.key];
        return next;
      }
      return { ...cur, [r.key]: { qty: r.available, rate: r.defaultRate } };
    });
  };

  const selectAllVisible = () => {
    const allPicked = filteredRows.length > 0 && filteredRows.every((r) => !!selected[r.key]);
    setSelected((cur) => {
      const next = { ...cur };
      if (allPicked) {
        for (const r of filteredRows) delete next[r.key];
      } else {
        for (const r of filteredRows) {
          if (!next[r.key]) next[r.key] = { qty: r.available, rate: r.defaultRate };
        }
      }
      return next;
    });
  };

  const selectedEntries = useMemo(
    () =>
      rows
        .filter((r) => selected[r.key] && selected[r.key].qty > 0)
        .map((r) => ({ row: r, qty: Math.min(r.available, Math.max(1, Math.round(selected[r.key].qty))), rate: selected[r.key].rate })),
    [rows, selected],
  );

  const selectedUnits = selectedEntries.reduce((a, x) => a + x.qty, 0);

  const globalRows = useMemo(() => buildGlobalStockRows(stock, reserved), [stock, reserved]);
  const filteredGlobalRows = useMemo(() => {
    const terms = globalQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return globalRows;
    return globalRows.filter((r) => terms.every((t) => r.searchBlob.includes(t)));
  }, [globalRows, globalQ]);

  const toggleGlobalRow = (r: GlobalStockRow) => {
    setGlobalSel((cur) => {
      if (cur[r.key]) {
        const next = { ...cur };
        delete next[r.key];
        return next;
      }
      return { ...cur, [r.key]: { qty: r.available, rate: r.defaultRate } };
    });
  };

  const selectedGlobalEntries = useMemo(
    () =>
      globalRows
        .filter((r) => globalSel[r.key] && globalSel[r.key].qty > 0)
        .map((r) => ({
          row: r,
          qty: Math.min(r.available, Math.max(1, Math.round(globalSel[r.key].qty))),
          rate: globalSel[r.key].rate,
        })),
    [globalRows, globalSel],
  );
  const selectedGlobalUnits = selectedGlobalEntries.reduce((a, x) => a + x.qty, 0);

  const confirmGlobalAdd = async () => {
    if (selectedGlobalEntries.length === 0 || saving) return;
    setSaving(true);
    setErr("");
    try {
      const loadIds = new Set<string>();
      for (const { row } of selectedGlobalEntries) {
        for (const pl of row.places) loadIds.add(pl.load_id);
      }
      const details: Record<string, LoadDetail | null> = {};
      await Promise.all(
        [...loadIds].map(async (lid) => {
          details[lid] = await api.getWarehouseLoad(lid).catch(() => null);
        }),
      );
      const out: GrabLineItem[] = selectedGlobalEntries.map(({ row, qty, rate }) => {
        const tags = allocateGlobalStockTags(row, qty, buys, loadsByBuy, stock?.costs, details);
        return {
          description: row.description,
          qty,
          rate: r2(rate),
          amount: r2(qty * rate),
          tick: true,
          ...(tags.length === 1 ? { grab: tags[0] } : tags.length > 1 ? { grabs: tags } : {}),
        };
      });
      await onAdd(out);
      onClose();
    } catch (e) {
      setErr(String(e));
      setSaving(false);
    }
  };

  const confirmAdd = async () => {
    if (!detail || selectedEntries.length === 0 || saving) return;
    setSaving(true);
    setErr("");
    try {
      const out: GrabLineItem[] = selectedEntries.map(({ row, qty, rate }) => ({
        description: row.description,
        qty,
        rate: r2(rate),
        amount: r2(qty * rate),
        tick: true,
        grab: {
          buy_id: detail.buy.id,
          buy_name: detail.buy.name,
          load_id: row.load_id,
          line_id: row.line_id,
          size: row.size,
          unit_cost: landedUnitCost,
          source: row.source,
        },
      }));
      await onAdd(out);
      onClose();
    } catch (e) {
      setErr(String(e));
      setSaving(false);
    }
  };

  const filteredBuys = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return buys;
    return buys.filter((p) =>
      `${p.name} ${p.supplier_name} ${p.buy.invoice_no}`.toLowerCase().includes(term),
    );
  }, [buys, q]);

  const disc = detail ? discrepancyOf(detail.rollup.units_ordered, progress.totalCounted) : null;
  const inSearchMode = mode === "search" && !openBuyId;
  const activeCount = inSearchMode ? selectedGlobalEntries.length : selectedEntries.length;
  const activeUnits = inSearchMode ? selectedGlobalUnits : selectedUnits;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Pull from warehouse inventory"
        className="bg-surface border border-line rounded-xl w-full max-w-[780px] max-h-[85vh] flex flex-col overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-line">
          <div className="flex items-center gap-2 min-w-0">
            {openBuyId && (
              <button
                type="button"
                onClick={() => {
                  setOpenBuyId(null);
                  setDetail(null);
                  setHeld(null);
                  setSelected({});
                }}
                className="text-muted hover:text-ink p-1 rounded-md shrink-0"
                aria-label="Back to truckloads"
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <Package size={16} className="text-muted shrink-0" />
            <h2 className="text-[16px] font-semibold text-ink truncate">
              {detail ? detail.buy.name : "Pull from warehouse inventory"}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted hover:text-ink p-1 shrink-0">
            <X size={18} />
          </button>
        </div>

        {/* Mode tabs when not inside a specific truckload */}
        {!openBuyId && (
          <div className="flex items-center gap-2 px-5 pt-3.5">
            <button
              type="button"
              onClick={() => setMode("search")}
              className={mode === "search" ? WH_BTN_PRIMARY : WH_BTN_SECONDARY}
            >
              Search inventory ({n0(globalRows.length)})
            </button>
            <button
              type="button"
              onClick={() => setMode("truckloads")}
              className={mode === "truckloads" ? WH_BTN_PRIMARY : WH_BTN_SECONDARY}
            >
              By truckload ({n0(buys.length)})
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {err && <p className="text-[13px] text-danger-ink mb-3">{err}</p>}

          {inSearchMode ? (
            <>
              <p className="text-[12.5px] text-muted mb-3">
                Search exact products across all pallets and loads. Order any quantity up to the total on the floor — even if it is spread across multiple pallets or loads.
              </p>
              <label className="relative block mb-3">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  autoFocus
                  value={globalQ}
                  onChange={(e) => setGlobalQ(e.target.value)}
                  placeholder="Search product, size, SKU, load, or pallet (e.g. Pallet A3)"
                  className={`${WH_INPUT} pl-8`}
                  style={WH_INPUT_BG}
                />
              </label>

              {loading ? (
                <div className="h-[100px] bg-surface-2 rounded-lg animate-pulse" />
              ) : filteredGlobalRows.length === 0 ? (
                <div className="text-center py-10 text-[13px] text-muted border border-dashed border-line rounded-lg">
                  {globalRows.length === 0
                    ? "No counted warehouse inventory on the floor yet. Switch to By truckload to pull from original supplier invoices."
                    : "No warehouse inventory matches your search."}
                </div>
              ) : (
                <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                  {filteredGlobalRows.map((r) => {
                    const pick = globalSel[r.key];
                    const checked = !!pick;
                    return (
                      <div
                        key={r.key}
                        className={`flex flex-wrap items-center gap-3 px-3.5 py-2.5 transition-colors ${checked ? "bg-surface-2" : "bg-surface"}`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleGlobalRow(r)}
                          aria-pressed={checked}
                          className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                            checked ? "bg-ink border-ink text-surface" : "border-line-3 bg-surface"
                          }`}
                        >
                          {checked && <Check size={12} />}
                        </button>
                        <div className="flex-1 basis-[240px] min-w-0 cursor-pointer" onClick={() => toggleGlobalRow(r)}>
                          <div className="text-[13.5px] font-medium text-ink truncate">
                            {r.description}
                            {r.sku && <span className="ml-2 text-[11.5px] font-normal text-muted">SKU {r.sku}</span>}
                          </div>
                          <div className="text-[12px] text-muted flex flex-wrap gap-x-2.5">
                            <span>{r.palletSummary}</span>
                            <span className="tabular-nums font-medium text-ink-2">{n0(r.available)} total available</span>
                          </div>
                        </div>
                        {checked && (
                          <div className="flex items-center gap-2 shrink-0">
                            <label className="text-[11.5px] text-muted flex items-center gap-1">
                              Qty
                              <input
                                type="text"
                                inputMode="numeric"
                                value={pick.qty || ""}
                                onChange={(e) => {
                                  const v = Math.min(r.available, Math.max(0, parseInt(e.target.value.replace(/\D/g, ""), 10) || 0));
                                  setGlobalSel((cur) => ({ ...cur, [r.key]: { ...pick, qty: v } }));
                                }}
                                className="w-[72px] h-8 px-2 border border-line rounded-md text-[13px] text-center tabular-nums bg-surface focus:outline-none focus:border-ink"
                              />
                            </label>
                            <label className="text-[11.5px] text-muted flex items-center gap-1">
                              Rate $
                              <input
                                type="text"
                                inputMode="decimal"
                                value={pick.rate || ""}
                                onChange={(e) => {
                                  const raw = e.target.value.replace(/[^0-9.]/g, "");
                                  setGlobalSel((cur) => ({ ...cur, [r.key]: { ...pick, rate: parseFloat(raw) || 0 } }));
                                }}
                                className="w-[82px] h-8 px-2 border border-line rounded-md text-[13px] text-right tabular-nums bg-surface focus:outline-none focus:border-ink"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : !openBuyId ? (
            <>
              <p className="text-[12.5px] text-muted mb-3">
                Pick a truckload to select items from its hard count or original supplier invoice. You can grab from multiple truckloads onto the same invoice — each keeps its own cost in Deal Flow.
              </p>
              <label className="relative block mb-3">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Find a truckload by name, supplier, or invoice #"
                  className={`${WH_INPUT} pl-8`}
                  style={WH_INPUT_BG}
                />
              </label>

              {loading ? (
                <div className="h-[100px] bg-surface-2 rounded-lg animate-pulse" />
              ) : filteredBuys.length === 0 ? (
                <div className="text-center py-10 text-[13px] text-muted border border-dashed border-line rounded-lg">
                  {buys.length === 0 ? "No active truckloads in the warehouse." : "No truckloads match your search."}
                </div>
              ) : (
                <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                  {filteredBuys.map((p) => {
                    const draftUsed = reserved.byBuy[p.id] ?? 0;
                    const leftNow = Math.max(0, Math.round((p.rollup.left || 0) - draftUsed));
                    const hasLoad = !!loadsByBuy[p.id];
                    const landed = r2(p.rollup.unit_cost || 0);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => openBuy(p.id)}
                        className="w-full text-left px-4 py-3 hover:bg-surface-2 transition-colors flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 basis-[240px]">
                          <div className="text-[14px] font-medium text-ink truncate">{p.name}</div>
                          <div className="text-[12px] text-muted flex flex-wrap gap-x-2.5 gap-y-0.5 mt-0.5">
                            {p.supplier_name && <span>{p.supplier_name}</span>}
                            {p.buy.invoice_no && <span>Inv {p.buy.invoice_no}</span>}
                            <span>{hasLoad ? "Has pallets / count" : "Original invoice only"}</span>
                            {draftUsed > 0 && <span className="text-accent font-medium">{n0(draftUsed)} already on this invoice</span>}
                          </div>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <div className="text-[14px] font-semibold text-ink">{n0(leftNow)} left</div>
                          {seesCost && landed > 0 && (
                            <div className="text-[12px] text-muted">{fmtAmount(landed)} landed ea</div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : detailLoading || !detail ? (
            <div className="h-[140px] bg-surface-2 rounded-lg animate-pulse" />
          ) : (
            <>
              {/* Truckload count & discrepancy strip */}
              <div className="bg-surface-2 border border-line rounded-lg px-4 py-3 mb-4 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-2 tabular-nums">
                    <span>
                      Original invoice: <strong className="text-ink">{n0(detail.rollup.units_ordered)}</strong>
                    </span>
                    {progress.hasHardCount ? (
                      <>
                        <span>
                          Hard count: <strong className="text-ink">{n0(progress.totalCounted)}</strong>
                          {progress.totalPallets > 0 && (
                            <span className="text-muted"> ({n0(progress.countedPallets)} of {n0(progress.totalPallets)} pallets counted)</span>
                          )}
                        </span>
                        {disc && disc.ordered > 0 && (
                          <span className={disc.diff < 0 ? "text-danger-ink" : "text-ink"}>
                            Discrepancy: <strong>{disc.diff > 0 ? `+${n0(disc.diff)}` : n0(disc.diff)}</strong>
                          </span>
                        )}
                        <span>
                          Current on floor: <strong className="text-ink">{n0(progress.currentOnFloor)}</strong>
                        </span>
                      </>
                    ) : (
                      <span className="text-muted">No hard count imported — using original invoice count</span>
                    )}
                  </div>
                  {seesCost && landedUnitCost > 0 && (
                    <span className="font-medium text-ink tabular-nums shrink-0">
                      Landed cost: {fmtAmount(landedUnitCost)} ea
                    </span>
                  )}
                </div>

                {progress.hasHardCount && (
                  <div className="flex flex-wrap items-center gap-2 mt-2.5 pt-2.5 border-t border-line">
                    <button
                      type="button"
                      onClick={() => {
                        setView("hard_count");
                        setSelected({});
                      }}
                      className={view === "hard_count" ? WH_BTN_PRIMARY : WH_BTN_SECONDARY}
                    >
                      Hard count on floor ({n0(progress.currentOnFloor)})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setView("original_invoice");
                        setSelected({});
                      }}
                      className={view === "original_invoice" ? WH_BTN_PRIMARY : WH_BTN_SECONDARY}
                    >
                      Revisit original invoice ({n0(detail.rollup.units_ordered)})
                    </button>
                  </div>
                )}
              </div>

              {/* Filter + Select all */}
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <label className="relative flex-1 basis-[200px] min-w-0">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                  <input
                    value={itemQ}
                    onChange={(e) => setItemQ(e.target.value)}
                    placeholder="Filter items, sizes, or pallets"
                    className={`${WH_INPUT} pl-8`}
                    style={WH_INPUT_BG}
                  />
                </label>
                {filteredRows.length > 0 && (
                  <button type="button" onClick={selectAllVisible} className={WH_BTN_SECONDARY}>
                    {filteredRows.every((r) => !!selected[r.key]) ? "Clear selection" : `Select all (${filteredRows.length})`}
                  </button>
                )}
              </div>

              {/* Item rows */}
              {filteredRows.length === 0 ? (
                <div className="text-center py-8 text-[13px] text-muted border border-dashed border-line rounded-lg">
                  {rows.length === 0
                    ? "Nothing left available to grab in this view."
                    : "No items match your filter."}
                </div>
              ) : (
                <div className="divide-y divide-line border border-line rounded-lg overflow-hidden">
                  {filteredRows.map((r) => {
                    const pick = selected[r.key];
                    const checked = !!pick;
                    return (
                      <div
                        key={r.key}
                        className={`flex flex-wrap items-center gap-3 px-3.5 py-2.5 transition-colors ${checked ? "bg-surface-2" : "bg-surface"}`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleRow(r)}
                          aria-pressed={checked}
                          className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                            checked ? "bg-ink border-ink text-surface" : "border-line-3 bg-surface"
                          }`}
                        >
                          {checked && <Check size={12} />}
                        </button>
                        <div className="flex-1 basis-[220px] min-w-0 cursor-pointer" onClick={() => toggleRow(r)}>
                          <div className="text-[13.5px] font-medium text-ink truncate">{r.description}</div>
                          <div className="text-[12px] text-muted flex flex-wrap gap-x-2.5">
                            <span>{r.subtitle}</span>
                            <span className="tabular-nums font-medium text-ink-2">{n0(r.available)} available</span>
                          </div>
                        </div>
                        {checked && (
                          <div className="flex items-center gap-2 shrink-0">
                            <label className="text-[11.5px] text-muted flex items-center gap-1">
                              Qty
                              <input
                                type="text"
                                inputMode="numeric"
                                value={pick.qty || ""}
                                onChange={(e) => {
                                  const v = Math.min(r.available, Math.max(0, parseInt(e.target.value.replace(/\D/g, ""), 10) || 0));
                                  setSelected((cur) => ({ ...cur, [r.key]: { ...pick, qty: v } }));
                                }}
                                className="w-[68px] h-8 px-2 border border-line rounded-md text-[13px] text-center tabular-nums bg-surface focus:outline-none focus:border-ink"
                              />
                            </label>
                            <label className="text-[11.5px] text-muted flex items-center gap-1">
                              Rate $
                              <input
                                type="text"
                                inputMode="decimal"
                                value={pick.rate || ""}
                                onChange={(e) => {
                                  const raw = e.target.value.replace(/[^0-9.]/g, "");
                                  setSelected((cur) => ({ ...cur, [r.key]: { ...pick, rate: parseFloat(raw) || 0 } }));
                                }}
                                className="w-[82px] h-8 px-2 border border-line rounded-md text-[13px] text-right tabular-nums bg-surface focus:outline-none focus:border-ink"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-line bg-surface-2">
          <div className="text-[12.5px] text-muted tabular-nums">
            {inSearchMode ? (
              activeCount > 0
                ? `${activeCount} ${activeCount === 1 ? "line" : "lines"} · ${n0(activeUnits)} units from warehouse stock`
                : "Select one or more items to pull onto the invoice"
            ) : detail && activeCount > 0 ? (
              `${activeCount} ${activeCount === 1 ? "line" : "lines"} · ${n0(activeUnits)} units from ${detail.buy.name}`
            ) : detail ? (
              "Select one or more items to add to the invoice"
            ) : (
              "Choose a truckload above"
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} disabled={saving} className={WH_BTN_SECONDARY}>
              Cancel
            </button>
            {(inSearchMode || detail) && (
              <button
                type="button"
                disabled={activeCount === 0 || saving}
                onClick={inSearchMode ? confirmGlobalAdd : confirmAdd}
                className={WH_BTN_PRIMARY}
              >
                {saving
                  ? "Adding…"
                  : `Add ${activeCount > 0 ? `${activeCount} ${activeCount === 1 ? "line" : "lines"}` : "lines"} to invoice`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
