// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  requireViewer: vi.fn(async () => ({ userId: 'u1', role: 'user', via: 'session' })),
  requireSession: vi.fn(async () => 'tester'),
  getOwnedProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'c', kind: 'course' })),
  save: vi.fn(async () => {}),
  submit: vi.fn(async () => ({ submissionId: 's', gradingStatus: 'queued' })),
  retry: vi.fn(async () => {}),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/require-viewer', () => ({ requireViewer: m.requireViewer }));
vi.mock('@/lib/require-session', () => ({ requireSession: m.requireSession }));
vi.mock('@/lib/projects', () => ({
  getOwnedProjectBySlug: m.getOwnedProjectBySlug,
  projectBase: () => '/courses/c',
}));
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

import { JobQueueFullError } from '@/core/jobs/queue';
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
    expect(m.submit).toHaveBeenCalledWith({
      projectId: 'p1',
      testId: 't',
      login: 'tester',
      userId: 'u1',
      answers: [ok],
    });
    expect(m.revalidatePath.mock.calls.map((c) => c[0])).toEqual(['/courses/c/tests', '/courses/c/tests/t']);
  });

  it("checks the viewer before resolving the project, and resolves it among the viewer's own", async () => {
    await saveQuickAnswerAction('c', 't', ok);
    await submitQuickTestAction('c', 't', [ok]);
    const [s1, s2] = m.requireViewer.mock.invocationCallOrder;
    const [p1, p2] = m.getOwnedProjectBySlug.mock.invocationCallOrder;
    expect(s1).toBeLessThan(p1!);
    expect(s2).toBeLessThan(p2!);
    expect(m.getOwnedProjectBySlug).toHaveBeenCalledWith({ userId: 'u1', role: 'user', via: 'session' }, 'c');
  });

  it('retry checks the viewer first, passes the login and user, and revalidates both pages', async () => {
    expect(await retryGradingAction('c', 't')).toEqual({ ok: true });
    expect(m.retry).toHaveBeenCalledWith('p1', 't', 'tester', 'u1');
    expect(m.requireViewer.mock.invocationCallOrder[0]).toBeLessThan(
      m.getOwnedProjectBySlug.mock.invocationCallOrder[0]!,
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

  it('a full job queue reaches the user as its own message on submit and retry', async () => {
    const full = new JobQueueFullError(200);
    m.submit.mockRejectedValueOnce(full);
    expect(await submitQuickTestAction('c', 't', [ok])).toEqual({ error: full.message });
    m.retry.mockRejectedValueOnce(full);
    expect(await retryGradingAction('c', 't')).toEqual({ error: full.message });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });
});
