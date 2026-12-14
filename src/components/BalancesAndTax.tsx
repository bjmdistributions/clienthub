import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { api, BankBalance, BankTxn, DealFlow, FinancialsOverview, MoneyConfig, TaxMonths } from "../lib/api";
import { fmtAmount } from "../lib/format";
import {
  buildTaxMonthsView,
  compactAmt,
  plusSignedAmt,
  signedAmt,
  type TaxMonthRow,
} from "../lib/taxMonthsView";
import { toast } from "./Toast";
import { Button, Tabs } from "./ui";

// R-617/R-618/R-621/R-689: what would be owed if today were tax day on the books' cumulative net income so far this
// year, held against the ticked tax savings accounts, plus how the year moved month by month (deals closed, where
// outflows went, and when cumulative net crossed $0 into tax). Clicking any month on the graph or table selects that
// single month directly underneath the graph while keeping the month table flat.

type Overview = FinancialsOverview & {
  /** R-689: one account key per line. */
  reserve_account_key?: string;
  reserve_account_linked?: boolean;
  reserve_parked?: number;
  tax_base?: number;
  tax_paid?: number;
  tax_should_have?: number;
  /** R-665: this year's transfers on the tax savings accounts by the books, and this year's rows with no category
   *  the books know (they are not in net income yet). */
  tax_extra?: {
    reserve_in_year: number;
    reserve_out_year: number;
    uncategorised_in: number;
    uncategorised_out: number;
    uncategorised_rows: number;
  };
  tax_sweep_pct?: number;
};

export interface BalancesAndTaxProps {
  txns?: BankTxn[];
  deals?: DealFlow[];
  catGroup?: (cat: string) => string;
  catLabel?: (cat: string) => string;
  onCheckBooks?: () => void;
  onToBook?: () => void;
  onOpenRow?: (id: string, amount: number) => void;
  onOpenMonth?: (month: string, startDate: string, endDate: string) => void;
  onOpenPnl?: () => void;
}

const bankMonogram = (institution: string, name: string) => {
  const src = (institution || name || "BK").trim();
  const parts = src.split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w));
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return src.slice(0, 2).toUpperCase();
};

function niceAxisStep(maxAbs: number): number {
  const raw = Math.max(1000, maxAbs);
  const candidates = [
    1000, 2000, 2500, 5000, 10000, 15000, 20000, 25000, 30000, 40000, 50000,
    75000, 100000, 150000, 200000, 250000, 500000, 1000000,
  ];
  for (const c of candidates) {
    if (c >= raw * 0.62) return c;
  }
  return Math.ceil(raw / 500000) * 500000;
}

