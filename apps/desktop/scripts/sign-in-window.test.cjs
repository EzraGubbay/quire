// Unit tests for src/engine/sign-in-window.ts (electron-free): how the Lemida sign-in window opens relative to
// the main Quire window.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { signInWindowOptions, SIGN_IN_SIZE } = require(
  path.join(__dirname, '..', 'dist', 'engine', 'sign-in-window.js'),
);

// A 2560x1440 display with a 30 px menu bar, and a smaller one to its left.
const DISPLAY = { x: 0, y: 0, width: 2560, height: 1440 };
const WORK_AREA = { x: 0, y: 30, width: 2560, height: 1410 };
const LEFT_WORK_AREA = { x: -1512, y: 491, width: 1512, height: 949 };
const workAreaFor = (b) => (b.x + b.width / 2 < 0 ? LEFT_WORK_AREA : WORK_AREA);

// A stand-in for the main BrowserWindow: only the methods the module reads.
function fakeWindow(bounds, state = {}) {
  return {
    isDestroyed: () => state.destroyed === true,
    isVisible: () => state.visible !== false,
    isMinimized: () => state.minimized === true,
    isFullScreen: () => state.fullScreen === true,
    getBounds: () => {
      if (state.destroyed) throw new Error('Object has been destroyed');
      return bounds;
    },
  };
}

const right = (r) => r.x + r.width;
const bottom = (r) => r.y + r.height;
const inside = (inner, outer) =>
  inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer);
const centre = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

test('normal main window: a child of it, centred over it, at the full sign-in size', () => {
  const main = fakeWindow({ x: 640, y: 290, width: 1280, height: 860 });
  const o = signInWindowOptions(main, workAreaFor);
  assert.equal(o.parent, main);
  assert.deepEqual(
    { x: o.x, y: o.y, width: o.width, height: o.height },
    { x: 730, y: 310, width: 1100, height: 820 },
  );
  assert.deepEqual(centre(o), centre(main.getBounds()));
});

test('attached: never modal (a sheet), not fullscreenable, not minimizable', () => {
  const o = signInWindowOptions(fakeWindow({ x: 640, y: 290, width: 1280, height: 860 }), workAreaFor);
  assert.equal(o.modal, undefined);
  assert.equal(o.fullscreenable, false);
  assert.equal(o.minimizable, false);
});

test('fullscreen main window: a child, centred on the display the window fills', () => {
  const main = fakeWindow(DISPLAY, { fullScreen: true });
  const o = signInWindowOptions(main, workAreaFor);
  assert.equal(o.parent, main);
  assert.deepEqual(
    { x: o.x, y: o.y, width: o.width, height: o.height },
    { x: 730, y: 310, width: 1100, height: 820 },
  );
  assert.ok(inside(o, DISPLAY));
});

test('fullscreen: the window bounds are the area, so the work-area lookup is not used', () => {
  // A fullscreen window covers the menu-bar strip the work area leaves out. On a display only as tall as the
  // sign-in window, clamping to the work area would shrink it; clamping to the window does not.
  const small = { x: 0, y: 0, width: 1280, height: 820 };
  const o = signInWindowOptions(fakeWindow(small, { fullScreen: true }), () => {
    throw new Error('work area must not be consulted in fullscreen');
  });
  assert.deepEqual(
    { x: o.x, y: o.y, width: o.width, height: o.height },
    { x: 90, y: 0, width: 1100, height: 820 },
  );
});

test('maximized main window: a child, centred in the work area', () => {
  const main = fakeWindow(WORK_AREA);
  const o = signInWindowOptions(main, workAreaFor);
  assert.equal(o.parent, main);
  assert.deepEqual(centre(o), centre(WORK_AREA));
  assert.ok(inside(o, WORK_AREA));
});

test('main window smaller than the sign-in window: still full size (not limited to the parent, unlike a sheet)', () => {
  const main = fakeWindow({ x: 900, y: 400, width: 600, height: 400 });
  const o = signInWindowOptions(main, workAreaFor);
  assert.equal(o.parent, main);
  assert.deepEqual({ width: o.width, height: o.height }, SIGN_IN_SIZE);
  assert.deepEqual(centre(o), centre(main.getBounds()));
});

