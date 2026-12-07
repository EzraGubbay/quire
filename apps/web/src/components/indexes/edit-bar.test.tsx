import type { TypedIndex } from '@quire/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';
import { IndexesView } from './indexes-view';

const accept = vi.fn();
const refresh = vi.fn();
vi.mock('@/app/actions/indexes', () => ({
  acceptIndexDraftAction: (...a: unknown[]) => accept(...a),
  editIndexEntryAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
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
vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

const index: TypedIndex = {
  kind: 'tree',
  data: { units: [{ unit: 1, title: 'Unit Alpha', sections: [] }] },
};
const model = (over: Partial<IndexViewModel> = {}): IndexViewModel => ({
  key: 'lecture-tree',
  title: 'Lecture tree',
  draft: true,
  revision: 7,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: {},
  hrefs: {},
  ...over,
});
const picker = [{ key: 'lecture-tree', title: 'Lecture tree', draft: true }];
const renderView = (view: IndexViewModel, canEdit: boolean) =>
  render(<IndexesView base="/c/algo" picker={picker} view={view} slug="algo" canEdit={canEdit} />);

describe('IndexEditBar', () => {
  beforeEach(() => {
    accept.mockReset();
    refresh.mockReset();
  });

  it('shows neither Edit nor Accept when editing is not available', () => {
    renderView(model(), false);
    expect(screen.queryByTestId('edit-toggle')).toBeNull();
    expect(screen.queryByTestId('accept-draft')).toBeNull();
  });

  it('has an Edit toggle that starts off, with aria-pressed and text', () => {
    renderView(model(), true);
    const toggle = screen.getByTestId('edit-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.textContent).toContain('Edit: off');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain('Edit: on');
  });

  it('offers Accept only on a draft', () => {
    renderView(model({ draft: false }), true);
    expect(screen.queryByTestId('accept-draft')).toBeNull();
  });

  it('accepts with the revision it read and says so in the live region', async () => {
    accept.mockResolvedValue({ ok: true, revision: 8 });
    renderView(model(), true);
    fireEvent.click(screen.getByTestId('accept-draft'));
    await waitFor(() => expect(screen.getByTestId('edit-status').textContent).toBe('Accepted.'));
    expect(accept).toHaveBeenCalledWith('algo', 'lecture-tree', 7);
    expect(screen.getByTestId('edit-status').getAttribute('aria-live')).toBe('polite');
  });

  it('shows a stale result and reloads on request', async () => {
    accept.mockResolvedValue({
      ok: false,
      error: 'This draft changed since you opened it.',
      conflict: 'stale',
    });
    renderView(model(), true);
    fireEvent.click(screen.getByTestId('accept-draft'));
    await waitFor(() =>
      expect(screen.getByTestId('edit-status').textContent).toContain('This draft changed'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(refresh).toHaveBeenCalled();
  });
});
