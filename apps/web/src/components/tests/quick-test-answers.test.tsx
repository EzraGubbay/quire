import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestQuestion } from '@/db/schema';
import { DESIGN_SCAFFOLD, QuickTestAnswers } from './quick-test-answers';

const push = vi.fn();
const save = vi.fn();
const submit = vi.fn();

vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); plain stand-ins suffice.
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: { variant?: string; size?: string } & Record<string, unknown>) => <button type="button" {...props} />,
  Icon: () => null,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock('@/app/actions/tests', () => ({
  saveQuickAnswerAction: (...a: unknown[]) => save(...a),
  submitQuickTestAction: (...a: unknown[]) => submit(...a),
}));
vi.mock('@/components/project-context', () => ({ useProject: () => ({ base: '/c/x' }) }));
vi.mock('@/components/documents/markdown-view', () => ({
  MarkdownView: ({ html }: { html: string }) => <div data-testid="md">{html}</div>,
}));
vi.mock('@/lib/markdown-client', () => ({
  renderMarkdownClient: async (text: string) => `<p>${text}</p>`,
}));

const q = (n: number, type: string, choices: string[] | null): TestQuestion =>
  ({
    id: `00000000-0000-4000-8000-00000000000${n}`,
    n,
    type,
    choices,
    points: 1,
    concept: null,
    body: '',
    modelAnswer: '',
  }) as unknown as TestQuestion;
const recall = q(1, 'recall', null);
const tf = q(2, 'classify', ['True', 'False']);
const design = q(3, 'classify', null);
const questions = [recall, tf, design];
const html = Object.fromEntries(questions.map((x) => [x.id, `body ${x.n}`]));
const answerHtml = Object.fromEntries(questions.map((x) => [x.id, `model ${x.n}`]));

function renderEditable(initial: Record<string, { answer: string; choice: string | null }> = {}) {
  return render(
    <QuickTestAnswers
      slug="x"
      testId="t1"
      questions={questions}
      html={html}
      answerHtml={answerHtml}
      initial={initial}
      status={null}
      submittedHtml={{}}
    />,
  );
}
const card = (i: number) => screen.getAllByTestId('test-question')[i] as HTMLElement;
const statusOf = (i: number) => within(card(i)).getByTestId('save-status').getAttribute('data-status');

beforeEach(() => {
  vi.useFakeTimers();
  save.mockResolvedValue({ ok: true });
  submit.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('answer cards', () => {
  it('renders one dir=auto textbox per question and radios only for the choice question', () => {
    renderEditable();
    const boxes = screen.getAllByRole('textbox');
    expect(boxes).toHaveLength(3);
    for (const b of boxes) expect(b).toHaveAttribute('dir', 'auto');
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(within(card(1)).getByRole('radio', { name: 'True' })).toBeInTheDocument();
    expect(within(card(1)).getByRole('radio', { name: 'False' })).toBeInTheDocument();
  });

  it('starts a design question with the Idea / Algorithm / Correctness / Time scaffold', () => {
    renderEditable();
    const box = screen.getByLabelText('Answer to question 3') as HTMLTextAreaElement;
    expect(box.value).toBe(DESIGN_SCAFFOLD);
    for (const h of ['### Idea', '### Algorithm', '### Correctness', '### Time'])
      expect(box.value).toContain(h);
    expect((screen.getByLabelText('Answer to question 1') as HTMLTextAreaElement).value).toBe('');
  });

  it('shows saved answers and choices', () => {
    renderEditable({
      [recall.id]: { answer: 'kept', choice: null },
      [tf.id]: { answer: '', choice: 'False' },
    });
    expect((screen.getByLabelText('Answer to question 1') as HTMLTextAreaElement).value).toBe('kept');
    expect(screen.getByRole('radio', { name: 'False' })).toBeChecked();
  });
});

describe('autosave', () => {
  it('saves once, 1.2 s after typing stops, with the latest text; status goes dirty, saving, saved', async () => {
    renderEditable();
    const box = screen.getByLabelText('Answer to question 1');
    fireEvent.change(box, { target: { value: 'two' } });
    fireEvent.change(box, { target: { value: 'two threads' } });
    expect(statusOf(0)).toBe('dirty');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(save).not.toHaveBeenCalled();
    let release: (v: unknown) => void = () => {};
    save.mockReturnValueOnce(new Promise((r) => (release = r)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('x', 't1', {
      questionId: recall.id,
      answer: 'two threads',
      choice: null,
    });
    expect(statusOf(0)).toBe('saving');
    await act(async () => release({ ok: true }));
    expect(statusOf(0)).toBe('saved');
  });

  it('saves a clicked radio immediately with its choice', async () => {
    renderEditable();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'True' }));
    });
    expect(save).toHaveBeenCalledWith('x', 't1', {
      questionId: tf.id,
      answer: '',
      choice: 'True',
    });
    expect(statusOf(1)).toBe('saved');
  });

  it('flushes a pending edit on blur and marks a failed save', async () => {
    save.mockResolvedValue({ error: 'nope' });
    renderEditable();
    const box = screen.getByLabelText('Answer to question 1');
    fireEvent.change(box, { target: { value: 'x' } });
    await act(async () => {
      fireEvent.blur(box);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(statusOf(0)).toBe('error');
  });

  it('does not store an untouched design scaffold', async () => {
    renderEditable();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'False' }));
    });
    const box = screen.getByLabelText('Answer to question 3');
    fireEvent.change(box, { target: { value: `${DESIGN_SCAFFOLD}done` } });
    fireEvent.change(box, { target: { value: DESIGN_SCAFFOLD } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300);
    });
    expect(save).toHaveBeenLastCalledWith('x', 't1', { questionId: design.id, answer: '', choice: null });
  });
});

