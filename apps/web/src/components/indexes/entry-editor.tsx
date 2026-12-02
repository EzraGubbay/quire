'use client';

import { Button } from '@ezragubbay/folio';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useId, useState, useTransition } from 'react';
import { editIndexEntryAction } from '@/app/actions/indexes';
import { usePlatform } from '@/components/platform';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/field';
import {
  CARD_FIELD_NAME_MAX,
  CARD_FIELD_VALUE_MAX,
  deleteImpact,
  type EditableEntry,
  type EntryValues,
  editableEntry,
  type FieldSpec,
  INDEX_TITLE_MAX,
  type IndexEdit,
} from '@/lib/index-edit';
import type { IndexViewModel } from '@/lib/index-entries';
import { useEdit } from './edit-context';
import s from './indexes.module.css';

const MAX_CARD_FIELDS = 12;

type Where = { kind: string; number: number | string; fileId?: string; page?: number };
type CardField = { name: string; value: string };
/** Form state: what the inputs hold. Units and lecture numbers stay strings until Save. */
type Form = Record<string, unknown>;

const TITLE_ENTRY = (title: string): EditableEntry => ({
  target: 'title',
  heading: 'Index title',
  fields: [{ name: 'title', label: 'Title', kind: 'text', max: INDEX_TITLE_MAX, required: true }],
  values: { title },
  deletable: false,
});

const emptyFor = (f: FieldSpec): unknown =>
  f.kind === 'where' ? null : f.kind === 'fields' ? [] : f.kind === 'select' ? (f.options?.[0] ?? '') : '';

/** Server values to what the inputs show. */
function toForm(entry: EditableEntry, values: EntryValues | null): Form {
  const out: Form = {};
  for (const f of entry.fields) {
    const v = values?.[f.name];
    if (v === undefined || v === null) out[f.name] = emptyFor(f);
    else if (f.kind === 'unit') out[f.name] = String(v);
    else if (f.kind === 'where') {
      const w = v as Where;
      out[f.name] = { ...w, number: String(w.number) };
    } else out[f.name] = v;
  }
  return out;
}

const asNumber = (v: unknown): number | string => {
  const t = String(v).trim();
  return /^\d+$/.test(t) ? Number(t) : t;
};

