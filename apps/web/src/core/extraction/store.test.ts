import { describe, expect, expectTypeOf, it } from 'vitest';
import type { SlideFlags } from './pptx';
import {
  EXTRACTORS,
  type ExtractedPage,
  isExtractor,
  type PageFlags,
  toRows,
  UPLOAD_EXTRACTOR,
} from './store';

const flags = (o: Partial<PageFlags> = {}): PageFlags => ({
  math: false,
  picture: false,
  chart: false,
  smartArt: false,
  table: false,
  ...o,
});
const page = (pageNo: number, o: Partial<ExtractedPage> = {}): ExtractedPage => ({
  pageNo,
  text: `t${pageNo}`,
  flags: flags(),
  ...o,
});
const DOC = '00000000-0000-4000-8000-000000000000';

describe('toRows', () => {
  it('maps pages, packs the title into flags and writes all five booleans', () => {
    const rows = toRows(
      DOC,
      'pptx-v1',
      1,
      [page(2, { title: 'Intro', flags: flags({ math: true }) }), page(1)],
      'abc',
    );
    expect(rows).toEqual([
      {
        documentId: DOC,
        extractor: 'pptx-v1',
        version: 1,
        pageNo: 2,
        text: 't2',
        flags: { math: true, picture: false, chart: false, smartArt: false, table: false, title: 'Intro' },
        sourceHash: 'abc',
      },
      {
        documentId: DOC,
        extractor: 'pptx-v1',
        version: 1,
        pageNo: 1,
        text: 't1',
        flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
        sourceHash: 'abc',
      },
    ]);
  });

  it('defaults the source hash to null', () => {
    expect(toRows(DOC, 'pdf-v2', 1, [page(1)])[0]?.sourceHash).toBeNull();
  });

  it('strips NUL from text and title and drops an empty title', () => {
    const [a, b] = toRows(DOC, 'pdf-v2', 1, [
      page(1, { text: 'a\u0000b', title: 'x\u0000y' }),
      page(2, { title: '' }),
    ]);
    expect(a?.text).toBe('ab');
    expect(a?.flags).toMatchObject({ title: 'xy' });
    expect(b?.flags).not.toHaveProperty('title');
  });

  it('rejects bad input with RangeError', () => {
    expect(() => toRows(DOC, 'pdf-v3' as never, 1, [page(1)])).toThrow(RangeError);
    for (const v of [0, 1.5, 2 ** 31]) expect(() => toRows(DOC, 'pdf-v2', v, [page(1)])).toThrow(RangeError);
    for (const n of [0, -1, Number.NaN])
      expect(() => toRows(DOC, 'pdf-v2', 1, [page(n)])).toThrow(RangeError);
    expect(() => toRows(DOC, 'pdf-v2', 1, [page(1), page(1)])).toThrow(RangeError);
    expect(() => toRows(DOC, 'pdf-v2', 1, [page(1, { text: 1 as never })])).toThrow(RangeError);
  });
});

describe('extractors', () => {
  it('lists the known extractors', () => {
    expect(EXTRACTORS).toEqual(['pdf-v1', 'pdf-v2', 'pptx-v1', 'upload']);
    expect(isExtractor(UPLOAD_EXTRACTOR)).toBe(true);
    expect(isExtractor('pptx-v1')).toBe(true);
    expect(isExtractor('nope')).toBe(false);
    expect(isExtractor(undefined)).toBe(false);
  });

  it('shares its flags shape with the PPTX reader', () => {
    expectTypeOf<PageFlags>().toEqualTypeOf<{
      math: boolean;
      picture: boolean;
      chart: boolean;
      smartArt: boolean;
      table: boolean;
    }>();
    expectTypeOf<SlideFlags>().toEqualTypeOf<PageFlags>();
  });
});
