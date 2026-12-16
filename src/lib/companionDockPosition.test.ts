import { describe, expect, it } from "vitest";
import {
  isDockRight,
  isDockTop,
  parseDockCorner,
  resolveSnapCorner,
  shouldTuckOnRelease,
} from "./companionDockPosition";

describe("companionDockPosition", () => {
  it("parses legacy and 4-corner values", () => {
    expect(parseDockCorner(null)).toBe("bottom-right");
    expect(parseDockCorner("right")).toBe("bottom-right");
    expect(parseDockCorner("left")).toBe("bottom-left");
    expect(parseDockCorner("top-right")).toBe("top-right");
    expect(parseDockCorner("top-left")).toBe("top-left");
    expect(parseDockCorner("bottom-right")).toBe("bottom-right");
    expect(parseDockCorner("bottom-left")).toBe("bottom-left");
    expect(parseDockCorner("unknown")).toBe("bottom-right");
  });

  it("identifies horizontal and vertical sides", () => {
    expect(isDockRight("top-right")).toBe(true);
    expect(isDockRight("bottom-right")).toBe(true);
    expect(isDockRight("top-left")).toBe(false);
    expect(isDockRight("bottom-left")).toBe(false);

    expect(isDockTop("top-right")).toBe(true);
    expect(isDockTop("top-left")).toBe(true);
    expect(isDockTop("bottom-right")).toBe(false);
    expect(isDockTop("bottom-left")).toBe(false);
  });

  it("snaps to the nearest of the four corners", () => {
    expect(resolveSnapCorner(900, 100, 1200, 800)).toBe("top-right");
    expect(resolveSnapCorner(900, 700, 1200, 800)).toBe("bottom-right");
    expect(resolveSnapCorner(200, 100, 1200, 800)).toBe("top-left");
    expect(resolveSnapCorner(200, 700, 1200, 800)).toBe("bottom-left");
  });

  it("detects edge tuck when dragged past the horizontal edge", () => {
    expect(shouldTuckOnRelease(1195, 1200, "bottom-right", 42)).toBe(true);
    expect(shouldTuckOnRelease(1165, 1200, "bottom-right", 45)).toBe(true);
    expect(shouldTuckOnRelease(900, 1200, "bottom-right", -200)).toBe(false);
    expect(shouldTuckOnRelease(5, 1200, "bottom-left", -40)).toBe(true);
    expect(shouldTuckOnRelease(300, 1200, "bottom-left", 200)).toBe(false);
  });
});
