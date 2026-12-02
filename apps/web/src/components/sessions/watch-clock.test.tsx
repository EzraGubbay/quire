import type { Chapter } from '@quire/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.fn();
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast }) }));
const change = vi.fn();
vi.mock('@/app/actions/session-companions', () => ({
  changeMarkAction: (...a: unknown[]) => change(...a),
}));

import { useMarks } from './use-marks';
import { WatchClock } from './watch-clock';

const CHAPTERS: Chapter[] = [
  { start: 0, end: 300, label: 'recap', action: 'skip', summary: 'Last week' },
  { start: 300, end: 1200, label: 'new-idea', action: '2x', summary: 'A new idea' },
  { start: 1500, end: 1800, label: 'proof', action: '1.5x', summary: 'A proof' },
];

function Harness({ sessionId = 'sess-1', chapters = [] }: { sessionId?: string; chapters?: Chapter[] }) {
  const marks = useMarks('demo', sessionId, []);
  return <WatchClock sessionId={sessionId} marks={marks} chapters={chapters} />;
}

const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const mark = () => fireEvent.click(screen.getByTestId('mark-btn'));
const lastOp = () => change.mock.calls.at(-1)?.[2];

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2030-01-01T10:00:00Z'));
  toast.mockClear();
  change.mockReset();
  change.mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('WatchClock', () => {
  it('marks the clock time, with a uuid id and an Undo toast', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    advance(10_000);
    mark();
    expect(lastOp()).toMatchObject({ op: 'add', t: 10 });
    expect(lastOp().id).toMatch(/^[0-9a-f-]{36}$/);
    const t = toast.mock.calls[0]?.[0];
    expect(t.message).toBe('Marked 0:10');
    t.action.onClick();
    expect(lastOp()).toMatchObject({ op: 'delete', id: change.mock.calls[0]?.[2].id });
  });

  it('ignores a second tap in the same clock second, and never takes focus', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    advance(3_000);
    mark();
    mark();
    expect(change).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(document.body);
    advance(1_000);
    mark();
    expect(change).toHaveBeenCalledTimes(2);
  });

  it('saves the optional note of the newest mark on Enter', () => {
    render(<Harness />);
    mark();
    const field = screen.getByLabelText('A few words (optional)');
    fireEvent.change(field, { target: { value: 'why is it so?' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(lastOp()).toMatchObject({ op: 'note', note: 'why is it so?' });
    expect(screen.queryByLabelText('A few words (optional)')).toBeNull();
  });

  it('cycles the speed and persists the clock', () => {
    render(<Harness />);
    const speed = screen.getByRole('button', { name: /^Speed/ });
    fireEvent.click(speed);
    expect(speed.textContent).toBe('1.25×');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    const stored = JSON.parse(localStorage.getItem('quire.companion.clock.sess-1') ?? 'null');
    expect(stored).toMatchObject({ speed: 1.25, base: 0 });
    expect(stored.startedAt).toBeGreaterThan(0);
    expect(localStorage.getItem('quire.companion.speed')).toBe('1.25');
  });

  it('restores a running clock at the right time after a remount', () => {
    const first = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    advance(5_000);
    first.unmount();
    vi.setSystemTime(Date.now() + 60_000);
    render(<Harness />);
    expect(screen.getByTestId('clock-time').textContent).toBe('1:05');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it('sets the time by hand, and shows an alert for a bad value', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Set time' }));
    const field = screen.getByLabelText('Time in the recording');
    fireEvent.change(field, { target: { value: 'abc' } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.change(field, { target: { value: '12.30' } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    expect(screen.getByTestId('clock-time').textContent).toBe('12:30');
    mark();
    expect(lastOp()).toMatchObject({ op: 'add', t: 750 });
  });

  it('shows the floating button only while the clock runs', () => {
    render(<Harness />);
    expect(screen.queryByTestId('mark-fab')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    fireEvent.click(screen.getByTestId('mark-fab'));
    expect(lastOp()).toMatchObject({ op: 'add' });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.queryByTestId('mark-fab')).toBeNull();
  });

  it('reads as a timer, with the time in a ltr span and a plain accessible name on "?"', () => {
    render(<Harness />);
    const timer = screen.getByRole('timer');
    expect(timer.getAttribute('aria-live')).toBe('off');
    expect(screen.getByTestId('clock-time').getAttribute('dir')).toBe('ltr');
    expect(screen.getByTestId('mark-btn').getAttribute('aria-label')).toBe('Mark a question');
  });

  it('counts the open marks', () => {
    render(<Harness />);
    expect(screen.getByTestId('open-count').textContent).toBe('Questions (0 open)');
    mark();
    expect(screen.getByTestId('open-count').textContent).toBe('Questions (1 open)');
  });
});

describe('chapter hint', () => {
  const setTo = (value: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Set time' }));
    const field = screen.getByLabelText('Time in the recording');
    fireEvent.change(field, { target: { value } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
  };

  it('offers to set 2x inside a 2x chapter at 1x', () => {
    render(<Harness chapters={CHAPTERS} />);
    setTo('6.00');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByTestId('chapter-hint').textContent).toContain('new idea: watch at 2x');
    fireEvent.click(screen.getByRole('button', { name: /^Set 2/ }));
    expect(screen.getByRole('button', { name: 'Speed 2x' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Set 2/ })).toBeNull();
  });

  it('offers to skip to the end of a skip chapter', () => {
    render(<Harness chapters={CHAPTERS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    fireEvent.click(screen.getByRole('button', { name: /^Skip to 5:00/ }));
    expect(screen.getByTestId('clock-time').textContent).toBe('5:00');
  });

  it('shows no hint in a gap, with no chapters, or while paused', () => {
    render(<Harness chapters={CHAPTERS} />);
    setTo('21.00');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.queryByTestId('chapter-hint')).toBeNull();
    cleanup();
    localStorage.clear();
    render(<Harness chapters={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.queryByTestId('chapter-hint')).toBeNull();
    cleanup();
    localStorage.clear();
    render(<Harness chapters={CHAPTERS} />);
    expect(screen.queryByTestId('chapter-hint')).toBeNull();
  });
});
