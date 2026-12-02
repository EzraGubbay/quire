import { describe, expect, it } from 'vitest';
import { parseSemester } from './semester';

const key = (s: string | null) => parseSemester(s)?.sortKey ?? 0;

// Mirrors the documented client rule: sortKey descending, unparsed counts as 0, null labels last, then label.
const byRecency = (a: string | null, b: string | null) => {
  const d = key(b) - key(a);
  if (d !== 0) return d;
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return a < b ? -1 : a > b ? 1 : 0;
};

describe('parseSemester: ported from the Android key', () => {
  it('orders by year, then season', () => {
    expect(key('Winter 2025')).toBeLessThan(key('Winter 2026'));
    expect(key('Winter 2026')).toBeLessThan(key('Spring 2026'));
    expect(key('Spring 2026')).toBeLessThan(key('Summer 2026'));
  });
  it('is null for null, empty and unrecognised labels', () => {
    expect(parseSemester(null)).toBeNull();
    expect(parseSemester('')).toBeNull();
    expect(parseSemester('whenever')).toBeNull();
  });
  it('gives exact keys', () => {
    expect(key('Fall 2025')).toBe(20254);
    expect(parseSemester('Autumn 2025')).toEqual({ year: 2025, term: 'fall', sortKey: 20254 });
  });
  it('sorts most recent first', () => {
    expect(['Winter 2025', 'Spring 2026', 'Winter 2026', 'Fall 2025'].sort(byRecency)).toEqual([
      'Spring 2026',
      'Winter 2026',
      'Fall 2025',
      'Winter 2025',
    ]);
  });
  it('puts unknown formats and null last', () => {
    expect([null, 'Winter 2025', 'Someday', 'Spring 2026'].sort(byRecency)).toEqual([
      'Spring 2026',
      'Winter 2025',
      'Someday',
      null,
    ]);
  });
});

describe('parseSemester: web formats', () => {
  it('parses letter terms', () => {
    expect(parseSemester('2027 A')).toEqual({ year: 2027, term: 'a', sortKey: 20271 });
    expect(key('2026A')).toBe(20261);
    expect(key('A 2027')).toBe(20271);
    expect(key('2027 a')).toBe(20271);
    expect(key('2027 B')).toBe(20272);
    expect(key('(B 2026)')).toBe(20262);
    expect(key('Spring 2027')).toBe(20272);
  });
  it('parses Hebrew terms', () => {
    expect(parseSemester('סמסטר א 2027')?.term).toBe('a');
    expect(parseSemester("סמסטר ב' 2027")?.term).toBe('b');
    expect(parseSemester('סמסטר ב׳ 2027')?.term).toBe('b');
  });
  it('tolerates bidi marks, whitespace and a leading word', () => {
    expect(key('\u200F2027 A')).toBe(20271);
    expect(key('  2027 A  ')).toBe(20271);
    expect(key('Semester 2027 A')).toBe(20271);
  });
  it('ranks A like winter', () => {
    expect(key('2027 A')).toBe(key('Winter 2027'));
  });
  it('rejects a missing term or year', () => {
    for (const s of ['סמסטר א', '2027', 'Data 2027', '2027 AB', '2027 Ab']) {
      expect(parseSemester(s)).toBeNull();
    }
  });
});

describe('parseSemester: where the server differs from the old Android parser', () => {
  it('D1/D2: letter and Hebrew terms parse', () => {
    expect(key('2027 A')).toBe(20271);
    expect(key('2026A')).toBe(20261);
    expect(key('A 2027')).toBe(20271);
    expect(key('(B 2026)')).toBe(20262);
    expect(key('סמסטר א 2027')).toBe(20271);
  });
  it('D3: only whitespace between season and year', () => {
    expect(parseSemester('Winter semester 2026')).toBeNull();
    expect(parseSemester('Fall, 2025')).toBeNull();
  });
  it('D4: letter boundary before the season', () => {
    expect(parseSemester('Midwinter 2026')).toBeNull();
  });
  it('D5: marker must be at the end', () => {
    expect(parseSemester('Winter 2026 retake')).toBeNull();
    expect(parseSemester('Winter 2025-2026')).toBeNull();
  });
  it('D6: unparsed is null, not 0', () => {
    expect(parseSemester('Someday')).toBeNull();
  });
});
