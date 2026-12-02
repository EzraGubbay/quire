import { describe, expect, it } from 'vitest';
import { carryAnswers, sortChapters } from './merge';

describe('sortChapters', () => {
  it('sorts by start and keeps equal starts in their given order', () => {
    const list = [
      { start: 30, id: 'c' },
      { start: 10, id: 'a' },
      { start: 30, id: 'd' },
      { start: 0, id: 'z' },
    ];
    expect(sortChapters(list).map((x) => x.id)).toEqual(['z', 'a', 'c', 'd']);
  });
  it('does not mutate its input', () => {
    const list = [{ start: 2 }, { start: 1 }];
    sortChapters(list);
    expect(list).toEqual([{ start: 2 }, { start: 1 }]);
  });
});

describe('carryAnswers', () => {
  const prev = [
    { q: 'Alpha?', prediction: true, answer: 'one' },
    { q: 'Beta?', prediction: false, answer: 'two' },
    { q: 'Gamma?', prediction: false },
  ];

  it('keeps answers on identical questions, trimmed', () => {
    const r = carryAnswers(prev, [
      { q: '  Alpha? ', prediction: false },
      { q: 'Beta?', prediction: true },
      { q: 'Gamma?', prediction: false },
    ]);
    expect(r.list).toEqual([
      { q: 'Alpha?', prediction: false, answer: 'one' },
      { q: 'Beta?', prediction: true, answer: 'two' },
      { q: 'Gamma?', prediction: false },
    ]);
    expect(r.dropped).toBe(0);
  });

  it('drops answers of changed questions and counts only non-empty ones', () => {
    const r = carryAnswers(prev, [
      { q: 'Alpha?', prediction: true },
      { q: 'Delta?', prediction: false },
      { q: 'Epsilon?', prediction: false },
    ]);
    expect(r.list.map((p) => p.answer)).toEqual(['one', undefined, undefined]);
    expect(r.dropped).toBe(1);
  });

  it('gives one old answer to only one of two identical new questions', () => {
    const r = carryAnswers(
      [{ q: 'A?', prediction: true, answer: 'x' }],
      [
        { q: 'A?', prediction: true },
        { q: 'A?', prediction: false },
      ],
    );
    expect(r.list.map((p) => p.answer)).toEqual(['x', undefined]);
    expect(r.dropped).toBe(0);
  });

  it('treats an empty-string answer as no answer', () => {
    const r = carryAnswers([{ q: 'A?', prediction: true, answer: '' }], []);
    expect(r).toEqual({ list: [], dropped: 0 });
  });
});
