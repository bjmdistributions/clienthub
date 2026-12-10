import { describe, expect, it } from "vitest";
import { gazeOffset, gazeReach } from "./companionGaze";

describe("companionGaze", () => {
  const reach = gazeReach(2560, 1440);

  it("keeps moving across a big screen instead of pinning once off the face", () => {
    const near = gazeOffset(-150, 0, reach, 5, 3.8).gx;
    const mid = gazeOffset(-900, 0, reach, 5, 3.8).gx;
    const far = gazeOffset(-2400, 0, reach, 5, 3.8).gx;
    expect(Math.abs(mid) - Math.abs(near)).toBeGreaterThan(1.5);
    expect(Math.abs(far) - Math.abs(mid)).toBeGreaterThan(0.2);
    expect(Math.abs(far)).toBeLessThanOrEqual(5);
  });

  it("points at the target and never past the limit", () => {
    const up = gazeOffset(0, -5000, reach, 5, 3.8);
    expect(up.gx).toBeCloseTo(0);
    expect(up.gy).toBeLessThan(-3.5);
    expect(up.gy).toBeGreaterThanOrEqual(-3.8);
    const diag = gazeOffset(-1200, -700, reach, 5, 3.8);
    expect(diag.gx).toBeLessThan(0);
    expect(diag.gy).toBeLessThan(0);
  });

  it("rests when the target is on the face, and has a floor on small windows", () => {
    expect(gazeOffset(0.2, 0.3, reach, 5, 3.8)).toEqual({ gx: 0, gy: 0 });
    expect(gazeReach(300, 200)).toBe(90);
  });
});
