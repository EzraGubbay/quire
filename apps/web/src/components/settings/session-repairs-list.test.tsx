import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RepairOp } from '@/core/sessions/repair-ops';
import type { SessionRepairEntry } from '@/lib/session-repair';
import { SessionRepairsList } from './session-repairs-list';

vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); a plain button suffices.
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: { variant?: string; size?: string } & Record<string, unknown>) => <button type="button" {...props} />,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/actions/session-repair', () => ({ undoSessionRepairAction: vi.fn() }));

const P = { id: 'a', kind: 'lecture', label: 'Lecture 1' } as const;
const move = (n: number): RepairOp => ({
  op: 'moveDoc',
  docId: `d${n}`,
  docName: `f${n}.pdf`,
  from: P,
  to: P,
});
const entry = (id: string, over: Partial<SessionRepairEntry> = {}): SessionRepairEntry => ({
  id,
  anomalyId: 'duplicate_number:lecture:1',
  choice: { kind: 'merge' },
  ops: [move(1), move(2), move(3), move(4), move(5)],
  actorLogin: null,
  appliedAt: new Date('2026-11-28T10:00:00Z'),
  undoneAt: null,
  canUndo: false,
  ...over,
});

describe('SessionRepairsList', () => {
  it('renders nothing without repairs', () => {
    const { container } = render(<SessionRepairsList slug="x" repairs={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('enables Undo on the newest only, explains the others, and badges undone ones', () => {
    render(
      <SessionRepairsList
        slug="x"
        repairs={[
          entry('r3', { canUndo: true }),
          entry('r2'),
          entry('r1', { undoneAt: new Date('2026-11-28T11:00:00Z') }),
        ]}
      />,
    );
    const rows = screen.getAllByTestId('session-repair');
    expect(rows.map((r) => r.getAttribute('data-repair-id'))).toEqual(['r3', 'r2', 'r1']);
    expect(within(rows[0] as HTMLElement).getByTestId('repair-undo')).toBeEnabled();
    expect(within(rows[1] as HTMLElement).getByTestId('repair-undo')).toBeDisabled();
    expect(within(rows[1] as HTMLElement).getByTestId('repair-undo-blocked')).toHaveTextContent(
      'newest first',
    );
    expect(within(rows[2] as HTMLElement).queryByTestId('repair-undo')).toBeNull();
    expect(within(rows[2] as HTMLElement).getByTestId('repair-undone-badge')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('+2 more')).toBeInTheDocument();
  });

  it('renders titles in a bidi isolate', () => {
    const he = 'מה השעה?';
    const op: RepairOp = { op: 'moveDoc', docId: 'd', docName: he, from: P, to: P };
    render(<SessionRepairsList slug="x" repairs={[entry('r1', { ops: [op], canUndo: true })]} />);
    const isolate = screen.getByText(he);
    expect(isolate.tagName).toBe('BDI');
  });
});
