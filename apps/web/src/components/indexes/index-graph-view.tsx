'use client';

import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { edgeKey } from '@/lib/index-entries';
import { EdgeList } from './edge-list';
import { EditEntryButton } from './edit-button';
import { edgeShapes } from './graph-geometry';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { Reveal, useRecall } from './recall';
import { bounds, type Direction, nextNodeInDirection, nodeBox } from './relations-geometry';
import { usePanZoom } from './use-pan-zoom';

type GraphIndex = Extract<ViewProps['view']['index'], { kind: 'graph' }>;
type GraphNode = GraphIndex['data']['nodes'][number];
type GraphEdge = GraphIndex['data']['edges'][number];
type Selection = { kind: 'node' | 'edge'; id: string } | null;

const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

interface KeyedEdge {
  id: string;
  edge: GraphEdge;
}

function GraphDetail({
  view,
  nodes,
  edges,
  selection,
  onSelect,
}: {
  view: ViewProps['view'];
  nodes: GraphNode[];
  edges: KeyedEdge[];
  selection: Selection;
  onSelect: (sel: Selection) => void;
}) {
  const bodyId = `${useId()}-detail`;
  const labelOf = new Map(nodes.map((n) => [n.id, n.label]));
  const node = selection?.kind === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
  const keyed = selection?.kind === 'edge' ? edges.find((e) => e.id === selection.id) : undefined;
  let content: ReactNode = <p className={s.hint}>Select a node or an arrow to see its details.</p>;
  if (node) {
    const key = `g:${node.id}`;
    const html = view.html[key];
    // Buttons name the node at the other end, never the edge label, so they are safe with recall on.
    const incoming = edges.filter((e) => e.edge.to === node.id);
    const outgoing = edges.filter((e) => e.edge.from === node.id);
    const list = (title: string, items: KeyedEdge[], prefix: string, other: (e: GraphEdge) => string) => (
      <>
        <h4 className={s.sectionTitle}>{title}</h4>
        {items.length === 0 ? (
          <p className={s.hint}>None.</p>
        ) : (
          <ul className={s.items}>
            {items.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  className={s.relationButton}
                  onClick={() => onSelect({ kind: 'edge', id: e.id })}
                >
                  <span>{prefix}</span> <IndexText text={labelOf.get(other(e.edge)) ?? other(e.edge)} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </>
    );
    content = (
      <>
        <h3 className={s.detailTitle}>
          <IndexText text={node.label} />
        </h3>
        <div className={s.detailMeta}>
          <UnitBadge unit={node.unit} />
          {node.where && <WhereLink where={node.where} href={view.hrefs[key]} />}
          <EditEntryButton entryKey={key} label={node.label} />
        </div>
        {node.body && (
          <Reveal entryKey={key} contentId={bodyId} label="Show note" buttonClassName={s.control}>
            {() => (html !== undefined ? <EntryHtml html={html} /> : <p>{node.body}</p>)}
          </Reveal>
        )}
        {list('Reduced from', incoming, 'Reduced from', (e) => e.from)}
        {list('Used for', outgoing, 'Used for', (e) => e.to)}
      </>
    );
  } else if (keyed) {
    const { id, edge } = keyed;
    const html = view.html[id];
    const from = labelOf.get(edge.from) ?? edge.from;
    const to = labelOf.get(edge.to) ?? edge.to;
    content = (
      <>
        <h3 className={s.detailTitle}>
          <IndexText text={from} /> <span aria-hidden="true">→</span> <span className={s.srOnly}>to</span>{' '}
          <IndexText text={to} />
        </h3>
        <div className={s.detailMeta}>
          <UnitBadge unit={edge.unit} />
          {edge.where && <WhereLink where={edge.where} href={view.hrefs[id]} />}
          <EditEntryButton entryKey={id} label={`connection ${from} to ${to}`} />
        </div>
        <Reveal entryKey={id} contentId={bodyId} label="Show idea" buttonClassName={s.control}>
          {() => (
            <>
              <p>
                <IndexText text={edge.label} />
              </p>
              {edge.body ? html !== undefined ? <EntryHtml html={html} /> : <p>{edge.body}</p> : null}
            </>
          )}
        </Reveal>
        <h4 className={s.sectionTitle}>Nodes</h4>
        <ul className={s.items}>
          {[edge.from, edge.to].map((nid) => (
            <li key={nid}>
              <button
                type="button"
                className={s.relationButton}
                onClick={() => onSelect({ kind: 'node', id: nid })}
              >
                <IndexText text={labelOf.get(nid) ?? nid} />
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <aside className={s.detail} aria-live="polite" aria-label="Details" data-testid="graph-detail">
      {content}
    </aside>
  );
}

/**
 * The graph index: a map of the nodes at their server-computed positions (x,y is the top-left corner) with an arrow
 * per edge and a label chip on it, a detail panel, and the edge list below. Structure follows the relation map: a
 * transformed world holding an aria-hidden SVG for arrows and absolutely positioned HTML nodes and chips. With recall
 * on, a chip shows "?" and its label stays out of the DOM until revealed. Colour carries no meaning.
 */
export function GraphView({ view }: ViewProps) {
  const { index } = view;
  const nodes = useMemo(() => (index.kind === 'graph' ? index.data.nodes : []), [index]);
  const rawEdges = useMemo(() => (index.kind === 'graph' ? index.data.edges : []), [index]);
  const edges = useMemo<KeyedEdge[]>(() => {
    // Same counting as the entry walker: nth within (from, to, unit).
    const seen = new Map<string, number>();
    return rawEdges.map((e) => {
      const group = JSON.stringify([e.from, e.to, e.unit]);
      const nth = seen.get(group) ?? 0;
      seen.set(group, nth + 1);
      return { id: edgeKey(e.from, e.to, e.unit, nth), edge: e };
    });
  }, [rawEdges]);
  const boxes = useMemo(() => nodes.map((n) => nodeBox({ ...n, x: n.x ?? 0, y: n.y ?? 0 })), [nodes]);
  const shapes = useMemo(
    () =>
      edgeShapes(
        boxes,
        edges.map((e) => ({ id: e.id, from: e.edge.from, to: e.edge.to })),
      ),
    [boxes, edges],
  );
  const content = useMemo(() => bounds(boxes), [boxes]);
  const pz = usePanZoom(content);
  const recall = useRecall();
  const [selection, setSelection] = useState<Selection>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const nodeEls = useRef(new Map<string, HTMLButtonElement>());
  const helpId = useId();
  const markerId = `${useId().replace(/:/g, '')}-arrow`;
  if (index.kind !== 'graph') return null;

  const labelOf = new Map(nodes.map((n) => [n.id, n.label]));
  const byId = new Map(edges.map((e) => [e.id, e.edge]));
  // Roving tabindex: one node is the tab stop; it falls back to the first node if the focused one was gated away.
  const tabStop = focusId && nodes.some((n) => n.id === focusId) ? focusId : (nodes[0]?.id ?? null);

  const moveTo = (id: string) => {
    setFocusId(id);
    setSelection({ kind: 'node', id });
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
      setSelection(null);
    } else {
      pz.onKeyDown(e);
    }
  };

  return (
    <div data-testid="index-graph">
      <div className={s.mapLayout} data-testid="graph-map">
        <div className={s.mapColumn}>
          <p id={helpId} className={s.srOnly}>
            Use the arrow keys to move between nodes, Enter to open one, Escape to clear the selection, and
            plus, minus and 0 to zoom in, zoom out and fit the map. Arrows between nodes are listed under
            Connections.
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
            aria-label={`Graph map, ${nodes.length} nodes, ${edges.length} connections`}
            aria-describedby={helpId}
            onKeyDown={onKeyDown}
            {...pz.pointerHandlers}
          >
            <div
              className={s.world}
              style={{ transform: `translate(${pz.view.tx}px, ${pz.view.ty}px) scale(${pz.view.k})` }}
            >
              <svg className={s.lines} aria-hidden="true" focusable="false">
                <defs>
                  <marker
                    id={markerId}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="10"
                    markerHeight="10"
                    markerUnits="userSpaceOnUse"
                    orient="auto"
                  >
                    <path d="M0 0L10 5L0 10z" className={s.arrowHead} />
                  </marker>
                </defs>
                {shapes.map((sh) => (
                  <path
                    key={sh.id}
                    d={sh.path}
                    fill="none"
                    markerEnd={`url(#${markerId})`}
                    className={
                      selection?.kind === 'edge' && selection.id === sh.id ? s.lineSelected : undefined
                    }
                    data-edge={sh.id}
                  />
                ))}
              </svg>
              {nodes.map((n, i) => {
                const b = boxes[i];
                if (!b) return null;
                const selected = selection?.kind === 'node' && selection.id === n.id;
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
                    aria-pressed={selected}
                    data-node-id={n.id}
                    onFocus={() => setFocusId(n.id)}
                    onClick={() => {
                      setFocusId(n.id);
                      setSelection({ kind: 'node', id: n.id });
                    }}
                  >
                    <IndexText text={n.label} className={s.nodeLabel} />
                  </button>
                );
              })}
              {shapes.map((sh) => {
                const edge = byId.get(sh.id);
                if (!edge) return null;
                const selected = selection?.kind === 'edge' && selection.id === sh.id;
                const shown = recall.isShown(sh.id);
                const ends = `${labelOf.get(edge.from) ?? edge.from} → ${labelOf.get(edge.to) ?? edge.to}`;
                return (
                  <button
                    key={sh.id}
                    type="button"
                    tabIndex={-1}
                    className={s.edgeChip}
                    style={{ left: sh.label.x, top: sh.label.y }}
                    // With recall on the label never reaches the DOM or an attribute until it is revealed.
                    aria-label={shown ? `${edge.label}, ${ends}` : `Show the idea for ${ends}`}
                    aria-pressed={selected}
                    data-edge-chip={sh.id}
                    onClick={() => {
                      setSelection({ kind: 'edge', id: sh.id });
                      if (!shown) recall.toggle(sh.id);
                    }}
                  >
                    {shown ? <IndexText text={edge.label} /> : '?'}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <GraphDetail view={view} nodes={nodes} edges={edges} selection={selection} onSelect={setSelection} />
      </div>
      <EdgeList view={view} />
    </div>
  );
}
