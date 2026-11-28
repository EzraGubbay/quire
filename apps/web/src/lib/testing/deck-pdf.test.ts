import { describe, expect, it } from 'vitest';
import { pdfV2Pages } from '@/core/extraction/pdf-v2';
import { openPdfAnalyzer, openPdfV2Reader } from '@/lib/pdf';
import { DECK_PICTURE_V2, DECK_TEXT_V2, deckPdf } from './deck-pdf';

describe('the synthetic deck through pdf-v2', () => {
  it('reads every page, applies every pass, and keeps the pdf-v1 baseline of openPdfAnalyzer', async () => {
    const reader = await openPdfV2Reader(deckPdf(), 40);
    const analyzer = await openPdfAnalyzer(deckPdf(), 40);
    const raw = [];
    const baseline = [];
    try {
      expect(reader.pageCount).toBe(10);
      for (let n = 1; n <= reader.pageCount; n++) {
        const read = await reader.page(n);
        raw.push(read.page);
        baseline.push(read.baseline);
        expect(read.baseline).toEqual(await analyzer.page(n));
      }
    } finally {
      await reader.close();
      await analyzer.close();
    }
    const { pages, stats } = pdfV2Pages(raw);
    expect(pages.map((p) => p.text)).toEqual(DECK_TEXT_V2);
    expect(pages.map((p) => p.flags.picture)).toEqual(DECK_PICTURE_V2);
    expect(pages.every((p) => !p.flags.math && !p.flags.chart && !p.flags.table && !p.flags.smartArt)).toBe(
      true,
    );
    // Two pictures repeat on every page (the background and the logo); footers, page numbers and the header go.
    expect(stats).toMatchObject({ repeatedFigures: 2, diagrams: 1, footnotes: 1 });
    expect(stats.running).toBeGreaterThan(20);
    // The v1 baseline counts the template background as a figure on every page: the glitch pdf-v2 fixes.
    expect(baseline.map((b) => b.figure)).toEqual(Array(10).fill(true));
  });

  it('reads the Symbol-font relation and the control-glyph spaces in layout v2 only', async () => {
    const reader = await openPdfV2Reader(deckPdf(), 40);
    try {
      const two = await reader.page(2);
      expect(two.page.text).toContain('\u03B1 \u2264 \u03B2');
      expect(two.baseline.text).not.toContain('\u2264');
      const nine = await reader.page(9);
      expect(nine.page.text).toContain('This line has no real spaces');
      expect(nine.page.unmapped).toBe(0);
      expect(nine.baseline.text).toContain('Thislinehasnorealspaces');
    } finally {
      await reader.close();
    }
  });
});
