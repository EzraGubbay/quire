import { describe, expect, it } from 'vitest';
import { documentTitle, guessTitle, MAX_TITLE, titleFromFileName } from './title';

describe('titleFromFileName', () => {
  it.each([
    ['lecture_03-graphs.pptx', 'lecture 03 graphs'],
    ['Lecture 3 - Locks.pdf', 'Lecture 3 - Locks'],
    ['HW__2.pdf', 'HW 2'],
    ['notes.markdown', 'notes'],
    ['.pdf', 'Untitled'],
    ['', 'Untitled'],
    ['שיעור_3.pdf', 'שיעור 3'],
    ['Lecture 2.1', 'Lecture 2.1'],
    ['Lecture 2.1.pdf', 'Lecture 2.1'],
    ['slides.mp4', 'slides'],
  ])('%s -> %s', (name, want) => {
    expect(titleFromFileName(name)).toBe(want);
  });

  it('uses the given fallback', () => {
    expect(titleFromFileName('.pdf', 'Untitled deck')).toBe('Untitled deck');
  });

  it('caps at 200 code points without splitting an astral character', () => {
    const out = titleFromFileName(`${'a'.repeat(199)}😀${'b'.repeat(100)}.pdf`);
    expect([...out]).toHaveLength(MAX_TITLE);
    expect(out.endsWith('😀')).toBe(true);
  });
});

describe('documentTitle priority', () => {
  const base = { fileName: 'file_name.pdf', firstPage: 'A long enough first line\nmore' };
  it('explicit beats PDF title beats guess beats stem', () => {
    expect(documentTitle({ ...base, explicit: 'Given', pdfTitle: 'Meta' })).toBe('Given');
    expect(documentTitle({ ...base, pdfTitle: 'Meta' })).toBe('Meta');
    expect(documentTitle(base)).toBe('A long enough first line');
    expect(documentTitle({ fileName: 'file_name.pdf', firstPage: 'x' })).toBe('file name');
    expect(documentTitle({ fileName: 'file_name.pptx' })).toBe('file name');
  });
  it('a blank explicit title falls through', () => {
    expect(documentTitle({ ...base, explicit: '   ', pdfTitle: 'Meta' })).toBe('Meta');
  });
  it('caps a very long explicit title', () => {
    expect([...documentTitle({ fileName: 'x.pdf', explicit: 'z'.repeat(500) })]).toHaveLength(MAX_TITLE);
  });
});

describe('guessTitle', () => {
  it('skips arXiv, URL, DOI and Abstract lines and short lines', () => {
    const page = [
      'arXiv:1234.5678 [cs.LG]',
      'https://example.com/paper',
      'Abstract',
      'short',
      'The Real Title Here',
    ].join('\n');
    expect(guessTitle(page, 'fb')).toBe('The Real Title Here');
  });
  it('falls back when no line qualifies', () => {
    expect(guessTitle('tiny\nabc', 'fb')).toBe('fb');
  });
});
