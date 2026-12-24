// Regenerates the real-TeX layout fixtures in src/core/extraction/__fixtures__/tex/: each `<name>.tex` there is
// compiled with pdflatex and its pages are written to `<name>.json` as the inputs layout v2 gets from the page
// reader (pdf.js text items, text styles, BaseFont names and the page's thin rules). CI has no TeX, so the JSON
// is committed and the tests read it; rerun this after editing or adding a .tex source.
// Run from apps/web: pnpm exec tsx scripts/tex-fixtures.mts [name ...]   (PDFLATEX overrides the binary.)
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type TexPage, texPages } from './tex-pages.mts';

const dir = fileURLToPath(new URL('../src/core/extraction/__fixtures__/tex/', import.meta.url));
const only = process.argv.slice(2);

/** Combining marks and math letters are written as JSON `\u` escapes, so none sits unseen in a committed fixture. */
const UNSEEN = /[\u0300-\u036F\u20D0-\u20FF\u{1D400}-\u{1D7FF}]/gu;
const escapeUnseen = (json: string): string =>
  json.replace(UNSEEN, (c) =>
    c
      .split('')
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
      .join(''),
  );

/** One rule or text item per line, so a regenerated fixture diffs line by line. */
function serialise(source: string, pages: TexPage[]): string {
  const rows = (list: unknown[]) => `[\n${list.map((x) => `      ${JSON.stringify(x)}`).join(',\n')}\n    ]`;
  const body = pages.map(
    (p) =>
      `  {\n    "styles": ${JSON.stringify(p.styles)},\n    "fontNames": ${JSON.stringify(p.fontNames)},\n` +
      `    "rules": ${rows(p.rules)},\n    "items": ${rows(p.items)}\n  }`,
  );
  return escapeUnseen(`{\n"source": ${JSON.stringify(source)},\n"pages": [\n${body.join(',\n')}\n]\n}\n`);
}

for (const file of readdirSync(dir)
  .filter((f) => f.endsWith('.tex'))
  .sort()) {
  const name = file.replace(/\.tex$/, '');
  if (only.length > 0 && !only.includes(name)) continue;
  const pages = await texPages(dir, name);
  writeFileSync(path.join(dir, `${name}.json`), serialise(file, pages));
  console.log(`${name}: ${pages.length} page(s), ${pages.reduce((n, p) => n + p.items.length, 0)} items`);
}
