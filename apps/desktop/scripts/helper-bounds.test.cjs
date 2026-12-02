// Unit tests for src/engine/helper-bounds.ts (electron-free): where the sign-in helper panel docks.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { helperBounds } = require(path.join(__dirname, '..', 'dist', 'engine', 'helper-bounds.js'));

const HELPER = { width: 288, height: 196 };
const MARGIN = 14;

const right = (r) => r.x + r.width;
const bottom = (r) => r.y + r.height;
const inside = (inner, outer) =>
  inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer);

test('normal window: docked top-left, one margin in from each edge', () => {
  const parent = { x: 200, y: 128, width: 1100, height: 792 };
  assert.deepEqual(helperBounds(parent, HELPER, MARGIN), { x: 214, y: 142, width: 288, height: 196 });
});

test('normal window: the panel stays in the left half, clear of the right-hand side it used to cover', () => {
  const parent = { x: 200, y: 128, width: 1100, height: 792 };
  const b = helperBounds(parent, HELPER, MARGIN);
  assert.ok(right(b) < parent.x + parent.width / 2);
  assert.ok(inside(b, parent));
});

test('the panel follows the window: moving the parent moves the panel by the same amount', () => {
  const a = helperBounds({ x: 0, y: 0, width: 1100, height: 792 }, HELPER, MARGIN);
  const b = helperBounds({ x: 37, y: -12, width: 1100, height: 792 }, HELPER, MARGIN);
  assert.deepEqual({ dx: b.x - a.x, dy: b.y - a.y }, { dx: 37, dy: -12 });
});

test('window at a negative x (display to the left of the primary): offsets from the parent, not from 0', () => {
  const parent = { x: -1500, y: 60, width: 1100, height: 792 };
  const b = helperBounds(parent, HELPER, MARGIN);
  assert.deepEqual(b, { x: -1486, y: 74, width: 288, height: 196 });
  assert.ok(inside(b, parent));
});

test('window at a negative y (display above the primary)', () => {
  const b = helperBounds({ x: 100, y: -900, width: 1100, height: 792 }, HELPER, MARGIN);
  assert.deepEqual({ x: b.x, y: b.y }, { x: 114, y: -886 });
});

test('small window, still wider than the panel: the margin shrinks so the panel stays inside', () => {
  // 296 wide leaves 8 px of slack, less than the 14 px margin; 200 tall leaves 4 px.
  const parent = { x: 50, y: 50, width: 296, height: 200 };
  const b = helperBounds(parent, HELPER, MARGIN);
  assert.deepEqual(b, { x: 58, y: 54, width: 288, height: 196 });
  assert.ok(inside(b, parent));
});

test('window exactly the size of the panel: flush with the parent, no margin', () => {
  const parent = { x: 10, y: 20, width: 288, height: 196 };
  assert.deepEqual(helperBounds(parent, HELPER, MARGIN), parent);
});

test('window narrower and shorter than the panel: flush top-left, never left of or above the parent', () => {
  const parent = { x: 300, y: 400, width: 200, height: 120 };
  assert.deepEqual(helperBounds(parent, HELPER, MARGIN), { x: 300, y: 400, width: 288, height: 196 });
});

test('the panel size never changes, whatever the parent size', () => {
  for (const [width, height] of [
    [1, 1],
    [200, 900],
    [900, 100],
    [3840, 2160],
  ]) {
    const b = helperBounds({ x: 0, y: 0, width, height }, HELPER, MARGIN);
    assert.deepEqual({ width: b.width, height: b.height }, HELPER);
  }
});

test('each axis is clamped on its own: a narrow but tall window keeps the full top margin', () => {
  const b = helperBounds({ x: 0, y: 0, width: 250, height: 900 }, HELPER, MARGIN);
  assert.deepEqual({ x: b.x, y: b.y }, { x: 0, y: 14 });
});
