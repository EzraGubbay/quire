import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const save = vi.fn();
vi.mock('@/app/actions/session-companions', () => ({
  savePreQuestionAnswerAction: (...a: unknown[]) => save(...a),
}));

import { PreQuestions } from './pre-questions';

const QS = [
  { q: 'What is a limit?', prediction: true, answer: 'A bound' },
  { q: 'שאלה בעברית?', prediction: false },
  { q: 'Name one example.', prediction: false },
];
const ui = () => <PreQuestions slug="demo" sessionId="sess-1" questions={QS} />;
const boxes = () => screen.getAllByRole('textbox');
const status = (i: number) => screen.getAllByTestId('answer-status')[i]?.getAttribute('data-status');

beforeEach(() => {
  vi.useFakeTimers();
  save.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PreQuestions', () => {
  it('shows each question with dir=auto, a Prediction chip, and the stored answer', () => {
    render(ui());
    expect(screen.getByText('שאלה בעברית?').getAttribute('dir')).toBe('auto');
    expect(screen.getAllByText('Prediction')).toHaveLength(1);
    expect((boxes()[0] as HTMLTextAreaElement).value).toBe('A bound');
    for (const b of boxes()) expect(b.getAttribute('dir')).toBe('auto');
    expect(status(0)).toBe('idle');
  });

  it('debounces typing into one save with index, question and answer', async () => {
    save.mockResolvedValue({ ok: true });
    render(ui());
    const box = boxes()[1] as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'a' } });
    fireEvent.change(box, { target: { value: 'ab' } });
    expect(status(1)).toBe('dirty');
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('demo', 'sess-1', { index: 1, q: 'שאלה בעברית?', answer: 'ab' });
    expect(status(1)).toBe('saved');
  });

  it('saves straight away on blur', async () => {
    save.mockResolvedValue({ ok: true });
    render(ui());
    const box = boxes()[2] as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'x' } });
    await act(async () => {
      fireEvent.blur(box);
    });
    expect(save).toHaveBeenCalledWith('demo', 'sess-1', { index: 2, q: 'Name one example.', answer: 'x' });
  });

  it('shows an alert when the save is refused', async () => {
    save.mockResolvedValue({ error: 'The questions changed; reload the page.' });
    render(ui());
    fireEvent.change(boxes()[0] as HTMLTextAreaElement, { target: { value: 'new' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole('alert').textContent).toBe('The questions changed; reload the page.');
    expect(status(0)).toBe('error');
  });

  it('shows an alert when the call throws', async () => {
    save.mockRejectedValue(new Error('network'));
    render(ui());
    fireEvent.change(boxes()[0] as HTMLTextAreaElement, { target: { value: 'new' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(status(0)).toBe('error');
  });
});
