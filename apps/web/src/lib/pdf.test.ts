import { describe, expect, it } from 'vitest';
import {
  type FigurePlacement,
  FIGURE_MIN_COVERAGE as V2_FIGURE_MIN_COVERAGE,
} from '@/core/extraction/pdf-v2';
import { openPdf } from '@/core/pdf/open';
import {
  cleanPdfText,
  extractPdf,
  FIGURE_MIN_COVERAGE,
  hasPaintOps,
  imageCoverage,
  layoutItems,
  openPdfAnalyzer,
  openPdfV2Reader,
} from './pdf';
import { GLITCH_TEXT_V1, GLITCH_TEXT_V2, glitchPdf } from './testing/glitch-pdf';
import { SAMPLE_TEXT, samplePdf } from './testing/sample-pdf';
import { tinyPdf } from './testing/tiny-pdf';

describe('cleanPdfText', () => {
  it('strips NUL bytes that Postgres text cannot store', () => {
    expect(cleanPdfText('f (\u0000 I, Drive\u0000)')).toBe('f ( I, Drive)');
  });

  it('strips other C0/C1 control characters but keeps tab and newline', () => {
    expect(cleanPdfText('a\u0007b\u001Fc\u007Fd\u0085e')).toBe('abcde');
    expect(cleanPdfText('line1\ncol\tcol')).toBe('line1\ncol\tcol');
  });

  it('removes unpaired surrogates', () => {
    expect(cleanPdfText('x\uD800y')).toBe('xy');
    expect(cleanPdfText('x\uDC00y')).toBe('xy');
  });

  it('keeps valid surrogate pairs (astral characters)', () => {
    // U+1D538 MATHEMATICAL DOUBLE-STRUCK CAPITAL A and an emoji.
    expect(cleanPdfText('set \u{1D538} and \u{1F600}')).toBe('set \u{1D538} and \u{1F600}');
  });

  it('leaves ordinary math unicode untouched', () => {
    expect(cleanPdfText('Π = ⟨ P, A, I, G ⟩, S ⊆ C')).toBe('Π = ⟨ P, A, I, G ⟩, S ⊆ C');
  });
});

// A stand-in for pdfjs.OPS: only the identities matter to imageCoverage.
const OPS = {
  save: 1,
  restore: 2,
  transform: 3,
  paintImageXObject: 4,
  paintFormXObjectBegin: 5,
  paintFormXObjectEnd: 6,
  constructPath: 7,
  stroke: 8,
  fill: 9,
  endPath: 10,
  paintInlineImageXObject: 11,
  showText: 12,
};
const A4 = 595 * 842;
type Op = [fn: number, args?: unknown[]];
const coverage = (ops: Op[]) =>
  imageCoverage(
    ops.map(([fn]) => fn),
    ops.map(([, args]) => args ?? null),
    OPS,
    A4,
  );

