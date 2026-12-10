import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { horizontalRules } from '@/core/extraction/pdf-rules';
import { openPdf } from '@/core/pdf/open';
import { layoutItems } from './pdf';
import { glitchPdf } from './testing/glitch-pdf';
import { samplePdf } from './testing/sample-pdf';
import { type TinyFontOptions, type TinyRun, tinyPdf } from './testing/tiny-pdf';

// Glitch shapes that need a real pdf.js: it is pdf.js that turns an unmapped glyph into a control character,
// so these run synthetic PDFs through the real worker and compare the v1 and v2 layouts.
async function extract(runs: TinyRun[], fonts: Record<string, TinyFontOptions> = {}) {
  const doc = await openPdf(tinyPdf([{ runs }], { fonts }));
  try {
    const content = await (await doc.getPage(1)).getTextContent();
    return {
      v1: layoutItems(content.items),
      v2: layoutItems(content.items, { version: 2, styles: content.styles }),
    };
  } finally {
    await doc.destroy();
  }
}
const run = (font: string, x: number, glyphs: string, size = 10, y = 700): TinyRun => ({
  font,
  size,
  x,
  y,
  glyphs,
});

describe('tinyPdf options', () => {
  it('does not change the bytes of a PDF that uses no options', () => {
    expect(createHash('sha256').update(samplePdf()).digest('hex')).toBe(
      '6761e065e59088a9273ed1e2b0f0016475c8eb545683b842041f630e64d88ed4',
    );
  });
});

describe('tinyPdf images and fontName', () => {
  it('draws every image of a page and names the font as asked', async () => {
    const bytes = tinyPdf(
      [
        {
          runs: [run('sym', 72, 'ab')],
          image: { x: 0, y: 0, width: 100, height: 100 },
          images: [
            { x: 10, y: 10, width: 20, height: 20 },
            { x: 200, y: 200, width: 40, height: 30 },
          ],
        },
      ],
      { fonts: { sym: { fontName: 'ABCDEF+Symbol' } } },
    );
    const doc = await openPdf(bytes);
    try {
      const page = await doc.getPage(1);
      const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const ops = await page.getOperatorList();
      expect(ops.fnArray.filter((f: number) => f === OPS.paintImageXObject)).toHaveLength(3);
      const content = await page.getTextContent();
      const name = (content.items[0] as { fontName: string }).fontName;
      expect(page.commonObjs.get(name).name).toBe('ABCDEF+Symbol');
    } finally {
      await doc.destroy();
    }
  });
});

describe('layout v2: Word Symbol characters through pdf.js', () => {
  it('maps a private-use glyph of a Symbol font read from the operator list, and not of another font', async () => {
    const bytes = tinyPdf([{ runs: [run('sym', 72, 'a'), run('other', 100, 'b')] }], {
      fonts: {
        sym: { fontName: 'ABCDEF+Symbol', toUnicode: { a: '\uF061' } },
        other: { fontName: 'ABCDEF+Other', toUnicode: { b: '\uF061' } },
      },
    });
    const doc = await openPdf(bytes);
    try {
      const page = await doc.getPage(1);
      const content = await page.getTextContent();
      const strs = (content.items as { str: string }[]).map((it) => it.str).filter((t) => t.trim() !== '');
      expect(strs).toEqual(['\uF061', '\uF061']);
      await page.getOperatorList();
      const fontNames: Record<string, string | undefined> = {};
      for (const it of content.items as { fontName: string }[]) {
        fontNames[it.fontName] = page.commonObjs.has(it.fontName)
          ? page.commonObjs.get(it.fontName).name
          : undefined;
      }
      const v2 = layoutItems(content.items, { version: 2, styles: content.styles, fontNames });
      expect(v2.text).toBe('\u03B1 \uF061');
      // Without the font names nothing is mapped.
      expect(layoutItems(content.items, { version: 2, styles: content.styles }).text).toBe('\uF061 \uF061');
    } finally {
      await doc.destroy();
    }
  });
});

