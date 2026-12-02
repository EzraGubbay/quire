'use client';

import { type ReactNode, useId } from 'react';
import { Segmented } from '@/components/ui/segmented';
import { relationKey } from '@/lib/index-entries';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { Reveal } from './recall';
import type { RelationType } from './relations-geometry';

export type RelationFilter = 'all' | RelationType;
type Relations = Extract<ViewProps['view']['index'], { kind: 'relations' }>['data']['relations'];

export const TYPE_TEXT: Record<RelationType, string> = {
  proved: 'Proved',
  open: 'Open',
  conditional: 'If … then',
};
const FILTERS: readonly RelationFilter[] = ['all', 'proved', 'open', 'conditional'];

export function matchesFilter(type: RelationType, filter: RelationFilter): boolean {
  return filter === 'all' || type === filter;
}

function ListItem({
  relation,
  view,
  selected,
  chip,
  onSelect,
}: {
  relation: Relations[number];
  view: ViewProps['view'];
  selected: boolean;
  chip: ReactNode;
  onSelect: (id: string) => void;
}) {
  const whyId = `${useId()}-why`;
  const key = relationKey(relation.id);
  const html = view.html[key];
  return (
    <li className={s.listItem} data-relation-item={relation.id}>
      <button
        type="button"
        className={s.relationButton}
        aria-pressed={selected}
        onClick={() => onSelect(relation.id)}
      >
        {chip} <IndexText text={relation.title} />
      </button>
      <div className={s.detailMeta}>
        <UnitBadge unit={relation.unit} />
        {relation.where && <WhereLink where={relation.where} href={view.hrefs[key]} />}
      </div>
      <Reveal entryKey={key} contentId={whyId} label="Show why" buttonClassName={s.control}>
        {() => (html !== undefined ? <EntryHtml html={html} /> : <p>{relation.why}</p>)}
      </Reveal>
    </li>
  );
}

/** The relations as a list with a type filter. Keyboard and screen-reader users get every relation here. */
export function RelationList({
  view,
  relations,
  filter,
  onFilter,
  selectedId,
  onSelect,
  chip,
}: {
  view: ViewProps['view'];
  relations: Relations;
  filter: RelationFilter;
  onFilter: (filter: RelationFilter) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  chip: (type: RelationType) => ReactNode;
}) {
  const count = (f: RelationFilter) => relations.filter((r) => matchesFilter(r.type, f)).length;
  const shown = relations.filter((r) => matchesFilter(r.type, filter));
  return (
    <section className={s.relationList} aria-label="Relations" data-testid="relation-list">
      <Segmented<RelationFilter>
        aria-label="Filter relations by type"
        size="sm"
        value={filter}
        options={FILTERS.map((f) => ({
          value: f,
          label: (
            <>
              {f === 'all' ? 'All' : TYPE_TEXT[f]}{' '}
              <span dir="ltr" data-testid={`count-${f}`}>
                {count(f)}
              </span>
            </>
          ),
        }))}
        onChange={onFilter}
      />
      {shown.length === 0 ? (
        <p className={s.hint}>No relations of this type.</p>
      ) : (
        <ul className={s.items}>
          {shown.map((r) => (
            <ListItem
              key={r.id}
              relation={r}
              view={view}
              selected={selectedId === r.id}
              chip={chip(r.type)}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
