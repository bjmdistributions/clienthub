import { describe, expect, it } from "vitest";

import type { DealFlow } from "../lib/api";
import { dealLinkLabel, openDealsToLink } from "./LinkDealSheet";

const deal = (over: Partial<DealFlow>): DealFlow =>
  ({ id: "df", invoice_id: "", stage: "invoiced", created_at: "2026-12-01", client_name: "Test Buyer", invoice_number: "1001", invoice_total: 0, ...over }) as DealFlow;

describe("R-756 deals a load can be linked to", () => {
  it("offers open deals only, one per invoice, newest first", () => {
    const out = openDealsToLink([
      deal({ id: "a", invoice_id: "i1", created_at: "2026-12-01" }),
      deal({ id: "a2", invoice_id: "i1", created_at: "2026-12-02" }),
      deal({ id: "b", invoice_id: "i2", created_at: "2026-12-05" }),
      deal({ id: "c", invoice_id: "i3", stage: "complete", created_at: "2026-12-08" }),
    ]);
    expect(out.map((d) => d.id)).toEqual(["b", "a"]);
  });

  it("excludes the current deal when moving a load to another deal", () => {
    const out = openDealsToLink([
      deal({ id: "a", invoice_id: "i1", created_at: "2026-12-01" }),
      deal({ id: "b", invoice_id: "i2", created_at: "2026-12-05" }),
    ], "b");
    expect(out.map((d) => d.id)).toEqual(["a"]);
  });

  it("names a deal by buyer and invoice", () => {
    expect(dealLinkLabel(deal({}))).toBe("Test Buyer, Invoice 1001");
    expect(dealLinkLabel(deal({ client_name: null, name: null, invoice_number: null }))).toBe("Untitled deal");
  });
});
