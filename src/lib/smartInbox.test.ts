import { describe, expect, it } from "vitest";
import {
  entityLabel,
  formatInboxTimestamp,
  parseRecipientList,
  senderInitials,
  splitEmailBodyQuote,
} from "./smartInbox";

describe("smartInbox helpers", () => {
  it("splits main reply text from quoted email history", () => {
    const body =
      "Hi Jack,\nWe have 14 pallets ready in Dallas.\n\nOn Mon, Dec 21, 2026 at 8:10 AM Jack wrote:\n> Any unclaimed loads this month?";
    const res = splitEmailBodyQuote(body);
    expect(res.main).toBe("Hi Jack,\nWe have 14 pallets ready in Dallas.");
    expect(res.quoted).toContain("On Mon, Dec 21, 2026");
  });

  it("parses comma and angle-bracket recipient lists cleanly", () => {
    expect(parseRecipientList("Dan Ross <Dan@Apex3PL.com>, ops@vendor.io; bad-token")).toEqual([
      "dan@apex3pl.com",
      "ops@vendor.io",
    ]);
  });

  it("computes sender initials and entity labels", () => {
    expect(senderInitials("Sarah Lin", "sarah@crown.io")).toBe("SL");
    expect(senderInitials("", "dispatch@freight.io")).toBe("DF");
    expect(entityLabel("3pl_lead")).toBe("3PL Cold Call");
    expect(entityLabel("supplier")).toBe("Supplier");
  });

  it("formats timestamps like a real webmail inbox", () => {
    const now = Date.parse("2026-12-21T18:00:00Z");
    expect(formatInboxTimestamp("2026-12-20T15:00:00Z", now)).toBe("Yesterday");
    expect(formatInboxTimestamp("2026-12-10T15:00:00Z", now)).toBe("Dec 10");
  });
});
