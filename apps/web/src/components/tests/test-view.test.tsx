import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Test, TestQuestion } from '@/db/schema';
import { TestView } from './test-view';

const retry = vi.fn();
const refresh = vi.fn();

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
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));
vi.mock('@/app/actions/tests', () => ({
  deleteTestAction: vi.fn(),
  finishMarkingAction: vi.fn(),
  markQuestionAction: vi.fn(),
  retryGradingAction: (...a: unknown[]) => retry(...a),
  saveQuickAnswerAction: vi.fn(),
  submitQuickTestAction: vi.fn(),
}));
vi.mock('@/components/project-context', () => ({ useProject: () => ({ base: '/c/x' }) }));
vi.mock('@/components/documents/markdown-view', () => ({
  MarkdownView: ({ html }: { html: string }) => <div>{html}</div>,
}));
vi.mock('@/components/ui/poll-while', () => ({ PollWhile: () => null }));
vi.mock('@/components/ui/segmented', () => ({ Segmented: () => null }));

const test = {
  id: 't1',
  title: 'Quick',
  format: 'quick',
  kind: 'weekly',
  status: 'ready',
} as unknown as Test;
const questions = [
  { id: 'q1', n: 1, type: 'recall', choices: null, points: 1, concept: null, body: '', modelAnswer: '' },
] as unknown as TestQuestion[];

function renderView(submission: { status: never; error: string | null; overall: string | null }) {
  return render(
    <TestView
      slug="x"
      test={test}
      questions={questions}
      html={{ q1: 'body' }}
      answerHtml={{ q1: 'model' }}
      reread={[]}
      rereadPending={false}
      submission={submission}
      initialAnswers={{ q1: { answer: 'a', choice: null } }}
      submittedHtml={{ q1: 'a' }}
    />,
  );
}

describe('quick-test grading failure', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the error with a Retry button that re-queues and refreshes', async () => {
    retry.mockResolvedValue({ ok: true });
    renderView({ status: 'failed' as never, error: 'The grader timed out.', overall: null });
    expect(screen.getByTestId('grading-failed')).toHaveTextContent('Grading failed. The grader timed out.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry grading' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(retry).toHaveBeenCalledWith('x', 't1');
  });

  it('keeps the page and shows the message when the retry is refused', async () => {
    retry.mockResolvedValue({ error: 'Only a failed grading can be retried.' });
    renderView({ status: 'failed' as never, error: 'Boom.', overall: null });
    fireEvent.click(screen.getByRole('button', { name: 'Retry grading' }));
    expect(await screen.findByText('Only a failed grading can be retried.')).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('hints at the automatic retry while queued after a failed attempt', () => {
    renderView({ status: 'queued' as never, error: 'Transient.', overall: null });
    expect(screen.getByTestId('grading-banner')).toBeVisible();
    expect(screen.getByTestId('grading-retrying')).toHaveTextContent('retrying automatically');
    expect(screen.queryByTestId('grading-failed')).toBeNull();
  });
});

describe('quick-test graded view', () => {
  const marked = { ...test, status: 'marked' } as unknown as Test;
  const feedback = { q1: { verdict: 'partial' as const, score: 3, commentHtml: 'close', fixHtml: 'add it' } };

  it('stays read-only with feedback under the question, the score and the overall line', () => {
    render(
      <TestView
        slug="x"
        test={marked}
        questions={questions}
        html={{ q1: 'body' }}
        answerHtml={{ q1: 'model' }}
        reread={[]}
        rereadPending={false}
        submission={{ status: 'done', error: null, overall: 'ok' }}
        initialAnswers={{ q1: { answer: 'a', choice: null } }}
        submittedHtml={{ q1: 'a' }}
        feedback={feedback}
        overallHtml="Statements are right."
      />,
    );
    expect(screen.getByTestId('quick-score')).toHaveTextContent('Graded: 3 / 5.');
    expect(screen.getByTestId('grading-overall')).toHaveTextContent('Statements are right.');
    expect(screen.getByTestId('question-feedback')).toHaveAttribute('data-verdict', 'partial');
    expect(screen.queryByRole('button', { name: 'Finish marking' })).toBeNull();
    expect(screen.queryByTestId('grading-failed')).toBeNull();
  });
});
