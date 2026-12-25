'use client';

import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { IndexText } from './index-text';
import s from './indexes.module.css';
import { type Box, bounds, type Direction, nextNodeInDirection } from './relations-geometry';
import { usePanZoom } from './use-pan-zoom';

const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/**
 * The pannable map shared by the graph and relation views: zoom controls, a transformed world with an aria-hidden
 * SVG for lines, one HTML button per node, and arrow-key movement between nodes. `boxes[i]` is the box of `nodes[i]`.
 */
export function IndexMap({
  nodes,
  boxes,
  label,
  help,
  selectedNode,
  onSelectNode,
  lines,
  children,
}: {
  nodes: { id: string; label: string; sub?: string }[];
  boxes: Box[];
  label: string;
  /** Extra sentence for the screen-reader instructions. */
  help?: string;
  selectedNode: string | null;
  /** `null` clears the whole selection (Escape). */
  onSelectNode: (id: string | null) => void;
  lines: ReactNode;
  /** Badges or chips drawn over the nodes. */
  children: ReactNode;
}) {
  const content = useMemo(() => bounds(boxes), [boxes]);
  const pz = usePanZoom(content);
  const [focusId, setFocusId] = useState<string | null>(null);
  const nodeEls = useRef(new Map<string, HTMLButtonElement>());
  const helpId = useId();
  // Roving tabindex: one node is the tab stop; it falls back to the first node if the focused one was gated away.
  const tabStop = focusId && nodes.some((n) => n.id === focusId) ? focusId : (nodes[0]?.id ?? null);

  const select = (id: string) => {
    setFocusId(id);
    onSelectNode(id);
  };
  const moveTo = (id: string) => {
    select(id);
    const box = boxes.find((b) => b.id === id);
    if (box) pz.reveal(box);
    nodeEls.current.get(id)?.focus({ preventScroll: true });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = (e.target as HTMLElement).closest<HTMLElement>('[data-node-id]')?.dataset.nodeId;
    const dir = ARROWS[e.key];
    if (dir && from && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const to = nextNodeInDirection(boxes, from, dir);
      if (to) moveTo(to);
    } else if (e.key === 'Escape') {
      onSelectNode(null);
    } else {
      pz.onKeyDown(e);
    }
  };

  return (
    <>
      <p id={helpId} className={s.srOnly}>
        Use the arrow keys to move between nodes, Enter to open one, Escape to clear the selection, and plus,
        minus and 0 to zoom in, zoom out and fit the map.{help && ` ${help}`}
      </p>
      <div className={s.mapControls}>
        <button type="button" className={s.control} aria-label="Zoom in" onClick={pz.zoomIn}>
          <ZoomIn size={14} aria-hidden="true" />
        </button>
        <button type="button" className={s.control} aria-label="Zoom out" onClick={pz.zoomOut}>
          <ZoomOut size={14} aria-hidden="true" />
        </button>
        <button type="button" className={s.control} aria-label="Fit map to view" onClick={pz.refit}>
          <Maximize2 size={14} aria-hidden="true" />
        </button>
        <span dir="ltr" className={s.zoomLevel} data-testid="zoom-level">
          {Math.round(pz.view.k * 100)}%
        </span>
      </div>
      <div
        ref={pz.canvasRef}
        className={s.canvas}
        role="group"
        aria-label={label}
        aria-describedby={helpId}
        onKeyDown={onKeyDown}
        {...pz.pointerHandlers}
      >
        <div
          className={s.world}
          style={{ transform: `translate(${pz.view.tx}px, ${pz.view.ty}px) scale(${pz.view.k})` }}
        >
          <svg className={s.lines} aria-hidden="true" focusable="false">
            {lines}
          </svg>
          {nodes.map((n, i) => {
            const b = boxes[i];
            if (!b) return null;
            return (
              <button
                key={n.id}
                type="button"
                ref={(el) => {
                  if (el) nodeEls.current.set(n.id, el);
                  else nodeEls.current.delete(n.id);
                }}
                className={s.mapNode}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                tabIndex={n.id === tabStop ? 0 : -1}
                aria-pressed={selectedNode === n.id}
                data-node-id={n.id}
                onFocus={() => setFocusId(n.id)}
                onClick={() => select(n.id)}
              >
                <IndexText text={n.label} className={s.nodeLabel} />
                {n.sub && <IndexText text={n.sub} className={s.nodeSub} />}
              </button>
            );
          })}
          {children}
        </div>
      </div>
    </>
  );
}
