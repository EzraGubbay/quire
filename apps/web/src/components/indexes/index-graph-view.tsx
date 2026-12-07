'use client';

import { useId } from 'react';
import { EdgeList } from './edge-list';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { Reveal } from './recall';

type GraphNode = Extract<ViewProps['view']['index'], { kind: 'graph' }>['data']['nodes'][number];

function NodeItem({ node, view }: { node: GraphNode; view: ViewProps['view'] }) {
  const bodyId = `${useId()}-body`;
  const key = `g:${node.id}`;
  const html = view.html[key];
  return (
    <li className={s.listItem} data-node={node.id}>
      <IndexText text={node.label} />
      <div className={s.detailMeta}>
        <UnitBadge unit={node.unit} />
        {node.where && <WhereLink where={node.where} href={view.hrefs[key]} />}
      </div>
      {node.body ? (
        <Reveal entryKey={key} contentId={bodyId} label="Show note" buttonClassName={s.control}>
          {() => (html !== undefined ? <EntryHtml html={html} /> : <p>{node.body}</p>)}
        </Reveal>
      ) : null}
    </li>
  );
}

/**
 * The graph index. For now it is the nodes and the edge list; the map that draws them lands on top of this.
 * Node labels are always visible; edge labels and bodies wait behind "Show idea" while recall is on.
 */
export function GraphView({ view }: ViewProps) {
  if (view.index.kind !== 'graph') return null;
  return (
    <div data-testid="index-graph">
      <ul className={s.outline} aria-label="Concepts">
        {view.index.data.nodes.map((n) => (
          <NodeItem key={n.id} node={n} view={view} />
        ))}
      </ul>
      <EdgeList view={view} />
    </div>
  );
}
