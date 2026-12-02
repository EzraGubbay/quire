// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mockChat } from './mock';
import { QUICK_SYSTEM } from './prompts/tests';
import { quickQuestionRows, quickTestOutputSchema } from './quick-tests';
import { parseJsonObject } from './tests';

const recall = (prompt = 'Define X.') => ({ type: 'recall', prompt, modelAnswer: 'X is Y.', concept: 'x' });
const classify = (prompt = 'Claim C.') => ({
  type: 'classify',
  prompt,
  choices: ['sent', 'by', 'model'],
  modelAnswer: 'True, because.',
  concept: 'c',
});
const out = (questions: unknown[]) => ({ questions });

describe('quickTestOutputSchema', () => {
  it('accepts 3 recall + 2 classify and 2 + 2', () => {
    expect(
      quickTestOutputSchema.safeParse(out([recall(), recall(), recall(), classify(), classify()])).success,
    ).toBe(true);
    expect(quickTestOutputSchema.safeParse(out([recall(), recall(), classify(), classify()])).success).toBe(
      true,
    );
  });
  it('rejects the wrong classify count, the wrong size, an empty prompt and an unknown type', () => {
    const bad = (qs: unknown[]) => expect(quickTestOutputSchema.safeParse(out(qs)).success).toBe(false);
    bad([recall(), recall(), recall(), recall(), classify()]);
    bad([recall(), recall(), classify(), classify(), classify()]);
    bad([recall(), recall(), recall(), recall(), recall(), classify(), classify()]);
    bad([recall(), recall(), classify()]);
    bad([recall(''), recall(), recall(), classify(), classify()]);
    bad([{ ...recall(), type: 'essay' }, recall(), recall(), classify(), classify()]);
  });
});

describe('quickQuestionRows', () => {
  const parsed = quickTestOutputSchema.parse(out([recall(), recall(), recall(), classify(), classify()]));
  it('renumbers 1..n and gives recall questions no choices, whatever the model sent', () => {
    const withChoices = quickTestOutputSchema.parse(
      out([{ ...recall(), choices: ['A', 'B'] }, recall(), recall(), classify(), classify()]),
    );
    const rows = quickQuestionRows('t1', withChoices, 'prove-refute-open');
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.map((r) => r.type)).toEqual(['recall', 'recall', 'recall', 'classify', 'classify']);
    expect(rows[0]?.choices).toBeNull();
    expect(rows.every((r) => r.points === 1 && r.testId === 't1')).toBe(true);
  });
  it('sets classify choices from the format, never from the model', () => {
    expect(quickQuestionRows('t', parsed, 'prove-refute-open')[3]?.choices).toHaveLength(3);
    expect(quickQuestionRows('t', parsed, 'prove-refute-open')[3]?.choices).not.toContain('sent');
    expect(quickQuestionRows('t', parsed, 'true-false-reason')[4]?.choices).toEqual(['True', 'False']);
    expect(quickQuestionRows('t', parsed, 'design')[3]?.choices).toBeNull();
  });
});

describe('quick-test prompt and mock', () => {
  it('is tagged for the mock and the mock output passes the schema', () => {
    expect(QUICK_SYSTEM.startsWith('[task:quick-test]')).toBe(true);
    const res = mockChat(
      [
        { role: 'system', content: QUICK_SYSTEM },
        { role: 'user', content: 'x' },
      ],
      'm',
      { json: true } as never,
    );
    expect(quickTestOutputSchema.safeParse(parseJsonObject(res.text)).success).toBe(true);
  });
});