describe('layout v2: unmapped glyphs in an italic font next to a roman font that writes spaces', () => {
  it('keeps U+FFFD in single-word italic items instead of folding them to spaces', async () => {
    const { v2 } = await extract(
      [
        run('rm', 72, 'We '),
        run('it', 87, 'deFne'),
        run('rm', 112, ' the '),
        run('it', 137, 'speciFc'),
        run('rm', 172, ' and '),
        run('it', 197, 'proFle'),
      ],
      { it: { toUnicode: { F: '\u0001' } } },
    );
    expect(v2.text).toBe('We de\uFFFDne the speci\uFFFDc and pro\uFFFDle');
    expect(v2.unmapped).toBe(3);
  });
});

describe('layout v2: glyphs pdf.js cannot map', () => {
  it('shows a dropped multiplication sign as U+FFFD instead of deleting it', async () => {
    const { v1, v2 } = await extract(
      [run('a', 72, '(3'), run('star', 85, '*'), run('b', 93, '(4 + 2) - 1)')],
      { star: { toUnicode: false } },
    );
    expect(v1.text).toBe('(3 (4 + 2) - 1)');
    expect(v2.text).toBe('(3 \uFFFD (4 + 2) - 1)');
    expect(v2.unmapped).toBe(1);
  });

  it('keeps a stretched parenthesis whose glyph maps to a control character visible', async () => {
    const { v1, v2 } = await extract([run('a', 72, 'O#n \u22C5 (N + M)#')], {
      a: { toUnicode: { '#': '\u0003' } },
    });
    expect(v1.text).toBe('On \u22C5 (N + M)');
    expect(v2.text).toBe('O\uFFFDn \u22C5 (N + M)\uFFFD');
    expect(v2.unmapped).toBe(2);
  });

  it('keeps the keyword of a C signature when its font has no text map', async () => {
    const { v1, v2 } = await extract(
      [run('a', 72, 'void PageRank(Graph* g,'), run('kw', 190, 'int'), run('b', 208, 'n, float* rank)')],
      { kw: { toUnicode: false } },
    );
    expect(v1.text).toBe('void PageRank(Graph* g, n, float* rank)');
    expect(v2.text).toBe('void PageRank(Graph* g, \uFFFD\uFFFD\uFFFD n, float* rank)');
    expect(v2.unmapped).toBe(3);
  });

  it("turns the pieces of Symbol's big delimiters back into the delimiter", async () => {
    // Each paren is a column of top / extender / bottom pieces, vertically centred on the text baseline.
    const pieces = (x: number, top: string, ext: string, bottom: string): TinyRun[] => [
      run('sym', x, top, 10, 710),
      run('sym', x, ext, 10, 700),
      run('sym', x, bottom, 10, 690),
    ];
    const { v1, v2 } = await extract([
      run('a', 72, 'O'),
      ...pieces(77, '\uF8EB', '\uF8EC', '\uF8ED'),
      run('a', 83, 'n \u22C5 (N + M)'),
      ...pieces(138, '\uF8F6', '\uF8F7', '\uF8F8'),
    ]);
    expect(v1.text).toMatch(/\uF8EB/);
    expect(v2.text).toBe('O(n \u22C5 (N + M))');
    expect(v2.unmapped).toBe(0);
  });

  it.each([0.389, 0.278])('keeps a lone unmapped glyph of advance %s em visible', async (advance) => {
    const { v1, v2 } = await extract(
      [run('a', 72, '(3'), run('star', 83, '*'), run('b', 84 + advance * 10, '(4 + 2) - 1)')],
      { star: { toUnicode: false, advance } },
    );
    expect(v1.text).toBe('(3(4 + 2) - 1)');
    expect(v2.text).toBe('(3\uFFFD(4 + 2) - 1)');
    expect(v2.unmapped).toBe(1);
  });
});

describe('layout v2 lines on real pdf.js output', () => {
  it('joins back to the page text on every page of the sample and glitch PDFs', async () => {
    for (const bytes of [samplePdf(), glitchPdf()]) {
      const doc = await openPdf(bytes);
      try {
        for (let n = 1; n <= doc.numPages; n++) {
          const content = await (await doc.getPage(n)).getTextContent();
          const plain = layoutItems(content.items, { version: 2, styles: content.styles });
          const withLines = layoutItems(content.items, { version: 2, styles: content.styles, lines: true });
          expect(withLines.text).toBe(plain.text);
          expect(withLines.lines?.map((l) => l.text).join('\n')).toBe(plain.text);
        }
      } finally {
        await doc.destroy();
      }
    }
  });
});

