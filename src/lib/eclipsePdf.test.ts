import { describe, expect, it } from "vitest";
import { buildEclipseReplyPdf } from "./eclipsePdf";

describe("eclipsePdf", () => {
  it("builds a valid multi-block PDF from an Eclipse reply", async () => {
    const reply = [
      "**Live Inventory Pricing**",
      "- **Nike Fleece Lot** (400 qty): Ask **$14.50/unit** (Unit cost: $9.20)",
      "- **Kitchen Mixer Pallets** (120 qty): Ask **$42.00/unit** (Unit cost: $26.00)",
      "",
      "Recommended next step: send the Nike Fleece Lot to Apex Liquidations.",
    ].join("\n");

    const bytes = await buildEclipseReplyPdf(reply, {
      title: "Live Inventory Pricing",
      generatedDate: "Dec 10, 2026",
    });

    expect(bytes.byteLength).toBeGreaterThan(500);
    const header = new TextDecoder().decode(bytes.slice(0, 5));
    expect(header).toBe("%PDF-");
  });
});
