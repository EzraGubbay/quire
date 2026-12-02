'use client';

import { Pencil } from 'lucide-react';
import NextLink from 'next/link';
import type { ComponentType, ReactNode } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { type IndexViewModel, walkEntries } from '@/lib/index-entries';
import s from './indexes.module.css';
import { RecallProvider } from './recall';
import { TreeView } from './tree-view';

export interface IndexPickerItem {
  key: string;
  title: string;
  draft: boolean;
}

export interface ViewProps {
  view: IndexViewModel;
}

const Num = ({ n }: { n: number }) => <span dir="ltr">{n}</span>;

/** Lists entry titles with their lecture, never any body text, so it is safe with recall mode on. */
export function EntryOutline({ view }: ViewProps) {
  const entries = walkEntries(view.index);
  return (
    <ul className={s.outline} data-testid="index-outline">
      {entries.map((e) => (
        <li key={e.key} className={s.outlineItem} data-entry={e.key}>
          <span className={s.entryTitle} dir="auto">
            {e.title}
          </span>
          <span className={s.badge}>
            Lecture <Num n={e.unit} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Per-kind views. A kind without an entry falls back to the outline. */
const KIND_VIEWS: Partial<Record<IndexViewModel['index']['kind'], ComponentType<ViewProps>>> = {
  tree: TreeView,
};

function GateNote({ view, base }: { view: IndexViewModel; base: string }) {
  if (view.marker === null)
    return (
      <p className={s.note} data-testid="gate-note">
        Set how far you have learned on the <NextLink href={`${base}/lectures`}>Lectures tab</NextLink> to
        hide later material.
      </p>
    );
  if (view.hidden === 0) return null;
  return (
    <p className={s.note} data-testid="gate-note">
      <Num n={view.hidden} /> {view.hidden === 1 ? 'entry' : 'entries'} from lectures after{' '}
      <Num n={view.marker} /> {view.hidden === 1 ? 'is' : 'are'} hidden. They appear when you mark later
      lectures learned on the <NextLink href={`${base}/lectures`}>Lectures tab</NextLink>.
    </p>
  );
}

export function IndexesView({
  base,
  picker,
  view,
  actions,
}: {
  base: string;
  picker: IndexPickerItem[];
  view: IndexViewModel | null;
  /** Room for the editing controls later. */
  actions?: ReactNode;
}) {
  if (!view)
    return (
      <div className={s.wrap}>
        <div className={s.head}>
          <h1 className={s.title}>Indexes</h1>
        </div>
        <EmptyState title="No indexes yet">
          Indexes are drafted in chat. Ask Claude to create one for this course; it appears here as a draft.
        </EmptyState>
      </div>
    );
  const Kind = KIND_VIEWS[view.index.kind] ?? EntryOutline;
  const empty = walkEntries(view.index).length === 0;
  return (
    <div className={s.wrap}>
      <div className={s.head}>
        <h1 className={s.title}>Indexes</h1>
        {actions}
      </div>
      <nav aria-label="Indexes" className={s.picker}>
        {picker.map((i) => (
          <NextLink
            key={i.key}
            href={`${base}/indexes/${i.key}`}
            className={s.chip}
            aria-current={i.key === view.key ? 'page' : undefined}
          >
            <span dir="auto">{i.title}</span>
            {i.draft && <span className={s.srOnly}> (draft)</span>}
          </NextLink>
        ))}
      </nav>
      <div className={s.indexHead}>
        <h2 className={s.indexTitle} dir="auto">
          {view.title}
        </h2>
        {view.draft && (
          <span className={s.draft} data-testid="draft-badge">
            <Pencil size={12} aria-hidden="true" /> Draft
          </span>
        )}
      </div>
      <GateNote view={view} base={base} />
      {empty ? (
        <EmptyState title="Nothing to show yet">
          Nothing in this index is from lectures up to <Num n={view.marker ?? 0} /> yet.
        </EmptyState>
      ) : (
        <RecallProvider key={view.key}>
          <Kind view={view} />
        </RecallProvider>
      )}
    </div>
  );
}