describe('imageCoverage', () => {
  it('is 0 for a page of text and clip paths', () => {
    expect(
      coverage([[OPS.save], [OPS.constructPath, [OPS.endPath]], [OPS.showText, ['x']], [OPS.restore]]),
    ).toBe(0);
  });

  it('measures an image by the transform it is painted with', () => {
    const drawn = coverage([
      [OPS.save],
      [OPS.transform, [240, 0, 0, 180, 100, 300]],
      [OPS.paintImageXObject, ['img_p0_1', 724, 724]],
      [OPS.restore],
    ]);
    expect(drawn).toBeCloseTo((240 * 180) / A4, 10);
    expect(drawn).toBeGreaterThanOrEqual(FIGURE_MIN_COVERAGE);
  });

  it('follows nested transforms, restores and inline images', () => {
    const drawn = coverage([
      [OPS.transform, [0.5, 0, 0, 0.5, 0, 0]],
      [OPS.save],
      [OPS.transform, [200, 0, 0, 100, 0, 0]],
      [OPS.paintInlineImageXObject, [{}]],
      [OPS.restore],
      [OPS.save],
      [OPS.transform, [0, 40, -40, 0, 0, 0]],
      [OPS.paintImageXObject, ['img_p0_2', 10, 10]],
      [OPS.restore],
    ]);
    expect(drawn).toBeCloseTo((100 * 50 + 20 * 20) / A4, 10);
  });

  it('ignores an icon-sized image', () => {
    const drawn = coverage([
      [OPS.save],
      [OPS.transform, [24, 0, 0, 24, 40, 780]],
      [OPS.paintImageXObject, ['icon', 48, 48]],
      [OPS.restore],
    ]);
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(FIGURE_MIN_COVERAGE);
  });

  it('counts a drawn form XObject (an included vector figure) but not a text-only or page-sized one', () => {
    const paths = Array.from({ length: 6 }, (): Op => [OPS.constructPath, [OPS.stroke]]);
    const figure = coverage([
      [
        OPS.paintFormXObjectBegin,
        [
          [1, 0, 0, 1, 100, 300],
          [0, 0, 300, 200],
        ],
      ],
      ...paths,
      [OPS.paintFormXObjectEnd],
    ]);
    expect(figure).toBeCloseTo((300 * 200) / A4, 10);
    const textBox = coverage([
      [OPS.paintFormXObjectBegin, [null, [0, 0, 300, 200]]],
      [OPS.showText, ['x']],
      [OPS.paintFormXObjectEnd],
    ]);
    expect(textBox).toBe(0);
    const wrapper = coverage([
      [OPS.paintFormXObjectBegin, [null, [0, 0, 595, 842]]],
      ...paths,
      [OPS.paintFormXObjectEnd],
    ]);
    expect(wrapper).toBe(0);
  });

  it('restores the transform after a form, and never exceeds the page', () => {
    const drawn = coverage([
      [
        OPS.paintFormXObjectBegin,
        [
          [10, 0, 0, 10, 0, 0],
          [0, 0, 1, 1],
        ],
      ],
      [OPS.paintFormXObjectEnd],
      [OPS.transform, [100, 0, 0, 100, 0, 0]],
      [OPS.paintImageXObject, ['a', 1, 1]],
    ]);
    expect(drawn).toBeCloseTo(10000 / A4, 10);
    expect(
      coverage([
        [OPS.transform, [5000, 0, 0, 5000, 0, 0]],
        [OPS.paintImageXObject, ['a', 1, 1]],
      ]),
    ).toBe(1);
  });
});

