import { act, render } from '@testing-library/react';
import type { KeyboardEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureVisible, usePanZoom, zoomAt } from './use-pan-zoom';

describe('zoomAt', () => {
  it('keeps the anchor point fixed and clamps the zoom', () => {
    const v = { k: 1, tx: 30, ty: -10 };
    const z = zoomAt(v, 2, 200, 100);
    // World point under the anchor before and after.
    expect((200 - v.tx) / v.k).toBeCloseTo((200 - z.tx) / z.k);
    expect((100 - v.ty) / v.k).toBeCloseTo((100 - z.ty) / z.k);
    expect(zoomAt(v, 50, 0, 0).k).toBe(2);
    expect(zoomAt(v, 0.001, 0, 0).k).toBe(0.2);
  });
});

describe('ensureVisible', () => {
  const size = { w: 400, h: 300 };
  const box = { id: 'a', x: 0, y: 0, w: 100, h: 40 };
  it('leaves a visible box alone and pans the minimum for one outside', () => {
    expect(ensureVisible({ k: 1, tx: 50, ty: 50 }, box, size)).toEqual({ k: 1, tx: 50, ty: 50 });
    // Box ends 20 px left of the edge: shift right just enough to leave the 16 px margin.
    expect(ensureVisible({ k: 1, tx: -120, ty: 50 }, box, size).tx).toBe(16);
    expect(ensureVisible({ k: 1, tx: 380, ty: 50 }, box, size).tx).toBe(400 - 16 - 100);
    expect(ensureVisible({ k: 1, tx: 50, ty: 290 }, box, size).ty).toBe(300 - 16 - 40);
  });
});

describe('usePanZoom keys', () => {
  afterEach(() => vi.restoreAllMocks());

  it('zooms in and out with + and -, and 0 returns to the fitted view', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 800,
      height: 600,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    let api!: ReturnType<typeof usePanZoom>;
    const Harness = () => {
      api = usePanZoom({ minX: 0, minY: 0, maxX: 400, maxY: 300 });
      return <div ref={api.canvasRef} />;
    };
    render(<Harness />);
    const fitted = api.view;
    const press = (key: string) => {
      const e = { key, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn() };
      act(() => api.onKeyDown(e as unknown as KeyboardEvent));
      return e;
    };
    expect(fitted.k).toBeGreaterThan(1);
    expect(press('-').preventDefault).toHaveBeenCalled();
    expect(api.view.k).toBeLessThan(fitted.k);
    press('+');
    press('+');
    expect(api.view.k).toBeGreaterThan(fitted.k);
    press('0');
    expect(api.view).toEqual(fitted);
    expect(press('x').preventDefault).not.toHaveBeenCalled();
  });
});
