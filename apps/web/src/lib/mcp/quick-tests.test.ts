// Pure parts of the quick-test MCP data functions: session number mapping and the server-side classify choices.
import { CLASSIFY_CHOICES } from '@quire/shared';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/projects', () => ({ projectBase: vi.fn(), projectMeta: vi.fn() }));
vi.mock('@/lib/sessions', () => ({
  isLearned: (s: { kind: 'lecture' | 'recitation'; number: number }, m: Record<string, number | null>) =>
    m[s.kind] === null || s.number <= (m[s.kind] as number),
  listSessions: vi.fn(),
}));
vi.mock('@/lib/ai/grading', () => ({ applyGradeFeedback: vi.fn(), gradeOutputSchema: { parse: vi.fn() } }));
vi.mock('@/lib/ai/tests', () => ({ runReread: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/test-submissions', () => ({ getSubmission: vi.fn() }));
vi.mock('@/lib/tests', () => ({ getTest: vi.fn() }));
vi.mock('./courses', () => ({ resolveCourse: vi.fn() }));

const { checkFeedbackNumbers, prepareQuestions, QuickTestToolError, sessionsFromNumbers } = await import(
  './quick-tests'
);
const { quickQuestionRows } = await import('@/lib/ai/quick-tests');

const sess = (kind: 'lecture' | 'recitation', number: number, id = `${kind}-${number}`) =>
  ({ id, kind, number, title: `T${number}` }) as never;
const all = [sess('lecture', 1), sess('lecture', 2), sess('recitation', 1), sess('recitation', 1, 'rec-1b')];
const open = { lecture: null, recitation: null };

describe('sessionsFromNumbers', () => {
  it('maps lecture and recitation numbers independently', () => {
    const picked = sessionsFromNumbers(all, 'c', open, { lecture: [2], recitation: [1] });
    expect(picked.map((s) => s.id)).toEqual(['lecture-2', 'recitation-1', 'rec-1b']);
  });

  it('includes every session sharing a kind and number, and ignores repeated numbers', () => {
    expect(sessionsFromNumbers(all, 'c', open, { recitation: [1, 1] })).toHaveLength(2);
  });

  it('gives no sessions when no numbers are sent', () => {
    expect(sessionsFromNumbers(all, 'c', open, {})).toEqual([]);
  });

  it('refuses an unknown number', () => {
    expect(() => sessionsFromNumbers(all, 'c', open, { lecture: [7] })).toThrow(
      'No lecture 7 in course "c".',
    );
  });

  it('refuses a session past the learned-through marker', () => {
    const marker = { lecture: 1, recitation: null };
    expect(() => sessionsFromNumbers(all, 'c', marker, { lecture: [2] })).toThrow(QuickTestToolError);
    expect(() => sessionsFromNumbers(all, 'c', marker, { lecture: [2] })).toThrow(
      'Lecture 2 is past the learned-through marker (lecture 1); only learned sessions can go into a quick test.',
    );
    expect(sessionsFromNumbers(all, 'c', marker, { recitation: [1] })).toHaveLength(2);
  });
});

const recall = { type: 'recall' as const, prompt: 'Define X', modelAnswer: 'X is Y' };
const classify = { type: 'classify' as const, prompt: 'Claim', modelAnswer: 'True because Z' };

describe('prepareQuestions', () => {
  it.each(['prove-refute-open', 'true-false-reason', 'design'] as const)(
    'stores the %s choice set whatever was sent, and none for recall',
    (format) => {
      const { out } = prepareQuestions(
        [
          { ...recall, choices: ['a'] },
          { ...classify, choices: ['x', 'y'] },
        ],
        format,
      );
      const rows = quickQuestionRows('t', out, format);
      expect(rows[0]?.choices).toBeNull();
      const set = CLASSIFY_CHOICES[format];
      expect(rows[1]?.choices).toEqual(set ? [...set] : null);
    },
  );

  it('sends no notice when no choices were sent, or the same ones', () => {
    expect(prepareQuestions([recall, classify], 'true-false-reason').notice).toBeUndefined();
    const same = [...(CLASSIFY_CHOICES['true-false-reason'] ?? [])];
    expect(prepareQuestions([{ ...classify, choices: same }], 'true-false-reason').notice).toBeUndefined();
  });

  it('notices when sent choices differ from the stored ones', () => {
    const { notice } = prepareQuestions([{ ...classify, choices: ['Yes', 'No'] }], 'true-false-reason');
    expect(notice).toBe(
      `choices you sent were replaced by the course's classify format (true-false-reason: ${CLASSIFY_CHOICES['true-false-reason']?.join(' · ')})`,
    );
    expect(prepareQuestions([{ ...recall, choices: ['a'] }], 'design').notice).toMatch(/design: no choices/);
  });

  it('rejects an empty prompt', () => {
    expect(() => prepareQuestions([{ ...recall, prompt: '   ' }], 'design')).toThrow();
  });
});

describe('checkFeedbackNumbers', () => {
  const qs = [1, 2, 3, 4, 5].map((n) => ({ n }));

  it('accepts exactly one entry per question, in any order', () => {
    expect(() =>
      checkFeedbackNumbers(
        qs,
        [5, 3, 1, 2, 4].map((n) => ({ n })),
      ),
    ).not.toThrow();
  });

  it('names the missing numbers', () => {
    expect(() =>
      checkFeedbackNumbers(
        qs,
        [1, 2, 3, 5].map((n) => ({ n })),
      ),
    ).toThrow('Feedback must have exactly one entry per question (1-5). Missing: 4.');
  });

  it('names an unknown number', () => {
    expect(() =>
      checkFeedbackNumbers(
        qs,
        [1, 2, 3, 4, 5, 7].map((n) => ({ n })),
      ),
    ).toThrow('Feedback must have exactly one entry per question (1-5). Unknown: 7.');
  });

  it('names a duplicate', () => {
    expect(() =>
      checkFeedbackNumbers(
        qs,
        [1, 2, 2, 3, 4, 5].map((n) => ({ n })),
      ),
    ).toThrow('Feedback must have exactly one entry per question (1-5). Duplicate: 2.');
  });

  it('reports every problem in one message', () => {
    expect(() =>
      checkFeedbackNumbers(
        qs,
        [1, 2, 2, 3, 5, 7].map((n) => ({ n })),
      ),
    ).toThrow(
      'Feedback must have exactly one entry per question (1-5). Missing: 4. Unknown: 7. Duplicate: 2.',
    );
  });
});
