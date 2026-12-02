// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  requireSession: vi.fn(async () => 'tester'),
  getProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'c', kind: 'course' })),
  save: vi.fn(async () => {}),
  submit: vi.fn(async () => ({ submissionId: 's', gradingStatus: 'queued' })),
  retry: vi.fn(async () => {}),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/require-session', () => ({ requireSession: m.requireSession }));
vi.mock('@/lib/projects', () => ({ getProjectBySlug: m.getProjectBySlug, projectBase: () => '/courses/c' }));
vi.mock('next/cache', () => ({ revalidatePath: m.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/lib/ai/tests', () => ({}));
vi.mock('@/lib/ai/grading', () => ({ retryGrading: m.retry }));
vi.mock('@/lib/ai/ledger', () => ({ BudgetError: class extends Error {} }));
vi.mock('@/lib/files', () => ({ removeStoredFile: vi.fn() }));
vi.mock('@/lib/tests', () => ({ getTest: vi.fn() }));
vi.mock('@/lib/test-submissions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/test-submissions')>('@/lib/test-submissions');
  return { ...actual, saveDraftAnswer: m.save, submitQuickTest: m.submit };
});

import { SubmissionError } from '@/lib/test-submissions';
import { retryGradingAction, saveQuickAnswerAction, submitQuickTestAction } from './tests';

const QID = '11111111-1111-4111-8111-111111111111';
const ok = { questionId: QID, answer: 'a', choice: null };

describe('quick-test actions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects invalid input without touching the lib', async () => {
    expect(await saveQuickAnswerAction('c', 't', { ...ok, questionId: 'nope' })).toEqual({
      error: 'Invalid answer.',
    });
    expect(await saveQuickAnswerAction('c', 't', { ...ok, answer: 'x'.repeat(20_001) })).toEqual({
      error: 'Invalid answer.',
    });
    expect(await submitQuickTestAction('c', 't', [{ ...ok, questionId: 'nope' }])).toEqual({
      error: 'Invalid answers.',
    });
    expect(m.save).not.toHaveBeenCalled();
    expect(m.submit).not.toHaveBeenCalled();
  });

  it('passes a user-facing refusal through and hides other errors', async () => {
    m.save.mockRejectedValueOnce(new SubmissionError('Already submitted.'));
    expect(await saveQuickAnswerAction('c', 't', ok)).toEqual({ error: 'Already submitted.' });
    m.save.mockRejectedValueOnce(new Error('pg: relation x'));
    expect(await saveQuickAnswerAction('c', 't', ok)).toEqual({ error: 'Could not save.' });
    m.submit.mockRejectedValueOnce(new Error('pg: boom'));
    expect(await submitQuickTestAction('c', 't', [ok])).toEqual({ error: 'Could not submit.' });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });

  it('submit revalidates the list and the test page; autosave never does', async () => {
    expect(await saveQuickAnswerAction('c', 't', ok)).toEqual({ ok: true });
    expect(m.save).toHaveBeenCalledWith({ projectId: 'p1', testId: 't', login: 'tester', answer: ok });
    expect(m.revalidatePath).not.toHaveBeenCalled();
    expect(await submitQuickTestAction('c', 't', [ok])).toEqual({ ok: true });
    expect(m.revalidatePath.mock.calls.map((c) => c[0])).toEqual(['/courses/c/tests', '/courses/c/tests/t']);
  });

  it('checks the session before resolving the project', async () => {
    await saveQuickAnswerAction('c', 't', ok);
    await submitQuickTestAction('c', 't', [ok]);
    const [s1, s2] = m.requireSession.mock.invocationCallOrder;
    const [p1, p2] = m.getProjectBySlug.mock.invocationCallOrder;
    expect(s1).toBeLessThan(p1!);
    expect(s2).toBeLessThan(p2!);
  });

  it('retry checks the session first, passes the login and revalidates both pages', async () => {
    expect(await retryGradingAction('c', 't')).toEqual({ ok: true });
    expect(m.retry).toHaveBeenCalledWith('p1', 't', 'tester');
    expect(m.requireSession.mock.invocationCallOrder[0]).toBeLessThan(
      m.getProjectBySlug.mock.invocationCallOrder[0]!,
    );
    expect(m.revalidatePath.mock.calls.map((c) => c[0])).toEqual(['/courses/c/tests', '/courses/c/tests/t']);
  });

  it('retry passes a user-facing refusal through and hides other errors', async () => {
    m.retry.mockRejectedValueOnce(new SubmissionError('Only a failed grading can be retried.'));
    expect(await retryGradingAction('c', 't')).toEqual({ error: 'Only a failed grading can be retried.' });
    m.retry.mockRejectedValueOnce(new Error('pg: boom'));
    expect(await retryGradingAction('c', 't')).toEqual({ error: 'Could not retry.' });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });
});
