import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { Check, X } from "lucide-react";
import type { ManifestGridSheet } from "../lib/api";
import { fmtAmount } from "../lib/format";
import { colLetter, headingRow, num, read, setPick, type Pick, type Picks } from "../lib/manifestGrid";
import { toInvoiceLine, type TakenLine } from "../lib/invoiceImport";
import { Tabs } from "./ui";

/**
 * R-697: someone else's invoice as a sheet, to take its lines onto ours. Jack clicks the headings for
 * the description, quantity and price, and ticks the rows he wants (every line is ticked to start).
 * The sheet is read by manifestGrid.ts, the manifest analyzer's rules; nothing is guessed or read by AI.
 */

const PICKS: { id: Pick; label: string }[] = [
  { id: "name", label: "Description" },
  { id: "qty", label: "Quantity" },
  { id: "each", label: "Price each" },
  { id: "line", label: "Line total" },
];
const labelOf = (p: Pick) => PICKS.find((x) => x.id === p)?.label || p;
const isFigure = (c: string) => num(c) !== null && !/^0\d|^\d{8,}$/.test(c.trim());
const FIRST_ROWS = 500;

export default function InvoiceImport({ sheets, title, onAdd, onClose }: {
  sheets: ManifestGridSheet[];
  title: string;
  onAdd: (lines: TakenLine[]) => void;
  onClose: () => void;
}) {
  const pages = useMemo(() => sheets.map((s) => ({ name: s.name, rows: s.rows, h: headingRow(s.rows), width: Math.max(0, ...s.rows.map((r) => r.length)) })), [sheets]);
  const [page, setPage] = useState(() => pages.reduce((b, p, i) => (p.rows.length > pages[b].rows.length ? i : b), 0));
  const [picks, setPicks] = useState<Picks[]>(() => pages.map(() => ({})));
  /** Rows left out, by "page:row". Every line is ticked until he unticks it. */
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<{ col: number; x: number; y: number } | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { if (menu) setMenu(null); else onClose(); } };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [menu, onClose]);

  const readings = useMemo(() => pages.map((p, i) => read(p.rows, p.h, picks[i])), [pages, picks]);
  const ticked = (pi: number, row: number) => !off[`${pi}:${row}`];
  const chosen = readings.flatMap((r, pi) => (picks[pi].name != null ? r.lines.filter((l) => ticked(pi, l.row)) : []));
  const taken = chosen.map(toInvoiceLine);
  const total = taken.reduce((s, l) => s + l.amount, 0);

  const cur = pages[page];
  const pk = picks[page];
  const r = readings[page];
  const picked = pk.name != null || pk.qty != null || pk.each != null || pk.line != null;
  const pickAt = (col: number) => (Object.keys(pk) as Pick[]).find((k) => pk[k] === col) || null;
  const choose = (col: number, what: Pick | null) => {
    setPicks(picks.map((p, i) => (i === page ? setPick(p, col, what) : p)));
    setMenu(null);
  };
  const openMenu = (col: number, e: MouseEvent<HTMLButtonElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    setMenu({ col, x: Math.min(b.left, window.innerWidth - 240), y: b.bottom + 4 });
  };
  const flip = (row: number) => setOff((o) => ({ ...o, [`${page}:${row}`]: !o[`${page}:${row}`] }));
  const allOn = r.lines.length > 0 && r.lines.every((l) => ticked(page, l.row));
  const flipAll = () => setOff((o) => {
    const next = { ...o };
    for (const l of r.lines) next[`${page}:${l.row}`] = allOn;
    return next;
  });

  const cols = Array.from({ length: cur.width }, (_, j) => j);
  const head = (j: number) => (cur.h >= 0 ? String(cur.rows[cur.h][j] ?? "").trim() : "");
  const body = cur.rows.map((_, i) => i).filter((i) => i !== cur.h);
  const rows = showAll ? body : body.slice(0, FIRST_ROWS);
  const n = taken.length;

  return (
    <div role="dialog" aria-modal="true" aria-label={`Lines from ${title}`} className="fixed inset-0 z-[60] bg-surface-2 flex flex-col">
      <header className="flex items-center gap-4 px-6 h-16 border-b border-line bg-surface flex-shrink-0">
        <button type="button" onClick={onClose} title="Close" aria-label="Close"
          className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-surface-3 transition-colors duration-150"><X size={18} /></button>
        <div className="min-w-0">
          <h1 className="text-[17px] font-semibold text-ink truncate">Lines from {title}</h1>
          <p className="text-[12px] text-muted truncate">Click the headings for the description, quantity and price, then tick the rows you want.</p>
        </div>
        <div className="ml-auto flex items-center gap-3 flex-shrink-0">
          {n > 0 && <span className="text-[13px] text-muted tabular-nums whitespace-nowrap">{n} {n === 1 ? "line" : "lines"}, {fmtAmount(total)}</span>}
          <button type="button" className="ui-btn ui-btn-ink" disabled={n === 0} onClick={() => onAdd(taken)}>
            {n > 0 ? `Add ${n} ${n === 1 ? "line" : "lines"}` : "Add lines"}
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
        {pages.length > 1 && (
          <Tabs label="Pages" tabs={pages.map((p, i) => ({ id: String(i), label: p.name, count: readings[i].lines.length }))}
            value={String(page)} onChange={(id) => { setPage(Number(id)); setShowAll(false); setMenu(null); }} />
        )}
        <p className="ui-note">
          {pk.name == null
            ? "Click the heading over the item names and choose Description. Then click the quantity and price headings."
            : pk.each == null && pk.line == null
              ? "Click the price heading too, Price each or Line total, or the lines come in at $0."
              : "Untick a row to leave it out. Grey rows are not taken."}
        </p>

        <div className="mg-scroll bg-surface" style={{ maxHeight: "calc(100vh - 190px)" }}>
          <table className="mg-grid">
            <thead>
              <tr>
                <th className="mg-rn">
                  {picked && r.lines.length > 0 && (
                    <span className="flex items-center justify-end px-2.5 py-2">
                      <input type="checkbox" className="cc-check" checked={allOn} onChange={flipAll}
                        aria-label={allOn ? "Untick every row on this page" : "Tick every row on this page"} />
                    </span>
                  )}
                </th>
                {cols.map((j) => {
                  const what = pickAt(j);
                  return (
                    <th key={j} className={what ? "on" : ""}>
                      <button type="button" className="mg-head" onClick={(e) => openMenu(j, e)} title={head(j) || `Column ${colLetter(j)}`}>
                        <span className="mg-letter">{colLetter(j)}</span>
                        <span className="mg-title">{head(j) || `Column ${colLetter(j)}`}</span>
                        {what && <span className="mg-tag">{labelOf(what)}</span>}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => {
                const row = cur.rows[i];
                const line = r.counted[i];
                const on = line && ticked(page, i);
                return (
                  <tr key={i} className={picked && !on ? "off" : ""}>
                    <td className="mg-rn">
                      <span className="inline-flex items-center gap-2">
                        {line && <input type="checkbox" className="cc-check" checked={on} onChange={() => flip(i)} aria-label={`Take row ${i + 1}`} />}
                        <span>{i + 1}</span>
                      </span>
                    </td>
                    {cols.map((j) => {
                      const c = String(row[j] ?? "");
                      return <td key={j} className={`${pickAt(j) ? "on" : ""} ${isFigure(c) ? "n" : ""}`} title={c.length > 32 ? c : undefined}>{c}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {body.length > rows.length && (
          <button type="button" className="ui-link muted" onClick={() => setShowAll(true)}>Show the other {(body.length - rows.length).toLocaleString("en-US")} rows</button>
        )}
      </div>

      {menu && (
        <>
          <div className="fixed inset-0 z-[61]" onClick={() => setMenu(null)} />
          <div className="ui-pop" style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 62 }} role="menu">
            {PICKS.map((p) => (
              <button key={p.id} type="button" className="ui-pop-item" role="menuitem" onClick={() => choose(menu.col, p.id)}>
                {p.label}
                {pk[p.id] === menu.col && <Check size={14} />}
              </button>
            ))}
            {pickAt(menu.col) && (
              <button type="button" className="ui-pop-item" role="menuitem" onClick={() => choose(menu.col, null)}>
                <span className="text-muted">Not needed</span>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
