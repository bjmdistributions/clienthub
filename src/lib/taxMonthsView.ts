import { customFallbackLabel, customGroup } from "./chartOfAccounts";
import { fmtAmount } from "./format";
import { pnlParts } from "./pnlParts";

// Monthly tax breakdown & digest builder for BalancesAndTax.
// Enriches each server tax month (`GET /api/payouts/tax-months`) with the desktop ledger's counted P&L inflows,
// outflows, top deals, and top payees using the exact `pnlParts` rules as the Tax report (`FinancialsView.tsx`),
// with no React or IPC dependencies so every branch is unit-tested.

export const TAX_PASSTHROUGH_CATEGORIES = ["estimated_tax", "sales_tax_collected", "sales_tax_remitted"];

export interface TaxMonthSourceItem {
  month: string;
  net?: number;
  base: number;
  due: number;
  closed: boolean;
}

export interface TaxTxnInput {
  id: string;
  posted_at: string;
  amount: number;
  direction: "in" | "out";
  description: string;
  category: string;
  counterparty_name: string;
  retracted?: boolean;
  links?: { deal_id: string; role: string; amount: number }[];
}

export interface TaxDealInput {
  id: string;
  name?: string | null;
  client_name: string | null;
  invoice_number: string | null;
  gross_revenue: number;
  net_profit: number;
}

export interface TaxMonthDealLine {
  key: string;
  client: string;
  tag: string;
  badge?: string;
  grossIn: number;
  net: number;
  isDeal: boolean;
  txnId?: string;
  txnAmount?: number;
}

export interface TaxMonthOutflowLine {
  key: string;
  label: string;
  detail: string;
  amount: number;
  topPayee?: string;
  topPayeeAmount?: number;
  txnId?: string;
  txnAmount?: number;
}

