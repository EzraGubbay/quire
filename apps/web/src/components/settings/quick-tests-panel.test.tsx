import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickTestsPanel } from './quick-tests-panel';

const h = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock('@/app/actions/projects', () => ({ setQuickTestSettingsAction: h.action }));

beforeEach(() => vi.clearAllMocks());

const panel = () => screen.getByTestId('quick-tests-settings');

describe('QuickTestsPanel', () => {
  it('shows the course type default label, the per-course help text and the current state', () => {
    render(<QuickTestsPanel slug="c" courseType="practical" gradingMode="in-app" />);
    expect(screen.getByText(/Per course, shared by everyone with access to it/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Course type default \(Design/ })).toBeTruthy();
    expect((screen.getByRole('radio', { name: /Course type default/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(panel().getAttribute('data-classify')).toBe('default');
    expect(panel().getAttribute('data-grading')).toBe('in-app');
  });

  it('choosing a format calls the action with that format', async () => {
    h.action.mockResolvedValue({ ok: true });
    render(<QuickTestsPanel slug="c" courseType="mixed" gradingMode="in-app" />);
    fireEvent.click(screen.getByRole('radio', { name: /^Design/ }));
    expect(h.action).toHaveBeenCalledWith('c', { classifyFormat: 'design' });
    await waitFor(() => expect(panel().getAttribute('data-classify')).toBe('design'));
  });

  it('Course type default clears the override with null', async () => {
    h.action.mockResolvedValue({ ok: true });
    render(<QuickTestsPanel slug="c" courseType="mixed" classifyFormat="design" gradingMode="in-app" />);
    fireEvent.click(screen.getByRole('radio', { name: /Course type default/ }));
    expect(h.action).toHaveBeenCalledWith('c', { classifyFormat: null });
    await waitFor(() => expect(panel().getAttribute('data-classify')).toBe('default'));
  });

  it('choosing chat calls the action with gradingMode chat', async () => {
    h.action.mockResolvedValue({ ok: true });
    render(<QuickTestsPanel slug="c" courseType="mixed" gradingMode="in-app" />);
    fireEvent.click(screen.getByRole('radio', { name: /In chat/ }));
    expect(h.action).toHaveBeenCalledWith('c', { gradingMode: 'chat' });
    await waitFor(() => expect(panel().getAttribute('data-grading')).toBe('chat'));
  });

  it('reverts and shows the alert when the action fails', async () => {
    h.action.mockResolvedValue({ error: 'Course not found' });
    render(<QuickTestsPanel slug="c" courseType="mixed" gradingMode="in-app" />);
    fireEvent.click(screen.getByRole('radio', { name: /In chat/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Course not found'));
    expect(panel().getAttribute('data-grading')).toBe('in-app');
  });
});
