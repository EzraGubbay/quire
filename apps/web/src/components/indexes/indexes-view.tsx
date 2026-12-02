'use client';

import { gateIndex, shownThrough } from '@quire/shared';
import { Eye, EyeOff, Pencil } from 'lucide-react';
import NextLink from 'next/link';
import { type ComponentType, type ReactNode, useId, useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { type IndexViewModel, indexUnits, walkEntries } from '@/lib/index-entries';
import { CardsView } from './cards-view';
import { IndexEditBar } from './edit-bar';
import { EditEntryButton } from './edit-button';
import { EditProvider } from './edit-context';
import { EntryEditorHost } from './entry-editor';
import { GraphView } from './index-graph-view';
import s from './indexes.module.css';
import { MatrixView } from './matrix-view';
import { RecallProvider, useRecall } from './recall';
import { RelationsView } from './relations-view';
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
  relations: RelationsView,
  graph: GraphView,
  cards: CardsView,
  matrix: MatrixView,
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

/**
 * The viewer-only "show through lecture" choice and the recall toggle. The select offers only the units that the
 * server already let through, so it can narrow the view but never widen it past the marker.
 */
function Controls({
  units,
  through,
  onThrough,
}: {
  units: number[];
  through: number | null;
  onThrough: (n: number | null) => void;
}) {
  const { on, setOn, hideAll, anyOpen } = useRecall();
  const selectId = useId();
  return (
    <div className={s.controls}>
      <div className={s.field}>
        <label htmlFor={selectId}>Show through lecture</label>
        <select
          id={selectId}
          className={s.select}
          value={through === null ? '' : String(through)}
          onChange={(e) => onThrough(e.target.value === '' ? null : Number(e.target.value))}
        >
          <option value="">Everything learned</option>
          {units.map((n) => (
            <option key={n} value={n}>
              Lecture {n}
            </option>
          ))}
        </select>
      </div>
      <button type="button" className={s.control} aria-pressed={on} onClick={() => setOn(!on)}>
        {on ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />} Recall mode:{' '}
        {on ? 'on' : 'off'}
      </button>
      {on && anyOpen && (
        <button type="button" className={s.control} onClick={hideAll}>
          Hide all again
        </button>
      )}
      <p className={s.hint}>
        {on
          ? 'Answers stay hidden until you open them, so you can test yourself first.'
          : 'Recall mode is off: every answer is shown.'}
      </p>
    </div>
  );
}

/** Everything under the gate note: controls, then the kind's view of the (possibly narrowed) index. */
function IndexBody({ view }: { view: IndexViewModel }) {
  const [viewer, setViewer] = useState<number | null>(null);
  const through = shownThrough(view.marker, viewer);
  const shown = useMemo<IndexViewModel>(() => {
    if (viewer === null) return view;
    const { index } = gateIndex(view.index, through);
    return { ...view, index, units: indexUnits(index) };
  }, [view, viewer, through]);
  const Kind = KIND_VIEWS[view.index.kind] ?? EntryOutline;
  const empty = walkEntries(shown.index).length === 0;
  return (
    <>
      {view.units.length > 0 && <Controls units={view.units} through={viewer} onThrough={setViewer} />}
      {viewer !== null && (
        <p className={s.note} data-testid="narrow-note">
          Showing lectures up to <Num n={viewer} />
        </p>
      )}
      {empty ? (
        <EmptyState title="Nothing to show yet">
          Nothing in this index is from lectures up to <Num n={through ?? 0} /> yet.
        </EmptyState>
      ) : (
        <Kind view={shown} />
      )}
    </>
  );
}

export function IndexesView({
  base,
  picker,
  view,
  actions,
  slug,
  canEdit,
}: {
  base: string;
  picker: IndexPickerItem[];
  view: IndexViewModel | null;
  /** Extra controls in the header, beside the edit controls. */
  actions?: ReactNode;
  /** The course slug and whether in-place editing is on. */
  slug?: string;
  canEdit?: boolean;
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
  const editable = canEdit === true && slug !== undefined;
  const page = (
    <div className={s.wrap}>
      <div className={s.head}>
        <h1 className={s.title}>Indexes</h1>
        {actions}
        {editable && <IndexEditBar view={view} slug={slug} />}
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
        {editable && <EditEntryButton entryKey="title" label="index title" />}
        {view.draft && (
          <span className={s.draft} data-testid="draft-badge">
            <Pencil size={12} aria-hidden="true" /> Draft
          </span>
        )}
      </div>
      <GateNote view={view} base={base} />
      <RecallProvider key={view.key}>
        <IndexBody view={view} />
      </RecallProvider>
      {editable && <EntryEditorHost view={view} slug={slug} />}
    </div>
  );
  // Keyed by index so edit mode starts off again after moving to another index.
  return editable ? <EditProvider key={view.key}>{page}</EditProvider> : page;
}
