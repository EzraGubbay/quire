import { type Chapter, type CompanionMark, MAX_MARKS } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import { applyMarkOp, chapterIndexAt, groupMarks, MarkLimitError } from './marks';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mark = (n: number, t: number, extra: Partial<CompanionMark> = {}): CompanionMark => ({
  id: id(n),
  t,
  cleared: false,
  ...extra,
});
const chapter = (start: number, end: number): Chapter => ({
  start,
  end,
  label: 'proof',
  action: 'try-first',
  summary: `from ${start}`,
});

describe('applyMarkOp add', () => {
  it('keeps the list sorted by time', () => {
    let list: CompanionMark[] = [];
    list = applyMarkOp(list, { op: 'add', id: id(1), t: 30 });
    list = applyMarkOp(list, { op: 'add', id: id(2), t: 10 });
    list = applyMarkOp(list, { op: 'add', id: id(3), t: 20 });
    expect(list.map((m) => m.t)).toEqual([10, 20, 30]);
  });

  it('puts a tie after the marks already at that time', () => {
    let list = [mark(1, 10), mark(2, 20)];
    list = applyMarkOp(list, { op: 'add', id: id(3), t: 10 });
    expect(list.map((m) => m.id)).toEqual([id(1), id(3), id(2)]);
  });

  it('stores a trimmed note, and no note for blank text', () => {
    expect(applyMarkOp([], { op: 'add', id: id(1), t: 1, note: '  why?  ' })[0]).toEqual({
      id: id(1),
      t: 1,
      cleared: false,
      note: 'why?',
    });
    expect(applyMarkOp([], { op: 'add', id: id(1), t: 1, note: '   ' })[0]).toEqual({
      id: id(1),
      t: 1,
      cleared: false,
    });
  });

  it('is a no-op for an id that exists, even at the cap', () => {
    const list = [mark(1, 10, { note: 'kept' })];
    expect(applyMarkOp(list, { op: 'add', id: id(1), t: 99, note: 'other' })).toEqual(list);
    const full = Array.from({ length: MAX_MARKS }, (_, i) => mark(i + 1, i));
    expect(applyMarkOp(full, { op: 'add', id: id(5), t: 3 })).toEqual(full);
  });

  it('throws MarkLimitError for the 201st mark', () => {
    const full = Array.from({ length: MAX_MARKS }, (_, i) => mark(i + 1, i));
    expect(() => applyMarkOp(full, { op: 'add', id: id(999), t: 5 })).toThrow(MarkLimitError);
  });

  it('does not modify its input', () => {
    const list = [mark(1, 10)];
    applyMarkOp(list, { op: 'add', id: id(2), t: 5 });
    expect(list).toEqual([mark(1, 10)]);
  });
});

describe('applyMarkOp note, cleared, delete', () => {
  it('sets, trims and removes a note', () => {
    let list = [mark(1, 10), mark(2, 20)];
    list = applyMarkOp(list, { op: 'note', id: id(1), note: '  hi ' });
    expect(list[0]?.note).toBe('hi');
    list = applyMarkOp(list, { op: 'note', id: id(1), note: '  ' });
    expect('note' in (list[0] ?? {})).toBe(false);
    list = applyMarkOp(list, { op: 'note', id: id(2), note: '' });
    expect(list).toEqual([mark(1, 10), mark(2, 20)]);
  });

  it('sets cleared on several ids and ignores unknown ones', () => {
    const list = [mark(1, 10), mark(2, 20), mark(3, 30)];
    const next = applyMarkOp(list, { op: 'cleared', ids: [id(1), id(3), id(77)], cleared: true });
    expect(next.map((m) => m.cleared)).toEqual([true, false, true]);
    const back = applyMarkOp(next, { op: 'cleared', ids: [id(1)], cleared: false });
    expect(back.map((m) => m.cleared)).toEqual([false, false, true]);
  });

  it('ignores an unknown id on note and delete', () => {
    const list = [mark(1, 10)];
    expect(applyMarkOp(list, { op: 'note', id: id(9), note: 'x' })).toEqual(list);
    expect(applyMarkOp(list, { op: 'delete', id: id(9) })).toEqual(list);
  });

  it('deletes by id', () => {
    const list = [mark(1, 10), mark(2, 20)];
    expect(applyMarkOp(list, { op: 'delete', id: id(1) })).toEqual([mark(2, 20)]);
  });
});

describe('chapterIndexAt', () => {
  const map = [chapter(10, 20), chapter(20, 30), chapter(40, 50)];
  it('includes start and excludes end', () => {
    expect(chapterIndexAt(map, 10)).toBe(0);
    expect(chapterIndexAt(map, 19)).toBe(0);
    expect(chapterIndexAt(map, 20)).toBe(1);
    expect(chapterIndexAt(map, 50)).toBe(-1);
  });
  it('is -1 in a gap, before the map, and for an empty map', () => {
    expect(chapterIndexAt(map, 35)).toBe(-1);
    expect(chapterIndexAt(map, 5)).toBe(-1);
    expect(chapterIndexAt([], 5)).toBe(-1);
  });
});

describe('groupMarks', () => {
  const map = [chapter(0, 10), chapter(10, 20), chapter(30, 40)];
  it('groups in chapter order, outside last, omitting empty groups', () => {
    const marks = [mark(1, 35), mark(2, 25), mark(3, 3), mark(4, 99), mark(5, 5)];
    const groups = groupMarks(map, marks);
    expect(groups.map((g) => [g.index, g.marks.map((m) => m.id)])).toEqual([
      [0, [id(3), id(5)]],
      [2, [id(1)]],
      [-1, [id(2), id(4)]],
    ]);
    expect(groups[0]?.chapter).toBe(map[0]);
    expect(groups[2]?.chapter).toBeNull();
  });
  it('is one outside group with no chapters, and empty with no marks', () => {
    expect(groupMarks([], [mark(1, 5)]).map((g) => g.index)).toEqual([-1]);
    expect(groupMarks(map, [])).toEqual([]);
  });
});
