// Shared by tex-fixtures.mts and layout-v2-diff.mts: compile a synthetic .tex source with pdflatex and read each
// page as the page reader hands it to layout v2 (pdf.js text items, text styles, BaseFont names, thin rules).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { horizontalRules } from '../src/core/extraction/pdf-rules.ts';
import { openPdf } from '../src/core/pdf/open.ts';

export interface TexPage {
  items: {
    str: string;
    dir: string;
    transform: number[];
    width: number;
    fontName: string;
    hasEOL: boolean;
  }[];
  styles: Record<string, { fontFamily?: string }>;
  fontNames: Record<string, string | undefined>;
  rules: { x0: number; x1: number; y0: number; y1: number }[];
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * pdf.js names a font `g_d<doc>_f<n>`, where `<doc>` counts the documents opened so far in the process: the same
 * page read after other documents gets other names. Every page here is read as if it came from the first one.
 */
const fontId = (name: string): string => name.replace(/^g_d\d+_/, 'g_d0_');

export async function extractPages(pdf: Uint8Array): Promise<TexPage[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await openPdf(pdf);
  const pages: TexPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const list = await page.getOperatorList();
    const raw = (content.items as Record<string, unknown>[]).filter((it) => typeof it.str === 'string');
    const items = raw.map((it) => ({
      str: it.str as string,
      dir: it.dir as string,
      transform: (it.transform as number[]).map(round),
      width: round(it.width as number),
      fontName: fontId(it.fontName as string),
      hasEOL: it.hasEOL as boolean,
    }));
    const used = [...new Set(raw.map((it) => it.fontName as string))].sort();
    const styles: Record<string, { fontFamily?: string }> = {};
    const fontNames: Record<string, string | undefined> = {};
    for (const font of used) {
      styles[fontId(font)] = {
        fontFamily: (content.styles as Record<string, { fontFamily?: string }>)[font]?.fontFamily,
      };
      fontNames[fontId(font)] = page.commonObjs.has(font)
        ? (page.commonObjs.get(font)?.name as string)
        : undefined;
    }
    const rules = horizontalRules(
      list.fnArray,
      list.argsArray,
      pdfjs.OPS as unknown as Record<string, number>,
    ).map((r) => ({ x0: round(r.x0), x1: round(r.x1), y0: round(r.y0), y1: round(r.y1) }));
    pages.push({ items, styles, fontNames, rules });
    page.cleanup();
  }
  await doc.destroy();
  return pages;
}

/**
 * Compiles `<dir>/<name>.tex` in a scratch directory and reads its pages: with pdflatex (PDFLATEX overrides the
 * binary), or with xelatex when the source starts with `% !TEX program = xelatex`.
 */
export async function texPages(dir: string, name: string): Promise<TexPage[]> {
  const work = mkdtempSync(path.join(tmpdir(), 'tex-pages-'));
  const source = readFileSync(path.join(dir, `${name}.tex`), 'utf8');
  try {
    execFileSync(
      source.startsWith('% !TEX program = xelatex') ? 'xelatex' : (process.env.PDFLATEX ?? 'pdflatex'),
      ['-interaction=nonstopmode', '-halt-on-error', `-output-directory=${work}`, `${name}.tex`],
      { cwd: dir, stdio: 'ignore' },
    );
    return await extractPages(new Uint8Array(readFileSync(path.join(work, `${name}.pdf`))));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
