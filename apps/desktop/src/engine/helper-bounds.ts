// Where the sign-in helper panel sits relative to the Lemida login window. Kept free of any 'electron' import
// so the placement math is unit-testable (scripts/helper-bounds.test.cjs).

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

// The inset from one edge of the parent: `margin` when there is room, shrinking to 0 as the parent gets too
// small to hold the panel, so the panel's far edge stays inside the parent for as long as it fits at all.
function inset(parentExtent: number, helperExtent: number, margin: number): number {
  return Math.max(0, Math.min(margin, parentExtent - helperExtent));
}

/**
 * Bounds for the helper panel: docked to the top-left corner of `parent`, `margin` px in from each edge.
 *
 * The left side is deliberate. Docked top-right, the panel covered the password form on Microsoft's sign-in
 * page; the left of that page is decorative background, so a panel there covers nothing the user needs.
 *
 * `parent` is expected to be the login window's content area (below the title bar), so the panel never sits on
 * the window controls. Coordinates are screen coordinates and may be negative (a display to the left of or
 * above the primary one). When the parent is smaller than the panel, the panel stays flush with the parent's
 * top-left corner and overflows to the right / bottom; its size never changes.
 */
export function helperBounds(parent: Rect, helper: Size, margin: number): Rect {
  return {
    x: parent.x + inset(parent.width, helper.width, margin),
    y: parent.y + inset(parent.height, helper.height, margin),
    width: helper.width,
    height: helper.height,
  };
}
