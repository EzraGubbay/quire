import type { Chapter, CompanionMark } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import { clearQuestionsMessage } from './clear-message';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mark = (n: number, t: number, extra: Partial<CompanionMark> = {}): CompanionMark => ({
  id: id(n),
  t,
  cleared: false,
  ...extra,
});
const chapters: Chapter[] = [
  { start: 0, end: 300, label: 'recap', action: 'skip', summary: 'Last week in brief' },
  { start: 330, end: 1000, label: 'proof', action: 'try-first', summary: 'Proof of the main lemma' },
];
const base = { heading: 'Lecture 3', courseName: 'Demo course', chapters, marks: [] as CompanionMark[] };

describe('clearQuestionsMessage', () => {
  it('returns an empty string when no mark is open', () => {
    expect(clearQuestionsMessage(base)).toBe('');
    expect(clearQuestionsMessage({ ...base, marks: [mark(1, 5, { cleared: true })] })).toBe('');
  });

  it('lists open marks only, grouped in chapter order with the label text', () => {
    const out = clearQuestionsMessage({
      ...base,
      marks: [mark(1, 400, { note: 'why this step' }), mark(2, 5), mark(3, 6, { cleared: true })],
    });
    expect(out).toContain('Lecture 3 (Demo course)');
    expect(out).toContain('0:00–5:00 · recap · Last week in brief\n- 0:05\n');
    expect(out).toContain('5:30–16:40 · proof · Proof of the main lemma\n- 6:40: why this step');
    expect(out.indexOf('0:05')).toBeLessThan(out.indexOf('6:40'));
    expect(out).not.toContain('0:06');
    expect(out).toMatch(/explain/);
  });

  it('puts marks outside the map last', () => {
    const out = clearQuestionsMessage({ ...base, marks: [mark(1, 2000, { note: 'late' }), mark(2, 5)] });
    expect(out.indexOf('Outside the chapter map')).toBeGreaterThan(out.indexOf('recap'));
    expect(out).toContain('Outside the chapter map\n- 33:20: late');
  });

  it('is a flat list with no chapters', () => {
    const out = clearQuestionsMessage({
      ...base,
      chapters: [],
      marks: [mark(1, 754, { note: 'x' }), mark(2, 5)],
    });
    expect(out).toContain('- 0:05\n- 12:34: x');
    expect(out).not.toContain('Outside');
    expect(out).not.toContain('·');
  });

  it('keeps a Hebrew note verbatim', () => {
    const note = 'למה זה נכון';
    expect(clearQuestionsMessage({ ...base, marks: [mark(1, 5, { note })] })).toContain(`- 0:05: ${note}`);
  });

  it('never contains a link, even when one is passed in', () => {
    const out = clearQuestionsMessage({
      ...base,
      marks: [mark(1, 5)],
      recordingUrl: 'https://video.example.com/l1?token=abc',
    } as Parameters<typeof clearQuestionsMessage>[0]);
    expect(out).not.toContain('https://');
    expect(out).not.toContain('token');
  });

  it('stays within the cap and says how many marks were left out', () => {
    const marks = Array.from({ length: 200 }, (_, i) => mark(i, i * 5, { note: 'n'.repeat(200) }));
    const out = clearQuestionsMessage({ ...base, marks });
    expect(out.length).toBeLessThanOrEqual(8000);
    const m = /\(and (\d+) more marks not included\)/.exec(out);
    expect(m).not.toBeNull();
    const shown = out.split('\n').filter((l) => l.startsWith('- ')).length;
    expect(shown + Number(m?.[1])).toBe(200);
    expect(shown).toBeGreaterThan(20);
  });

  it('has no omitted line when everything fits', () => {
    expect(clearQuestionsMessage({ ...base, marks: [mark(1, 5)] })).not.toContain('not included');
  });
});
