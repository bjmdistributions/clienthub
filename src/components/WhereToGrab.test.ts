import { describe, expect, it } from "vitest";
import { grabKey, grabProducts, grabTakes, guessGrab, outIdOf, type GrabProduct } from "./WhereToGrab";
import type { LoadDetail } from "../lib/deliveries";

const p = (line_id: string, name: string, left: number): GrabProduct => ({ line_id, size: "Each", name, left });

describe("R-734 where to grab", () => {
  it("guesses each product from the invoice line that names it, as far as the boxes go", () => {
    const products = [p("o1", "Sample mint pad", 60), p("o2", "Sample grey throw", 10)];
    const g = guessGrab(products, [{ description: "SAMPLE  MINT-PAD", qty: 30 }, { description: "Sample grey throw (seconds)", qty: 18 }, { description: "Something else", qty: 5 }], 53);
    expect(g).toEqual({ "o1/Each": 30, "o2/Each": 10 });
  });

  it("leaves a line alone when two products could be it", () => {
    const products = [p("o1", "Sample pad", 60), p("o2", "Sample pad king", 10)];
    expect(guessGrab(products, [{ description: "Sample pad king size", qty: 4 }], 4)).toEqual({});
  });

  it("gives a load with one product the invoice's units", () => {
    expect(guessGrab([p("o1", "Sample mug", 8)], [{ description: "Mixed lot", qty: 5 }], 5)).toEqual({ "o1/Each": 5 });
    expect(guessGrab([p("o1", "Sample mug", 8)], [], 20)).toEqual({ "o1/Each": 8 });
  });

  it("turns what was typed into takes, leaving out nothing asked and everything at zero", () => {
    const products = [p("o1", "A", 9), p("o2", "B", 9)];
    expect(grabTakes(products, { "o1/Each": 4.9, "o2/Each": 0 })).toEqual([{ line_id: "o1", size: "Each", pairs: 4 }]);
    expect(grabKey(products[1])).toBe("o2/Each");
    expect(outIdOf("i1", "L9")).toBe("out-i1-L9");
  });

  it("lists only products with units left in a box", () => {
    const held = {
      load: { lines: [{ id: "o1", style: "Sample mug", color: "", sizes: [] }, { id: "o2", style: "Sample cup", color: "", sizes: [] }] },
      stock: { lines: [
        { line_id: "o1", sizes: [{ size: "Each", received: 8, out: 5, left: 3 }] },
        { line_id: "o2", sizes: [{ size: "Each", received: 4, out: 4, left: 0 }] },
      ] },
    } as unknown as LoadDetail;
    expect(grabProducts(held)).toEqual([{ line_id: "o1", size: "Each", name: "Sample mug", left: 3 }]);
    expect(grabProducts(null)).toEqual([]);
  });
});
