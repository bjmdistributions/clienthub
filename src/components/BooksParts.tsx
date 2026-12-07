import { Fragment, type ReactNode } from "react";
import StatusPill from "./StatusPill";
import { TAX_LABEL, type TaxKind } from "../lib/chartOfAccounts";

// R-735..R-737: the two pieces the Categories, Zelle and Whatnot screens share. Laid out like Accounts (R-683):
// figures on hairlines, no boxes, colour only on a word that means something.

/** What a category does to the return, as one word-coloured pill. Green is a write-off; amber is part of one. */
export function TaxMark({ tax, label }: { tax: TaxKind; label?: string }) {
  const tone = tax === "writeoff" ? "success" : tax === "part" ? "warning" : "neutral";
  return <StatusPill tone={tone}>{label ?? TAX_LABEL[tax]}</StatusPill>;
}

/** A strip of up to four figures between two hairlines: label, figure, one grey line under it. */
export function Figures({ items }: { items: { label: string; value: ReactNode; sub?: string; tone?: "danger" | "success" }[] }) {
  return (
    <>
      <div className="hsep" />
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] xl:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr] gap-x-6 gap-y-4 py-4">
        {items.map((f, i) => (
          <Fragment key={f.label}>
            {i > 0 && <div className={`vsep ${i === 2 ? "hidden xl:block" : "hidden sm:block"}`} />}
            <div className="min-w-0">
              <div className="ui-label">{f.label}</div>
              <div className={`ui-fig mt-1 tabular-nums truncate ${f.tone === "danger" ? "text-danger-ink" : f.tone === "success" ? "text-success-ink" : ""}`}>{f.value}</div>
              {f.sub ? <div className="text-[12px] text-muted mt-0.5 leading-snug">{f.sub}</div> : null}
            </div>
          </Fragment>
        ))}
      </div>
      <div className="hsep" />
    </>
  );
}

/** The years the books hold rows for, newest first, always with this year. */
export function yearsOf(txns: { posted_at: string }[], thisYear: number): number[] {
  const ys = new Set<number>([thisYear]);
  for (const t of txns) { const y = Number((t.posted_at || "").slice(0, 4)); if (y > 2000) ys.add(y); }
  return [...ys].sort((a, b) => b - a);
}

export function YearSelect({ years, value, onChange }: { years: number[]; value: number; onChange: (y: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Year"
      className="h-8 px-2 rounded-lg text-[13px] border border-line bg-surface text-ink-2 focus:outline-none tabular-nums">
      {years.map((y) => <option key={y} value={y}>{y}</option>)}
    </select>
  );
}