function axisTickLabel(v: number): string {
  if (Math.abs(v) < 0.5) return "$0";
  const sign = v > 0 ? "+" : "-";
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(a % 1_000_000 === 0 ? 0 : 1)}m`;
  if (a >= 1_000) return `${sign}$${(a / 1_000).toFixed(a % 1_000 === 0 ? 0 : 1)}k`;
  return `${sign}$${Math.round(a)}`;
}

function TrajectoryChart({
  rows,
  selectedMonth,
  onSelect,
}: {
  rows: TaxMonthRow[];
  selectedMonth: string | null;
  onSelect: (month: string) => void;
}) {
  const W = 1040;
  const H = 152;
  const padL = 58;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const peakAbs = Math.max(
    1000,
    ...rows.map((r) => Math.max(Math.abs(r.net), Math.abs(r.ytd))),
  );
  const tickVal = niceAxisStep(peakAbs);
  const maxVal = Math.max(tickVal * 1.28, peakAbs * 1.18);
  const minVal = -maxVal;
  const yOf = (v: number) => padT + ((maxVal - v) / (maxVal - minVal)) * plotH;
  const zeroY = yOf(0);
  const colW = plotW / Math.max(1, rows.length);

  const polylinePts = rows
    .map((r, i) => `${(padL + colW * i + colW / 2).toFixed(1)},${yOf(r.ytd).toFixed(1)}`)
    .join(" ");

  const milestoneIdx = rows.findIndex((r) => r.milestone);
  const msX = milestoneIdx >= 0 ? padL + colW * milestoneIdx + colW / 2 : 0;
  const msY = milestoneIdx >= 0 ? yOf(rows[milestoneIdx].ytd) : 0;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full h-auto block select-none"
      role="img"
      aria-label="Monthly net income bars and running year-to-date net line"
    >
      <line x1={padL} y1={yOf(tickVal)} x2={W - padR} y2={yOf(tickVal)} stroke="var(--chart-grid)" strokeWidth="1" />
      <line x1={padL} y1={zeroY} x2={W - padR} y2={zeroY} stroke="var(--sep-1)" strokeWidth="1" strokeDasharray="3 3" />
      <line x1={padL} y1={yOf(-tickVal)} x2={W - padR} y2={yOf(-tickVal)} stroke="var(--chart-grid)" strokeWidth="1" />

      <text x={padL - 8} y={yOf(tickVal) + 4} textAnchor="end" fontSize="12" fill="rgb(var(--c-muted))">
        {axisTickLabel(tickVal)}
      </text>
      <text x={padL - 8} y={zeroY + 4} textAnchor="end" fontSize="12" fontWeight="500" fill="rgb(var(--c-ink-2))">
        $0
      </text>
      <text x={padL - 8} y={yOf(-tickVal) + 4} textAnchor="end" fontSize="12" fill="rgb(var(--c-muted))">
        {axisTickLabel(-tickVal)}
      </text>

      {rows.length > 1 && (
        <polyline
          fill="none"
          stroke="rgb(var(--c-success))"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polylinePts}
        />
      )}

      {rows.map((r, i) => {
        const isSel = selectedMonth === r.month;
        const cx = padL + colW * i + colW / 2;
        const bw = Math.min(26, Math.max(14, colW * 0.34));
        const barY = r.net >= 0 ? yOf(r.net) : zeroY;
        const barH = Math.max(2, Math.abs(yOf(r.net) - zeroY));
        const barFill = r.net >= 0 ? "rgb(var(--c-ink))" : "rgb(var(--c-danger))";
        const barOpacity = isSel ? 1 : r.net >= 0 ? 0.72 : 0.68;
        const dotFill = r.ytd >= 0 ? "rgb(var(--c-success))" : "rgb(var(--c-muted))";

        return (
          <g
            key={r.month}
            className="cursor-pointer"
            onClick={() => onSelect(r.month)}
            role="button"
            tabIndex={0}
            aria-label={`${r.name}: netted ${plusSignedAmt(r.net)}, set aside ${signedAmt(r.due)}`}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(r.month);
              }
            }}
          >
            <rect
              x={padL + colW * i + 3}
              y={4}
              width={Math.max(8, colW - 6)}
              height={H - 8}
              rx={8}
              fill="rgb(var(--c-ink))"
              fillOpacity={isSel ? 0.07 : 0}
              stroke={isSel ? "rgb(var(--c-line-3))" : "none"}
              strokeWidth="1"
            />
            <rect
              x={cx - bw / 2}
              y={barY}
              width={bw}
              height={barH}
              rx={3.5}
              fill={barFill}
              fillOpacity={barOpacity}
            />
            <circle
              cx={cx}
              cy={yOf(r.ytd)}
              r={isSel ? 4.8 : 3.4}
              fill={dotFill}
              stroke="rgb(var(--c-surface))"
              strokeWidth={isSel ? 2 : 1.5}
            />
            <text
              x={cx}
              y={H - 9}
              textAnchor="middle"
              fontSize="12"
              fill={isSel ? "rgb(var(--c-ink))" : "rgb(var(--c-muted))"}
              fontWeight={isSel ? "500" : "400"}
            >
              {r.short}
            </text>
            <title>
              {`${r.name}: Netted ${plusSignedAmt(r.net)} · Year so far ${plusSignedAmt(r.ytd)} · Set aside ${signedAmt(r.due)}`}
            </title>
          </g>
        );
      })}

      {milestoneIdx >= 0 && (
        <g pointerEvents="none">
          <rect
            x={Math.min(W - padR - 118, Math.max(padL, msX - 58))}
            y={Math.max(2, msY - 25)}
            width={116}
            height={18}
            rx={9}
            fill="rgb(var(--c-success-bg))"
          />
          <text
            x={Math.min(W - padR - 60, Math.max(padL + 58, msX))}
            y={Math.max(15, msY - 12)}
            textAnchor="middle"
            fontSize="12"
            fontWeight="500"
            fill="rgb(var(--c-success-ink))"
          >
            Break-even → Tax
          </text>
        </g>
      )}
    </svg>
  );
}

export default function BalancesAndTax({
  txns = [],
  deals = [],
  catGroup,
  catLabel,
  onToBook,
  onOpenRow,
  onOpenMonth,
  onOpenPnl,
}: BalancesAndTaxProps) {
  const [accounts, setAccounts] = useState<BankBalance[] | null>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [tm, setTm] = useState<TaxMonths | null>(null);
  const [cfg, setCfg] = useState<MoneyConfig | null>(null);
  const [rateStr, setRateStr] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [monthFilter, setMonthFilter] = useState<"all" | "loss" | "gain">("all");
  // Strictly one selected month at a time (null = breakdown closed).
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const didAutoPickRef = useRef(false);
  const graphSectionRef = useRef<HTMLElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const rateInputRef = useRef<HTMLInputElement | null>(null);

  const load = () => {
    setLoading(true);
    return Promise.all([
      api.bankBalances().then((b) => setAccounts(b.accounts)).catch(() => setAccounts([])),
      api.financialsOverview().then((v) => setOv(v as Overview)).catch(() => setOv(null)),
      api.payouts.taxMonths().then(setTm).catch(() => setTm(null)),
      api.getMoneyConfig().then((c) => {
        setCfg(c);
        setRateStr(String(Math.round(c.tax_sweep_pct * 10000) / 100));
      }).catch(() => setCfg(null)),
    ]).finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    let un: (() => void) | undefined;
    let dead = false;
    listen("netsync-applied", () => { load(); }).then((u) => { if (dead) u(); else un = u; }).catch(() => {});
    return () => { dead = true; un?.(); };
  }, []);

  // Saving needs the stored figures read back first, so a failed read can never be saved over them as zeros.
  const save = async (patch: { taxPct?: number; reserveKey?: string }) => {
    if (!cfg || !ov) {
      toast("Your saved settings could not be read, so nothing was saved. Refresh and try again.", "error");
      return;
    }
    setSaving(true);
    try {
      await invoke<void>("set_money_config", {
        bankBalance: cfg.bank_balance,
        creditCardBalance: cfg.credit_card_balance,
        cashFloor: cfg.cash_floor,
        taxSweepPct: patch.taxPct ?? cfg.tax_sweep_pct,
        refundReservePct: cfg.refund_reserve_pct,
        warChest: cfg.war_chest,
        publishManual: ov.balance_source === "manual",
        reserveAccountKey: patch.reserveKey ?? ov.reserve_account_key ?? "",
      });
      await load();
      toast("Saved");
    } catch (e: unknown) {
      toast(String((e as Error)?.message || e), "error");
    } finally {
      setSaving(false);
    }
  };

  const saveRate = () => {
    const n = Number(rateStr.trim().replace(/[%\s]/g, ""));
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      toast("The tax rate is a percentage from 0 to 100", "error");
      return;
    }
    save({ taxPct: n / 100 });
  };

  const list = accounts ?? [];
  const keys = (ov?.reserve_account_key ?? "").split("\n").map((k) => k.trim()).filter(Boolean);
  const choices = list.filter((a) => a.type === "depository");
  const savings = choices.filter((a) => keys.includes(a.key));
  const toggle = (key: string) =>
    save({ reserveKey: (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]).join("\n") });
  const where = savings.length === 0 ? "" : savings.length === 1 ? savings[0].name : `${savings.length} accounts`;

  const netIncome = ov?.tax_base ?? 0;
  const taxYear = ov?.tax_reserve ?? 0;
  const taxPaid = ov?.tax_paid ?? 0;
  const owedToday = ov?.tax_should_have ?? 0;
  const held = savings.reduce((s, a) => s + a.balance, 0);
  const short = Math.max(0, owedToday - held);
  const over = Math.max(0, held - owedToday);
  const uncatRows = ov?.tax_extra?.uncategorised_rows ?? 0;
  const uncatIn = ov?.tax_extra?.uncategorised_in ?? 0;
  const uncatOut = ov?.tax_extra?.uncategorised_out ?? 0;
  const putIn = ov?.tax_extra?.reserve_in_year ?? 0;
  const tookOut = ov?.tax_extra?.reserve_out_year ?? 0;
  const effectiveRate = ov?.tax_sweep_pct ?? tm?.rate ?? 0.3;
  const ratePct = Math.round(effectiveRate * 1000) / 10;

  const yearNum = tm?.year ?? new Date().getFullYear();

  const schedule = useMemo(
    () =>
      buildTaxMonthsView({
        months: tm?.months ?? [],
        txns,
        deals,
        rate: effectiveRate,
        catGroup,
        catLabel,
      }),
    [tm, txns, deals, effectiveRate, catGroup, catLabel],
  );

  const months = schedule.rows;
  const lastClosed = useMemo(() => [...months].reverse().find((m) => m.closed), [months]);
  const currentOpen = useMemo(() => months.find((m) => !m.closed), [months]);

  // Select the most recent closed month (or latest month) once on initial load so the breakdown slot is immediately clear.
  useEffect(() => {
    if (!didAutoPickRef.current && months.length > 0) {
      didAutoPickRef.current = true;
      setSelectedMonth((lastClosed ?? months[months.length - 1]).month);
    }
  }, [months, lastClosed]);

  const setAsideTotal = months.reduce((s, m) => s + m.due, 0);
  const biggestAbsNet = Math.max(1, ...months.map((m) => Math.abs(m.net)));
  const lossCount = months.filter((m) => m.net < -0.005).length;
  const gainCount = months.filter((m) => m.net >= -0.005).length;
  const filteredMonths = months.filter((m) =>
    monthFilter === "all" ? true : monthFilter === "loss" ? m.net < -0.005 : m.net >= -0.005,
  );

  const selectedIdx = selectedMonth ? months.findIndex((m) => m.month === selectedMonth) : -1;
  const selectedRow = selectedIdx >= 0 ? months[selectedIdx] : null;
  const prevMonthRow = selectedIdx > 0 ? months[selectedIdx - 1] : null;
  const nextMonthRow = selectedIdx >= 0 && selectedIdx < months.length - 1 ? months[selectedIdx + 1] : null;

  const handleSelectMonth = (monthKey: string | null, fromTableRow = false) => {
    const nextKey = monthKey === null || selectedMonth === monthKey ? null : monthKey;
    setSelectedMonth(nextKey);
    if (nextKey && fromTableRow && graphSectionRef.current) {
      const rect = graphSectionRef.current.getBoundingClientRect();
      if (rect.top < 40) {
        graphSectionRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  };

  const fundedPct = owedToday > 0.005 ? Math.round((held / owedToday) * 100) : 100;
  const hasCashSummary = schedule.yearGrossIn > 0.005 || schedule.yearGrossOut > 0.005;

  const savingsSubtitle =
    savings.length === 0
      ? "No account picked yet"
      : savings.length === 1
        ? `${savings[0].name}${savings[0].mask ? ` ··${savings[0].mask}` : ""}, from your bank`
        : `${savings.length} accounts · ${savings
            .slice(0, 2)
            .map((a) => `${a.institution || a.name}${a.mask ? ` ··${a.mask}` : ""}`)
            .join(" & ")}${savings.length > 2 ? ` +${savings.length - 2}` : ""}`;

  const position: [string, string, string, string] =
    savings.length === 0
      ? ["Tax savings", "None picked", "Tick the accounts you keep tax money in, below", "text-muted"]
      : short >= 0.005
        ? ["Short by", fmtAmount(short), `${fundedPct}% covered · Move it into ${where} to be covered`, "text-danger-ink"]
        : over >= 0.005
          ? ["Ahead by", `+${fmtAmount(over)}`, `${fundedPct}% covered · More than you would owe today`, "text-success-ink"]
          : ["Covered", fmtAmount(held), "Matches what you would owe today", "text-success-ink"];

  const owedSub = `${ratePct}% of ${signedAmt(netIncome)} net income${
    taxPaid > 0.005
      ? `, less ${fmtAmount(taxPaid)} already paid`
      : hasCashSummary
        ? ` (${compactAmt(schedule.yearGrossIn)} in · ${compactAmt(schedule.yearGrossOut)} out)`
        : " this year"
  }`;

  const figures: [string, string, string, string][] = [
    ["Owed if tax day were today", fmtAmount(owedToday), owedSub, "text-ink"],
    ["In tax savings now", savings.length ? fmtAmount(held) : fmtAmount(0), savingsSubtitle, "text-ink"],
    position,
    lastClosed
      ? [
          `Set aside for ${lastClosed.name}`,
          signedAmt(lastClosed.due),
          lastClosed.due >= 0
            ? `${lastClosed.name} netted ${signedAmt(lastClosed.net)}`
            : `${lastClosed.name} lost money, so less is owed`,
          "text-ink",
        ]
      : [
          "Set aside this month",
          currentOpen ? signedAmt(currentOpen.due) : fmtAmount(0),
          "So far, not due yet",
          "text-ink",
        ],
  ];

  const maxCoverRef = Math.max(owedToday, held, 1);
  const coverFillPct = Math.min(100, (held / maxCoverRef) * 100);
  const coverMarkPct = Math.min(100, (owedToday / maxCoverRef) * 100);
  const coverIsShort = savings.length === 0 || short >= 0.005;

  const scrollToRateEditor = () => {
    settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => rateInputRef.current?.focus(), 300);
  };

  return (
    <div className="space-y-6 min-w-0">
      {/* ── Header ─────────────────────────────── */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0 basis-60 grow">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h3 className="text-[16px] font-medium text-ink">Tax</h3>
            <span className="inline-flex items-center h-6 px-2 rounded-md bg-surface-3 text-[12px] font-medium text-ink-2 tabular-nums">
              {yearNum} YTD
            </span>
            <button
              type="button"
              onClick={scrollToRateEditor}
              className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-md border border-line-3 hover:bg-surface-2 text-[12px] font-medium text-ink-2 tabular-nums transition-colors"
              title="Change tax set-aside percentage"
            >
              <span>{ratePct}% set-aside rate</span>
              <span className="text-muted">· Edit</span>
            </button>
          </div>
          <p className="ui-note mt-1">
            What you would owe if today were tax day, where your tax reserve sits, and what drove every month’s net.
            {!tm && " The month by month figures need the server, which could not be reached."}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {onOpenPnl && (
            <Button onClick={onOpenPnl}>
              P&amp;L lines
            </Button>
          )}
          <Button onClick={() => load()} disabled={loading}>
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
          </Button>
        </div>
      </div>

      {uncatRows > 0 && (
        <div className="rounded-xl px-4 py-3 flex items-start gap-3 bg-warning-bg">
          <AlertTriangle size={18} className="text-warning-ink flex-shrink-0 mt-0.5" />
          <div className="min-w-0 text-[13px]">
            <span className="font-medium text-warning-ink">
              {uncatRows} {uncatRows === 1 ? "transaction is" : "transactions are"} not in these figures yet.
            </span>
            <span className="block text-ink-2 mt-0.5">
              {uncatRows === 1 ? "It has" : "They have"} no category, so {uncatRows === 1 ? "it counts" : "they count"} as neither income nor expense:
              {" "}{fmtAmount(uncatIn)} in and {fmtAmount(uncatOut)} out this year. Sort {uncatRows === 1 ? "it" : "them"} and the tax figure is complete.
              {onToBook && (
                <button type="button" onClick={onToBook} className="ml-1.5 font-medium text-ink underline underline-offset-2 hover:opacity-75">
                  Open To book
                </button>
              )}
            </span>
          </div>
        </div>
      )}

      <div className="hsep" />

      {/* ── Top KPI Strip + Reserve Coverage Bar ─────────────────────────────── */}
      <section aria-label="Tax summary" className="min-w-0">
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] xl:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr] gap-x-6 gap-y-4 py-1">
          {figures.map(([label, value, sub, tone], i) => (
            <Fragment key={label}>
              {i > 0 && <div className={`vsep ${i === 2 ? "hidden xl:block" : "hidden sm:block"}`} />}
              <div className="min-w-0">
                <div className="ui-label">{label}</div>
                <div className={`ui-fig mt-1.5 tabular-nums truncate ${tone}`}>{value}</div>
                <div className="text-[12px] text-muted mt-1 leading-snug" title={sub}>{sub}</div>
              </div>
            </Fragment>
          ))}
        </div>

        {(owedToday > 0.005 || held > 0.005) && (
          <div className="mt-5 pt-4 border-t border-line flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
            <div className="flex items-center justify-between sm:justify-start gap-2 flex-shrink-0">
              <span className="text-[12px] font-medium text-ink-2">Reserve coverage</span>
              <span
                className={`inline-flex items-center h-5 px-2 rounded-full text-[12px] font-medium tabular-nums ${
                  coverIsShort ? "bg-danger-bg text-danger-ink" : "bg-success-bg text-success-ink"
                }`}
              >
                {savings.length === 0 ? "No reserve ticked" : `${fundedPct}% funded`}
              </span>
            </div>
            <div className="flex-1 min-w-0">
              <div className="relative h-2 rounded-full bg-surface-3 overflow-visible">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${coverIsShort ? "bg-danger" : "bg-success"}`}
                  style={{ width: `${coverFillPct}%` }}
                />
                {owedToday > 0.005 && (
                  <div
                    className="absolute top-[-4px] bottom-[-4px] w-[2px] bg-ink rounded-full transition-all duration-300"
                    style={{ left: `${coverMarkPct}%` }}
                    title={`Owed today: ${fmtAmount(owedToday)}`}
                  />
                )}
              </div>
            </div>
            <div className="text-[12px] text-muted tabular-nums flex-shrink-0">
              {coverIsShort
                ? `${fmtAmount(held)} parked vs. ${fmtAmount(owedToday)} owed${short >= 0.005 ? ` (${fmtAmount(short)} short)` : ""}`
                : `${fmtAmount(owedToday)} owed mark vs. ${fmtAmount(held)} parked`}
            </div>
          </div>
        )}
      </section>

      <div className="hsep" />

      {/* ── 12-Month Trajectory Graph + Single-Month Breakdown Directly Underneath ─────────────────────────────── */}
      {months.length > 0 && (
        <section ref={graphSectionRef} className="space-y-3 min-w-0" aria-label="Year trajectory and selected month breakdown">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0 basis-60 grow">
              <h4 className="text-[13.5px] font-medium text-ink">How the year moved into tax</h4>
              <p className="ui-note mt-0.5">
                Click any month on the graph (or in the list below) to inspect its deals and outflows right underneath.
              </p>
            </div>
            <div className="flex items-center gap-4 text-[12px] text-muted flex-wrap">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-ink inline-block" /> Profit month
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-danger/80 inline-block" /> Loss month
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-[2px] bg-success inline-block" /> Running YTD net
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface-2/50 overflow-hidden">
            <div className="px-3 sm:px-5 pt-4 pb-3 overflow-x-auto">
              <div className="min-w-[640px]">
                <TrajectoryChart
                  rows={months}
                  selectedMonth={selectedMonth}
                  onSelect={(m) => handleSelectMonth(m, false)}
                />
              </div>
            </div>

            {/* Single Selected Month Breakdown Slot (only 1 month can ever be selected at once) */}
            {selectedRow && (
              <div className="border-t border-line bg-surface px-4 sm:px-5 py-4 space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2.5 flex-wrap min-w-0 basis-60 grow">
                    <h4 className="text-[15px] font-medium text-ink">
                      {selectedRow.name} {yearNum}
                      {!selectedRow.closed && <span className="text-[12px] font-normal text-muted ml-1.5">(so far)</span>}
                    </h4>
                    <span
                      className={`inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-medium tabular-nums ${
                        selectedRow.net < -0.005 ? "bg-danger-bg text-danger-ink" : "bg-success-bg text-success-ink"
                      }`}
                    >
                      {plusSignedAmt(selectedRow.net)} netted
                    </span>
                    <span className="text-[12.5px] text-muted tabular-nums">
                      Set aside: <span className="font-medium text-ink">{signedAmt(selectedRow.due)}</span> ({selectedRow.dueReason})
                    </span>
                    <span className="text-[12.5px] text-muted tabular-nums hidden sm:inline">
                      · Year through {selectedRow.short}: <span className="text-ink-2">{signedAmt(selectedRow.ytd)}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <Button
                      size="sm"
                      disabled={!prevMonthRow}
                      onClick={() => prevMonthRow && handleSelectMonth(prevMonthRow.month, false)}
                      title={prevMonthRow ? prevMonthRow.name : "First month"}
                    >
                      <ChevronLeft size={13} /> {prevMonthRow ? prevMonthRow.short : "Prev"}
                    </Button>
                    <Button
                      size="sm"
                      disabled={!nextMonthRow}
                      onClick={() => nextMonthRow && handleSelectMonth(nextMonthRow.month, false)}
                      title={nextMonthRow ? nextMonthRow.name : "Latest month"}
                    >
                      {nextMonthRow ? nextMonthRow.short : "Next"} <ChevronRight size={13} />
                    </Button>
                    <button
                      type="button"
                      onClick={() => handleSelectMonth(null, false)}
                      className="ui-ib ml-1"
                      aria-label="Close month breakdown"
                      title="Close breakdown"
                    >
                      <X size={15} />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  {/* Left: Deals & Money In */}
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-medium text-ink-2">
                        Money in &amp; top deals{selectedRow.dealsCount > 0 ? ` (${selectedRow.dealsCount} ${selectedRow.dealsCount === 1 ? "deal" : "deals"})` : ""}
                      </span>
                      {selectedRow.hasLedgerDetail && (
                        <span className="tabular-nums font-medium text-success-ink">+{fmtAmount(selectedRow.grossIn)} gross in</span>
                      )}
                    </div>

                    {selectedRow.topDeals.length === 0 ? (
                      <div className="rounded-lg border border-line bg-surface-2/40 px-3 py-3 text-[12.5px] text-muted">
                        {selectedRow.hasLedgerDetail
                          ? `No business inflows booked in ${selectedRow.name}.`
                          : "Open the Ledger to inspect individual deposits for this month."}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-line bg-surface-2/40 divide-y divide-line">
                        {selectedRow.topDeals.map((d) => {
                          const canOpen = !!(onOpenRow && d.txnId && d.txnAmount != null);
                          const content = (
                            <>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-medium text-ink truncate">{d.client}</span>
                                  <span className="text-[12px] text-muted">{d.tag}</span>
                                  {d.badge && (
                                    <span className="inline-flex items-center h-4 px-1.5 rounded bg-surface-3 text-[12px] text-ink-2">
                                      {d.badge}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="text-right tabular-nums flex-shrink-0">
                                <span className={`font-medium ${d.net < -0.005 ? "text-danger-ink" : "text-success-ink"}`}>
                                  {plusSignedAmt(d.net)}{d.isDeal ? " net" : " in"}
                                </span>
                                {d.isDeal && (
                                  <span className="text-[12px] text-muted ml-1.5">({fmtAmount(d.grossIn)} in)</span>
                                )}
                              </div>
                            </>
                          );
                          return canOpen ? (
                            <button
                              key={d.key}
                              type="button"
                              onClick={() => onOpenRow!(d.txnId!, d.txnAmount!)}
                              className="w-full text-left px-3 py-2.5 flex items-center justify-between gap-3 text-[12.5px] hover:bg-surface-2 transition-colors"
                            >
                              {content}
                            </button>
                          ) : (
                            <div key={d.key} className="px-3 py-2.5 flex items-center justify-between gap-3 text-[12.5px]">
                              {content}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Right: Where Money Went (Outflows) */}
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-medium text-ink-2">Where money went (write-offs &amp; COGS)</span>
                      {selectedRow.hasLedgerDetail && (
                        <span className="tabular-nums font-medium text-danger-ink">-{fmtAmount(selectedRow.grossOut)} out</span>
                      )}
                    </div>

                    {selectedRow.outflows.length === 0 ? (
                      <div className="rounded-lg border border-line bg-surface-2/40 px-3 py-3 text-[12.5px] text-muted">
                        {selectedRow.hasLedgerDetail
                          ? `No deductible outflows booked in ${selectedRow.name}.`
                          : "Open the Ledger to inspect individual payments for this month."}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-line bg-surface-2/40 px-3 py-2.5 space-y-2.5">
                        {(() => {
                          const maxOut = Math.max(1, ...selectedRow.outflows.map((o) => o.amount));
                          const isLoss = selectedRow.net < -0.005;
                          return selectedRow.outflows.map((o) => {
                            const w = Math.max(4, (o.amount / maxOut) * 100);
                            return (
                              <div key={o.key} className="space-y-1">
                                <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                                  <div className="min-w-0 truncate">
                                    <span className="font-medium text-ink">{o.label}</span>
                                    <span className="text-[12px] text-muted ml-1.5">{o.detail}</span>
                                  </div>
                                  <span className="tabular-nums text-ink-2 flex-shrink-0">-{fmtAmount(o.amount)}</span>
                                </div>
                                <div className="h-1.5 rounded-full bg-surface-3 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${isLoss ? "bg-danger/75" : "bg-ink-2/65"}`}
                                    style={{ width: `${w.toFixed(1)}%` }}
                                  />
                                </div>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 flex-wrap pt-0.5 text-[12px] text-muted">
                  <p className="min-w-0 basis-64 grow leading-relaxed">{selectedRow.taxExplanation}</p>
                  {onOpenMonth && (
                    <button
                      type="button"
                      onClick={() => onOpenMonth(selectedRow.month, selectedRow.startDate, selectedRow.endDate)}
                      className="font-medium text-ink underline underline-offset-2 hover:opacity-75 flex-shrink-0"
                    >
                      Open {selectedRow.name} in Ledger →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ── Flat Month by Month Ledger ─────────────────────────────── */}
      <section className="pt-2 min-w-0" aria-label="Month by month breakdown">
        <div className="flex items-center justify-between gap-3 flex-wrap pb-3">
          <div className="min-w-0 basis-56 grow">
            <h4 className="text-[15px] font-medium text-ink">Month by month</h4>
            <p className="ui-note mt-0.5">
              Every month names its top deal or where cash went. Click a month to view its full breakdown above.
            </p>
          </div>
          {months.length > 0 && (
            <Tabs
              label="Filter months"
              value={monthFilter}
              onChange={(v) => setMonthFilter(v as "all" | "loss" | "gain")}
              tabs={[
                { id: "all", label: "All", count: months.length },
                { id: "loss", label: "Loss months", count: lossCount || undefined },
                { id: "gain", label: "Profitable", count: gainCount || undefined },
              ]}
            />
          )}
        </div>

        {months.length === 0 ? (
          <p className="ui-note border-t border-line py-4">
            {tm ? "No month has income or costs in your books yet this year." : "The months could not be read from the server."}
          </p>
        ) : (
          <>
            <div className="hidden md:grid md:grid-cols-[112px_minmax(0,1fr)_148px_124px_128px_118px] items-center gap-x-4 px-3 pb-2 border-b border-line">
              <div className="ui-label">Month</div>
              <div className="ui-label">What drove the month</div>
              <div className="ui-label text-right">In / Out &amp; balance</div>
              <div className="ui-label text-right">Netted</div>
              <div className="ui-label text-right">Set aside</div>
              <div className="ui-label text-right">Year so far</div>
            </div>

            {filteredMonths.length === 0 ? (
              <p className="ui-note py-4 px-3 border-b border-line">No months match this filter.</p>
            ) : (
              <div className="divide-y divide-line border-b border-line-3">
                {filteredMonths.map((r) => {
                  const isSelected = selectedMonth === r.month;
                  const isLoss = r.net < -0.005;
                  const halfPct = Math.max(3, (Math.abs(r.net) / biggestAbsNet) * 50);

                  return (
                    <button
                      key={r.month}
                      type="button"
                      aria-selected={isSelected}
                      onClick={() => handleSelectMonth(r.month, true)}
                      className={`w-full text-left px-3 py-3.5 grid grid-cols-1 md:grid-cols-[112px_minmax(0,1fr)_148px_124px_128px_118px] items-center gap-x-4 gap-y-2 transition-colors hover:bg-surface-2 focus:outline-none ${
                        isSelected ? "bg-surface-2 shadow-[inset_2px_0_0_rgb(var(--c-ink))]" : ""
                      }`}
                    >
                      {/* Col 1: Month + Status */}
                      <div className="flex items-center justify-between md:justify-start gap-2 min-w-0">
                        <div className="min-w-0">
                          <span className="text-[14px] font-medium text-ink block truncate">{r.name}</span>
                          {!r.closed ? (
                            <span className="text-[12px] text-muted block leading-tight">so far</span>
                          ) : r.milestone ? (
                            <span className="text-[12px] text-success-ink font-medium block leading-tight">crossed $0</span>
                          ) : r.dealsCount > 0 ? (
                            <span className="text-[12px] text-muted block leading-tight">
                              {r.dealsCount} {r.dealsCount === 1 ? "deal" : "deals"}
                            </span>
                          ) : null}
                        </div>
                        <span className={`md:hidden text-[14px] font-medium tabular-nums ${isLoss ? "text-danger-ink" : "text-ink"}`}>
                          {plusSignedAmt(r.net)}
                        </span>
                      </div>

                      {/* Col 2: Digest Note */}
                      <div className="min-w-0 pr-1">
                        <div className="text-[13.5px] text-ink leading-snug truncate" title={r.headline}>
                          {r.headline}
                        </div>
                        <div className="text-[12px] text-muted mt-0.5 leading-snug truncate" title={r.subnote}>
                          {r.subnote}
                        </div>
                      </div>

                      {/* Col 3: Compact In / Out + Center-Zero Diverging Bar */}
                      <div className="hidden md:flex flex-col items-end gap-1.5 min-w-0">
                        {r.hasLedgerDetail ? (
                          <div className="text-[12px] tabular-nums text-muted">
                            <span className="text-ink-2">{compactAmt(r.grossIn)}</span> in · <span>{compactAmt(r.grossOut)}</span> out
                          </div>
                        ) : (
                          <div className="text-[12px] tabular-nums text-muted">
                            {isLoss ? "Net loss" : "Net gain"}
                          </div>
                        )}
                        <div className="relative w-full h-2 rounded-full bg-surface-3 overflow-hidden" aria-hidden="true">
                          <div className="absolute inset-y-0 left-1/2 w-[1px] bg-line-3 z-10" />
                          {isLoss ? (
                            <div
                              className="absolute inset-y-0 bg-danger rounded-l-full"
                              style={{ right: "50%", width: `${halfPct.toFixed(1)}%` }}
                            />
                          ) : (
                            <div
                              className="absolute inset-y-0 bg-ink rounded-r-full"
                              style={{ left: "50%", width: `${halfPct.toFixed(1)}%` }}
                            />
                          )}
                        </div>
                      </div>

                      {/* Col 4: Netted */}
                      <div className="hidden md:block text-right">
                        <div className={`text-[14.5px] font-medium tabular-nums ${isLoss ? "text-danger-ink" : "text-ink"}`}>
                          {plusSignedAmt(r.net)}
                        </div>
                      </div>

                      {/* Col 5: Set aside + reason */}
                      <div className="hidden md:block text-right">
                        <div
                          className={`text-[14.5px] font-medium tabular-nums ${
                            !r.closed ? "text-muted" : r.due < -0.005 ? "text-ink-2" : r.due > 0.005 ? "text-ink" : "text-muted"
                          }`}
                        >
                          {signedAmt(r.due)}
                        </div>
                        <div className="text-[12px] text-muted leading-tight mt-0.5">{r.dueReason}</div>
                      </div>

                      {/* Col 6: Year so far */}
                      <div className="hidden md:block text-right">
                        <div className={`text-[13px] tabular-nums ${r.ytd < -0.005 ? "text-muted" : "text-ink-2 font-medium"}`}>
                          {signedAmt(r.ytd)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-[112px_minmax(0,1fr)_148px_124px_128px_118px] items-center gap-x-4 gap-y-2 px-3 py-3.5 bg-surface-2/60">
              <div className="text-[14px] font-medium text-ink">This year</div>
              <div className="text-[12.5px] text-muted hidden md:block tabular-nums truncate">
                {schedule.yearDealsCount > 0
                  ? `${schedule.yearDealsCount} ${schedule.yearDealsCount === 1 ? "deal" : "deals"} across ${months.length} ${months.length === 1 ? "month" : "months"}`
                  : `${months.length} ${months.length === 1 ? "month" : "months"} recorded`}
                {schedule.peakYtd ? ` · Peak YTD ${fmtAmount(schedule.peakYtd.amount)} in ${schedule.peakYtd.name}` : ""}
              </div>
              <div className="text-right text-[12px] text-muted tabular-nums hidden md:block">
                {hasCashSummary && (
                  <>
                    <span className="text-ink-2">{compactAmt(schedule.yearGrossIn)}</span> in ·{" "}
                    <span>{compactAmt(schedule.yearGrossOut)}</span> out
                  </>
                )}
              </div>
              <div className={`text-right text-[15px] font-medium tabular-nums ${netIncome < 0 ? "text-danger-ink" : "text-ink"}`}>
                {signedAmt(netIncome)}
              </div>
              <div className="text-right text-[15px] font-medium tabular-nums text-ink hidden md:block">
                {signedAmt(setAsideTotal)}
              </div>
              <div className="text-right text-[12px] text-muted tabular-nums hidden md:block">
                {hasCashSummary && schedule.yearGrossIn > 0.005
                  ? `Net ${((netIncome / schedule.yearGrossIn) * 100 >= 0 ? "+" : "")}${((netIncome / schedule.yearGrossIn) * 100).toFixed(1)}%`
                  : ""}
              </div>
            </div>
          </>
        )}

        <p className="text-[12px] text-muted mt-2.5 leading-relaxed max-w-3xl">
          Tax is on the year so far, not on one month. While the year is at a loss there is nothing to set aside, and a good month first makes up the earlier losses.
        </p>
      </section>

      {/* ── Tax Savings Accounts & Rate  |  How It Adds Up ─────────────────────────────── */}
      <div
        ref={settingsRef}
        className="pt-4 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-10 gap-y-8 min-w-0"
      >
        <section className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <div className="min-w-0 basis-52 grow">
              <h4 className="text-[14px] font-medium text-ink">Tax savings accounts</h4>
              <p className="ui-note mt-0.5">Tick every account you keep tax money in. Their balances are added together.</p>
            </div>
            {savings.length > 0 && (
              <span className="text-[13px] font-medium tabular-nums text-ink">{fmtAmount(held)} selected</span>
            )}
          </div>

          <div className="mt-3 divide-y divide-line border-y border-line">
            {choices.length === 0 && (
              <p className="ui-note py-3">No checking or savings account is connected on this computer.</p>
            )}
            {choices.map((a) => {
              const on = keys.includes(a.key);
              return (
                <label
                  key={a.key}
                  className="flex items-center gap-3 py-3 cursor-pointer min-w-0 hover:bg-surface-2/60 -mx-2 px-2 rounded-lg transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={saving || !cfg}
                    onChange={() => toggle(a.key)}
                    className="cc-check flex-shrink-0"
                  />
                  <span className="w-7 h-7 rounded-md bg-surface-3 text-ink-2 text-[12px] font-medium inline-grid place-items-center flex-shrink-0">
                    {bankMonogram(a.institution, a.name)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-[13.5px] truncate ${on ? "font-medium text-ink" : "text-ink-2"}`}>
                      {a.name}
                      {a.mask && <span className="text-muted font-normal tabular-nums"> ··{a.mask}</span>}
                    </span>
                    <span className="block text-[12px] text-muted truncate">
                      {a.institution}
                      {a.subtype ? ` · ${a.subtype}` : ""}
                    </span>
                  </span>
                  <span className={`text-[13.5px] tabular-nums flex-shrink-0 ${on ? "font-medium text-ink" : "text-muted"}`}>
                    {fmtAmount(a.balance)}
                  </span>
                </label>
              );
            })}
          </div>

          <div className="mt-6 pt-1 flex items-end justify-between gap-4 flex-wrap">
            <div className="min-w-0 basis-56 grow">
              <h4 className="text-[14px] font-medium text-ink">Tax rate</h4>
              <p className="ui-note mt-0.5">The share of your net income you keep for tax. Set it with your accountant.</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative w-24">
                <input
                  ref={rateInputRef}
                  inputMode="decimal"
                  value={rateStr}
                  onChange={(e) => setRateStr(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") saveRate(); }}
                  disabled={!cfg}
                  aria-label="Tax rate percentage"
                  className="w-full border border-line-3 rounded-lg h-8 pl-2.5 pr-6 text-[13px] text-ink bg-surface tabular-nums focus:outline-none focus:border-ink"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted text-[12px]">%</span>
              </div>
              <Button size="sm" variant="ink" onClick={saveRate} disabled={saving || !cfg}>
                Save
              </Button>
            </div>
          </div>
        </section>

        <div className="vsep hidden xl:block" />

        <section className="min-w-0">
          <h4 className="text-[14px] font-medium text-ink">How it adds up</h4>
          <p className="ui-note mt-0.5">Reconciled directly from your counted ledger rows and linked bank balances.</p>

          <div className="mt-3 divide-y divide-line border-y border-line text-[13px]">
            {hasCashSummary && (
              <>
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <span className="text-ink-2">
                    Gross business inflows <span className="text-[12px] text-muted ml-1.5">from your books</span>
                  </span>
                  <span className="tabular-nums text-ink-2">{fmtAmount(schedule.yearGrossIn)}</span>
                </div>
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <span className="text-ink-2">
                    Cost of goods &amp; write-offs <span className="text-[12px] text-muted ml-1.5">inventory, freight, ops</span>
                  </span>
                  <span className="tabular-nums text-danger-ink">-{fmtAmount(schedule.yearGrossOut)}</span>
                </div>
              </>
            )}
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="font-medium text-ink">
                Net income so far this year <span className="text-[12px] font-normal text-muted ml-1.5">taxable base</span>
              </span>
              <span className="font-medium tabular-nums text-ink">{signedAmt(netIncome)}</span>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-ink-2">
                Tax at {ratePct}%
                {netIncome <= 0 && <span className="text-[12px] text-muted ml-1.5">nothing owed on a loss</span>}
              </span>
              <span className="tabular-nums text-ink">{fmtAmount(taxYear)}</span>
            </div>
            {taxPaid > 0.005 && (
              <div className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-ink-2">Estimated tax already paid this year</span>
                <span className="tabular-nums text-ink-2">-{fmtAmount(taxPaid)}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="font-medium text-ink">Owed if tax day were today</span>
              <span className="font-medium tabular-nums text-ink">{fmtAmount(owedToday)}</span>
            </div>
            {savings.length > 0 && putIn > 0.005 && (
              <div className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-ink-2">
                  Moved into tax savings this year <span className="text-[12px] text-muted ml-1.5">from your books</span>
                </span>
                <span className="tabular-nums text-ink-2">{fmtAmount(putIn)}</span>
              </div>
            )}
            {savings.length > 0 && tookOut > 0.005 && (
              <div className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-ink-2">Taken out of tax savings this year</span>
                <span className="tabular-nums text-ink-2">-{fmtAmount(tookOut)}</span>
              </div>
            )}
            {savings.length > 0 && (
              <div className="flex items-center justify-between gap-3 py-2.5">
                <span className="font-medium text-ink">
                  In tax savings now <span className="text-[12px] font-normal text-muted ml-1.5">live bank balance</span>
                </span>
                <span className="font-medium tabular-nums text-ink">{fmtAmount(held)}</span>
              </div>
            )}
            {savings.length > 0 && (short >= 0.005 || over >= 0.005) && (
              <div className="flex items-center justify-between gap-3 py-2.5 bg-surface-2/70 -mx-2 px-2 rounded-lg">
                <span className="font-medium text-ink">
                  {short >= 0.005 ? "Short of today’s tax bill" : "Ahead of today’s tax bill"}
                </span>
                <span className={`font-medium tabular-nums ${short >= 0.005 ? "text-danger-ink" : "text-success-ink"}`}>
                  {short >= 0.005 ? `-${fmtAmount(short)}` : `+${fmtAmount(over)}`}
                </span>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