describe('imageCoverage placements', () => {
  const run = (ops: Op[], placements?: FigurePlacement[]) =>
    imageCoverage(
      ops.map(([fn]) => fn),
      ops.map(([, args]) => args ?? null),
      OPS,
      A4,
      placements,
    );
  const image = (x: number, objId = 'img_p0_1'): Op[] => [
    [OPS.save],
    [OPS.transform, [200, 0, 0, 100, x, 300]],
    [OPS.paintImageXObject, [objId, 400, 200]],
    [OPS.restore],
  ];
  const paths = Array.from({ length: 6 }, (): Op => [OPS.constructPath, [OPS.stroke]]);
  const form: Op[] = [
    [
      OPS.paintFormXObjectBegin,
      [
        [1, 0, 0, 1, 100, 300],
        [0, 0, 300, 200],
      ],
    ],
    ...paths,
    [OPS.paintFormXObjectEnd],
  ];

  it('returns the same coverage with and without a placements array', () => {
    const ops = [...image(40), ...form, [OPS.paintInlineImageXObject, [{ width: 8, height: 8 }]] as Op];
    const placements: FigurePlacement[] = [];
    expect(run(ops, placements)).toBe(run(ops));
    expect(placements).toHaveLength(3);
    expect(placements.reduce((sum, p) => sum + p.area, 0) / A4).toBeCloseTo(run(ops), 10);
  });

  it('keys one picture the same on two pages whatever its object id, and a moved one differently', () => {
    const a: FigurePlacement[] = [];
    const b: FigurePlacement[] = [];
    const moved: FigurePlacement[] = [];
    run(image(40, 'img_p0_1'), a);
    run(image(40, 'g_d0_img_p1_1'), b);
    run(image(90), moved);
    expect(a[0]?.key).toBe(b[0]?.key);
    expect(moved[0]?.key).not.toBe(a[0]?.key);
    expect(a[0]?.key).toBe('img:400x200:200,0,0,100,40,300');
  });

  it('keys an inline image by its own size and a solid mask as 1x1', () => {
    const placements: FigurePlacement[] = [];
    run(
      [
        [OPS.transform, [10, 0, 0, 10, 0, 0]],
        [OPS.paintInlineImageXObject, [{ width: 3, height: 5 }]],
        [OPS.paintInlineImageXObject, [{}]],
      ],
      placements,
    );
    expect(placements.map((p) => p.key.split(':')[1])).toEqual(['3x5', '1x1']);
  });

  it('records a counted form by its box and transform, and nothing for one that is not counted', () => {
    const placements: FigurePlacement[] = [];
    run(form, placements);
    expect(placements).toEqual([{ key: 'form:0,0,300,200:1,0,0,1,100,300', area: 300 * 200 }]);
    const none: FigurePlacement[] = [];
    run(
      [
        [OPS.paintFormXObjectBegin, [null, [0, 0, 300, 200]]],
        [OPS.showText, ['x']],
        [OPS.paintFormXObjectEnd],
      ],
      none,
    );
    expect(none).toEqual([]);
  });

  it('uses the same figure threshold as the pdf-v2 passes', () => {
    expect(FIGURE_MIN_COVERAGE).toBe(V2_FIGURE_MIN_COVERAGE);
  });
});

describe('extraction through pdf.js (synthetic PDF: Hebrew TeX page, Hebrew Word page, math page, figure page)', () => {
  it('extractPdf returns every page in reading order with real word gaps', async () => {
    const pdf = await extractPdf(samplePdf());
    expect(pdf.pageCount).toBe(4);
    expect(pdf.pages).toEqual(SAMPLE_TEXT);
  });

  it('openPdfAnalyzer flags the pages that have an embedded image or heavy math', async () => {
    const analyzer = await openPdfAnalyzer(samplePdf(), 40);
    try {
      expect(analyzer.pageCount).toBe(4);
      const pages = [];
      for (let n = 1; n <= 4; n++) pages.push(await analyzer.page(n));
      expect(pages.map((p) => p.text)).toEqual(SAMPLE_TEXT);
      // Page 2 has text and an image. Page 4's image is not looked at: with under 40 characters the page is
      // already a figure page by its emptiness.
      expect(pages.map((p) => p.figure)).toEqual([false, true, false, false]);
      expect(pages.map((p) => p.math)).toEqual([false, false, true, false]);
    } finally {
      await analyzer.close();
    }
  });

  it('looks at the images of a short page when no minimum is given', async () => {
    const analyzer = await openPdfAnalyzer(samplePdf());
    try {
      expect((await analyzer.page(4)).figure).toBe(true);
    } finally {
      await analyzer.close();
    }
  });

  it('builds the same bytes every time', () => {
    expect(Buffer.from(samplePdf()).equals(Buffer.from(samplePdf()))).toBe(true);
  });
});

