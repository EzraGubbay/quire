import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtractionModePanel } from './extraction-mode-panel';

const h = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock('@/app/actions/extraction-mode', () => ({ setExtractionMcpModeAction: h.action }));

beforeEach(() => vi.clearAllMocks());

describe('ExtractionModePanel', () => {
  it('says the setting is system-wide and shows the current mode', () => {
    render(<ExtractionModePanel state={{ mode: 'legacy' }} />);
    expect(screen.getByText(/System-wide/)).toBeTruthy();
    expect(screen.getByTestId('extraction-mode').getAttribute('data-mode')).toBe('legacy');
    expect((screen.getByRole('radio', { name: /Legacy/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('extraction-mode-current').textContent).toBe('Claude reads: Legacy');
  });

  it('shows who changed it and when', () => {
    render(
      <ExtractionModePanel
        state={{ mode: 'v2', changedBy: 'user-a', changedAt: '2026-11-28T10:05:00.000Z' }}
      />,
    );
    expect(screen.getByTestId('extraction-mode-current').textContent).toBe(
      'Claude reads: New extraction (v2) · changed by user-a at 2026-11-28 10:05 UTC',
    );
  });

  it('clicking New extraction calls the action with v2 and shows the new state', async () => {
    h.action.mockResolvedValue({ mode: 'v2' });
    render(<ExtractionModePanel state={{ mode: 'legacy' }} />);
    fireEvent.click(screen.getByRole('radio', { name: /New extraction/ }));
    expect(h.action).toHaveBeenCalledWith('v2');
    await waitFor(() =>
      expect(screen.getByTestId('extraction-mode-current').textContent).toMatch(/changed by you/),
    );
    expect(screen.getByTestId('extraction-mode').getAttribute('data-mode')).toBe('v2');
  });

  it('switches back to legacy', async () => {
    h.action.mockResolvedValue({ mode: 'legacy' });
    render(<ExtractionModePanel state={{ mode: 'v2' }} />);
    fireEvent.click(screen.getByRole('radio', { name: /Legacy/ }));
    expect(h.action).toHaveBeenCalledWith('legacy');
    await waitFor(() =>
      expect(screen.getByTestId('extraction-mode').getAttribute('data-mode')).toBe('legacy'),
    );
  });

  it('reverts and shows the error when the action fails', async () => {
    h.action.mockResolvedValue({ error: 'Could not save the setting.' });
    render(<ExtractionModePanel state={{ mode: 'legacy' }} />);
    fireEvent.click(screen.getByRole('radio', { name: /New extraction/ }));
    await waitFor(() =>
      expect(screen.getByTestId('extraction-mode-error').textContent).toBe('Could not save the setting.'),
    );
    expect(screen.getByTestId('extraction-mode').getAttribute('data-mode')).toBe('legacy');
  });

  it('reverts when the action throws', async () => {
    h.action.mockRejectedValue(new Error('boom'));
    render(<ExtractionModePanel state={{ mode: 'legacy' }} />);
    fireEvent.click(screen.getByRole('radio', { name: /New extraction/ }));
    await waitFor(() => expect(screen.getByTestId('extraction-mode-error')).toBeTruthy());
    expect(screen.getByTestId('extraction-mode').getAttribute('data-mode')).toBe('legacy');
  });
});
