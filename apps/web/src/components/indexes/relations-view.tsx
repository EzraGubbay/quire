'use client';

import { ArrowRight, Check, CircleHelp, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { relationKey, relNodeKey } from '@/lib/index-entries';
import { EditEntryButton } from './edit-button';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { Reveal } from './recall';
import { matchesFilter, type RelationFilter, RelationList, TYPE_TEXT } from './relation-list';
import {
  bounds,
  type Direction,
  nextNodeInDirection,
  nodeBox,
  type RelationType,
  relationShapes,
} from './relations-geometry';
import { usePanZoom } from './use-pan-zoom';

type RelationsIndex = Extract<ViewProps['view']['index'], { kind: 'relations' }>;
type RelNode = RelationsIndex['data']['nodes'][number];
type Relation = RelationsIndex['data']['relations'][number];
type Selection = { kind: 'node' | 'relation'; id: string } | null;

const TYPE_ICON: Record<RelationType, typeof Check> = {
  proved: Check,
  open: CircleHelp,
  conditional: ArrowRight,
};
const LINE_CLASS: Record<RelationType, string> = {
  proved: s.lineProved ?? '',
  open: s.lineOpen ?? '',
  conditional: s.lineConditional ?? '',
};
const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/** Type chip with an icon and text, so the type never relies on colour. */
function TypeChip({ type }: { type: RelationType }) {
  const Icon = TYPE_ICON[type];
  return (
    <span className={s.typeChip} data-type={type}>
      <Icon size={12} aria-hidden="true" /> {TYPE_TEXT[type]}
    </span>
  );
}

function DetailPanel({
  view,
  nodes,
  relations,
  selection,
  onSelect,
}: {
  view: ViewProps['view'];
  nodes: RelNode[];
  relations: Relation[];
  selection: Selection;
  onSelect: (sel: Selection) => void;
}) {
  const bodyId = `${useId()}-detail`;
  const node = selection?.kind === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
  const relation = selection?.kind === 'relation' ? relations.find((r) => r.id === selection.id) : undefined;
  let content: ReactNode = <p className={s.hint}>Select a node or a relation to see its details.</p>;
  if (node) {
    const key = relNodeKey(node.id);
    const html = view.html[key];
    const mine = relations.filter((r) => r.nodes.includes(node.id));
    content = (
      <>
        <h3 className={s.detailTitle}>
          <IndexText text={node.label} />
        </h3>
        {node.sub && <IndexText text={node.sub} className={s.unitSub} />}
        <div className={s.detailMeta}>
          <UnitBadge unit={node.unit} />
          {node.where && <WhereLink where={node.where} href={view.hrefs[key]} />}
          <EditEntryButton entryKey={key} label={node.label} />
        </div>
        {node.body && (
          <Reveal entryKey={key} contentId={bodyId} label="Show details" buttonClassName={s.control}>
            {() => (html !== undefined ? <EntryHtml html={html} /> : <p>{node.body}</p>)}
          </Reveal>
        )}
        <h4 className={s.sectionTitle}>Relations of this node</h4>
        {mine.length === 0 ? (
          <p className={s.hint}>None yet.</p>
        ) : (
          <ul className={s.items}>
            {mine.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className={s.relationButton}
                  onClick={() => onSelect({ kind: 'relation', id: r.id })}
                >
                  <TypeChip type={r.type} /> <IndexText text={r.title} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  } else if (relation) {
    const key = relationKey(relation.id);
    const html = view.html[key];
    content = (
      <>
        <h3 className={s.detailTitle}>
          <IndexText text={relation.title} />
        </h3>
        <div className={s.detailMeta}>
          <TypeChip type={relation.type} />
          <UnitBadge unit={relation.unit} />
          {relation.where && <WhereLink where={relation.where} href={view.hrefs[key]} />}
          <EditEntryButton entryKey={key} label={relation.title} />
        </div>
        <Reveal entryKey={key} contentId={bodyId} label="Show why" buttonClassName={s.control}>
          {() => (html !== undefined ? <EntryHtml html={html} /> : <p>{relation.why}</p>)}
        </Reveal>
        <h4 className={s.sectionTitle}>Nodes</h4>
        <ul className={s.items}>
          {relation.nodes.map((id) => {
            const n = nodes.find((x) => x.id === id);
            return n ? (
              <li key={id}>
                <button
                  type="button"
                  className={s.relationButton}
                  onClick={() => onSelect({ kind: 'node', id })}
                >
                  <IndexText text={n.label} />
                </button>
              </li>
            ) : null;
          })}
        </ul>
      </>
    );
  }
  return (
    <aside className={s.detail} aria-live="polite" aria-label="Details" data-testid="relation-detail">
      {content}
    </aside>
  );
}

/**
 * The relation map: nodes at their stored positions (x,y is the top-left corner), lines and badges for relations,
 * and a detail panel. Structure follows the mind map: a transformed world holding an aria-hidden SVG for lines and
 * absolutely positioned HTML nodes. Answers (node body, relation why) live only in the detail panel, behind recall.
 */
export function RelationsView({ view }: ViewProps) {
  const { index } = view;
  const nodes = index.kind === 'relations' ? index.data.nodes : [];
  const relations = index.kind === 'relations' ? index.data.relations : [];
  const boxes = useMemo(() => nodes.map(nodeBox), [nodes]);
  const [filter, setFilter] = useState<RelationFilter>('all');
  const shapes = useMemo(
    () => relationShapes(nodes, relations).filter((sh) => matchesFilter(sh.type, filter)),
    [nodes, relations, filter],
  );
  const content = useMemo(() => bounds(boxes), [boxes]);
  const pz = usePanZoom(content);
  const [selected, setSelection] = useState<Selection>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const nodeEls = useRef(new Map<string, HTMLButtonElement>());
  const helpId = useId();
  if (index.kind !== 'relations') return null;

  // Roving tabindex: one node is the tab stop; it falls back to the first node if the focused one was gated away.
  const tabStop = focusId && nodes.some((n) => n.id === focusId) ? focusId : (nodes[0]?.id ?? null);
  // A relation hidden by the filter cannot stay selected.
  const selection =
    selected?.kind === 'relation' && !shapes.some((sh) => sh.id === selected.id) ? null : selected;
  const typeOf = new Map(relations.map((r) => [r.id, r.type]));
  const titleOf = new Map(relations.map((r) => [r.id, r.title]));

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
    <div className={s.mapLayout} data-testid="relation-map">
      <div className={s.mapColumn}>
        <p id={helpId} className={s.srOnly}>
          Use the arrow keys to move between nodes, Enter to open one, Escape to clear the selection, and
          plus, minus and 0 to zoom in, zoom out and fit the map.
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
          aria-label={`Relation map, ${nodes.length} nodes, ${relations.length} relations`}
          aria-describedby={helpId}
          onKeyDown={onKeyDown}
          {...pz.pointerHandlers}
        >
          <div
            className={s.world}
            style={{ transform: `translate(${pz.view.tx}px, ${pz.view.ty}px) scale(${pz.view.k})` }}
          >
            <svg className={s.lines} aria-hidden="true" focusable="false">
              {shapes.flatMap((sh) =>
                sh.paths.map((d, i) => (
                  <path
                    // biome-ignore lint/suspicious/noArrayIndexKey: spokes of one hub have no id of their own
                    key={`${sh.id}:${i}`}
                    d={d}
                    fill="none"
                    className={`${LINE_CLASS[sh.type]} ${selection?.kind === 'relation' && selection.id === sh.id ? s.lineSelected : ''}`}
                    data-type={sh.type}
                    data-relation={sh.id}
                  />
                )),
              )}
            </svg>
            {nodes.map((n) => {
              const b = nodeBox(n);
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
                  {n.sub && <IndexText text={n.sub} className={s.nodeSub} />}
                </button>
              );
            })}
            {shapes.map((sh) => {
              const Icon = TYPE_ICON[sh.type];
              const selected = selection?.kind === 'relation' && selection.id === sh.id;
              return (
                <button
                  key={sh.id}
                  type="button"
                  tabIndex={-1}
                  className={s.badgeButton}
                  style={{ left: sh.badge.x, top: sh.badge.y }}
                  aria-label={`${TYPE_TEXT[typeOf.get(sh.id) ?? sh.type]} relation: ${titleOf.get(sh.id) ?? ''}`}
                  aria-pressed={selected}
                  data-type={sh.type}
                  data-relation-badge={sh.id}
                  onClick={() => setSelection({ kind: 'relation', id: sh.id })}
                >
                  <Icon size={12} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </div>
        <RelationList
          view={view}
          relations={relations}
          filter={filter}
          onFilter={setFilter}
          selectedId={selection?.kind === 'relation' ? selection.id : null}
          onSelect={(id) => setSelection({ kind: 'relation', id })}
          chip={(type) => <TypeChip type={type} />}
        />
      </div>
      <DetailPanel
        view={view}
        nodes={nodes}
        relations={relations}
        selection={selection}
        onSelect={setSelection}
      />
    </div>
  );
}
