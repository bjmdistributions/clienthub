import { describe, expect, it } from "vitest";
import * as PDFLib from "pdf-lib";
// @ts-expect-error plain JS module shared byte-for-byte with www/docsign.js
import { DOC_CATEGORIES, DOC_CHECKLIST, TEXT_TEMPLATES, expiryState, htmlToPdfBytes } from "./docsign.js";

describe("docsign document suite", () => {
  it("exposes templates, categories, and checklist slots", () => {
    expect(DOC_CATEGORIES.length).toBeGreaterThanOrEqual(7);
    expect(DOC_CHECKLIST.length).toBeGreaterThanOrEqual(10);
    expect(TEXT_TEMPLATES.map((t: { key: string }) => t.key)).toContain("purchase_agreement");
    expect(TEXT_TEMPLATES.map((t: { key: string }) => t.key)).toContain("nda");
  });

  it("computes expiryState warnings and overdue tones accurately", () => {
    const ref = new Date(2026, 11, 24);
    expect(expiryState("", ref)).toEqual({ tone: null, text: "" });
    expect(expiryState("2026-12-24", ref).tone).toBe("danger");
    expect(expiryState("2027-01-10", ref).tone).toBe("warning");
    expect(expiryState("2028-06-01", ref).tone).toBeNull();
  });

  it("converts rich text templates into valid multi-paragraph PDF bytes", async () => {
    const tpl = TEXT_TEMPLATES.find((t: { key: string }) => t.key === "purchase_agreement");
    const pdfBytes = await htmlToPdfBytes(tpl.html, tpl.title, PDFLib);
    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.byteLength).toBeGreaterThan(400);
    const loaded = await PDFLib.PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});
