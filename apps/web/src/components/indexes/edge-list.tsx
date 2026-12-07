'use client';

import { useId } from 'react';
import { edgeKey } from '@/lib/index-entries';
import { EditEntryButton } from './edit-button';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { Reveal } from './recall';

type GraphIndex = Extract<ViewProps['view']['index'], { kind: 'graph' }>;

function EdgeItem({
  entryKey,
  edge,
  fromLabel,
  toLabel,
  view,
}: {
  entryKey: string;
  edge: GraphIndex['data']['edges'][number];
  fromLabel: string;
  toLabel: string;
  view: ViewProps['view'];
}) {
  const ideaId = `${useId()}-idea`;
  const html = view.html[entryKey];
  return (
    <li className={s.listItem} data-edge={entryKey}>
      <span role="group" aria-label={`${fromLabel} to ${toLabel}`} dir="auto">
        <IndexText text={fromLabel} /> <span>→</span> <IndexText text={toLabel} />
      </span>
      <div className={s.detailMeta}>
        <UnitBadge unit={edge.unit} />
        {edge.where && <WhereLink where={edge.where} href={view.hrefs[entryKey]} />}
        <EditEntryButton entryKey={entryKey} label={`connection ${fromLabel} to ${toLabel}`} />
      </div>
      {/* The label is the idea to recall, so it and the body share one reveal and never reach the DOM before it. */}
      <Reveal entryKey={entryKey} contentId={ideaId} label="Show idea" buttonClassName={s.control}>
        {() => (
          <>
            <p>
              <IndexText text={edge.label} />
            </p>
            {edge.body ? html !== undefined ? <EntryHtml html={html} /> : <p>{edge.body}</p> : null}
          </>
        )}
      </Reveal>
    </li>
  );
}

/** Every visible edge as "A → B". Keyboard and screen-reader users get the whole graph here. */
export function EdgeList({ view }: ViewProps) {
  const { index } = view;
  if (index.kind !== 'graph') return null;
  const labels = new Map(index.data.nodes.map((n) => [n.id, n.label]));
  const seen = new Map<string, number>();
  return (
    <ul className={s.outline} data-testid="graph-edges" aria-label="Connections">
      {index.data.edges.map((e) => {
        // Same counting as the entry walker: nth within (from, to, unit).
        const group = JSON.stringify([e.from, e.to, e.unit]);
        const nth = seen.get(group) ?? 0;
        seen.set(group, nth + 1);
        const key = edgeKey(e.from, e.to, e.unit, nth);
        return (
          <EdgeItem
            key={key}
            entryKey={key}
            edge={e}
            fromLabel={labels.get(e.from) ?? e.from}
            toLabel={labels.get(e.to) ?? e.to}
            view={view}
          />
        );
      })}
    </ul>
  );
}
