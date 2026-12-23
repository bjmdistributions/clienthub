import { useMemo, useState } from "react";
import { ExternalLink, FileText, Link2, Search } from "lucide-react";

import { api, type FreightBooking } from "../lib/api";
import { fmtAmount } from "../lib/format";
import { isLogisticsSide, loadHaystack, loadNumber, moneyHidden, rowLane } from "../lib/logisticsLoad";
import { canPutQuoteOnInvoice, isQuoteOnInvoice, isQuoteVisibleRow, quoteBreakdown, quoteNeedsAction } from "../lib/logisticsQuotes";
import StatusPill from "./StatusPill";
import LinkDealSheet, { dealLinkLabel } from "./LinkDealSheet";
import { FreightStatusPill, InvoiceLineSheet, fmtDay, openInvoiceById, routeLabel } from "./LogisticsBookingForm";
import { toast } from "./Toast";
import { EclipseFreightRatesBox } from "./companion/EclipseFreightRatesBox";

export default function LogisticsQuotesTab({
  rows,
  full,
  dealEdit,
  onOpenLoad,
  onChanged,
}: {
  rows: FreightBooking[];
  full: boolean;
  dealEdit: boolean;
  onOpenLoad: (b: FreightBooking) => void;
  onChanged: () => void;
}) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"action" | "all">("action");
  const [invoiceTarget, setInvoiceTarget] = useState<FreightBooking | null>(null);
  const [linkTarget, setLinkTarget] = useState<FreightBooking | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState("");

  const visible = useMemo(() => rows.filter(isQuoteVisibleRow), [rows]);
  const actionCount = useMemo(() => visible.filter(quoteNeedsAction).length, [visible]);

  const effectiveFilter = filter === "action" && actionCount === 0 && visible.length > 0 ? "all" : filter;

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return visible
      .filter((b) => (effectiveFilter === "action" ? quoteNeedsAction(b) : true))
      .filter((b) => !needle || loadHaystack(b).includes(needle))
      .sort((a, b) => {
        // Needs-action quotes first, then submitted quotes before pending, then newest updated.
        const na = quoteNeedsAction(a) ? 0 : 1;
        const nb = quoteNeedsAction(b) ? 0 : 1;
        if (na !== nb) return na - nb;
        const qa = a.quote_amount != null ? 0 : 1;
        const qb = b.quote_amount != null ? 0 : 1;
        if (qa !== qb) return qa - qb;
        return (b.quoted_at || b.updated_at || "").localeCompare(a.quoted_at || a.updated_at || "");
      });
  }, [visible, effectiveFilter, q]);

  const openDealInvoice = async (b: FreightBooking) => {
    if (!b.deal?.id) return;
    try {
      const df = await api.getDealFlow(b.deal.id);
      if (!df.invoice_id) { toast("This deal has no invoice yet.", "error"); return; }
      openInvoiceById(df.invoice_id);
    } catch (e) { toast(String(e), "error"); }
  };

  return (
    <div className="space-y-4 min-w-0">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter quotes">
          <button
            type="button"
            onClick={() => setFilter("action")}
            className={`px-3 h-8 rounded-lg text-[13px] font-medium transition-colors duration-150 ${
              effectiveFilter === "action"
                ? "bg-ink text-surface"
                : "border border-line text-ink-2 hover:bg-surface-2"
            }`}
          >
            Needs action{actionCount > 0 ? ` (${actionCount})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`px-3 h-8 rounded-lg text-[13px] font-medium transition-colors duration-150 ${
              effectiveFilter === "all"
                ? "bg-ink text-surface"
                : "border border-line text-ink-2 hover:bg-surface-2"
            }`}
          >
            All quotes ({visible.length})
          </button>
        </div>
        <label className="ui-search" style={{ width: 320, maxWidth: "100%" }}>
          <Search size={14} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search load, buyer, invoice or lane"
            aria-label="Search quotes"
            style={{ width: "100%" }}
          />
        </label>
      </div>

      {list.length === 0 ? (
        <div className="rounded-2xl bg-surface border border-line px-6 py-12 text-center">
          <FileText size={20} className="mx-auto text-faint mb-2" />
          <div className="text-[15px] font-medium text-ink">
            {q.trim() ? "No quotes match that search" : "No logistics quotes here right now"}
          </div>
          <div className="text-[13px] text-muted mt-1">
            {q.trim()
              ? "Try a load number, buyer name, invoice number or city."
              : "Quotes submitted by logistics show up here with load cost, markup and quoted price."}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {list.map((b) => {
            const noMoney = moneyHidden(b);
            const bd = quoteBreakdown(b);
            const onInv = isQuoteOnInvoice(b);
            const canInvoice = canPutQuoteOnInvoice(b, { full, noMoney });
            const canLink = dealEdit && !!b.standalone && b.status !== "cancelled";
            const route = routeLabel(b);
            const lane = rowLane(b);
            const dealLabel = b.deal
              ? [b.deal.invoice_number ? `Invoice ${b.deal.invoice_number}` : "", b.deal.client_name].filter(Boolean).join(" · ")
              : b.buy
                ? `Buy: ${b.buy.name}`
                : "Not linked to a deal";

            return (
              <div
                key={b.id}
                className="rounded-2xl bg-surface border border-line px-4 py-3.5 space-y-3 min-w-0"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 basis-40 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[13px] font-medium text-muted tabular-nums">{loadNumber(b)}</span>
                      <FreightStatusPill status={b.status} logistics={isLogisticsSide(b)} />
                      {b.standalone && <StatusPill tone="warning">Unlinked load</StatusPill>}
                      {b.quote_amount != null && full && !b.buy && (
                        onInv
                          ? <StatusPill tone="success">On invoice</StatusPill>
                          : b.shipping_charge === "own"
                            ? <StatusPill tone="neutral">We pay it</StatusPill>
                            : <StatusPill tone="warning">Not on invoice</StatusPill>
                      )}
                    </div>
                    {route && <div className="text-[15px] font-medium text-ink break-words">{route}</div>}
                    <div className="text-[13px] text-muted flex items-center gap-x-2 gap-y-0.5 flex-wrap">
                      {lane && <span>{lane}</span>}
                      {lane && dealLabel && <span aria-hidden>·</span>}
                      {dealLabel && <span className="text-ink-2">{dealLabel}</span>}
                      {b.quoted_at && (
                        <>
                          <span aria-hidden>·</span>
                          <span>Quoted{b.quoted_by_name ? ` by ${b.quoted_by_name}` : ""} {fmtDay(b.quoted_at)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {canInvoice && (
                      <button
                        type="button"
                        onClick={() => setInvoiceTarget(b)}
                        className={onInv ? "ui-btn ui-btn-sm whitespace-nowrap" : "ui-btn ui-btn-sm ui-btn-ink whitespace-nowrap"}
                      >
                        {onInv ? "Update invoice" : "Put on invoice"}
                      </button>
                    )}
                    {canLink && (
                      <button
                        type="button"
                        onClick={() => { setLinkError(""); setLinkTarget(b); }}
                        className="ui-btn ui-btn-sm ui-btn-ink whitespace-nowrap"
                      >
                        <Link2 size={13} /> Link to deal
                      </button>
                    )}
                    {onInv && b.deal?.id && (
                      <button
                        type="button"
                        onClick={() => openDealInvoice(b)}
                        className="ui-btn ui-btn-sm whitespace-nowrap"
                      >
                        <ExternalLink size={12} /> Open invoice
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenLoad(b)}
                      className="ui-btn ui-btn-sm whitespace-nowrap"
                    >
                      Open load
                    </button>
                  </div>
                </div>

                {!noMoney && (
                  <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl bg-surface-2 px-3.5 py-2.5 m-0">
                    <div className="min-w-0">
                      <dt className="text-[11.5px] text-muted">Load cost (in system)</dt>
                      <dd className="m-0 mt-0.5 text-[14px] font-medium text-ink tabular-nums">
                        {bd.loadCost != null ? fmtAmount(bd.loadCost) : "-"}
                      </dd>
                      {bd.carrierRateDiffers && bd.carrierRate != null && (
                        <div className="text-[11px] text-muted tabular-nums">Carrier rate {fmtAmount(bd.carrierRate)}</div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11.5px] text-muted">Logistics markup</dt>
                      <dd className={`m-0 mt-0.5 text-[14px] font-medium tabular-nums ${bd.missingMarkup ? "text-warning-ink" : "text-ink"}`}>
                        {bd.markupAmount != null ? fmtAmount(bd.markupAmount) : bd.missingMarkup ? "Not set" : "-"}
                      </dd>
                      {bd.markupPct != null && (
                        <div className="text-[11px] text-muted tabular-nums">{bd.markupPct}%</div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11.5px] text-muted">Quoted price</dt>
                      <dd className="m-0 mt-0.5 text-[14px] font-semibold text-ink tabular-nums">
                        {bd.quoteAmount != null ? fmtAmount(bd.quoteAmount) : "Waiting on quote"}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11.5px] text-muted">Invoice</dt>
                      <dd className={`m-0 mt-0.5 text-[14px] font-medium tabular-nums ${onInv ? "text-success-ink" : "text-ink-2"}`}>
                        {onInv
                          ? bd.invoicedAmount != null ? fmtAmount(bd.invoicedAmount) : "On invoice"
                          : b.shipping_charge === "own"
                            ? "We pay it"
                            : "Not added"}
                      </dd>
                      {bd.invoicedDiffersFromQuote && bd.quoteAmount != null && (
                        <div className="text-[11px] text-warning-ink tabular-nums">Differs from quote</div>
                      )}
                    </div>
                  </dl>
                )}

                {b.quote_note && b.quote_note.trim() && (
                  <div className="text-[12.5px] text-ink-2 break-words">
                    <span className="text-muted">Quote note: </span>{b.quote_note.trim()}
                  </div>
                )}

                {!noMoney && b.status !== "cancelled" && (
                  <EclipseFreightRatesBox booking={b} compact onApplied={onChanged} />
                )}
              </div>
            );
          })}
        </div>
      )}

      {invoiceTarget && (
        <InvoiceLineSheet
          booking={invoiceTarget}
          onClose={() => setInvoiceTarget(null)}
          onDone={(r) => {
            setInvoiceTarget(null);
            toast(`On invoice ${r.invoice_number}`);
            onChanged();
          }}
        />
      )}

      {linkTarget && (
        <LinkDealSheet
          busy={linkBusy}
          error={linkError}
          onClose={() => setLinkTarget(null)}
          onPick={async (d) => {
            setLinkBusy(true);
            setLinkError("");
            try {
              const updated = await api.logistics.linkDeal(linkTarget.id, d.id);
              setLinkTarget(null);
              toast(`Linked to ${dealLinkLabel(d)}`);
              onChanged();
              // If the load already has a quote, offer to put it on the invoice right away.
              if (updated && updated.quote_amount != null && !moneyHidden(updated)) {
                setInvoiceTarget(updated);
              }
            } catch (e) {
              setLinkError(String(e));
            } finally {
              setLinkBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}
