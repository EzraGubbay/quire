import { describe, expect, it } from 'vitest';
import { type PdfV2PageInput, pdfV2Pages } from './pdf-v2';
import { line, page } from './pdf-v2.fixtures';

// A synthetic document that exercises every pass: running footers and page numbers, a template background,
// short diagram lines, a footnote, and body lines.
function bigDocument(pageCount: number, linesPerPage: number): PdfV2PageInput[] {
  return Array.from({ length: pageCount }, (_, p) => {
    const lines = [line('Course · Lecture', 20), line(String(p + 1), 20, { x0: p % 2 ? 72 : 500 })];
    for (let i = 0; i < linesPerPage - 8; i++) {
      lines.push(line(`Body line ${i} of page ${p} with some ordinary words in it.`, 760 - i * 11));
    }
    lines.push(
      line('3 10', 300, {
        segments: [
          { text: '3', x0: 100, x1: 105 },
          { text: '10', x0: 200, x1: 210 },
        ],
      }),
      line('1 6 14', 290, {
        segments: [
          { text: '1', x0: 80, x1: 85 },
          { text: '6', x0: 150, x1: 155 },
          { text: '14', x0: 230, x1: 240 },
        ],
      }),
      line('8', 310, { segments: [{ text: '8', x0: 150, x1: 155 }] }),
      line('See recursion^2 for details.', 500),
      line('2 Proof in the appendix.', 80, { fs: 8 }),
    );
    return page(p + 1, lines, {
      placements: [
        { key: 'bg', area: 595 * 842 },
        { key: 'logo', area: 2400 },
        { key: `fig${p % 7}`, area: 30000 },
      ],
    });
  });
}

describe('pdf-v2 passes: speed', () => {
  it('a 2,000-page document finishes under 2 s (guards against a quadratic pass)', () => {
    const doc = bigDocument(2000, 60);
    const started = performance.now();
    const { pages, stats } = pdfV2Pages(doc);
    const ms = performance.now() - started;
    expect(pages).toHaveLength(2000);
    expect(stats.running).toBeGreaterThan(0);
    expect(stats.diagrams).toBe(2000);
    expect(ms).toBeLessThan(2000);
  });

  it('scales roughly linearly: 8x the pages costs well under 16x the time', () => {
    const median = (doc: PdfV2PageInput[]): number => {
      pdfV2Pages(doc); // warm up
      const runs: number[] = [];
      for (let i = 0; i < 7; i++) {
        const started = performance.now();
        pdfV2Pages(doc);
        runs.push(performance.now() - started);
      }
      runs.sort((a, b) => a - b);
      return runs[3] as number;
    };
    const small = bigDocument(250, 60);
    const large = bigDocument(2000, 60);
    // Linear is about 8 and a quadratic pass about 64. The limit sits at twice linear, so retries cannot hide a
    // 6-9x regression; timing is noisy on a loaded machine, so a noisy measurement may retry, and a real
    // quadratic pass fails every attempt.
    const ratios: number[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      ratios.push(median(large) / Math.max(median(small), 0.5));
      if (ratios[attempt] !== undefined && (ratios[attempt] as number) < 16) break;
    }
    expect(ratios[ratios.length - 1]).toBeLessThan(16);
  });

  it.skipIf(!process.env.BENCH)('bench: 400 pages x 60 lines + 3 placements', () => {
    const doc = bigDocument(400, 60);
    pdfV2Pages(doc); // warm up
    const runs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      pdfV2Pages(doc);
      runs.push(performance.now() - started);
    }
    runs.sort((a, b) => a - b);
    console.log(
      `pdf-v2 passes, 400 pages x 60 lines: median ${runs[5]?.toFixed(1)} ms, best ${runs[0]?.toFixed(1)} ms`,
    );
    expect(runs[5]).toBeLessThan(100);
  });
});