describe('layout v2: TeX math italic kerns through pdf.js', () => {
  it('joins a letter pair that pdf.js split with a fake space inside a math-italic font', async () => {
    // Two runs of one font with a 0.14 em gap between them (an italic-correction kern).
    const bytes = tinyPdf([{ runs: [run('mi', 72, 'N'), run('mi', 72 + 5 + 1.4, 'P')] }], {
      fonts: { mi: { fontName: 'ABCDEF+CMMI10' } },
    });
    const doc = await openPdf(bytes);
    try {
      const page = await doc.getPage(1);
      const content = await page.getTextContent();
      const strs = (content.items as { str: string }[]).map((it) => it.str).filter((t) => t !== '');
      // Records the mechanism: pdf.js puts a space inside the item, or splits it into two items.
      expect(strs.join('|')).toMatch(/^(N P|N\|P)$/);
      await page.getOperatorList();
      const fontNames: Record<string, string | undefined> = {};
      for (const it of content.items as { fontName: string }[]) {
        fontNames[it.fontName] = page.commonObjs.has(it.fontName)
          ? page.commonObjs.get(it.fontName).name
          : undefined;
      }
      const v2 = layoutItems(content.items, { version: 2, styles: content.styles, fontNames });
      expect(v2.text).toBe('NP');
    } finally {
      await doc.destroy();
    }
  });
});

describe('thin rules through pdf.js', () => {
  it('reads a filled rule and a stroked rule from the operator list, and not a tall box', async () => {
    const bytes = tinyPdf(
      [
        {
          runs: [run('a', 72, 'S')],
          rules: [
            { x: 72, y: 708, width: 8, height: 0.5 },
            { x: 200, y: 600, width: 8, height: 30 },
          ],
          strokes: [{ x0: 100, x1: 140, y: 500, lineWidth: 0.8 }],
        },
      ],
      {},
    );
    const doc = await openPdf(bytes);
    try {
      const page = await doc.getPage(1);
      const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const list = await page.getOperatorList();
      const rules = horizontalRules(list.fnArray, list.argsArray, OPS as unknown as Record<string, number>);
      expect(rules).toHaveLength(2);
      expect(rules[0]).toMatchObject({ x0: 72, x1: 80 });
      expect(rules[1]?.x0).toBeCloseTo(100);
      expect(rules[1]?.x1).toBeCloseTo(140);
      expect((rules[1]?.y1 ?? 0) - (rules[1]?.y0 ?? 0)).toBeCloseTo(0.8);
    } finally {
      await doc.destroy();
    }
  });
});

describe('layout v2: overline from a drawn rule through pdf.js', () => {
  it('writes \\overline{S} for a bar over S and plain S without it', async () => {
    const page = {
      runs: [run('a', 72, 'S\u2264'), run('b', 90, 'S')],
      rules: [{ x: 90, y: 708, width: 5, height: 0.5 }],
    };
    const doc = await openPdf(tinyPdf([page], {}));
    try {
      const pg = await doc.getPage(1);
      const content = await pg.getTextContent();
      const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const list = await pg.getOperatorList();
      const rules = horizontalRules(list.fnArray, list.argsArray, OPS as unknown as Record<string, number>);
      const withRules = layoutItems(content.items, { version: 2, styles: content.styles, rules });
      const without = layoutItems(content.items, { version: 2, styles: content.styles });
      expect(withRules.text).toContain('\\overline{S}');
      expect(without.text).not.toContain('overline');
    } finally {
      await doc.destroy();
    }
  });
});

describe('layout v2: 8-bit Hebrew label through pdf.js', () => {
  it('reads glyphs that map to Latin-1 as the Hebrew word they were painted as', async () => {
    const bytes = tinyPdf([{ runs: [run('h8', 72, 'abcd')] }], {
      fonts: { h8: { toUnicode: { a: '\u00E4', b: '\u00EC', c: '\u00E0', d: '\u00F9' } } },
    });
    const doc = await openPdf(bytes);
    try {
      const content = await (await doc.getPage(1)).getTextContent();
      const v1 = layoutItems(content.items);
      const v2 = layoutItems(content.items, { version: 2, styles: content.styles });
      expect(v1.text).toBe('\u00E4\u00EC\u00E0\u00F9');
      expect(v2.text).toBe('\u05E9\u05D0\u05DC\u05D4');
    } finally {
      await doc.destroy();
    }
  });
});
