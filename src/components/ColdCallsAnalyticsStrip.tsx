import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { outreach, type OutreachAnalytics } from "../lib/outreach";

interface Props {
  listName: string;
  refreshTick: number;
  onShowReplies: () => void;
  onShowBounced: () => void;
  onClearList?: () => void;
}

const WINDOWS: [number, string][] = [
  [0, "All time"],
  [30, "30d"],
  [7, "7d"],
];

function fmtPct(v: number): string {
  if (!v) return "0%";
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)}%`;
}

export default function ColdCallsAnalyticsStrip({ listName, refreshTick, onShowReplies, onShowBounced, onClearList }: Props) {
  const [days, setDays] = useState<number>(0);
  const [data, setData] = useState<OutreachAnalytics | null>(null);
  const [classifying, setClassifying] = useState(false);
  const [showLists, setShowLists] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await outreach.analytics(days, listName || undefined);
      setData(res);
    } catch {
      // Server before Cold Calls v2: stay silent so older servers degrade gracefully.
    }
  }, [days, listName]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  const runBackfill = async () => {
    setClassifying(true);
    try {
      await outreach.classifyBackfill(50);
      await load();
    } finally {
      setClassifying(false);
    }
  };

  const askEclipse = (prompt: string) => {
    window.dispatchEvent(new CustomEvent("eclipse-ask", { detail: { prompt } }));
  };

  if (!data) return null;

  const { sent, delivery, answers, leads, lists, logistics_share } = data;
  const hasBlockWarning = delivery.bounced_or_blocked > 0;

  return (
    <section className="cc-panel p-4 mb-4" aria-label="Cold calls performance breakdown">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3.5">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <h2 className="m-0 text-[15px] font-semibold text-ink tracking-[-0.2px]">
            {listName ? `${listName} stats` : "All lists · Total outreach"}
          </h2>
          {listName && onClearList && (
            <button
              type="button"
              onClick={onClearList}
              className="ui-opt !py-0.5 !px-2 !text-[11.5px]"
            >
              Back to all lists
            </button>
          )}
          <div className="inline-flex items-center gap-1">
            {WINDOWS.map(([d, label]) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`ui-opt !py-0.5 !px-2 !text-[11.5px] ${days === d ? "on" : ""}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {answers.unclassified > 0 ? (
            <button
              type="button"
              onClick={runBackfill}
              disabled={classifying}
              className="ui-btn !py-1 !px-2.5 !text-[12px] inline-flex items-center gap-1.5"
            >
              <Sparkles size={13} />
              {classifying ? "Classifying..." : `Classify ${answers.unclassified} replies with AI`}
            </button>
          ) : (
            <span className="text-[11.5px] text-muted inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-2 border border-line">
              <Sparkles size={11} className="text-accent" />
              AI verified · noise excluded
            </span>
          )}
          <button
            type="button"
            onClick={() =>
              askEclipse(
                `Analyze my Cold Calls performance${listName ? ` for the "${listName}" list` : ""} over the last ${days === 0 ? "all time" : `${days} days`}: give me total emails sent, meaningful human answers vs blocked/bounced noise, new leads, and what to improve.`
              )
            }
            className="ui-btn !py-1 !px-2.5 !text-[12px] inline-flex items-center gap-1.5"
          >
            <Sparkles size={13} />
            Ask Eclipse
          </button>
        </div>
      </div>

      {/* 4-card top KPI grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* 1. Total emails sent */}
        <div className="rounded-xl border border-line bg-surface-2/60 p-3.5 min-w-0">
          <div className="text-[11.5px] font-medium text-muted">Total emails sent</div>
          <div className="mt-1 flex items-baseline gap-2 tabular-nums">
            <span className="text-[22px] font-semibold text-ink leading-7">{sent.total}</span>
            <span className="text-[12px] text-muted">{sent.today} today</span>
          </div>
          <div className="mt-1.5 text-[11.5px] text-muted tabular-nums">
            {sent.cold} cold · {sent.bumps} bumps · {sent.manual_replies} replies
          </div>
          <div className="mt-1 text-[11.5px] text-faint tabular-nums">
            {sent.waiting} queued{sent.failed_smtp > 0 ? ` · ${sent.failed_smtp} SMTP failed` : ""}
          </div>
        </div>

        {/* 2. Delivery health (delivered vs bounced/blocked) */}
        <div className="rounded-xl border border-line bg-surface-2/60 p-3.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-muted">Delivery health</span>
            {hasBlockWarning && (
              <button
                type="button"
                onClick={onShowBounced}
                className="text-[11px] font-medium text-danger-ink hover:underline"
              >
                Inspect {delivery.bounced_or_blocked}
              </button>
            )}
          </div>
          <div className="mt-1 flex items-baseline gap-2 tabular-nums">
            <span className="text-[22px] font-semibold text-ink leading-7">
              {sent.cold + sent.bumps > 0 ? fmtPct(delivery.deliverability_rate) : "-"}
            </span>
            <span className="text-[12px] text-muted">{delivery.delivered} delivered</span>
          </div>
          <div className="mt-1.5 text-[11.5px] tabular-nums">
            {hasBlockWarning ? (
              <span className="text-danger-ink font-medium">
                {delivery.blocked} blocked · {delivery.bounced} bounced ({fmtPct(delivery.bounce_block_rate)})
              </span>
            ) : (
              <span className="text-success-ink">0 bounced or blocked</span>
            )}
          </div>
          <div className="mt-1 text-[11.5px] text-faint truncate">
            {delivery.top_errors[0]
              ? `Top error: ${delivery.top_errors[0].reason}`
              : "No delivery blocks detected"}
          </div>
        </div>

        {/* 3. Meaningful answers (excluding blocked/bounced/OOO/auto-ack) */}
        <div className="rounded-xl border border-line bg-surface-2/60 p-3.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-muted">Meaningful answers</span>
            {answers.unanswered_meaningful > 0 && (
              <button
                type="button"
                onClick={onShowReplies}
                className="text-[11px] font-medium text-accent hover:underline"
              >
                {answers.unanswered_meaningful} waiting
              </button>
            )}
          </div>
          <div className="mt-1 flex items-baseline gap-2 tabular-nums">
            <span className="text-[22px] font-semibold text-success-ink leading-7">
              {delivery.delivered_leads > 0 ? fmtPct(answers.meaningful_rate) : "0%"}
            </span>
            <span className="text-[12px] text-muted">
              {answers.meaningful_leads} of {delivery.delivered_leads} delivered
            </span>
          </div>
          <div className="mt-1.5 text-[11.5px] text-ink tabular-nums">
            <span className="font-medium text-success-ink">{answers.positive} positive</span>
            {" · "}
            {answers.hot_stock} stock · {answers.referral} referrals · {answers.polite_no} no
          </div>
          <div className="mt-1 text-[11.5px] text-faint tabular-nums">
            {answers.noise > 0
              ? `${answers.noise} noise excluded (${answers.blocked_replies} blocked, ${answers.auto_ooo} OOO, ${answers.auto_ack} auto)`
              : "0 blocked or auto-reply noise"}
          </div>
        </div>

        {/* 4. New leads & conversion */}
        <div className="rounded-xl border border-line bg-surface-2/60 p-3.5 min-w-0">
          <div className="text-[11.5px] font-medium text-muted">
            New leads &amp; conversion
          </div>
          <div className="mt-1 flex items-baseline gap-2 tabular-nums">
            <span className="text-[22px] font-semibold text-ink leading-7">+{leads.new_total_in_window}</span>
            <span className="text-[12px] text-muted">
              {days === 0 ? "all time" : `last ${days}d`}
            </span>
          </div>
          <div className="mt-1.5 text-[11.5px] text-muted tabular-nums">
            {leads.new_cold_in_window} cold · {leads.new_supplier_in_window} website · {leads.referrals_found} referrals
          </div>
          <div className="mt-1 text-[11.5px] text-ink tabular-nums">
            {leads.suppliers} suppliers ·{" "}
            <span className={leads.converted > 0 ? "text-success-ink font-medium" : "text-muted"}>
              {leads.converted} converted ({fmtPct(leads.conversion_rate)})
            </span>
          </div>
        </div>
      </div>

      {/* Delivery error callout when bounces/blocks exist */}
      {delivery.top_errors.length > 0 && (
        <div className="mt-3 rounded-lg border border-line bg-danger-bg/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-2 min-w-0 text-danger-ink">
            <AlertTriangle size={14} className="shrink-0" />
            <span className="truncate">
              <strong>Couldn&apos;t get through:</strong>{" "}
              {delivery.top_errors.map((e) => `${e.reason} (${e.count})`).join(" · ")}
            </span>
          </div>
          <button
            type="button"
            onClick={() => askEclipse("Audit my bounced and blocked Cold Calls emails and tell me why they could not get through and what to fix.")}
            className="text-[11.5px] font-medium text-danger-ink hover:underline shrink-0"
          >
            Ask Eclipse to audit
          </button>
        </div>
      )}

      {/* Logistics share summary pill (org-gated) + List leaderboard toggle */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
        <div className="flex flex-wrap items-center gap-3">
          {logistics_share.enabled && logistics_share.shared > 0 && (
            <span className="tabular-nums">
              Logistics no-email calls: <strong className="text-ink">{logistics_share.called}/{logistics_share.shared}</strong> called
              {logistics_share.talking + logistics_share.has_goods > 0
                ? ` · ${logistics_share.talking + logistics_share.has_goods} warm/stock`
                : ""}
              {logistics_share.converted > 0 ? ` · ${logistics_share.converted} converted` : ""}
            </span>
          )}
        </div>
        {!listName && lists.length > 1 && (
          <button
            type="button"
            onClick={() => setShowLists((v) => !v)}
            className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-ink"
          >
            {showLists ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            {showLists ? "Hide list breakdown" : `Compare ${lists.length} lists`}
          </button>
        )}
      </div>

      {showLists && !listName && lists.length > 1 && (
        <div className="mt-3 overflow-x-auto border-t border-line pt-3">
          <table className="ui-table !text-[12px]">
            <thead>
              <tr>
                <th>List</th>
                <th className="r">Emailed</th>
                <th className="r">Delivered</th>
                <th className="r">Blocked / Bounced</th>
                <th className="r">Meaningful</th>
                <th className="r">Positive</th>
                <th className="r">Converted</th>
              </tr>
            </thead>
            <tbody>
              {lists.map((row) => (
                <tr key={row.name}>
                  <td className="font-medium text-ink">{row.name}</td>
                  <td className="r tabular-nums">{row.emailed}</td>
                  <td className="r tabular-nums">{row.delivered}</td>
                  <td className={`r tabular-nums ${row.bounced_blocked > 0 ? "text-danger-ink font-medium" : "text-muted"}`}>
                    {row.bounced_blocked}
                  </td>
                  <td className="r tabular-nums text-success-ink font-medium">
                    {row.meaningful} ({fmtPct(row.meaningful_rate)})
                  </td>
                  <td className="r tabular-nums">{row.positive} ({fmtPct(row.positive_rate)})</td>
                  <td className="r tabular-nums">{row.converted}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
