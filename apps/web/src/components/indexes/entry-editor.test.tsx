import type { TypedIndex } from '@quire/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cardKey, type IndexViewModel, indexUnits } from '@/lib/index-entries';
import { EditProvider } from './edit-context';
import { EntryEditor } from './entry-editor';

const edit = vi.fn();
const refresh = vi.fn();
let platform = 'desktop';
vi.mock('@/app/actions/indexes', () => ({
  editIndexEntryAction: (...a: unknown[]) => edit(...a),
  acceptIndexDraftAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/components/platform', () => ({ usePlatform: () => ({ platform }) }));
vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); plain stand-ins suffice.
  Button: ({
    variant: _v,
    size: _s,
    icon: _i,
    ...props
  }: { variant?: string; size?: string; icon?: unknown } & Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
  Icon: () => null,
}));

// jsdom has no modal dialogs; this is enough for the content to be reachable.
beforeEach(() => {
  edit.mockReset();
  refresh.mockReset();
  platform = 'desktop';
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
});

const CARD = cardKey(1, 0);
const cards: TypedIndex = {
  kind: 'cards',
  data: {
    cards: [
      {
        unit: 1,
        title: 'Alpha card',
        cue: 'alpha cue',
        body: 'alpha body',
        fields: [
          { name: 'Step', value: 'one' },
          { name: 'Cost', value: 'two' },
        ],
      },
    ],
  },
};
const graph: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1 },
      { id: 'b', label: 'Beta', unit: 1 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 1, label: 'first' },
      { from: 'b', to: 'a', unit: 1, label: 'second' },
    ],
  },
};
const model = (index: TypedIndex, over: Partial<IndexViewModel> = {}): IndexViewModel => ({
  key: 'techniques',
  title: 'Techniques',
  draft: false,
  revision: 4,
  index,
  marker: 3,
  hidden: 0,
  units: indexUnits(index),
  html: {},
  hrefs: {},
  ...over,
});
const FULL_BASE = {
  unit: 1,
  title: 'Alpha card',
  cue: 'alpha cue',
  body: 'alpha body',
  fields: [
    { name: 'Step', value: 'one' },
    { name: 'Cost', value: 'two' },
  ],
  where: null,
};

const open = (view: IndexViewModel, target: string, onClose = vi.fn()) =>
  render(
    <EditProvider>
      <EntryEditor view={view} slug="algo" target={target} onClose={onClose} />
    </EditProvider>,
  );

