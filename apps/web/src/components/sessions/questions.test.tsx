import type { Chapter, CompanionMark } from '@quire/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.fn();
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast }) }));

import { ClearQuestions } from './questions';
import type { useMarks } from './use-marks';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mk = (n: number, t: number, extra: Partial<CompanionMark> = {}): CompanionMark => ({
  id: id(n),
  t,
  cleared: false,
  ...extra,
});
const CHAPTERS: Chapter[] = [
  { start: 0, end: 300, label: 'recap', action: 'skip', summary: 'Last week in brief' },
  { start: 330, end: 1000, label: 'proof', action: 'try-first', summary: 'סיכום של ההוכחה' },
];

function fake(list: CompanionMark[]) {
  return {
    marks: list,
    status: {},
    add: vi.fn(),
    setNote: vi.fn(),
    setCleared: vi.fn(),
    remove: vi.fn(),
    restore: vi.fn(),
    retry: vi.fn(),
  } satisfies ReturnType<typeof useMarks>;
}
const ui = (m: ReturnType<typeof fake>, over: Partial<React.ComponentProps<typeof ClearQuestions>> = {}) => (
  <ClearQuestions
    marks={m}
    chapters={CHAPTERS}
    url={null}
    deck={{ id: 'deck-1', title: 'Week one slides' }}
    heading="Lecture 3"
    courseName="Demo course"
    {...over}
  />
);

beforeEach(() => toast.mockClear());
afterEach(() => cleanup());

describe('ClearQuestions', () => {
  it('groups rows by chapter and puts the rest under the outside group', () => {
    render(ui(fake([mk(1, 5), mk(2, 400, { note: 'a step' }), mk(3, 5000)])));
    expect(screen.getAllByTestId('question-row')).toHaveLength(3);
    expect(screen.getByText('Outside the chapter map')).toBeInTheDocument();
    expect(screen.getByText('Last week in brief')).toBeInTheDocument();
  });

  it('sets dir on notes and summaries, and ltr on times', () => {
    render(ui(fake([mk(2, 400, { note: 'למה זה נכון' })])));
    expect(screen.getByDisplayValue('למה זה נכון')).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('סיכום של ההוכחה')).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('5:30–16:40')).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText('6:40')).toHaveAttribute('dir', 'ltr');
  });

  it('hides cleared rows until Show cleared', () => {
    render(ui(fake([mk(1, 5), mk(2, 6, { cleared: true })])));
    expect(screen.getAllByTestId('question-row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show cleared (1)' }));
    expect(screen.getAllByTestId('question-row')).toHaveLength(2);
  });

  it('the checkbox clears one mark', () => {
    const m = fake([mk(1, 5)]);
    render(ui(m));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Cleared' }));
    expect(m.setCleared).toHaveBeenCalledWith([id(1)], true);
  });

  it('Mark all cleared passes every open id', () => {
    const m = fake([mk(1, 5), mk(2, 6), mk(3, 7, { cleared: true })]);
    render(ui(m));
    fireEvent.click(screen.getByRole('button', { name: 'Mark all cleared' }));
    expect(m.setCleared).toHaveBeenCalledWith([id(1), id(2)], true);
  });

  it('saves a note on blur and on Enter, not when unchanged', () => {
    const m = fake([mk(1, 5, { note: 'old' })]);
    render(ui(m));
    const box = screen.getByLabelText('Note for mark at 0:05');
    fireEvent.blur(box);
    expect(m.setNote).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'new' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(m.setNote).toHaveBeenCalledWith(id(1), 'new');
  });

  it('delete offers Undo, which re-adds the same mark', () => {
    const m = fake([mk(1, 5, { note: 'why' })]);
    render(ui(m));
    fireEvent.click(screen.getByRole('button', { name: 'Delete mark at 0:05' }));
    expect(m.remove).toHaveBeenCalledWith(id(1));
    toast.mock.calls[0]?.[0].action.onClick();
    expect(m.restore).toHaveBeenCalledWith(mk(1, 5, { note: 'why' }));
  });

  it('shows Retry on a failed row', () => {
    const m = { ...fake([mk(1, 5)]), status: { [id(1)]: 'failed' as const } };
    render(ui(m));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(m.retry).toHaveBeenCalledWith(id(1));
  });

  it('Ask in chat dispatches quire:ask with the deck and a draft', () => {
    const seen: CustomEvent[] = [];
    const on = (e: Event) => seen.push(e as CustomEvent);
    window.addEventListener('quire:ask', on);
    render(ui(fake([mk(1, 5, { note: 'why' }), mk(2, 750, { cleared: true })])));
    fireEvent.click(screen.getByRole('button', { name: 'Ask in chat (1)' }));
    window.removeEventListener('quire:ask', on);
    expect(seen).toHaveLength(1);
    const d = seen[0]?.detail;
    expect(d.documentId).toBe('deck-1');
    expect(d.documentTitle).toBe('Week one slides');
    expect(d.draft).toContain('0:05: why');
    expect(d.draft).not.toContain('12:30');
  });

  it('disables the actions with no open mark', () => {
    render(ui(fake([mk(1, 5, { cleared: true })])));
    expect(screen.getByRole('button', { name: 'Ask in chat (0)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();
  });

  it('Copy writes the same text to the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const seen: CustomEvent[] = [];
    const on = (e: Event) => seen.push(e as CustomEvent);
    window.addEventListener('quire:ask', on);
    render(ui(fake([mk(1, 5, { note: 'why' })])));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask in chat (1)' }));
    window.removeEventListener('quire:ask', on);
    expect(writeText).toHaveBeenCalledWith(seen[0]?.detail.draft);
  });

  it('says so when the clipboard is unavailable', () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    render(ui(fake([mk(1, 5)])));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(toast).toHaveBeenCalledWith({ message: "Copy isn't available here" });
  });

  it('opens the recording ten seconds before the mark, never before zero', () => {
    render(ui(fake([mk(1, 5), mk(2, 400)]), { url: 'https://www.youtube.com/watch?v=abc123' }));
    const first = within(screen.getAllByTestId('question-row')[0] as HTMLElement).getByRole('link');
    expect(first).toHaveAttribute('href', expect.stringContaining('t=0'));
    expect(first).toHaveAttribute('rel', 'noopener noreferrer');
    const second = within(screen.getAllByTestId('question-row')[1] as HTMLElement).getByRole('link');
    expect(second).toHaveAttribute('href', expect.stringContaining('t=390'));
  });
});