describe('openPdfV2Reader', () => {
  const deckLike = () => {
    const runs = (text: string) => [{ font: 'a', size: 10, x: 72, y: 700, glyphs: text }];
    const logo = { x: 500, y: 780, width: 60, height: 40 };
    return tinyPdf([
      { runs: runs('page one has some text'), images: [logo] },
      { runs: runs('page two has some text'), images: [logo, { x: 100, y: 300, width: 300, height: 200 }] },
      { runs: runs('page three'), images: [{ ...logo, x: 400 }] },
    ]);
  };

  it.each([
    ['sample', samplePdf],
    ['glitch', glitchPdf],
    ['logo deck', deckLike],
  ])('the baseline equals openPdfAnalyzer on the %s PDF', async (_name, make) => {
    for (const min of [0, 40]) {
      const bytes = make();
      const analyzer = await openPdfAnalyzer(bytes, min);
      const reader = await openPdfV2Reader(bytes, min);
      try {
        expect(reader.pageCount).toBe(analyzer.pageCount);
        for (let n = 1; n <= analyzer.pageCount; n++) {
          expect((await reader.page(n)).baseline).toEqual(await analyzer.page(n));
        }
      } finally {
        await analyzer.close();
        await reader.close();
      }
    }
  });

  it('returns layout v2 lines, the page size and keyed placements', async () => {
    const reader = await openPdfV2Reader(deckLike(), 40);
    try {
      const one = (await reader.page(1)).page;
      const two = (await reader.page(2)).page;
      expect(one).toMatchObject({ pageNo: 1, width: 595, height: 842, unmapped: 0, math: false });
      expect(one.text).toBe('page one has some text');
      expect(one.lines?.[0]).toMatchObject({ text: 'page one has some text', y: 700, fs: 10 });
      expect(one.placements).toHaveLength(1);
      expect(two.placements).toHaveLength(2);
      expect(two.placements[0]?.key).toBe(one.placements[0]?.key);
    } finally {
      await reader.close();
    }
  });

  it('hands the page rules to layout v2: a bar over S is an overline in v2 and not in the baseline', async () => {
    const bytes = tinyPdf([
      {
        runs: [
          { font: 'a', size: 10, x: 72, y: 700, glyphs: 'S\u2264' },
          { font: 'b', size: 10, x: 90, y: 700, glyphs: 'S' },
        ],
        rules: [{ x: 90, y: 708, width: 5, height: 0.5 }],
      },
    ]);
    const reader = await openPdfV2Reader(bytes);
    try {
      const { baseline, page } = await reader.page(1);
      expect(page.text).toContain('\\overline{S}');
      expect(baseline.text).not.toContain('overline');
    } finally {
      await reader.close();
    }
  });
});

