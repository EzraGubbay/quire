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

const open = async () => {
  render(<SessionRepairControl slug="x" anomalyId="duplicate_number:lecture:1" />);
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
    ['conflict', /rolled back/],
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
});
