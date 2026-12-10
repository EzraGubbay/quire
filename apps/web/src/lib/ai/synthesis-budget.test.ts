import { describe, expect, it } from 'vitest';
import {
  countWords,
  SYNTHESIS_MAX_OUTPUT_TOKENS,
  synthesisBudget,
  synthesisMetrics,
} from './synthesis-budget';

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

describe('synthesisBudget', () => {
  it('targets about twice the raw note', () => {
    expect(synthesisBudget(words(100))).toMatchObject({ rawWords: 100, targetWords: 200, ceilingWords: 250 });
  });
  it('has a floor for very short notes and a cap for very long ones', () => {
    expect(synthesisBudget(words(10)).targetWords).toBe(150);
    const big = synthesisBudget(words(10_000));
    expect(big.targetWords).toBe(6000);
    expect(big.maxOutputTokens).toBe(12_000);
  });
  it('falls back to 500 words for an empty note', () => {
    expect(synthesisBudget('  \n')).toMatchObject({ rawWords: 0, targetWords: 500 });
  });
  it('grows maxOutputTokens with the note and never exceeds the hard cap', () => {
    const small = synthesisBudget(words(50)).maxOutputTokens;
    const mid = synthesisBudget(words(800)).maxOutputTokens;
    expect(mid).toBeGreaterThan(small);
    for (const n of [0, 5, 100, 1000, 5000, 50_000])
      expect(synthesisBudget(words(n)).maxOutputTokens).toBeLessThanOrEqual(SYNTHESIS_MAX_OUTPUT_TOKENS);
  });
  it('counts Hebrew words', () => {
    expect(countWords('שלום עולם  טוב')).toBe(3);
  });
});

describe('synthesisMetrics', () => {
  it('reports the length ratio', () => {
    expect(synthesisMetrics(words(50), words(100)).ratio).toBe(2);
  });
  it('counts a new ## section but not a renamed-by-punctuation one', () => {
    const raw = '# week 3 - routing\n\ntext';
    expect(synthesisMetrics(raw, '## Week 3: Routing\n\nbody').newSections).toBe(0);
    expect(synthesisMetrics(raw, '## Week 3: Routing\n\n## Extra\n\nbody').newSections).toBe(1);
  });
});

describe('synthesisBudget output floor', () => {
  it('never caps a short note below 8000 completion tokens (reasoning shares the cap)', () => {
    expect(synthesisBudget('a few words only').maxOutputTokens).toBe(8_000);
    expect(synthesisBudget('word '.repeat(200)).maxOutputTokens).toBe(8_000);
  });
  it('still never exceeds the hard cap', () => {
    expect(synthesisBudget('word '.repeat(20_000)).maxOutputTokens).toBe(12_000);
  });
});
