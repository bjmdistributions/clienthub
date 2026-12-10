// R-782: where Eclipse's eyes go for a point on the screen. The face is treated as looking at a
// point `reach` pixels in front of the screen, so the eyes keep moving all the way across a big
// window instead of pinning to one side as soon as the mouse is off the face.

/** How far in front of the screen the eyes focus: a share of the window's diagonal. */
export function gazeReach(viewW: number, viewH: number): number {
  return Math.max(90, Math.hypot(viewW, viewH) * 0.16);
}

/** The eye offset for a target `dx`,`dy` pixels from the middle of the face. */
export function gazeOffset(
  dx: number,
  dy: number,
  reach: number,
  maxX: number,
  maxY: number
): { gx: number; gy: number } {
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { gx: 0, gy: 0 };
  const pull = dist / Math.hypot(dist, reach);
  return { gx: (dx / dist) * maxX * pull, gy: (dy / dist) * maxY * pull };
}
