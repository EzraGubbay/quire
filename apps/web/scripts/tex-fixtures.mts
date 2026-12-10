// Regenerates the real-TeX layout fixtures in src/core/extraction/__fixtures__/tex/: each `<name>.tex` there is
// compiled with pdflatex and its pages are written to `<name>.json` as the inputs layout v2 gets from the page
// reader (pdf.js text items, text styles, BaseFont names and the page's thin rules). CI has no TeX, so the JSON
// is committed and the tests read it; rerun this after editing or adding a .tex source.
// Run from apps/web: pnpm exec tsx scripts/tex-fixtures.mts [name ...]   (PDFLATEX overrides the binary.)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { horizontalRules } from '../src/core/extraction/pdf-rules.ts';
import { openPdf } from '../src/core/pdf/open.ts';

const dir = fileURLToPath(new URL('../src/core/extraction/__fixtures__/tex/', import.meta.url));
const pdflatex = process.env.PDFLATEX ?? 'pdflatex';
const only = process.argv.slice(2);

const round = (n: number): number => Math.round(n * 1000) / 1000;

async function extract(pdf: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await openPdf(pdf);
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const list = await page.getOperatorList();
    const items = (content.items as Record<string, unknown>[])
      .filter((it) => typeof it.str === 'string')
      .map((it) => ({
        str: it.str as string,
        dir: it.dir as string,
        transform: (it.transform as number[]).map(round),
        width: round(it.width as number),
        fontName: it.fontName as string,
        hasEOL: it.hasEOL as boolean,
      }));
    const used = [...new Set(items.map((it) => it.fontName))].sort();
    const styles: Record<string, { fontFamily?: string }> = {};
    const fontNames: Record<string, string | undefined> = {};
    for (const font of used) {
      styles[font] = {
        fontFamily: (content.styles as Record<string, { fontFamily?: string }>)[font]?.fontFamily,
      };
      fontNames[font] = page.commonObjs.has(font) ? (page.commonObjs.get(font)?.name as string) : undefined;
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

/** One rule or text item per line, so a regenerated fixture diffs line by line. */
function serialise(source: string, pages: Awaited<ReturnType<typeof extract>>): string {
  const rows = (list: unknown[]) => `[\n${list.map((x) => `      ${JSON.stringify(x)}`).join(',\n')}\n    ]`;
  const body = pages.map(
    (p) =>
      `  {\n    "styles": ${JSON.stringify(p.styles)},\n    "fontNames": ${JSON.stringify(p.fontNames)},\n` +
      `    "rules": ${rows(p.rules)},\n    "items": ${rows(p.items)}\n  }`,
  );
  return `{\n"source": ${JSON.stringify(source)},\n"pages": [\n${body.join(',\n')}\n]\n}\n`;
}

for (const file of readdirSync(dir)
  .filter((f) => f.endsWith('.tex'))
  .sort()) {
  const name = file.replace(/\.tex$/, '');
  if (only.length > 0 && !only.includes(name)) continue;
  const work = mkdtempSync(path.join(tmpdir(), 'tex-fixture-'));
  try {
    execFileSync(
      pdflatex,
      ['-interaction=nonstopmode', '-halt-on-error', `-output-directory=${work}`, file],
      {
        cwd: dir,
        stdio: 'ignore',
      },
    );
    const pages = await extract(new Uint8Array(readFileSync(path.join(work, `${name}.pdf`))));
    writeFileSync(path.join(dir, `${name}.json`), serialise(file, pages));
    console.log(`${name}: ${pages.length} page(s), ${pages.reduce((n, p) => n + p.items.length, 0)} items`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
