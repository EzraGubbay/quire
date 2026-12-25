'use client';

import { ArrowRight, Check, CircleHelp } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { relationKey, relNodeKey } from '@/lib/index-entries';
import { EditEntryButton } from './edit-button';
import { IndexMap } from './index-map';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { Reveal } from './recall';
import { matchesFilter, type RelationFilter, RelationList, TYPE_TEXT } from './relation-list';
import { nodeBox, type RelationType, relationShapes } from './relations-geometry';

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
  const [selected, setSelection] = useState<Selection>(null);
  if (index.kind !== 'relations') return null;

  // A relation hidden by the filter cannot stay selected.
  const selection =
    selected?.kind === 'relation' && !shapes.some((sh) => sh.id === selected.id) ? null : selected;
  const typeOf = new Map(relations.map((r) => [r.id, r.type]));
  const titleOf = new Map(relations.map((r) => [r.id, r.title]));

  return (
    <div className={s.mapLayout} data-testid="relation-map">
      <div className={s.mapColumn}>
        <IndexMap
          nodes={nodes}
          boxes={boxes}
          label={`Relation map, ${nodes.length} nodes, ${relations.length} relations`}
          selectedNode={selection?.kind === 'node' ? selection.id : null}
          onSelectNode={(id) => setSelection(id === null ? null : { kind: 'node', id })}
          lines={shapes.flatMap((sh) =>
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
        >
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
        </IndexMap>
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