describe('EntryEditor', () => {
  it('renders the card fields from the descriptor and edits the ordered field list', () => {
    open(model(cards), CARD);
    for (const label of ['Lecture', 'Title', 'Cue', 'Body'])
      expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getAllByTestId('card-field-row')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Move field 2 up' }));
    expect((screen.getByLabelText('Field 1 name') as HTMLInputElement).value).toBe('Cost');
    fireEvent.click(screen.getByRole('button', { name: 'Remove field 1' }));
    expect(screen.getAllByTestId('card-field-row')).toHaveLength(1);
    expect((screen.getByLabelText('Field 1 name') as HTMLInputElement).value).toBe('Step');
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    expect(screen.getAllByTestId('card-field-row')).toHaveLength(2);
  });

  it('sends the projection it read as base, with the new values, and closes on success', async () => {
    edit.mockResolvedValue({ ok: true, revision: 5 });
    const onClose = vi.fn();
    open(model(cards), CARD, onClose);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Alpha card, fixed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(edit).toHaveBeenCalledWith('algo', 'techniques', 4, {
      op: 'update',
      key: CARD,
      base: FULL_BASE,
      values: { ...FULL_BASE, title: 'Alpha card, fixed' },
    });
  });

  it('shows the current version on entry-changed and resubmits with it as the new base on Keep mine', async () => {
    const current = { ...FULL_BASE, title: 'Changed elsewhere' };
    edit.mockResolvedValueOnce({
      ok: false,
      error: 'This entry was changed somewhere else since you opened it.',
      conflict: 'entry-changed',
      current,
    });
    edit.mockResolvedValueOnce({ ok: true, revision: 5 });
    const onClose = vi.fn();
    open(model(cards), CARD, onClose);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const panel = await screen.findByTestId('changed-panel');
    expect(within(panel).getByText('Changed elsewhere')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(edit.mock.calls[1]?.[3]).toEqual({
      op: 'update',
      key: CARD,
      base: current,
      values: { ...FULL_BASE, title: 'Mine' },
    });
  });

  it('replaces the form with the current version on Use current', async () => {
    const current = { ...FULL_BASE, title: 'Changed elsewhere' };
    edit.mockResolvedValue({ ok: false, error: 'changed', conflict: 'entry-changed', current });
    open(model(cards), CARD);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use current' }));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Changed elsewhere');
    expect(screen.queryByTestId('changed-panel')).toBeNull();
  });

  it('keeps the typed text on a stale draft, reloads on request, and sends the new revision next time', async () => {
    edit.mockResolvedValueOnce({
      ok: false,
      error: 'A new draft of this index arrived from chat while you were editing.',
      conflict: 'stale',
    });
    const { rerender } = open(model(cards), CARD);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const panel = await screen.findByTestId('stale-panel');
    fireEvent.click(within(panel).getByRole('button', { name: 'Reload' }));
    expect(refresh).toHaveBeenCalled();
    // The reload brings new props; the form keeps its text and its base.
    rerender(
      <EditProvider>
        <EntryEditor view={model(cards, { revision: 5 })} slug="algo" target={CARD} onClose={vi.fn()} />
      </EditProvider>,
    );
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Typed text');
    expect(screen.queryByTestId('stale-panel')).toBeNull();
    expect(screen.getByTestId('editor-status').textContent).toContain('Reloaded');
    edit.mockResolvedValueOnce({ ok: true, revision: 6 });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
    expect(edit.mock.calls[1]?.[2]).toBe(5);
    expect(edit.mock.calls[1]?.[3]).toMatchObject({ base: FULL_BASE });
  });

  it('puts the cascade counts in the delete confirmation and sends a delete with the base', async () => {
    edit.mockResolvedValue({ ok: true, revision: 5 });
    const onClose = vi.fn();
    open(model(graph), 'g:a', onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = screen.getByTestId('delete-confirm');
    expect(confirm.textContent).toContain('also removes 2 edges');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(edit.mock.calls[0]?.[3]).toEqual({
      op: 'delete',
      key: 'g:a',
      base: { label: 'Alpha', unit: 1, body: '', where: null },
    });
  });

  it('warns when the unit is after the learned-through marker, and names the links for a node', () => {
    open(model(graph), 'g:a');
    expect(screen.queryByTestId('marker-warning')).toBeNull();
    fireEvent.change(screen.getByLabelText('Lecture'), { target: { value: '5' } });
    const warn = screen.getByTestId('marker-warning');
    expect(warn.textContent).toContain('Lecture 5 is after your learned-through lecture (3)');
    expect(warn.textContent).toContain('links will be hidden');
  });

  it('shows field errors under their fields and keeps the form open', async () => {
    edit.mockResolvedValue({
      ok: false,
      error: 'Check the highlighted fields.',
      fieldErrors: { title: 'Too long.', 'fields[0].value': 'Value is required.' },
    });
    const onClose = vi.fn();
    open(model(cards), CARD, onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Too long.')).toBeTruthy();
    expect(screen.getByText('Too long.').closest('label')?.querySelector('input')).not.toBeNull();
    expect(screen.getByText('Value is required.')).toBeTruthy();
    expect(screen.getByTestId('editor-status').textContent).toContain('Check the highlighted fields.');
    expect(screen.getByTestId('editor-status').getAttribute('aria-live')).toBe('polite');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('uses a full-height bottom sheet on a phone and a dialog elsewhere', () => {
    const { unmount } = open(model(cards), CARD);
    expect(document.querySelector('dialog')).not.toBeNull();
    expect(document.querySelector('[data-snap]')).toBeNull();
    unmount();
    platform = 'phone';
    open(model(cards), CARD);
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.querySelector('[data-snap="full"]')).not.toBeNull();
    expect(screen.getByTestId('entry-editor').getAttribute('data-phone')).toBe('true');
  });

  it('sets dir=auto on text inputs and dir=ltr with a numeric keypad on number inputs', () => {
    open(model(cards), CARD);
    expect(screen.getByLabelText('Title').getAttribute('dir')).toBe('auto');
    expect(screen.getByLabelText('Body').getAttribute('dir')).toBe('auto');
    const unit = screen.getByLabelText('Lecture');
    expect(unit.getAttribute('dir')).toBe('ltr');
    expect(unit.getAttribute('inputmode')).toBe('numeric');
  });

  it('edits the index title with a title patch', async () => {
    edit.mockResolvedValue({ ok: true, revision: 5 });
    const onClose = vi.fn();
    open(model(cards), 'title', onClose);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(edit.mock.calls[0]?.[3]).toEqual({ op: 'title', base: 'Techniques', title: 'Renamed' });
  });
});
