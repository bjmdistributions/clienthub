import { describe, expect, it } from "vitest";
import { buildBook, focusPlaces, joinAddress, matchPlaces, mergeSuggestions, normalizeTypedQuery, splitStreet, tidyState } from "./addressBook";

// R-703 + live address autocomplete. Every value here is invented.
describe("addressBook", () => {
  const book = buildBook({
    own: { name: "Harbor Pallet Co", address: "9 depot rd, reno nv 89501" },
    clients: [
      { name: "Ada Vale", company: "Vale Goods", street_address: "44 mill st", city: "sparks", state: "Nevada", zip_code: "89431" },
      { name: "No Street", street_address: "", city: "Reno", state: "NV", zip_code: "89501" },
    ],
    suppliers: [{ name: "Depot Supply", address: "9 Depot Rd, Reno, NV 89501" }, { name: "Mill Freight", address: "700 Mill St\nElko, NV 89801" }],
    carriers: [{ name: "Red Line", address: "" }],
    loads: [{ name: "Dock Nine", address: "12 Quay Rd, Elko, NV 89801", load_number: "L-1042" }],
  });

  it("holds each address once, tidied, with where it is from", () => {
    expect(book).toEqual([
      { name: "Harbor Pallet Co", address: "9 Depot Rd, Reno, NV 89501", from: "Your address" },
      { name: "Vale Goods", address: "44 Mill St, Sparks, NV 89431", from: "Buyer" },
      { name: "Mill Freight", address: "700 Mill St, Elko, NV 89801", from: "Supplier" },
      { name: "Dock Nine", address: "12 Quay Rd, Elko, NV 89801", from: "Load L-1042" },
    ]);
  });

  it("offers the places that hold every word typed, a start match first", () => {
    expect(matchPlaces(book, "mill").map((p) => p.name)).toEqual(["Mill Freight", "Vale Goods"]);
    expect(matchPlaces(book, "elko quay").map((p) => p.name)).toEqual(["Dock Nine"]);
    expect(matchPlaces(book, "m")).toEqual([]);
    expect(matchPlaces(book, "nowhere")).toEqual([]);
    // The address already in the box is not offered back.
    expect(matchPlaces(book, "12 quay rd elko nv 89801")).toEqual([]);
  });

  it("splits glued pastes like 10BSalisbury and promotes company hint matches on focus", () => {
    expect(normalizeTypedQuery("2205 Northwood Dr Unit 10BSalisbury, MD, 21801")).toBe("2205 Northwood Dr Unit 10B Salisbury MD 21801");
    expect(focusPlaces(book, "Vale")[0].name).toBe("Vale Goods");
    expect(focusPlaces(book, "")[0].name).toBe("Harbor Pallet Co");
  });

  it("merges saved Ecliptr places ahead of live US street suggestions without duplicates", () => {
    const merged = mergeSuggestions(
      [{ name: "Harbor Pallet Co", address: "9 Depot Rd, Reno, NV 89501", from: "Your address" }],
      [
        { name: "", address: "9 Depot Rd, Reno, NV 89501", from: "US address" },
        { name: "", address: "9 Depot Ave, Reno, NV 89501", from: "US address" },
      ],
      "9 Depot",
    );
    expect(merged).toEqual([
      { name: "Harbor Pallet Co", address: "9 Depot Rd, Reno, NV 89501", from: "Your address" },
      { name: "", address: "9 Depot Ave, Reno, NV 89501", from: "US address" },
    ]);
  });

  it("joins and splits a buyer's four boxes", () => {
    expect(joinAddress("44 mill st", "sparks", "NV", "89431")).toBe("44 Mill St, Sparks, NV 89431");
    expect(joinAddress("", "Sparks", "NV", "89431")).toBe("");
    expect(splitStreet("44 mill st sparks nevada 89431")).toEqual({ street_address: "44 Mill St", city: "Sparks", state: "NV", zip_code: "89431" });
    expect(splitStreet("44 mill st")).toEqual({ street_address: "44 Mill St" });
    expect(tidyState("nevada")).toBe("NV");
    expect(tidyState("Ontario")).toBe("Ontario");
  });
});
