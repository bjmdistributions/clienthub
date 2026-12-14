import { describe, expect, it } from "vitest";
import { buildTaxMonthsView, type TaxDealInput, type TaxMonthSourceItem, type TaxTxnInput } from "./taxMonthsView";

describe("buildTaxMonthsView", () => {
  const deals: TaxDealInput[] = [
    {
      id: "d-jan",
      client_name: "Metro Liquidators",
      invoice_number: "142",
      gross_revenue: 11800,
      net_profit: 8920,
    },
    {
      id: "d-aug",
      client_name: "Summit Retail Group",
      invoice_number: "191",
      gross_revenue: 36800,
      net_profit: 18450,
    },
    {
      id: "d-sep",
      client_name: "National Closeout Partners",
      invoice_number: "203",
      gross_revenue: 31200,
      net_profit: 14820,
    },
  ];

  const months: TaxMonthSourceItem[] = [
    { month: "2026-01", net: -16584.4, base: -16584.4, due: 0, closed: true },
    { month: "2026-08", net: 15000, base: 15000, due: 0, closed: true },
    { month: "2026-09", net: 29139.2, base: 29139.2, due: 8266.44, closed: true },
    { month: "2026-11", net: -4187.9, base: -4187.9, due: -1256.37, closed: true },
  ];

  it("highlights where money went on loss months and biggest deals on gain months", () => {
    const txns: TaxTxnInput[] = [
      // Jan: $11,800 deal inflow, $28,384.40 inventory + freight outflow -> net -$16,584.40
      {
        id: "t1",
        posted_at: "2026-01-14",
        amount: 11800,
        direction: "in",
        description: "WIRE IN METRO",
        category: "internal_transfer", // R-657: linked to buyer_payment so pnlParts counts it as receipt!
        counterparty_name: "Metro Liquidators",
        links: [{ deal_id: "d-jan", role: "buyer_payment", amount: 11800 }],
      },
      {
        id: "t2",
        posted_at: "2026-01-18",
        amount: 24500,
        direction: "out",
        description: "WIRE OUT APEX",
        category: "payment",
        counterparty_name: "Apex Wholesale",
      },
      {
        id: "t3",
        posted_at: "2026-01-22",
        amount: 3884.4,
        direction: "out",
        description: "FREIGHT CARRIER",
        category: "shipping",
        counterparty_name: "Old Dominion LTL",
      },
      // Retracted and pure account transfers should never inflate P&L cash totals
      {
        id: "t-retracted",
        posted_at: "2026-01-25",
        amount: 9999,
        direction: "out",
        description: "RETRACTED WIRE",
        category: "payment",
        counterparty_name: "Ghost Vendor",
        retracted: true,
      },
      {
        id: "t-transfer",
        posted_at: "2026-01-28",
        amount: 5000,
        direction: "out",
        description: "MOVE TO TAX SAVINGS",
        category: "internal_transfer",
        counterparty_name: "",
      },
      // Aug: profitable month that pays back earlier loss without crossing $0 yet
      {
        id: "t4",
        posted_at: "2026-08-12",
        amount: 36800,
        direction: "in",
        description: "SUMMIT WIRE",
        category: "receipt",
        counterparty_name: "Summit Retail Group",
        links: [{ deal_id: "d-aug", role: "buyer_payment", amount: 36800 }],
      },
      {
        id: "t5",
        posted_at: "2026-08-15",
        amount: 21800,
        direction: "out",
        description: "SUPPLIER SETTLEMENT",
        category: "payment",
        counterparty_name: "Pacific Closeouts",
      },
      // Sep: crosses $0 break-even and triggers first tax set-aside
      {
        id: "t6",
        posted_at: "2026-09-10",
        amount: 31200,
        direction: "in",
        description: "NATIONAL CLOSEOUT WIRE",
        category: "receipt",
        counterparty_name: "National Closeout Partners",
        links: [{ deal_id: "d-sep", role: "buyer_payment", amount: 31200 }],
      },
      {
        id: "t7",
        posted_at: "2026-09-19",
        amount: 2060.8,
        direction: "out",
        description: "LTL DELIVERY",
        category: "shipping",
        counterparty_name: "Estes Express",
      },
      // Nov: late-year loss reduces cumulative tax owed
      {
        id: "t8",
        posted_at: "2026-11-08",
        amount: 4187.9,
        direction: "out",
        description: "CUSTOMER CLAIM REFUND",
        category: "customer_refund",
        counterparty_name: "Summit Retail Group",
      },
    ];

    const res = buildTaxMonthsView({ months, txns, deals, rate: 0.3 });
    expect(res.rows).toHaveLength(4);

    // 1. January loss month
    const jan = res.rows[0];
    expect(jan.grossIn).toBe(11800);
    expect(jan.grossOut).toBe(28384.4);
    expect(jan.headline).toContain("Supplier payments ($24,500.00");
    expect(jan.subnote).toContain("Top outflow: Apex Wholesale ($24,500.00)");
    expect(jan.subnote).toContain("Biggest deal: Metro Liquidators (+$8,920.00)");
    expect(jan.dueReason).toBe("year at loss");
    expect(jan.topDeals[0]?.client).toBe("Metro Liquidators");
    expect(jan.outflows[0]?.label).toBe("Supplier payments");

    // 2. August gain month still recovering January's -$16,584.40 loss (YTD = -$1,584.40)
    const aug = res.rows[1];
    expect(aug.ytd).toBe(-1584.4);
    expect(aug.dueReason).toBe("offset YTD loss");
    expect(aug.milestone).toBe(false);
    expect(aug.headline).toContain("Biggest deal: Summit Retail Group (+$18,450.00 net)");
    expect(aug.subnote).toContain("Paid back $15,000.00 of earlier losses");

    // 3. September crosses $0 YTD (+$27,554.80 YTD) and is best month of year
    const sep = res.rows[2];
    expect(sep.ytd).toBe(27554.8);
    expect(sep.milestone).toBe(true);
    expect(sep.dueReason).toBe("crossed $0 YTD");
    expect(sep.headline).toContain("Best month of year · Biggest deal: National Closeout Partners");

    // 4. November loss lowers cumulative tax owed
    const nov = res.rows[3];
    expect(nov.ytd).toBe(23366.9);
    expect(nov.dueReason).toBe("reduces owed");
    expect(nov.taxExplanation).toContain("lowering your year-to-date tax owed by $1,256.37");
    expect(res.peakYtd?.month).toBe("2026-09");
  });

  it("falls back cleanly when server months load without local ledger rows", () => {
    const res = buildTaxMonthsView({ months, txns: [], deals: [], rate: 0.3 });
    expect(res.rows).toHaveLength(4);
    expect(res.rows[0].hasLedgerDetail).toBe(false);
    expect(res.rows[0].headline).toContain("Net loss of $16,584.40 in January");
    expect(res.rows[2].milestone).toBe(true);
    expect(res.rows[2].headline).toContain("Turned the year profitable");
  });
});
