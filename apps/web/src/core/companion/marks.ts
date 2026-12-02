// Pure helpers for a session's "?" marks. No db and no Next, so the core fence holds.
import { type Chapter, type CompanionMark, MAX_MARKS, type MarkOp } from '@quire/shared';

/** An add that would take the session past `MAX_MARKS`. The lib maps it to a message for the caller. */
export class MarkLimitError extends Error {
  constructor() {
    super(`A session holds at most ${MAX_MARKS} marks`);
    this.name = 'MarkLimitError';
  }
}

function withNote(mark: CompanionMark, note: string | undefined): CompanionMark {
  const { note: _old, ...rest } = mark;
  const text = note?.trim();
  return text ? { ...rest, note: text } : rest;
}

/**
 * The marks after one change; the input is not modified. The list stays sorted by `t`, a new mark going after the
 * existing marks at the same time. An add whose id exists is a no-op; ids unknown to note, cleared and delete are
 * ignored. Notes are trimmed and an empty note is dropped. Throws `MarkLimitError` when an add would pass the cap.
 */
export function applyMarkOp(marks: readonly CompanionMark[], op: MarkOp): CompanionMark[] {
  switch (op.op) {
    case 'add': {
      if (marks.some((m) => m.id === op.id)) return [...marks];
      if (marks.length >= MAX_MARKS) throw new MarkLimitError();
      const added = withNote({ id: op.id, t: op.t, cleared: false }, op.note);
      let at = marks.length;
      while (at > 0 && (marks[at - 1]?.t ?? 0) > op.t) at--;
      return [...marks.slice(0, at), added, ...marks.slice(at)];
    }
    case 'note':
      return marks.map((m) => (m.id === op.id ? withNote(m, op.note) : m));
    case 'cleared': {
      const ids = new Set(op.ids);
      return marks.map((m) => (ids.has(m.id) ? { ...m, cleared: op.cleared } : m));
    }
    case 'delete':
      return marks.filter((m) => m.id !== op.id);
  }
}

/** The index of the chapter whose half-open [start, end) holds `t`, or -1 (a gap, past the map, or no chapters). */
export function chapterIndexAt(chapters: readonly Chapter[], t: number): number {
  return chapters.findIndex((c) => t >= c.start && t < c.end);
}

export interface MarkGroup {
  /** Null for the marks outside the chapter map. */
  chapter: Chapter | null;
  /** The chapter's index in the map, or -1 for the outside group. */
  index: number;
  marks: CompanionMark[];
}

/** The marks by chapter in time order, then the ones outside the map last; groups with no marks are omitted. */
export function groupMarks(chapters: readonly Chapter[], marks: readonly CompanionMark[]): MarkGroup[] {
  const sorted = marks
    .map((m, i) => ({ m, i }))
    .sort((a, b) => a.m.t - b.m.t || a.i - b.i)
    .map((x) => x.m);
  const groups = new Map<number, CompanionMark[]>();
  for (const m of sorted) {
    const index = chapterIndexAt(chapters, m.t);
    const list = groups.get(index);
    if (list) list.push(m);
    else groups.set(index, [m]);
  }
  const out: MarkGroup[] = [];
  chapters.forEach((chapter, index) => {
    const list = groups.get(index);
    if (list) out.push({ chapter, index, marks: list });
  });
  const outside = groups.get(-1);
  if (outside) out.push({ chapter: null, index: -1, marks: outside });
  return out;
}