test('main window in a screen corner: the sign-in is moved back onto the display, full size', () => {
  const main = fakeWindow({ x: 1900, y: 1000, width: 660, height: 440 });
  const o = signInWindowOptions(main, workAreaFor);
  assert.deepEqual(
    { x: o.x, y: o.y, width: o.width, height: o.height },
    { x: 1460, y: 620, width: 1100, height: 820 },
  );
  assert.ok(inside(o, WORK_AREA));
});

test('main window partly above / left of the work area: clamped to its top-left', () => {
  const main = fakeWindow({ x: -300, y: 30, width: 700, height: 500 });
  const o = signInWindowOptions(main, () => WORK_AREA);
  assert.deepEqual({ x: o.x, y: o.y }, { x: 0, y: 30 });
});

test('main window on a display left of the primary (negative x): placed on that display', () => {
  const main = fakeWindow({ x: -1400, y: 520, width: 1280, height: 860 });
  const o = signInWindowOptions(main, workAreaFor);
  assert.equal(o.parent, main);
  assert.ok(inside(o, LEFT_WORK_AREA));
  assert.deepEqual({ width: o.width, height: o.height }, SIGN_IN_SIZE);
  assert.deepEqual(centre(o), centre(main.getBounds()));
  assert.deepEqual({ x: o.x, y: o.y }, { x: -1310, y: 540 });
});

test('display smaller than the sign-in window: shrunk to the work area, never larger than it', () => {
  const tiny = { x: 0, y: 25, width: 1024, height: 700 };
  const o = signInWindowOptions(fakeWindow({ x: 100, y: 100, width: 800, height: 500 }), () => tiny);
  assert.deepEqual({ x: o.x, y: o.y, width: o.width, height: o.height }, tiny);
});

test('odd sizes: the position is whole pixels', () => {
  const o = signInWindowOptions(fakeWindow({ x: 101, y: 51, width: 1281, height: 861 }), workAreaFor);
  assert.ok(Number.isInteger(o.x) && Number.isInteger(o.y));
});

test('no main window: a plain top-level window at the default size (no parent, no position)', () => {
  assert.deepEqual(signInWindowOptions(null, workAreaFor), { width: 1100, height: 820 });
  assert.deepEqual(signInWindowOptions(undefined, workAreaFor), { width: 1100, height: 820 });
});

test('main window minimized: falls back to a top-level window', () => {
  const main = fakeWindow({ x: 640, y: 290, width: 1280, height: 860 }, { minimized: true });
  assert.deepEqual(signInWindowOptions(main, workAreaFor), { width: 1100, height: 820 });
});

test('main window hidden: falls back to a top-level window', () => {
  const main = fakeWindow({ x: 640, y: 290, width: 1280, height: 860 }, { visible: false });
  assert.deepEqual(signInWindowOptions(main, workAreaFor), { width: 1100, height: 820 });
});

test('main window minimized while fullscreen: still the fallback', () => {
  const main = fakeWindow(DISPLAY, { fullScreen: true, minimized: true });
  assert.deepEqual(signInWindowOptions(main, workAreaFor), { width: 1100, height: 820 });
});

test('main window already closed (destroyed): the fallback, without touching the dead window', () => {
  const main = fakeWindow({ x: 0, y: 0, width: 1, height: 1 }, { destroyed: true });
  assert.deepEqual(signInWindowOptions(main, workAreaFor), { width: 1100, height: 820 });
});

test('the fallback is a fresh object each time (callers may spread or mutate it)', () => {
  const a = signInWindowOptions(null, workAreaFor);
  a.width = 1;
  assert.deepEqual(signInWindowOptions(null, workAreaFor), { width: 1100, height: 820 });
  assert.deepEqual(SIGN_IN_SIZE, { width: 1100, height: 820 });
});