describe('layoutItems', () => {
  it('reads every glitch page as before by default and repaired under layout v2', async () => {
    const doc = await openPdf(glitchPdf());
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const content = await (await doc.getPage(i)).getTextContent();
        expect(layoutItems(content.items).text).toBe(GLITCH_TEXT_V1[i - 1]);
        expect(layoutItems(content.items, { version: 2, styles: content.styles }).text).toBe(
          GLITCH_TEXT_V2[i - 1],
        );
      }
    } finally {
      await doc.destroy();
    }
  });

  // BENCH=1 pnpm --filter web exec vitest run src/lib/pdf.test.ts. Layout v2 only runs in the background
  // extraction job (one document at a time), so request latency is unaffected; the budget is 2x v1 to leave
  // room for timer noise (the measured ratio is about 1.5).
  it.skipIf(!process.env.BENCH)('lays out a dense 2,400-item page within budget', () => {
    const items = Array.from({ length: 2400 }, (_, i) => {
      const line = Math.floor(i / 40);
      const col = i % 40;
      const script = col % 7 === 3;
      const rtl = line % 3 === 0 && col % 2 === 0;
      // Some unmapped glyphs (control characters) and a monospace font, so the repair and code paths run.
      const control = col % 13 === 5;
      const code = line % 7 === 2;
      return {
        str: rtl
          ? '\u05DE\u05D9\u05D5\u05DF'
          : control
            ? '\u0001'
            : script
              ? '2'
              : col % 11 === 0
                ? '='
                : 'word',
        dir: rtl ? 'rtl' : 'ltr',
        transform: [
          script ? 7 : 10,
          0,
          0,
          script ? 7 : 10,
          72 + col * 12,
          800 - line * 12 + (script ? 4 : 0),
        ],
        width: rtl ? 20 : script ? 3.5 : 20,
        fontName: rtl ? 'h' : code ? 'm' : 'l',
        hasEOL: col === 39,
      };
    });
    const styles = { m: { fontFamily: 'monospace' } };
    const time = (opts?: Parameters<typeof layoutItems>[1]) => {
      const runs: number[] = [];
      for (let r = 0; r < 25; r++) {
        const t0 = performance.now();
        layoutItems(items, opts);
        runs.push(performance.now() - t0);
      }
      runs.sort((a, b) => a - b);
      return runs[Math.floor(runs.length / 2)] as number;
    };
    time();
    time({ version: 2, styles });
    const [v1, v2] = [time(), time({ version: 2, styles })];
    console.log(
      `BENCH layout 2400 items: v1 ${v1.toFixed(2)} ms, v2 ${v2.toFixed(2)} ms, ratio ${(v2 / v1).toFixed(2)}`,
    );
    expect(v2).toBeLessThanOrEqual(Number(process.env.BENCH_BUDGET ?? 2) * v1);
  });

  it('lays the sample pages out the same way under layout v2', async () => {
    const doc = await openPdf(samplePdf());
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const content = await (await doc.getPage(i)).getTextContent();
        const v2 = layoutItems(content.items, { version: 2, styles: content.styles });
        expect(v2.text).toBe(SAMPLE_TEXT[i - 1]);
        expect(v2.unmapped).toBe(0);
        expect(layoutItems(content.items).unmapped).toBeUndefined();
      }
    } finally {
      await doc.destroy();
    }
  });

  it('falls back to the plain join for a page of rotated text', () => {
    const rotated = (str: string, y: number, hasEOL: boolean) => ({
      str,
      dir: 'ltr',
      transform: [0, 10, -10, 0, 50, y],
      width: 20,
      fontName: 'f',
      hasEOL,
    });
    const items = [rotated('side', 100, false), rotated('ways', 130, true), rotated('text', 100, false)];
    expect(layoutItems(items).text).toBe('side ways\ntext');
  });

  it('strips characters Postgres cannot store', () => {
    const upright = (str: string, x: number) => ({
      str,
      dir: 'ltr',
      transform: [10, 0, 0, 10, x, 700],
      width: str.length * 5,
      fontName: 'f',
      hasEOL: false,
    });
    expect(layoutItems([upright('f(\u0000x', 72), upright(')', 92)]).text).toBe('f(x)');
  });
});

describe('hasPaintOps', () => {
  const OPS2 = { ...OPS, beginText: 20, setFont: 21, endText: 22, shadingFill: 23 };
  const paints = (ops: Op[]) =>
    hasPaintOps(
      ops.map(([fn]) => fn),
      ops.map(([, args]) => args ?? null),
      OPS2,
    );

  it('is false for an empty list', () => {
    expect(paints([])).toBe(false);
  });

  it('is true for shown text', () => {
    expect(paints([[OPS2.beginText], [OPS2.setFont], [OPS2.showText, ['x']], [OPS2.endText]])).toBe(true);
  });

  it('is true for a filled path', () => {
    expect(paints([[OPS2.constructPath, [OPS2.fill]]])).toBe(true);
  });

  it('is false for a clip-only path', () => {
    expect(paints([[OPS2.save], [OPS2.constructPath, [OPS2.endPath]], [OPS2.restore]])).toBe(false);
  });

  it('is true for an image', () => {
    expect(paints([[OPS2.paintImageXObject]])).toBe(true);
  });
});

describe('layout v2: the math-extension flag comes from the BaseFont name (#233)', () => {
  const items = [
    { str: 'P', dir: 'ltr', transform: [10, 0, 0, 10, 72, 700], width: 10, fontName: 'f1', hasEOL: true },
  ];
  const read = (name: string) => layoutItems(items, { version: 2, fontNames: { f1: name } }).text;

  it('flags the TeX extension fonts and no other', () => {
    expect(read('ABCDEF+CMEX10')).toBe('\u2211');
    expect(read('LMMathExtension10-Regular')).toBe('\u2211');
    expect(read('CMR10')).toBe('P');
  });
});
