// Pure helpers for writing a session's recording companion. No db and no Next, so the core fence holds.
import type { PreQuestion } from '@quire/shared';

/** A stable sort by `start`: chapters may arrive in any order, and equal starts keep their given order. */
export function sortChapters<T extends { start: number }>(list: T[]): T[] {
  return list
    .map((item, i) => ({ item, i }))
    .sort((a, b) => a.item.start - b.item.start || a.i - b.i)
    .map((x) => x.item);
}

/**
 * Gives the new questions the student's answers to the old ones. A new question takes the answer of the first old
 * question with the same trimmed text. `dropped` counts old non-empty answers that found no match.
 */
export function carryAnswers(
  prev: PreQuestion[],
  next: { q: string; prediction: boolean }[],
): { list: PreQuestion[]; dropped: number } {
  const used = new Set<number>();
  const list = next.map(({ q, prediction }) => {
    const text = q.trim();
    const at = prev.findIndex((p, i) => !used.has(i) && p.q.trim() === text);
    const old = at === -1 ? undefined : prev[at];
    if (at !== -1) used.add(at);
    return old?.answer ? { q: text, prediction, answer: old.answer } : { q: text, prediction };
  });
  const dropped = prev.filter((p, i) => !used.has(i) && p.answer).length;
  return { list, dropped };
}
