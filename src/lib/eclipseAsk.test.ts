import { describe, expect, it } from "vitest";
import { askHeading, askItems, resolveAskCopy, tidySelection } from "./eclipseAsk";

describe("eclipseAsk", () => {
  it("offers a client three things, one of them left for him to finish", () => {
    const items = askItems({ kind: "client", name: "Harbor Closeouts" });
    expect(items.map((i) => i.label)).toEqual(["What does this client need?", "Draft a follow-up", "Remind me about them"]);
    expect(items[0].send).toBe("Assess client needs for Harbor Closeouts");
    expect(items[2].send).toBeUndefined();
    expect(items[2].fill).toBe("Remind me to follow up with Harbor Closeouts on ");
  });

  it("offers a lot buyers and a price", () => {
    const items = askItems({ kind: "lot", name: "Mixed kitchen pallets" });
    expect(items.map((i) => i.send)).toEqual(["Who would buy Mixed kitchen pallets?", "What should Mixed kitchen pallets be priced at?"]);
  });

  it("turns selected words into a note, a to-do or a date, on one line", () => {
    const items = askItems({ kind: "text", name: "  call the carrier\n about dock 4 " });
    expect(items[0].send).toBe("Note: call the carrier about dock 4");
    expect(items[1].send).toBe("Todo: call the carrier about dock 4");
    expect(items[2].fill).toBe("Schedule call the carrier about dock 4 on ");
  });

  it("offers nothing for nothing, and cuts very long words", () => {
    expect(askItems({ kind: "text", name: "   " })).toEqual([]);
    expect(tidySelection("x".repeat(900)).length).toBe(600);
    expect(askHeading({ kind: "client", name: "A".repeat(80) }).length).toBeLessThan(70);
    expect(askHeading({ kind: "text", name: "dock 4" })).toBe('Ask Eclipse about "dock 4"');
  });

  it("preserves exact selected text for right-click Copy, and falls back to row name when nothing is selected", () => {
    const raw = "Line 1\nLine 2\n" + "z".repeat(700);
    expect(resolveAskCopy(raw, { kind: "text", name: tidySelection(raw) })).toEqual({
      label: "Copy",
      value: raw,
    });
    expect(resolveAskCopy("", { kind: "client", name: "  Harbor Closeouts  " })).toEqual({
      label: "Copy name",
      value: "Harbor Closeouts",
    });
    expect(resolveAskCopy("H", { kind: "client", name: "Harbor Closeouts" })).toEqual({
      label: "Copy",
      value: "H",
    });
  });
});
