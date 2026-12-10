import { describe, expect, it } from 'vitest';
import { buildSynthesisPrompt, type SynthesisContext, TYPE_ADDENDUM } from './synthesis';

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const ctx = (over: Partial<SynthesisContext> = {}): SynthesisContext => ({
  courseName: 'Course',
  courseDescription: '',
  courseType: 'mixed',
  macros: [],
  decks: [],
  rawTitle: 'Raw',
  rawBody: words(100),
  imageCount: 0,
  ...over,
});
const deck = (n: number) => ({
  title: 'Deck',
  pages: Array.from({ length: n }, (_, i) => ({ pageNo: i + 1, text: `slide ${i + 1}` })),
});

describe('buildSynthesisPrompt', () => {
  const { system } = buildSynthesisPrompt(ctx());
  it('keeps the task marker first and states the new rules', () => {
    expect(system.startsWith('[task:synthesis]')).toBe(true);
    for (const rule of [
      "The student's raw note is the spine: keep its headings, structure and order.",
      'Expand each shorthand point into clear, self-explanatory wording; add only what that point needs to make sense.',
      'Do not add new top-level sections or topics the raw note does not mention.',
      'The slides are reference material for understanding the note: when a point relies on a slide, cite the slide instead of copying it, e.g. *(See slide 14)*.',
      'Stay within the length budget given in the request.',
    ])
      expect(system).toContain(rule);
  });
  it('drops the old over-inclusion wording', () => {
    for (const old of ['polished, complete', 'fill gaps', 'textbook-level', 'Include at minimum everything'])
      expect(system).not.toContain(old);
  });
  it('puts the raw note before the slides and labels slides as reference', () => {
    const { user } = buildSynthesisPrompt(ctx({ decks: [deck(3)] }));
    expect(user.indexOf('# Raw notes')).toBeLessThan(user.indexOf('# Slides (reference only)'));
  });
  it('gives a word budget of about twice the note', () => {
    const { user } = buildSynthesisPrompt(ctx());
    expect(user).toContain('About 200 words');
    expect(user).toContain('never more than 250');
  });
  it('falls back to an outline for an empty note', () => {
    const { user } = buildSynthesisPrompt(ctx({ rawBody: '' }));
    expect(user).toContain('write a short outline of the slides');
    expect(user).toContain('About 500 words');
  });
  it('does not change the budget line when slides are added', () => {
    const line = (u: string) => u.slice(u.indexOf('# Length budget'));
    expect(line(buildSynthesisPrompt(ctx({ decks: [deck(40)] })).user)).toBe(
      line(buildSynthesisPrompt(ctx()).user),
    );
  });
  it.each(['practical', 'theoretical', 'mixed'] as const)('includes the %s addendum', (t) => {
    expect(buildSynthesisPrompt(ctx({ courseType: t })).system).toContain(TYPE_ADDENDUM[t]);
  });
  it('renders macros unchanged', () => {
    const { system: s } = buildSynthesisPrompt(
      ctx({
        macros: [
          { name: 'R', definition: '\\mathbb{R}', arity: 0 },
          { name: 'f', definition: 'f(#1)', arity: 1 },
        ],
      }),
    );
    expect(s).toContain('\\newcommand{\\R}{\\mathbb{R}}');
    expect(s).toContain('\\newcommand{\\f}[1]{f(#1)}');
  });
});
