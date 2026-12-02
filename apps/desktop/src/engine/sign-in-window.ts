// How the Lemida sign-in window is opened relative to the main Quire window. Kept free of any 'electron' import
// so the decision is unit-testable (scripts/sign-in-window.test.cjs).
//
// The sign-in window is a non-modal CHILD of the main window, centred over it. macOS keeps a child window in
// its parent's Space and above the parent, so the sign-in shows on top of the app, including when the app is in
// a fullscreen Space. A top-level window, which is what this used to be, opens on another desktop in that case.
//
// A child, not a sheet (`modal: true`). A sheet has no title bar, so no close button and no way to move it; it
// can't be larger than its parent, which a resized-down main window would make too small for Microsoft's
// sign-in page (about 1000x700); and it disables the main window, including the credentials dialog the helper
// panel links to, for as long as the sign-in is open.
//
// When there is no main window to attach to (closed, hidden, or minimized) the sign-in falls back to the plain
// top-level window it was before. Attaching to a hidden or minimized parent would leave the sign-in hidden too,
// and un-minimizing the main window on the user's behalf is more intrusive than opening one window.
import type { Rect, Size } from './helper-bounds';

/** The sign-in window's size when the display has room for it. */
export const SIGN_IN_SIZE: Size = { width: 1100, height: 820 };

/** The parts of a BrowserWindow this module reads (structural, so tests can pass a plain object). */
export interface WindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isFullScreen(): boolean;
  getBounds(): Rect;
}

/** BrowserWindow constructor options for the sign-in window: always a size; position and parent when attached. */
export type SignInWindowOptions<W> =
  | Size
  | (Rect & {
      parent: W;
      /** A child must not enter native fullscreen itself; this also lets it share a fullscreen window's Space. */
      fullscreenable: false;
      /** A minimized child of a visible parent is unreliable in Electron on macOS; the window can still be closed. */
      minimizable: false;
    });

/** `value` moved into [`min`, `max`]; when the range is empty (`max` < `min`) the lower bound wins. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Options for the sign-in window given the main window (or none).
 *
 * `workAreaFor` returns the usable area of the display a rectangle is on (the screen minus the menu bar and
 * Dock). The sign-in window is centred over the main window, then moved and, only if the display is smaller
 * than `SIGN_IN_SIZE`, shrunk so that it lies fully on that display. In fullscreen the main window covers the
 * whole display, the menu bar included, so the window's own bounds are the area to stay inside.
 */
export function signInWindowOptions<W extends WindowLike>(
  main: W | null | undefined,
  workAreaFor: (bounds: Rect) => Rect,
): SignInWindowOptions<W> {
  if (!main || main.isDestroyed() || !main.isVisible() || main.isMinimized()) return { ...SIGN_IN_SIZE };

  const over = main.getBounds();
  const area = main.isFullScreen() ? over : workAreaFor(over);
  const width = Math.min(SIGN_IN_SIZE.width, area.width);
  const height = Math.min(SIGN_IN_SIZE.height, area.height);
  return {
    parent: main,
    fullscreenable: false,
    minimizable: false,
    x: clamp(Math.round(over.x + (over.width - width) / 2), area.x, area.x + area.width - width),
    y: clamp(Math.round(over.y + (over.height - height) / 2), area.y, area.y + area.height - height),
    width,
    height,
  };
}
