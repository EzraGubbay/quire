'use client';

// Pan and zoom for index maps, following the mind map's pointer pattern: drag the background to pan, pinch with two
// pointers, Ctrl or Cmd with the wheel to zoom (a plain wheel scrolls the page), and +, - and 0 from the keyboard.
// The view fits the content on mount and on resize until the user pans or zooms.
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { type Bounds, type Box, clampK, fitView, type Size, type View } from './relations-geometry';

const ZOOM_STEP = 1.25;

/** Zoom to `k` (clamped) keeping the screen point (cx, cy) fixed. */
export function zoomAt(view: View, k: number, cx: number, cy: number): View {
  const next = clampK(k);
  return { k: next, tx: cx - ((cx - view.tx) * next) / view.k, ty: cy - ((cy - view.ty) * next) / view.k };
}

/** Pan by the least amount that brings `box` (world coordinates) inside the view, with `margin` px to spare. */
export function ensureVisible(view: View, box: Box, size: Size, margin = 16): View {
  const shift = (start: number, len: number, t: number, extent: number) => {
    const lo = start * view.k + t;
    const hi = (start + len) * view.k + t;
    if (hi - lo > extent - 2 * margin) return t + (extent - (lo + hi)) / 2; // too big to fit: centre it
    if (lo < margin) return t + (margin - lo);
    if (hi > extent - margin) return t - (hi - (extent - margin));
    return t;
  };
  return { k: view.k, tx: shift(box.x, box.w, view.tx, size.w), ty: shift(box.y, box.h, view.ty, size.h) };
}

export function usePanZoom(content: Bounds | null) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ k: 1, tx: 0, ty: 0 });
  const touched = useRef(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pan = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const pinch = useRef<{ dist: number; k: number; cx: number; cy: number } | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const measure = useCallback(() => {
    const r = canvasRef.current?.getBoundingClientRect();
    if (r) setSize((p) => (p.w === r.width && p.h === r.height ? p : { w: r.width, h: r.height }));
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const minX = content?.minX;
  const minY = content?.minY;
  const maxX = content?.maxX;
  const maxY = content?.maxY;
  useEffect(() => {
    if (touched.current || size.w <= 0) return;
    const b =
      minX === undefined || minY === undefined || maxX === undefined || maxY === undefined
        ? null
        : { minX, minY, maxX, maxY };
    setView(fitView(b, size));
  }, [size, minX, minY, maxX, maxY]);

  const zoomBy = useCallback((factor: number) => {
    touched.current = true;
    const { w, h } = sizeRef.current;
    setView((v) => zoomAt(v, v.k * factor, w / 2, h / 2));
  }, []);
  const zoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy]);
  const zoomOut = useCallback(() => zoomBy(1 / ZOOM_STEP), [zoomBy]);
  const refit = useCallback(() => {
    touched.current = false;
    const b =
      minX === undefined || minY === undefined || maxX === undefined || maxY === undefined
        ? null
        : { minX, minY, maxX, maxY };
    setView(fitView(b, sizeRef.current));
  }, [minX, minY, maxX, maxY]);
  const reveal = useCallback((box: Box) => setView((v) => ensureVisible(v, box, sizeRef.current)), []);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomIn();
    else if (e.key === '-' || e.key === '_') zoomOut();
    else if (e.key === '0') refit();
    else return;
    e.preventDefault();
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest('button')) return; // nodes and badges handle their own clicks
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      pan.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) {
        pinch.current = {
          dist: Math.hypot(a.x - b.x, a.y - b.y),
          k: view.k,
          cx: (a.x + b.x) / 2,
          cy: (a.y + b.y) / 2,
        };
        pan.current = null;
      }
    }
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const rect = canvasRef.current?.getBoundingClientRect();
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const start = pinch.current;
      const k = (start.k * Math.hypot(a.x - b.x, a.y - b.y)) / (start.dist || 1);
      touched.current = true;
      setView((v) => zoomAt(v, k, start.cx - (rect?.left ?? 0), start.cy - (rect?.top ?? 0)));
    } else if (pan.current) {
      const p = pan.current;
      touched.current = true;
      setView((v) => ({ ...v, tx: p.tx + (e.clientX - p.x), ty: p.ty + (e.clientY - p.y) }));
    }
  };
  const onPointerEnd = (e: ReactPointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) pan.current = null;
  };

  // Ctrl or Cmd with the wheel (a trackpad pinch sends ctrlKey) zooms at the pointer. It needs a non-passive
  // listener to call preventDefault; a plain wheel is left alone so the page still scrolls.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      touched.current = true;
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.0015);
      setView((v) => zoomAt(v, v.k * factor, e.clientX - rect.left, e.clientY - rect.top));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return {
    canvasRef,
    view,
    zoomIn,
    zoomOut,
    refit,
    reveal,
    onKeyDown,
    pointerHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
    },
  };
}
