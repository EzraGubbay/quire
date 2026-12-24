import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtractionPagesPanel } from './extraction-pages-panel';

const h = vi.hoisted(() => ({ estimate: vi.fn(), set: vi.fn() }));
vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); a plain button suffices.
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: { variant?: string; size?: string } & Record<string, unknown>) => <button type="button" {...props} />,
}));
vi.mock('@/app/actions/extraction-pages', () => ({
  estimatePagesFlipAction: h.estimate,
  setExtractionPagesModeAction: h.set,
}));

const estimate = (mode: 'legacy' | 'v2') => ({
  mode,
  docs: 12,
  changedDocs: 3,
  pages: 400,
  changedPages: 90,
  chunks: 410,
  chars: 100_000,
  tokensTypical: 25_000,
  tokensCeiling: 67_500,
  usdTypical: 0.0005,
  usdCeiling: 0.0014,
  model: 'text-embedding-3-small',
  mtdUsd: 0.018,
  capUsd: 25,
});
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const current = () => screen.getByTestId('extraction-pages-current').textContent;
const counts = { queued: 3, alreadyQueued: 0, upToDate: 9 };
/** The table can render a tick before the action's transition ends, and the buttons stay disabled until it does. */
async function findEstimate(): Promise<HTMLElement> {
  const table = await screen.findByTestId('extraction-pages-estimate');
  await waitFor(() => expect(screen.queryByText('Working…')).toBeNull());
  return table;
}

beforeEach(() => vi.clearAllMocks());

describe('ExtractionPagesPanel', () => {
  it('says it is system-wide, and offers v2 only after its estimate', async () => {
    h.estimate.mockResolvedValue(estimate('v2'));
    render(<ExtractionPagesPanel state={{ mode: 'legacy' }} />);
    expect(screen.getByText(/System-wide/)).toBeTruthy();
    expect(current()).toBe('Search and AI chat read: Legacy');
    expect(button('Switch to v2').disabled).toBe(true);
    // Already there: nothing to go back to.
    expect(button('Back to legacy').disabled).toBe(true);

    fireEvent.click(button('Estimate switching to v2'));
    expect(h.estimate).toHaveBeenCalledWith('v2');
    const table = await findEstimate();
    expect(table.textContent).toContain('3 of 12');
    expect(table.textContent).toContain('90 of 400');
    expect(table.textContent).toContain('25,000 (at most 67,500)');
    expect(table.textContent).toContain('$0.0005 (at most $0.0014)');
    expect(table.textContent).toContain('$0.0180 of $25.00');
    expect(button('Switch to v2').disabled).toBe(false);
    expect(h.set).not.toHaveBeenCalled();
  });

  it('switches, reports what was queued, and asks for a new estimate before the next switch', async () => {
    h.estimate.mockResolvedValue(estimate('v2'));
    h.set.mockResolvedValue({ mode: 'v2', counts });
    render(<ExtractionPagesPanel state={{ mode: 'legacy' }} />);
    fireEvent.click(button('Estimate switching to v2'));
    await findEstimate();
    fireEvent.click(button('Switch to v2'));
    expect(h.set).toHaveBeenCalledWith('v2');
    await waitFor(() => expect(current()).toMatch(/New extraction \(v2\) · changed by you at/));
    expect(screen.getByRole('status').textContent).toBe('Queued 3, already queued 0, up to date 9.');
    expect(screen.queryByTestId('extraction-pages-estimate')).toBeNull();
    expect(button('Switch to v2').disabled).toBe(true);
  });

  it('goes back without an estimate, and can estimate that first', async () => {
    h.estimate.mockResolvedValue(estimate('legacy'));
    h.set.mockResolvedValue({ mode: 'legacy', counts });
    render(<ExtractionPagesPanel state={{ mode: 'v2' }} />);
    fireEvent.click(button('Estimate going back'));
    expect(h.estimate).toHaveBeenCalledWith('legacy');
    await findEstimate();
    // A restore estimate does not unlock the switch to v2.
    expect(button('Switch to v2').disabled).toBe(true);
    fireEvent.click(button('Back to legacy'));
    expect(h.set).toHaveBeenCalledWith('legacy');
    await waitFor(() => expect(current()).toContain('Search and AI chat read: Legacy'));
    expect(button('Back to legacy').disabled).toBe(true);
  });

  it('on legacy, retries a restore only when its estimate still finds documents to restore', async () => {
    h.estimate.mockResolvedValueOnce({ ...estimate('legacy'), changedDocs: 0, changedPages: 0 });
    render(<ExtractionPagesPanel state={{ mode: 'legacy' }} />);
    fireEvent.click(button('Estimate going back'));
    expect(h.estimate).toHaveBeenCalledWith('legacy');
    await findEstimate();
    expect(button('Back to legacy').disabled).toBe(true);

    h.estimate.mockResolvedValueOnce(estimate('legacy'));
    h.set.mockResolvedValue({ mode: 'legacy', counts });
    fireEvent.click(button('Estimate going back'));
    await findEstimate();
    expect(button('Back to legacy').disabled).toBe(false);
    expect(button('Switch to v2').disabled).toBe(true);
    fireEvent.click(button('Back to legacy'));
    expect(h.set).toHaveBeenCalledWith('legacy');
  });

  it('keeps the mode and shows the error when the action fails or throws', async () => {
    h.set.mockResolvedValueOnce({ error: 'Could not save the setting.' });
    render(<ExtractionPagesPanel state={{ mode: 'v2' }} />);
    fireEvent.click(button('Back to legacy'));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not save the setting.');
    expect(current()).toBe('Search and AI chat read: New extraction (v2)');
    await waitFor(() => expect(screen.queryByText('Working…')).toBeNull());
    h.estimate.mockRejectedValue(new Error('boom'));
    fireEvent.click(button('Estimate switching to v2'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not estimate the cost.'));
  });
});
