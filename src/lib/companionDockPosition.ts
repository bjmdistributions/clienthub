export type DockCorner = "bottom-right" | "top-right" | "bottom-left" | "top-left";

export function parseDockCorner(raw: string | null | undefined): DockCorner {
  switch (raw) {
    case "top-right":
    case "bottom-right":
    case "top-left":
    case "bottom-left":
      return raw;
    case "left":
      return "bottom-left";
    case "right":
    default:
      return "bottom-right";
  }
}

export function isDockRight(corner: DockCorner): boolean {
  return corner === "bottom-right" || corner === "top-right";
}

export function isDockTop(corner: DockCorner): boolean {
  return corner === "top-right" || corner === "top-left";
}

/**
 * Picks the nearest viewport corner for a dropped dock center point.
 */
export function resolveSnapCorner(
  centerX: number,
  centerY: number,
  viewportWidth: number,
  viewportHeight: number
): DockCorner {
  const right = centerX >= viewportWidth / 2;
  const top = centerY < viewportHeight / 2;
  if (top) return right ? "top-right" : "top-left";
  return right ? "bottom-right" : "bottom-left";
}

/**
 * Returns true if the user dragged Eclipse far enough past the nearest horizontal edge
 * to tuck him off-screen.
 */
export function shouldTuckOnRelease(
  centerX: number,
  viewportWidth: number,
  currentCorner: DockCorner,
  dx: number,
  edgeThreshold = 12,
  minSwipeDx = 36
): boolean {
  const onRight = isDockRight(currentCorner);
  if (onRight) {
    return centerX > viewportWidth - edgeThreshold || dx > minSwipeDx && centerX > viewportWidth - 48;
  }
  return centerX < edgeThreshold || (dx < -minSwipeDx && centerX < 48);
}
