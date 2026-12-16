import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";

import { api, DealFlow } from "../lib/api";
import { fmtAmount } from "../lib/format";

/** R-756: the deals a load can be put on: open ones, one per invoice, newest first. */
export function openDealsToLink(deals: DealFlow[], excludeId?: string): DealFlow[] {
  const byInvoice = new Map<string, DealFlow>();
  for (const d of deals) {
    if (d.stage === "complete") continue;
    if (excludeId && d.id === excludeId) continue;
    const key = d.invoice_id || d.id;
    if (!byInvoice.has(key)) byInvoice.set(key, d);
  }
  return [...byInvoice.values()].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

export const dealLinkLabel = (d: DealFlow) =>
  [d.client_name?.trim() || d.name?.trim(), d.invoice_number ? `Invoice ${d.invoice_number}` : ""].filter(Boolean).join(", ") || "Untitled deal";

/** R-756: choose the open deal a load goes onto (from standalone or moved from another deal). */
export default function LinkDealSheet({ busy, error, onPick, onClose, excludeId, title, subtitle }: {
  busy: boolean;
  error: string;
  onPick: (d: DealFlow) => void;
  onClose: () => void;
  excludeId?: string;
  title?: string;
  subtitle?: string;
}) {
  const [deals, setDeals] = useState<DealFlow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    let live = true;
    api.listDealFlows()
      .then((all) => { if (live) setDeals(openDealsToLink(all, excludeId)); })
      .catch((e) => { if (live) setLoadError(String(e)); });
    return () => { live = false; };
  }, [excludeId]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (deals ?? []).filter((d) => !t || dealLinkLabel(d).toLowerCase().includes(t)).slice(0, 60);
  }, [deals, q]);
  const heading = title || "Link to a deal";
  const body = subtitle || "The load shows on that deal's Deal Flow and keeps its quote, carrier and days.";
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 animate-fade-in" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={heading}
        className="bg-surface ring-1 ring-line-3 rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-scale-in flex flex-col max-h-[80vh]"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-5 pt-5 pb-3">
          <div className="min-w-0">
            <h2 className="m-0 text-[16px] font-medium text-ink">{heading}</h2>
            <p className="text-[13px] text-muted mt-0.5">{body}</p>
          </div>
          <button onClick={onClose} title="Close" aria-label="Close" className="ui-ib flex-shrink-0"><X size={16} /></button>
        </div>
        <div className="px-5 pb-3">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a buyer or invoice number"
            className="border border-line px-3 h-9 rounded-lg text-[13px] w-full bg-surface focus:outline-none focus:border-ink transition-colors duration-150" />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
          {loadError ? <div className="px-3 py-6 text-[13px] text-danger-ink" role="alert">{loadError}</div>
            : deals === null ? <div className="px-3 py-6 text-[13px] text-muted">Loading deals...</div>
            : rows.length === 0 ? <div className="px-3 py-6 text-[13px] text-muted">{q.trim() ? "No deal matches that." : "No open deals."}</div>
            : rows.map((d) => (
              <button key={d.id} type="button" disabled={busy} onClick={() => onPick(d)}
                className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-surface-2 disabled:opacity-60 flex flex-wrap items-baseline gap-x-3">
                <span className="text-[14px] text-ink basis-40 flex-1 min-w-0">{dealLinkLabel(d)}</span>
                {d.invoice_total ? <span className="text-[13px] text-muted tabular-nums">{fmtAmount(d.invoice_total)}</span> : null}
              </button>
            ))}
        </div>
        {error && <div className="px-5 pb-2 text-[13px] text-danger-ink" role="alert">{error}</div>}
        <div className="px-5 py-3.5 flex justify-end gap-2">
          <button onClick={onClose} className="ui-btn border-transparent">Cancel</button>
        </div>
      </div>
    </div>
  );
}
