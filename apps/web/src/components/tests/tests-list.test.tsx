import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Test } from '@/db/schema';
import { TestsList } from './tests-list';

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
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardRow: ({ title, meta }: { title: React.ReactNode; meta: React.ReactNode }) => (
    <div>
      {title}
      {meta}
    </div>
  ),
  Icon: () => null,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/app/actions/tests', () => ({
  estimateQuickTestAction: vi.fn(),
  estimateTestAction: vi.fn(),
  startQuickTestAction: vi.fn(),
  startTestAction: vi.fn(),
}));
vi.mock('@/components/project-context', () => ({ useProject: () => ({ base: '/c/x' }) }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: () => null,
  DialogActions: () => null,
}));
vi.mock('@/components/ui/poll-while', () => ({
  PollWhile: ({ active }: { active: boolean }) => <i data-testid="poll" data-active={active} />,
}));

const test = (id: string, format: 'quick' | 'paper'): Test =>
  ({
    id,
    title: `Test ${id}`,
    format,
    kind: 'weekly',
    status: 'ready',
    createdAt: new Date('2026-01-02'),
  }) as unknown as Test;

function renderList(
  tests: Test[],
  grading: Record<string, { status: never; score: number | null; max: number }>,
) {
  return render(
    <TestsList
      slug="x"
      tests={tests}
      sessions={[]}
      quickSessions={[]}
      learnedThrough={{ lecture: null, recitation: null }}
      practiceExams={0}
      weeksSinceTriweekly={null}
      canGenerate={false}
      grading={grading}
    />,
  );
}
const meta = (title: string) =>
  screen.getByText(title).parentElement?.querySelector('[data-testid="test-meta"]');

describe('quick-test status in History', () => {
  it.each([
    ['a quick test with no submission', undefined, 'ready to take'],
    ['a draft', 'draft', 'in progress'],
    ['a queued submission', 'queued', 'grading…'],
    ['a grading submission', 'grading', 'grading…'],
    ['a chat-graded submission', 'chat', 'grade in chat'],
    ['a failed grading', 'failed', 'grading failed'],
    ['a graded submission', 'done', 'marked'],
  ])('%s says %s', (_n, status, label) => {
    renderList([test('q', 'quick')], status ? { q: { status: status as never, score: null, max: 25 } } : {});
    expect(meta('Test q')).toHaveTextContent(`quick · ${label} ·`);
  });

  it('adds the grading score to a graded quick test', () => {
    renderList([test('q', 'quick')], { q: { status: 'done' as never, score: 17, max: 25 } });
    expect(meta('Test q')).toHaveTextContent('quick · marked · 17/25 ·');
  });

  it('adds the grading score once the test itself is marked', () => {
    renderList([{ ...test('q', 'quick'), status: 'marked' } as Test], {
      q: { status: 'done' as never, score: 17, max: 25 },
    });
    expect(meta('Test q')).toHaveTextContent('quick · marked · 17/25 ·');
  });

  it('leaves a paper test as "ready to take"', () => {
    renderList([test('p', 'paper')], {});
    expect(meta('Test p')).toHaveTextContent('weekly · ready to take');
  });

  it('polls while any submission is queued or grading', () => {
    renderList([test('q', 'quick')], { q: { status: 'grading' as never, score: null, max: 25 } });
    expect(screen.getByTestId('poll')).toHaveAttribute('data-active', 'true');
  });

  it('does not poll for finished or draft submissions', () => {
    renderList([test('q', 'quick')], { q: { status: 'done' as never, score: 3, max: 25 } });
    expect(screen.getByTestId('poll')).toHaveAttribute('data-active', 'false');
  });
});
