// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { gradeModel, gradeOutputSchema, matchFeedback } from './grading';
import { mockChat } from './mock';
import { GRADE_SYSTEM } from './prompts/tests';
import { aiSettingsSchema } from './settings';
import { parseJsonObject } from './tests';

const fb = (n: number, extra: Record<string, unknown> = {}) => ({
  n,
  verdict: 'partial',
  score: 3,
  comment: 'c',
  fix: 'f',
  ...extra,
});

describe('GRADE_SYSTEM and the mock grader', () => {
  it('is tagged for the mock and the ledger', () => {
    expect(GRADE_SYSTEM.startsWith('[task:test-grade]')).toBe(true);
  });
  it('grades Q1 correct 5 and every other question partial 3', () => {
    const user =
      '## Q1 (recall; concept: a)\n<question>x</question>\n\n## Q2 (recall; concept: b)\n<question>y</question>';
    const res = mockChat(
      [
        { role: 'system', content: GRADE_SYSTEM },
        { role: 'user', content: user },
      ],
      'm',
      { json: true },
    );
    const out = gradeOutputSchema.parse(parseJsonObject(res.text));
    expect(out.feedback.map((f) => [f.n, f.verdict, f.score])).toEqual([
      [1, 'correct', 5],
      [2, 'partial', 3],
    ]);
    expect(out.feedback[1]?.fix).not.toBe('');
  });
});

describe('gradeOutputSchema', () => {
  it('accepts a valid object and defaults overall to empty', () => {
    const out = gradeOutputSchema.parse({ feedback: [fb(1)] });
    expect(out.overall).toBe('');
    expect(out.feedback[0]).toMatchObject({ n: 1, verdict: 'partial', score: 3 });
  });
  it('rounds a fractional score', () => {
    expect(gradeOutputSchema.parse({ feedback: [fb(1, { score: 4.6 })] }).feedback[0]?.score).toBe(5);
  });
  it('rejects a score above 5, an unknown verdict and an empty feedback list', () => {
    expect(gradeOutputSchema.safeParse({ feedback: [fb(1, { score: 6 })] }).success).toBe(false);
    expect(gradeOutputSchema.safeParse({ feedback: [fb(1, { verdict: 'great' })] }).success).toBe(false);
    expect(gradeOutputSchema.safeParse({ feedback: [] }).success).toBe(false);
  });
});

describe('matchFeedback', () => {
  const qs = [
    { id: 'q1', n: 1 },
    { id: 'q2', n: 2 },
  ];
  const parse = (...ns: number[]) => gradeOutputSchema.parse({ feedback: ns.map((n) => fb(n)) });
  it('keys feedback by question id', () => {
    expect([...matchFeedback(qs, parse(2, 1)).keys()]).toEqual(['q1', 'q2']);
  });
  it('throws when a question is skipped or graded twice', () => {
    expect(() => matchFeedback(qs, parse(1))).toThrow('skipped question 2');
    expect(() => matchFeedback(qs, parse(1, 2, 2))).toThrow('question 2 twice');
  });
  it('drops an unknown question number', () => {
    expect(matchFeedback(qs, parse(1, 2, 9)).size).toBe(2);
  });
});

describe('gradeModel', () => {
  it('falls back to the weekly model, and prefers testGrade when set', () => {
    const s = aiSettingsSchema.parse({});
    expect(gradeModel(s)).toBe(s.models.testWeekly);
    const t = aiSettingsSchema.parse({ models: { testGrade: 'claude-haiku-5-5' } });
    expect(gradeModel(t)).toBe('claude-haiku-5-5');
  });
});