export interface TaxMonthRow {
  month: string;
  name: string;
  short: string;
  startDate: string;
  endDate: string;
  closed: boolean;
  net: number;
  due: number;
  prevYtd: number;
  ytd: number;
  dueReason: string;
  milestone: boolean;
  hasLedgerDetail: boolean;
  grossIn: number;
  grossOut: number;
  dealsCount: number;
  topDeals: TaxMonthDealLine[];
  outflows: TaxMonthOutflowLine[];
  headline: string;
  subnote: string;
  taxExplanation: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export const signedAmt = (n: number) => `${n < -0.004 ? "-" : ""}${fmtAmount(Math.abs(n))}`;
export const plusSignedAmt = (n: number) => `${n > 0.004 ? "+" : n < -0.004 ? "-" : ""}${fmtAmount(Math.abs(n))}`;

export function compactAmt(n: number): string {
  const a = Math.abs(n);
  const sign = n < -0.004 ? "-" : "";
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}m`;
  if (a >= 1_000) return `${sign}$${(a / 1_000).toFixed(1)}k`;
  return `${sign}${fmtAmount(a)}`;
}

export function monthDisplay(ym: string): { name: string; short: string; startDate: string; endDate: string } {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 1;
  const dt = new Date(y, m - 1, 1);
  const lastDay = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, "0");
  return {
    name: dt.toLocaleDateString("en-US", { month: "long" }),
    short: dt.toLocaleDateString("en-US", { month: "short" }),
    startDate: `${y}-${mm}-01`,
    endDate: `${y}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

function tidyPayee(description: string): string {
  const cleaned = (description || "")
    .replace(/\b(ORIG CO NAME|ORIG ID|DESC DATE|CO ENTRY DESCR|SEC|TRACE|EED|IND ID|IND NAME|TRN|REF|CONF|ID)[:#\s]*[^\s]*/gi, " ")
    .replace(/\b(WIRE|ACH|ZELLE|PAYMENT|TRANSFER|TO|FROM|ONLINE|DEBIT|CREDIT|POS|PURCHASE)\b/gi, " ")
    .replace(/[#*0-9]{4,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 34 ? `${cleaned.slice(0, 32).trim()}…` : cleaned;
}

const DEFAULT_GROUPS: Record<string, [string, string]> = {
  receipt: ["Customer payments", "Income"],
  service_income: ["Brokerage & commission", "Income"],
  shipping_income: ["Shipping charged", "Income"],
  interest_income: ["Bank interest", "Income"],
  other_income: ["Other income", "Income"],
  whatnot_payout: ["Whatnot payouts", "Income"],
  customer_refund: ["Customer refunds", "Sales reductions"],
  sales_discount: ["Sales discounts", "Sales reductions"],
  chargeback: ["Chargebacks", "Sales reductions"],
  bad_debt: ["Bad debt", "Sales reductions"],
  payment: ["Supplier payments", "Cost of goods"],
  merchandise: ["Merchandise & stock", "Cost of goods"],
  shipping: ["Shipping & freight", "Cost of goods"],
  customs: ["Customs & duty", "Cost of goods"],
  packaging: ["Packaging & pallets", "Cost of goods"],
  storage: ["Warehousing & 3PL", "Cost of goods"],
  whatnot_stock: ["Whatnot inventory", "Cost of goods"],
  supplier_refund: ["Supplier refunds", "Cost reductions"],
  purchase_discount: ["Purchase discounts", "Cost reductions"],
  card_rewards: ["Card cash back", "Cost reductions"],
  meals: ["Meals", "Operating expenses"],
  auto: ["Vehicle & fuel", "Operating expenses"],
  travel: ["Travel", "Operating expenses"],
  office: ["Office supplies", "Operating expenses"],
  utilities: ["Phone, internet & power", "Operating expenses"],
  rent: ["Rent", "Operating expenses"],
  repairs: ["Repairs & maintenance", "Operating expenses"],
  equipment: ["Tools & small equipment", "Operating expenses"],
  software: ["Software & apps", "Operating expenses"],
  advertising: ["Advertising", "Operating expenses"],
  insurance: ["Business insurance", "Operating expenses"],
  health_insurance: ["Owner health insurance", "Operating expenses"],
  professional: ["Accountant & legal", "Operating expenses"],
  payroll: ["Payroll & contractors", "Operating expenses"],
  commissions: ["Commissions paid", "Operating expenses"],
  retirement: ["Owner retirement", "Operating expenses"],
  education: ["Training", "Operating expenses"],
  gifts: ["Client gifts", "Operating expenses"],
  charity: ["Donations", "Operating expenses"],
  fee: ["Bank & wire fees", "Operating expenses"],
  merchant_fees: ["Card & platform fees", "Operating expenses"],
  whatnot_fees: ["Whatnot fees", "Operating expenses"],
  interest_expense: ["Loan interest", "Operating expenses"],
  other_expense: ["Other business expenses", "Operating expenses"],
  taxes: ["Business taxes", "Taxes & licences"],
  payroll_taxes: ["Employer payroll taxes", "Taxes & licences"],
  sales_tax_collected: ["Sales tax collected", "Taxes & licences"],
  sales_tax_remitted: ["Sales tax remitted", "Taxes & licences"],
  licenses: ["Licences & permits", "Taxes & licences"],
  estimated_tax: ["Owner estimated tax", "Taxes & licences"],
  internal_transfer: ["Account transfers", "Transfers, owner & assets"],
  card_payment: ["Credit card payments", "Transfers, owner & assets"],
  owner_draw: ["Owner draw", "Transfers, owner & assets"],
  owner_contribution: ["Owner contribution", "Transfers, owner & assets"],
  asset_purchase: ["Equipment or vehicle bought", "Transfers, owner & assets"],
  cash_in: ["Cash deposit", "Transfers, owner & assets"],
  cash_out: ["Cash withdrawal", "Transfers, owner & assets"],
  loan_received: ["Loan received", "Transfers, owner & assets"],
  loan_repayment: ["Loan principal repaid", "Transfers, owner & assets"],
};

export interface BuildTaxMonthsOptions {
  months: TaxMonthSourceItem[];
  txns?: TaxTxnInput[];
  deals?: TaxDealInput[];
  rate: number;
  catGroup?: (cat: string) => string;
  catLabel?: (cat: string) => string;
}

export function buildTaxMonthsView({
  months,
  txns = [],
  deals = [],
  rate,
  catGroup = (c) => DEFAULT_GROUPS[c]?.[1] ?? customGroup(c),
  catLabel = (c) => DEFAULT_GROUPS[c]?.[0] ?? (c ? customFallbackLabel(c) : "Uncategorized"),
}: BuildTaxMonthsOptions): {
  rows: TaxMonthRow[];
  yearGrossIn: number;
  yearGrossOut: number;
  yearDealsCount: number;
  peakYtd: { month: string; name: string; amount: number } | null;
} {
  const ratePct = Math.round(rate * 1000) / 10;
  const inTransfers = (c: string) => catGroup(c) === "Transfers, owner & assets";
  const isCountedPnlCat = (c: string) => {
    const g = catGroup(c);
    if (!g || g === "Transfers, owner & assets") return false;
    if (g === "Taxes & licences" && TAX_PASSTHROUGH_CATEGORIES.includes(c)) return false;
    return true;
  };

  const dealById = new Map<string, TaxDealInput>();
  for (const d of deals) dealById.set(d.id, d);

  const visibleMonths = months.filter((m) => Math.abs(m.net ?? m.base) > 0.005 || Math.abs(m.due) > 0.005);
  const gainMonths = visibleMonths.filter((m) => (m.net ?? m.base) > 0.005);
  const maxGainNet = gainMonths.length > 1 ? Math.max(...gainMonths.map((m) => m.net ?? m.base)) : -1;

  // Group counted transactions by YYYY-MM once
  const txnsByMonth = new Map<string, TaxTxnInput[]>();
  for (const t of txns) {
    if (t.retracted) continue;
    const ym = (t.posted_at || "").slice(0, 7);
    if (ym.length !== 7) continue;
    const arr = txnsByMonth.get(ym);
    if (arr) arr.push(t);
    else txnsByMonth.set(ym, [t]);
  }

  let runYtd = 0;
  const allYearDealIds = new Set<string>();
  let yearGrossIn = 0;
  let yearGrossOut = 0;
  let peakYtd: { month: string; name: string; amount: number } | null = null;

  // Notice: running YTD walks ALL months in chronological order from the server schedule (matching `yearSoFar`)
  const ytdMap = new Map<string, { prev: number; cur: number }>();
  for (const m of months) {
    const prev = runYtd;
    runYtd = r2(runYtd + (m.net ?? m.base));
    ytdMap.set(m.month, { prev, cur: runYtd });
    if (runYtd > 0.005 && (!peakYtd || runYtd > peakYtd.amount)) {
      peakYtd = { month: m.month, name: monthDisplay(m.month).name, amount: runYtd };
    }
  }

  const rows: TaxMonthRow[] = visibleMonths.map((m) => {
    const net = r2(m.net ?? m.base);
    const due = r2(m.due);
    const { prev: prevYtd, cur: ytd } = ytdMap.get(m.month) ?? { prev: 0, cur: net };
    const disp = monthDisplay(m.month);
    const milestone = prevYtd < -0.005 && ytd > 0.005;

    let dueReason = "";
    if (!m.closed) {
      dueReason = due < -0.005 ? "reduces YTD" : "so far";
    } else if (ytd <= 0.005 && net > 0.005) {
      dueReason = "offset YTD loss";
    } else if (ytd <= 0.005) {
      dueReason = "year at loss";
    } else if (milestone) {
      dueReason = "crossed $0 YTD";
    } else if (due < -0.005) {
      dueReason = "reduces owed";
    } else {
      dueReason = `${ratePct}% of net`;
    }

    const monthTxns = txnsByMonth.get(m.month) ?? [];
    let grossIn = 0;
    let grossOut = 0;

    // Deal / inflow aggregation
    const dealAgg = new Map<string, {
      dealId?: string;
      client: string;
      tag: string;
      grossIn: number;
      dealOut: number;
      isDeal: boolean;
      txnId?: string;
      txnAmount?: number;
    }>();

    // Outflow category aggregation
    const outAgg = new Map<string, {
      label: string;
      amount: number;
      count: number;
      payees: Map<string, number>;
      txnId?: string;
      txnAmount?: number;
    }>();

    const payeeTotalsOut = new Map<string, number>();
    const monthDealIds = new Set<string>();

    for (const t of monthTxns) {
      const parts = pnlParts(t, inTransfers).filter((p) => isCountedPnlCat(p.category) && p.amount > 0.004);
      if (parts.length === 0) continue;

      const countedAmt = parts.reduce((s, p) => s + p.amount, 0);
      const payee = (t.counterparty_name || "").trim() || tidyPayee(t.description);

      if (t.direction === "in") {
        grossIn += countedAmt;
        const dealLinks = (t.links ?? []).filter((l) => l.deal_id && l.amount > 0.004);
        let allocatedIn = 0;

        for (const l of dealLinks) {
          const take = Math.min(countedAmt - allocatedIn, l.amount);
          if (take <= 0.004) continue;
          allocatedIn += take;
          monthDealIds.add(l.deal_id);
          allYearDealIds.add(l.deal_id);
          const d = dealById.get(l.deal_id);
          const key = `deal:${l.deal_id}`;
          const cur = dealAgg.get(key) ?? {
            dealId: l.deal_id,
            client: d?.client_name?.trim() || d?.name?.trim() || payee || "Linked deal",
            tag: d?.invoice_number ? `Inv #${d.invoice_number}` : d?.name?.trim() && d?.client_name?.trim() ? d.name.trim() : "Deal",
            grossIn: 0,
            dealOut: 0,
            isDeal: true,
          };
          cur.grossIn += take;
          if (!cur.txnAmount || t.amount > cur.txnAmount) {
            cur.txnId = t.id;
            cur.txnAmount = t.amount;
          }
          dealAgg.set(key, cur);
        }

        const unlinkedIn = countedAmt - allocatedIn;
        if (unlinkedIn > 0.004) {
          const primaryCat = parts[0].category;
          const label = payee || catLabel(primaryCat);
          const key = `in:${label.toLowerCase()}`;
          const cur = dealAgg.get(key) ?? {
            client: label,
            tag: catLabel(primaryCat),
            grossIn: 0,
            dealOut: 0,
            isDeal: false,
          };
          cur.grossIn += unlinkedIn;
          if (!cur.txnAmount || t.amount > cur.txnAmount) {
            cur.txnId = t.id;
            cur.txnAmount = t.amount;
          }
          dealAgg.set(key, cur);
        }
      } else {
        grossOut += countedAmt;
        for (const l of t.links ?? []) {
          if (l.deal_id && l.amount > 0.004) {
            const key = `deal:${l.deal_id}`;
            const existing = dealAgg.get(key);
            if (existing) existing.dealOut += l.amount;
          }
        }
        if (payee) {
          payeeTotalsOut.set(payee, (payeeTotalsOut.get(payee) ?? 0) + countedAmt);
        }
        for (const p of parts) {
          const lbl = catLabel(p.category);
          const cur = outAgg.get(lbl) ?? {
            label: lbl,
            amount: 0,
            count: 0,
            payees: new Map<string, number>(),
          };
          cur.amount += p.amount;
          cur.count += 1;
          if (payee) cur.payees.set(payee, (cur.payees.get(payee) ?? 0) + p.amount);
          if (!cur.txnAmount || p.amount > cur.txnAmount) {
            cur.txnId = t.id;
            cur.txnAmount = t.amount;
          }
          outAgg.set(lbl, cur);
        }
      }
    }

    grossIn = r2(grossIn);
    grossOut = r2(grossOut);
    yearGrossIn = r2(yearGrossIn + grossIn);
    yearGrossOut = r2(yearGrossOut + grossOut);
    const hasLedgerDetail = grossIn > 0.005 || grossOut > 0.005;

    // Build sorted topDeals list
    const rawDeals: TaxMonthDealLine[] = [...dealAgg.entries()].map(([key, v]) => {
      const d = v.dealId ? dealById.get(v.dealId) : undefined;
      const resolvedNet = v.isDeal
        ? d && (Math.abs(d.net_profit) > 0.005 || d.gross_revenue > 0.005)
          ? r2(d.net_profit)
          : r2(v.grossIn - v.dealOut)
        : r2(v.grossIn);
      return {
        key,
        client: v.client,
        tag: v.tag,
        grossIn: r2(v.grossIn),
        net: resolvedNet,
        isDeal: v.isDeal,
        txnId: v.txnId,
        txnAmount: v.txnAmount,
      };
    }).sort((a, b) => {
      if (a.isDeal !== b.isDeal) return a.isDeal ? -1 : 1;
      const diffNet = b.net - a.net;
      return Math.abs(diffNet) > 0.005 ? diffNet : b.grossIn - a.grossIn;
    });

    const topDeals = rawDeals.slice(0, 4).map((d, idx) => ({
      ...d,
      badge: idx === 0 ? (d.isDeal ? "Biggest deal" : "Top inflow") : undefined,
    }));

    // Build sorted outflows list
    const sortedOut = [...outAgg.values()].sort((a, b) => b.amount - a.amount);
    const mapOutLine = (o: typeof sortedOut[number], key: string): TaxMonthOutflowLine => {
      const topP = [...o.payees.entries()].sort((a, b) => b[1] - a[1])[0];
      let detail = `${o.count} ${o.count === 1 ? "payment" : "payments"}`;
      if (topP) {
        detail = o.count > 1 ? `${topP[0]} (${fmtAmount(topP[1])}) · ${o.count} payments` : topP[0];
      }
      return {
        key,
        label: o.label,
        detail,
        amount: r2(o.amount),
        topPayee: topP?.[0],
        topPayeeAmount: topP ? r2(topP[1]) : undefined,
        txnId: o.txnId,
        txnAmount: o.txnAmount,
      };
    };

    const outflows: TaxMonthOutflowLine[] = sortedOut.length <= 4
      ? sortedOut.map((o, i) => mapOutLine(o, `out:${i}:${o.label}`))
      : [
          ...sortedOut.slice(0, 3).map((o, i) => mapOutLine(o, `out:${i}:${o.label}`)),
          {
            key: "out:other",
            label: "Other write-offs",
            detail: `${sortedOut.length - 3} categories`,
            amount: r2(sortedOut.slice(3).reduce((s, o) => s + o.amount, 0)),
          },
        ];

    const topPayeeOverall = [...payeeTotalsOut.entries()].sort((a, b) => b[1] - a[1])[0];
    const dealsCount = monthDealIds.size;
    const isBestMonth = maxGainNet > 0 && Math.abs(net - maxGainNet) < 0.01;

    // Compose plain-English headline & subnote
    let headline = "";
    let subnote = "";

    if (!hasLedgerDetail) {
      if (net < -0.005) {
        headline = `Net loss of ${fmtAmount(Math.abs(net))} in ${disp.name}`;
        subnote = `Year through ${disp.short}: ${signedAmt(ytd)}${due < -0.005 ? ` · Lowered YTD tax by ${fmtAmount(Math.abs(due))}` : ""}`;
      } else {
        headline = `${isBestMonth ? "Best month of year · " : ""}${milestone ? "Turned the year profitable" : ytd <= 0.005 ? "Paid back earlier losses" : `Netted +${fmtAmount(net)}`}`;
        subnote = `Year through ${disp.short}: ${signedAmt(ytd)} · Set aside ${signedAmt(due)}`;
      }
    } else if (net < -0.005) {
      const o1 = outflows[0];
      const o2 = outflows[1];
      if (o1 && o2 && o2.amount >= grossOut * 0.18) {
        headline = `${o1.label} (${fmtAmount(o1.amount)}) & ${o2.label.toLowerCase()} (${fmtAmount(o2.amount)}) outweighed inflows`;
      } else if (o1) {
        headline = `${o1.label} (${fmtAmount(o1.amount)}${o1.topPayee ? `, led by ${o1.topPayee}` : ""}) outpaced ${disp.name} inflows`;
      } else {
        headline = `Outflows (${fmtAmount(grossOut)}) exceeded ${disp.name} inflows (${fmtAmount(grossIn)})`;
      }

      const partsNote: string[] = [];
      if (topPayeeOverall) partsNote.push(`Top outflow: ${topPayeeOverall[0]} (${fmtAmount(topPayeeOverall[1])})`);
      if (topDeals[0]) {
        partsNote.push(`${topDeals[0].isDeal ? "Biggest deal" : "Top inflow"}: ${topDeals[0].client} (${plusSignedAmt(topDeals[0].net)})`);
      } else {
        partsNote.push(`${fmtAmount(grossIn)} in · ${fmtAmount(grossOut)} out`);
      }
      subnote = partsNote.join(" · ");
    } else {
      const prefix = isBestMonth ? "Best month of year · " : "";
      const d0 = topDeals[0];
      if (d0) {
        const countText = dealsCount > 1 ? ` · ${dealsCount} deals` : "";
        headline = `${prefix}${d0.isDeal ? "Biggest deal" : "Top inflow"}: ${d0.client} (${plusSignedAmt(d0.net)}${d0.isDeal ? " net" : ""})${countText}`;
      } else {
        headline = `${prefix}Netted +${fmtAmount(net)} (${fmtAmount(grossIn)} in · ${fmtAmount(grossOut)} out)`;
      }

      if (prevYtd < -0.005 && ytd <= 0.005) {
        subnote = `Paid back ${fmtAmount(net)} of earlier losses (year at ${signedAmt(ytd)}, so $0 set aside)`;
      } else if (milestone) {
        subnote = `First ${fmtAmount(Math.abs(prevYtd))} finished paying off earlier losses; remaining +${fmtAmount(ytd)} started tax set-aside`;
      } else {
        subnote = `${fmtAmount(grossIn)} in · ${fmtAmount(grossOut)} out${outflows[0] ? ` · Top cost: ${outflows[0].label.toLowerCase()} (${fmtAmount(outflows[0].amount)})` : ""}`;
      }
    }

    // Tax rule explanation sentence for the selected month breakdown
    let taxExplanation = "";
    if (ytd <= 0.005) {
      taxExplanation = net >= 0
        ? `${disp.name} netted ${plusSignedAmt(net)}, paying back earlier losses and lifting the year from ${signedAmt(prevYtd)} to ${signedAmt(ytd)}. Because the year was still below $0, nothing needed to be set aside.`
        : `${disp.name} netted ${signedAmt(net)}, moving cumulative year-to-date net to ${signedAmt(ytd)}. Nothing is set aside while the year is at a net loss.`;
    } else if (milestone) {
      taxExplanation = `${disp.name} netted ${plusSignedAmt(net)}: the first ${fmtAmount(Math.abs(prevYtd))} wiped out the remaining year-to-date loss, and ${ratePct}% of the ${fmtAmount(ytd)} cumulative gain equals ${fmtAmount(due)} set aside.`;
    } else if (due < -0.005) {
      taxExplanation = `${disp.name} netted ${signedAmt(net)}, bringing cumulative net income from ${fmtAmount(prevYtd)} down to ${fmtAmount(ytd)} and lowering your year-to-date tax owed by ${fmtAmount(Math.abs(due))}.`;
    } else {
      taxExplanation = `${disp.name} added ${plusSignedAmt(net)} to an already profitable year (${fmtAmount(ytd)} YTD), adding ${fmtAmount(due)} (${ratePct}%) to your tax set-aside.`;
    }

    return {
      month: m.month,
      name: disp.name,
      short: disp.short,
      startDate: disp.startDate,
      endDate: disp.endDate,
      closed: m.closed,
      net,
      due,
      prevYtd,
      ytd,
      dueReason,
      milestone,
      hasLedgerDetail,
      grossIn,
      grossOut,
      dealsCount,
      topDeals,
      outflows,
      headline,
      subnote,
      taxExplanation,
    };
  });

  return {
    rows,
    yearGrossIn,
    yearGrossOut,
    yearDealsCount: allYearDealIds.size,
    peakYtd,
  };
}
