import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionRepairControl } from './session-repair-control';

vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); a plain button suffices.
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: { variant?: string; size?: string } & Record<string, unknown>) => <button type="button" {...props} />,
}));
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const preview = vi.fn();
const apply = vi.fn();
vi.mock('@/app/actions/session-repair', () => ({
  previewSessionRepairAction: (...a: unknown[]) => preview(...a),
  applySessionRepairAction: (...a: unknown[]) => apply(...a),
}));

const L1 = { id: 'a', kind: 'lecture', label: 'Lecture 1' } as const;
const L1b = { id: 'b', kind: 'lecture', label: 'Lecture 1 (dup)' } as const;
const DIGEST = 'a'.repeat(64);
const ok = {
  ok: true,
  plan: {
    anomalyId: 'duplicate_number:lecture:1',
    choice: { kind: 'merge' },
    options: [
      { choice: { kind: 'merge' }, label: 'Merge into Lecture 1 (the oldest)', isDefault: true },
      {
        choice: { kind: 'renumber' },
        label: 'Renumber Lecture 1 (dup) to the next free number',
        isDefault: false,
      },
    ],
    ops: [
      { op: 'moveDoc', docId: 'd1', docName: 'a.pdf', from: L1b, to: L1 },
      { op: 'deleteSession', session: L1b, number: 1, title: '' },
    ],
    warnings: ['Heads up'],
    digest: DIGEST,
  },
  effect: { resolved: true, introduced: [] },
  sessions: [],
};

const members = [
  { id: 'a', kind: 'lecture', label: 'Lecture 1' },
  { id: 'b', kind: 'lecture', label: 'Lecture 1 (dup)' },
];
const sessions = [...members, { id: 'c', kind: 'lecture', label: 'Lecture 2' }];

const open = async () => {
  render(
    <SessionRepairControl
      slug="x"
      anomalyId="duplicate_number:lecture:1"
      anomalyKind="duplicate_number"
      sessions={sessions}
      members={members}
    />,
  );
  fireEvent.click(screen.getByTestId('repair-open'));
  await screen.findByTestId('repair-preview');
};

beforeEach(() => {
  vi.clearAllMocks();
  preview.mockResolvedValue(ok);
});

describe('SessionRepairControl', () => {
  it('previews the steps with the default option checked', async () => {
    await open();
    expect(screen.getByTestId('repair-steps').children).toHaveLength(2);
    expect(screen.getByTestId('repair-summary')).toHaveTextContent('move 1 file, delete 1 session');
    const [merge, renumber] = screen.getAllByTestId('repair-option') as HTMLInputElement[];
    expect(merge?.checked).toBe(true);
    expect(renumber?.checked).toBe(false);
    expect(screen.getByTestId('repair-effect')).toHaveTextContent('This fixes the issue.');
  });

  it('needs a second click to apply, and sends the digest', async () => {
    apply.mockResolvedValue({ ok: true });
    await open();
    fireEvent.click(screen.getByTestId('repair-apply'));
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('repair-confirm'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(apply).toHaveBeenCalledWith('x', 'duplicate_number:lecture:1', { kind: 'merge' }, DIGEST);
  });

  it('re-previews when another option is picked', async () => {
    await open();
    fireEvent.click(screen.getAllByTestId('repair-option')[1] as HTMLElement);
    await waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith('x', 'duplicate_number:lecture:1', { kind: 'renumber' }),
    );
  });

  it.each([
    ['stale_preview', /data changed since the preview/],
    ['conflict', /raw\. Nothing was changed\./],
    ['internal', /Nothing was changed/],
  ])('shows a clear message for %s and offers Preview again', async (code, text) => {
    apply.mockResolvedValue({ error: 'raw', code });
    await open();
    fireEvent.click(screen.getByTestId('repair-apply'));
    fireEvent.click(await screen.findByTestId('repair-confirm'));
    expect(await screen.findByTestId('repair-error')).toHaveTextContent(text);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByTestId('repair-repreview')).toBeInTheDocument();
  });

  it('sends keepId for a merge when another duplicate is chosen to survive', async () => {
    await open();
    fireEvent.change(screen.getByTestId('repair-member'), { target: { value: 'b' } });
    await waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith('x', 'duplicate_number:lecture:1', {
        kind: 'merge',
        keepId: 'b',
      }),
    );
  });

  it('sends sessionId and number to renumber, and shows number_taken inline', async () => {
    const renumberPlan = {
      ...ok,
      plan: { ...ok.plan, choice: { kind: 'renumber', sessionId: 'b', number: 3 } },
    };
    preview.mockResolvedValueOnce(ok).mockResolvedValueOnce(renumberPlan);
    await open();
    fireEvent.click(screen.getAllByTestId('repair-option')[1] as HTMLElement);
    const input = (await screen.findByTestId('repair-number')) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('3'));
    preview.mockResolvedValueOnce({ error: 'Lecture 2 is not available.', code: 'number_taken' });
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith('x', 'duplicate_number:lecture:1', {
        kind: 'renumber',
        sessionId: 'b',
        number: 2,
      }),
    );
    expect(await screen.findByTestId('repair-error')).toHaveTextContent('Lecture 2 is not available.');
    // The inputs stay, so the owner can fix the number.
    expect((screen.getByTestId('repair-number') as HTMLInputElement).value).toBe('2');
    // Preview again keeps the choice instead of falling back to the default.
    preview.mockResolvedValueOnce(renumberPlan);
    fireEvent.click(screen.getByTestId('repair-repreview'));
    await waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith('x', 'duplicate_number:lecture:1', {
        kind: 'renumber',
        sessionId: 'b',
        number: 2,
      }),
    );
  });

  it('attaches a deck through the picker even when the default preview fails', async () => {
    preview.mockResolvedValueOnce({
      error: 'The file name has no number: pick a session.',
      code: 'choice_not_available',
    });
    render(
      <SessionRepairControl
        slug="x"
        anomalyId="unnumbered_deck:d1"
        anomalyKind="unnumbered_deck"
        sessions={sessions}
      />,
    );
    fireEvent.click(screen.getByTestId('repair-open'));
    expect(await screen.findByTestId('repair-error')).toHaveTextContent('pick a session');
    preview.mockResolvedValueOnce({
      ...ok,
      plan: { ...ok.plan, choice: { kind: 'attach', sessionId: 'c' }, options: [ok.plan.options[0]] },
    });
    fireEvent.change(screen.getByTestId('repair-attach'), { target: { value: 'c' } });
    await waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith('x', 'unnumbered_deck:d1', { kind: 'attach', sessionId: 'c' }),
    );
    expect(await screen.findByTestId('repair-steps')).toBeInTheDocument();
    expect((screen.getByTestId('repair-attach') as HTMLSelectElement).value).toBe('c');
  });
});
