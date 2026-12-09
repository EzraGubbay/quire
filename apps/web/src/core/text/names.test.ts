import { describe, expect, it } from 'vitest';
import { asciiFileName, capFileName, safeFileName, wellFormed } from './names';

const oldRule = (t: string, fb: string) =>
  t
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .trim()
    .slice(0, 80) || fb;
const EMOJI = '\uD83D\uDE00';

describe('safeFileName', () => {
  it('keeps an emoji that ends exactly at 80 code points', () => {
    const t = `${'A'.repeat(79)}${EMOJI}`;
    expect(safeFileName(t)).toBe(t);
  });

  it('cuts before the code point that would exceed 80', () => {
    expect(safeFileName(`${'A'.repeat(79)}${EMOJI}B`)).toBe(`${'A'.repeat(79)}${EMOJI}`);
  });

  it('counts an early astral character as one code point', () => {
    expect(Array.from(safeFileName(`${EMOJI}${'A'.repeat(100)}`))).toHaveLength(80);
  });

  it('never yields a lone surrogate: encodeURIComponent never throws over an emoji sweep', () => {
    for (let pos = 75; pos <= 85; pos++) {
      for (let len = 70; len <= 90; len++) {
        const t = `${'A'.repeat(pos)}${EMOJI}`.padEnd(len + 2, 'B');
        expect(() => encodeURIComponent(safeFileName(t))).not.toThrow();
      }
    }
  });

  it('passes a lone surrogate in the input through unchanged', () => {
    expect(safeFileName('a\uD83Db')).toBe('a\uD83Db');
    expect(safeFileName('a\uDE00b')).toBe('a\uDE00b');
  });

  it('leaves Hebrew and Arabic unchanged', () => {
    expect(safeFileName('\u05D4\u05E8\u05E6\u05D0\u05D4 3')).toBe('\u05D4\u05E8\u05E6\u05D0\u05D4 3');
    expect(safeFileName('\u0645\u062D\u0627\u0636\u0631\u0629')).toBe('\u0645\u062D\u0627\u0636\u0631\u0629');
  });

  it('cuts Hebrew with niqqud exactly like the old 80-unit slice', () => {
    const t = '\u05E9\u05B8\u05C1\u05DC\u05D5\u05B9\u05DD '.repeat(20);
    expect(safeFileName(t, 'x')).toBe(oldRule(t, 'x'));
  });

  it('keeps bidi controls in the display name', () => {
    expect(safeFileName('a\u202Eb\u200Fc')).toBe('a\u202Eb\u200Fc');
  });

  it('caps at 80 for lengths 80, 81 and 100, and keeps a space at the cut', () => {
    for (const n of [80, 81, 100]) expect(safeFileName('A'.repeat(n))).toBe('A'.repeat(80));
    expect(safeFileName(`${'A'.repeat(79)} B`)).toBe(`${'A'.repeat(79)} `);
  });

  it('turns runs of reserved characters into one space', () => {
    expect(safeFileName('Week 3: Graphs / BFS?')).toBe('Week 3  Graphs   BFS');
    for (const c of '\\/:*?"<>|') expect(safeFileName(`a${c}b`)).toBe('a b');
    expect(safeFileName('a:/?b')).toBe('a b');
  });

  it('passes apostrophes and parentheses through', () => {
    expect(safeFileName("Lecture (1) 'intro'")).toBe("Lecture (1) 'intro'");
  });

  it('falls back when the result is empty', () => {
    expect(safeFileName('')).toBe('document');
    expect(safeFileName('  ')).toBe('document');
    expect(safeFileName('?*:', 'note')).toBe('note');
  });

  it('is byte-identical to the old inline rule for BMP titles', () => {
    const titles = [
      'Week 3: Graphs / BFS?',
      'Notes: Dijkstra',
      '\u05D4\u05E8\u05E6\u05D0\u05D4 1',
      'A'.repeat(120),
      "O'Reilly (2nd ed.)",
      '   padded   ',
      '"<>|',
    ];
    for (const t of titles) expect(safeFileName(t, 'fb')).toBe(oldRule(t, 'fb'));
  });
});

describe('wellFormed', () => {
  it('replaces lone surrogates and keeps valid pairs', () => {
    expect(wellFormed('a\uD83Db\uDE00c')).toBe('a\uFFFDb\uFFFDc');
    expect(wellFormed(`a${EMOJI}b`)).toBe(`a${EMOJI}b`);
  });
});

describe('asciiFileName', () => {
  it('keeps printable ASCII and replaces reserved characters one for one', () => {
    expect(asciiFileName("Lecture (1) 'intro'.pdf")).toBe("Lecture (1) 'intro'.pdf");
    expect(asciiFileName('a\\b/c:d*e?f"g<h>i|j%k')).toBe('a_b_c_d_e_f_g_h_i_j_k');
  });

  it('replaces non-ASCII code points with one underscore each', () => {
    expect(asciiFileName('\u05D4\u05E8\u05E6\u05D0\u05D4 1.pptx')).toBe('_____ 1.pptx');
    expect(asciiFileName(`a${EMOJI}.pdf`)).toBe('a_.pdf');
    expect(asciiFileName('a\u202Eb\u200Fc')).toBe('a_b_c');
  });
});

describe('capFileName', () => {
  it('leaves names within the cap unchanged', () => {
    expect(capFileName(`${'a'.repeat(176)}.pdf`)).toBe(`${'a'.repeat(176)}.pdf`);
  });

  it('cuts a huge name to 180 code points and keeps the extension', () => {
    const out = capFileName(`${'\u05D0'.repeat(5000)}.pdf`);
    expect(Array.from(out)).toHaveLength(180);
    expect(out.endsWith('.pdf')).toBe(true);
  });

  it('cuts plainly when there is no extension', () => {
    expect(capFileName('a'.repeat(300))).toBe('a'.repeat(180));
  });

  it('never splits an emoji at the cut', () => {
    const out = capFileName(`${'A'.repeat(170)}${EMOJI.repeat(20)}.pdf`);
    expect(out).toBe(`${'A'.repeat(170)}${EMOJI.repeat(6)}.pdf`);
    expect(wellFormed(out)).toBe(out);
  });

  it('treats an over-long "extension" as none', () => {
    const name = `${'a'.repeat(200)}.${'b'.repeat(20)}`;
    expect(capFileName(name)).toBe(name.slice(0, 180));
  });
});