/** What the inputs hold to the patch values: numbers back to numbers; the shape is the editable projection. */
function toValues(entry: EditableEntry, form: Form): EntryValues {
  const out: EntryValues = {};
  for (const f of entry.fields) {
    const v = form[f.name];
    if (f.kind === 'unit') out[f.name] = asNumber(v);
    else if (f.kind === 'where')
      out[f.name] = v === null ? null : { ...(v as Where), number: asNumber((v as Where).number) };
    else out[f.name] = v;
  }
  return out;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The first message whose key is the field's name, such as `fields[0].value` for `fields`. */
function errorFor(errors: Record<string, string>, name: string): string | undefined {
  for (const [k, msg] of Object.entries(errors)) if (k.split(/[.[]/)[0] === name) return msg;
  return undefined;
}

function WhereField({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: Where | null;
  error: string | undefined;
  onChange: (next: Where | null) => void;
}) {
  const groupId = useId();
  return (
    <fieldset className={s.editGroup} aria-labelledby={groupId}>
      <legend id={groupId} className={s.editLegend}>
        {label}
      </legend>
      <div className={s.editRow}>
        <label className={s.editInline}>
          <span className={s.editLabelText}>Kind</span>
          <select
            className={s.editSelect}
            value={value?.kind ?? ''}
            onChange={(e) =>
              onChange(e.target.value === '' ? null : { ...(value ?? { number: '' }), kind: e.target.value })
            }
          >
            <option value="">No link</option>
            <option value="lecture">Lecture</option>
            <option value="recitation">Recitation</option>
          </select>
        </label>
        {value && (
          <label className={s.editInline}>
            <span className={s.editLabelText}>Number</span>
            <Input
              dir="ltr"
              inputMode="numeric"
              value={String(value.number)}
              onChange={(e) => onChange({ ...value, number: e.target.value })}
            />
          </label>
        )}
      </div>
      {error && <span className={s.editError}>{error}</span>}
    </fieldset>
  );
}

function CardFieldsField({
  label,
  rows,
  error,
  onChange,
}: {
  label: string;
  rows: CardField[];
  error: string | undefined;
  onChange: (next: CardField[]) => void;
}) {
  const groupId = useId();
  const set = (i: number, patch: Partial<CardField>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: number) => {
    const next = [...rows];
    const [row] = next.splice(i, 1);
    if (row) next.splice(i + by, 0, row);
    onChange(next);
  };
  return (
    <fieldset className={s.editGroup} aria-labelledby={groupId}>
      <legend id={groupId} className={s.editLegend}>
        {label}
      </legend>
      <ol className={s.editFieldList}>
        {rows.map((r, i) => (
          // Rows have no id; their position is their identity, as in the stored list.
          // biome-ignore lint/suspicious/noArrayIndexKey: the stored list is ordered and has no ids
          <li key={i} className={s.editFieldRow} data-testid="card-field-row">
            <Input
              dir="auto"
              aria-label={`Field ${i + 1} name`}
              maxLength={CARD_FIELD_NAME_MAX}
              value={r.name}
              onChange={(e) => set(i, { name: e.target.value })}
            />
            <Textarea
              dir="auto"
              aria-label={`Field ${i + 1} value`}
              maxLength={CARD_FIELD_VALUE_MAX}
              value={r.value}
              onChange={(e) => set(i, { value: e.target.value })}
            />
            <div className={s.editRow}>
              <button type="button" className={s.control} disabled={i === 0} onClick={() => move(i, -1)}>
                Move field {i + 1} up
              </button>
              <button
                type="button"
                className={s.control}
                disabled={i === rows.length - 1}
                onClick={() => move(i, 1)}
              >
                Move field {i + 1} down
              </button>
              <button
                type="button"
                className={s.control}
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                Remove field {i + 1}
              </button>
            </div>
          </li>
        ))}
      </ol>
      <button
        type="button"
        className={s.control}
        disabled={rows.length >= MAX_CARD_FIELDS}
        onClick={() => onChange([...rows, { name: '', value: '' }])}
      >
        Add field
      </button>
      {error && <span className={s.editError}>{error}</span>}
    </fieldset>
  );
}

function ValueList({ entry, values }: { entry: EditableEntry; values: EntryValues | null }) {
  if (values === null) return <p className={s.hint}>This entry was deleted somewhere else.</p>;
  return (
    <dl className={s.cardFields}>
      {entry.fields.map((f) => {
        const v = values[f.name];
        const shown =
          f.kind === 'where'
            ? v
              ? `${(v as Where).kind} ${(v as Where).number}`
              : 'No link'
            : f.kind === 'fields'
              ? plural((v as CardField[] | undefined)?.length ?? 0, 'field')
              : String(v ?? '');
        return (
          <div key={f.name} className={s.cardField}>
            <dt>{f.label}</dt>
            <dd dir="auto">{shown}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * The correction form for one entry: a Dialog on desktop and tablet, a full-height BottomSheet on a phone. It reads
 * the editable projection once and sends it back as `base`, so the server can tell whether the entry changed under
 * it. The form keeps its text through a reload, a stale draft and a conflict.
 */
export function EntryEditor({
  view,
  slug,
  target,
  onClose,
}: {
  view: IndexViewModel;
  slug: string;
  target: string;
  onClose: () => void;
}) {
  const { platform } = usePlatform();
  const router = useRouter();
  const { setStatus } = useEdit();
  const phone = platform === 'phone';
  // Read once: after a reload the entry may have moved or gone, but this form still holds what the student typed.
  const [entry] = useState<EditableEntry | null>(() =>
    target === 'title' ? TITLE_ENTRY(view.title) : editableEntry(view.index, target),
  );
  const [base, setBase] = useState<EntryValues | null>(entry?.values ?? null);
  const [form, setForm] = useState<Form>(() => (entry ? toForm(entry, entry.values) : {}));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [stale, setStale] = useState(false);
  const [changed, setChanged] = useState<{ current: EntryValues | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [gone, setGone] = useState(false);
  const [reloading, startReload] = useTransition();
  const [lastOp, setLastOp] = useState<'update' | 'delete'>('update');

  // A reload brings a new revision; the form keeps its text, and the next Save is checked entry by entry.
  const revision = view.revision;
  const [seenRevision, setSeenRevision] = useState(revision);
  useEffect(() => {
    if (revision === seenRevision) return;
    setSeenRevision(revision);
    setStale(false);
    setMessage('Reloaded. Your text is still here; save again to apply it.');
  }, [revision, seenRevision]);

  const title = entry ? `Edit ${entry.heading.toLowerCase()}` : 'Edit entry';
  const impact = deleteImpact(view.index, target);

  const submit = async (op: 'update' | 'delete', against: EntryValues | null) => {
    if (!entry) return;
    let edit: IndexEdit;
    if (entry.target === 'title')
      edit = { op: 'title', base: String(against?.title ?? ''), title: String(form.title ?? '') };
    else if (op === 'delete') edit = { op: 'delete', key: target, base: against ?? {} };
    else edit = { op: 'update', key: target, base: against, values: toValues(entry, form) };
    setLastOp(op);
    setBusy(true);
    setMessage('');
    setErrors({});
    setStale(false);
    setChanged(null);
    try {
      const r = await editIndexEntryAction(slug, view.key, view.revision, edit);
      if (r.ok) {
        const marker = view.marker;
        setStatus(
          r.hiddenAfter && marker !== null
            ? `${op === 'delete' ? 'Deleted' : 'Saved'}. It is after lecture ${marker}, so it stays hidden until then.`
            : op === 'delete'
              ? 'Deleted.'
              : 'Saved.',
        );
        onClose();
        return;
      }
      setMessage(r.error);
      if (r.fieldErrors) setErrors(r.fieldErrors);
      if (r.conflict === 'stale') setStale(true);
      else if (r.conflict === 'entry-changed') setChanged({ current: r.current ?? null });
      else if (r.conflict === 'entry-gone') setGone(true);
      setConfirmDelete(false);
    } catch {
      setMessage('Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const marker = view.marker;
  const unitField = entry?.fields.find((f) => f.kind === 'unit');
  const unitNum = unitField ? asNumber(form[unitField.name]) : null;
  const pastMarker = marker !== null && typeof unitNum === 'number' && unitNum > marker;
  const linksNote = entry?.target === 'rel-node' || entry?.target === 'graph-node';

  const setField = (name: string, value: unknown) => setForm((f) => ({ ...f, [name]: value }));

  const renderField = (f: FieldSpec): ReactNode => {
    const error = errorFor(errors, f.name);
    switch (f.kind) {
      case 'text':
        return (
          <Field key={f.name} label={f.label} error={error}>
            <Input
              dir="auto"
              maxLength={f.max}
              value={String(form[f.name] ?? '')}
              onChange={(e) => setField(f.name, e.target.value)}
            />
          </Field>
        );
      case 'markdown':
        return (
          <Field key={f.name} label={f.label} error={error}>
            <Textarea
              dir="auto"
              maxLength={f.max}
              value={String(form[f.name] ?? '')}
              onChange={(e) => setField(f.name, e.target.value)}
            />
          </Field>
        );
      case 'unit':
        return (
          <Field key={f.name} label={f.label} error={error}>
            <Input
              dir="ltr"
              inputMode="numeric"
              value={String(form[f.name] ?? '')}
              onChange={(e) => setField(f.name, e.target.value)}
            />
          </Field>
        );
      case 'select':
        return (
          <Field key={f.name} label={f.label} error={error}>
            <select
              className={s.editSelect}
              value={String(form[f.name] ?? '')}
              onChange={(e) => setField(f.name, e.target.value)}
            >
              {f.options?.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </Field>
        );
      case 'where':
        return (
          <WhereField
            key={f.name}
            label={f.label}
            value={form[f.name] as Where | null}
            error={error}
            onChange={(next) => setField(f.name, next)}
          />
        );
      case 'fields':
        return (
          <CardFieldsField
            key={f.name}
            label={f.label}
            rows={(form[f.name] as CardField[]) ?? []}
            error={error}
            onChange={(next) => setField(f.name, next)}
          />
        );
    }
  };

  const body: ReactNode = !entry ? (
    <p role="alert">This entry is no longer in the index. Reload the page.</p>
  ) : (
    <form
      className={s.editForm}
      data-phone={phone}
      data-testid="entry-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !gone) void submit('update', base);
      }}
    >
      {entry.fields.map(renderField)}
      {pastMarker && (
        <p className={s.editWarning} data-testid="marker-warning">
          Lecture <span dir="ltr">{String(unitNum)}</span> is after your learned-through lecture (
          <span dir="ltr">{marker}</span>); this entry will be hidden until then.
          {linksNote ? ' Its links will be hidden too.' : ''}
        </p>
      )}
      <p className={s.editStatus} aria-live="polite" role="status" data-testid="editor-status">
        {message}
      </p>
      {stale && (
        <div className={s.editPanel} data-testid="stale-panel">
          <p>Your text stays in this form. Reload to see the new draft, then save again.</p>
          <button
            type="button"
            className={s.control}
            disabled={reloading}
            onClick={() => startReload(() => router.refresh())}
          >
            Reload
          </button>
        </div>
      )}
      {changed && (
        <div className={s.editPanel} data-testid="changed-panel">
          <h3 className={s.editPanelTitle}>Current version</h3>
          <ValueList entry={entry} values={changed.current} />
          <div className={s.editRow}>
            <button
              type="button"
              className={s.control}
              disabled={busy}
              onClick={() => {
                setBase(changed.current);
                void submit(lastOp, changed.current);
              }}
            >
              Keep mine
            </button>
            <button
              type="button"
              className={s.control}
              onClick={() => {
                setBase(changed.current);
                if (changed.current) setForm(toForm(entry, changed.current));
                setChanged(null);
                setMessage('');
              }}
            >
              Use current
            </button>
          </div>
        </div>
      )}
      {confirmDelete ? (
        <div className={s.editPanel} data-testid="delete-confirm">
          <p>
            Delete this {entry.heading.toLowerCase()}?
            {impact.relations + impact.edges + impact.cells > 0 &&
              ` This also removes ${[
                impact.relations > 0 ? plural(impact.relations, 'relation') : '',
                impact.edges > 0 ? plural(impact.edges, 'edge') : '',
                impact.cells > 0 ? plural(impact.cells, 'cell') : '',
              ]
                .filter(Boolean)
                .join(' and ')}.`}{' '}
            This cannot be undone.
          </p>
          <div className={s.editRow}>
            <Button
              type="button"
              variant="primary"
              disabled={busy}
              onClick={() => void submit('delete', base)}
            >
              Delete
            </Button>
            <Button type="button" variant="ghost" onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <div className={s.editActions}>
          {entry.deletable && base !== null && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || gone || reloading || changed !== null}>
            Save
          </Button>
        </div>
      )}
    </form>
  );

  return phone ? (
    <BottomSheet open onClose={onClose} title={title} snap="full" data-testid="editor-sheet">
      {body}
    </BottomSheet>
  ) : (
    <Dialog open title={title} onClose={onClose}>
      {body}
    </Dialog>
  );
}

/** Mounts the editor for the entry the views asked for. Keyed by target so each open starts from a fresh read. */
export function EntryEditorHost({ view, slug }: { view: IndexViewModel; slug: string }) {
  const { target, closeEditor } = useEdit();
  if (target === null) return null;
  return <EntryEditor key={target} view={view} slug={slug} target={target} onClose={closeEditor} />;
}