describe('preview', () => {
  it('renders the answer as Markdown when toggled on', async () => {
    renderEditable();
    const c = card(0);
    expect(within(c).queryByTestId('answer-preview')).toBeNull();
    fireEvent.change(within(c).getByRole('textbox'), { target: { value: 'a $x$' } });
    fireEvent.click(within(c).getByRole('button', { name: /Preview/ }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(within(c).getByTestId('answer-preview')).toHaveTextContent('<p>a $x$</p>');
  });
});

describe('submit', () => {
  it('asks to confirm when answers are blank, then sends every answer and returns to the list', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderEditable({ [recall.id]: { answer: 'kept', choice: null } });
    fireEvent.click(screen.getByRole('radio', { name: 'True' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit answers' }));
    });
    // Only the design question is blank (its scaffold is untouched).
    expect(confirm).toHaveBeenCalledWith('1 question has no answer. Submit anyway?');
    expect(submit).toHaveBeenCalledWith('x', 't1', [
      { questionId: recall.id, answer: 'kept', choice: null },
      { questionId: tf.id, answer: '', choice: 'True' },
      { questionId: design.id, answer: '', choice: null },
    ]);
    expect(push).toHaveBeenCalledWith('/c/x/tests');
  });

  it('does not submit when the confirm is declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderEditable();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit answers' }));
    });
    expect(submit).not.toHaveBeenCalled();
  });

  it('shows the error and stays when the server refuses', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    submit.mockResolvedValue({ error: 'Already submitted.' });
    renderEditable();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit answers' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Already submitted.');
    expect(push).not.toHaveBeenCalled();
  });
});

describe('after submit', () => {
  const renderSubmitted = (status: 'queued' | 'chat' | 'done') =>
    render(
      <QuickTestAnswers
        slug="x"
        testId="t1"
        questions={questions}
        html={html}
        answerHtml={answerHtml}
        initial={{ [tf.id]: { answer: '', choice: 'True' } }}
        status={status}
        submittedHtml={{ [recall.id]: '<p>my answer</p>' }}
      />,
    );

  it('is read-only with a grading banner, and reveals the model answer on request', () => {
    renderSubmitted('queued');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit answers' })).toBeNull();
    expect(screen.getByTestId('grading-banner')).toHaveTextContent('Grading…');
    expect(screen.getAllByTestId('submitted-answer')).toHaveLength(3);
    expect(within(card(0)).getByText('<p>my answer</p>')).toBeInTheDocument();
    expect(within(card(1)).getByText('Your choice: True')).toBeInTheDocument();
    expect(screen.queryByTestId('model-answer')).toBeNull();
    fireEvent.click(within(card(0)).getByRole('button', { name: /Reveal answer/ }));
    expect(within(card(0)).getByTestId('model-answer')).toHaveTextContent('model 1');
  });

  it('explains chat grading', () => {
    renderSubmitted('chat');
    expect(screen.getByTestId('grading-banner')).toHaveTextContent('graded in chat');
  });

  it('shows no banner once done', () => {
    renderSubmitted('done');
    expect(screen.queryByTestId('grading-banner')).toBeNull();
  });
});
