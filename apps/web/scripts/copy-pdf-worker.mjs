// Copies pdf.js's legacy worker into public/ with the upsert polyfill prepended, so the browser worker runs on
// engines that lack Map.prototype.getOrInsertComputed (iOS 18 Safari). Keep in sync with src/lib/pdf-polyfill.ts.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const src = path.join(
  path.dirname(require.resolve('pdfjs-dist/package.json')),
  'legacy/build/pdf.worker.min.mjs',
);
const polyfill = readFileSync(new URL('../src/lib/pdf-polyfill.ts', import.meta.url), 'utf8').match(
  /PDF_POLYFILL_SOURCE = `([\s\S]*?)`;/,
)?.[1];
if (!polyfill) throw new Error('polyfill source not found');
mkdirSync('public', { recursive: true });
writeFileSync('public/pdf.worker.min.mjs', `${polyfill}\n${readFileSync(src, 'utf8')}`);
// Standard fonts (Liberation/Foxit substitutes for non-embedded fonts, incl. Symbol) and CMaps for CID fonts.
// Without them pdf.js falls back to the browser's default face and shows boxes for missing glyphs. The server-side
// renders and text extraction (core/pdf/open.ts) read these same copies from public/pdfjs.
const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
cpSync(path.join(root, 'standard_fonts'), 'public/pdfjs/standard_fonts', { recursive: true });
cpSync(path.join(root, 'cmaps'), 'public/pdfjs/cmaps', { recursive: true });
// JPEG 2000 / JBIG2 decoders (and their no-wasm fallbacks) load from wasmUrl; CMYK ICC profiles from iccUrl.
cpSync(path.join(root, 'wasm'), 'public/pdfjs/wasm', { recursive: true });
cpSync(path.join(root, 'iccs'), 'public/pdfjs/iccs', { recursive: true });
// MathJax, self-hosted with its fonts and the ams extension (the bundle looks these up next to itself).
const mj = path.join(path.dirname(require.resolve('mathjax/package.json')), 'es5');
mkdirSync('public/mathjax', { recursive: true });
cpSync(path.join(mj, 'tex-mml-chtml.js'), 'public/mathjax/tex-mml-chtml.js');
// `ui/safe` filters TeX \href, \class, \style and \cssId (loaded via MATHJAX.loader in providers.tsx).
mkdirSync('public/mathjax/ui', { recursive: true });
cpSync(path.join(mj, 'ui/safe.js'), 'public/mathjax/ui/safe.js');
// SVG output for the test PDFs (rendered headless, no fonts to load).
cpSync(path.join(mj, 'tex-svg.js'), 'public/mathjax/tex-svg.js');
cpSync(path.join(mj, 'input/tex/extensions'), 'public/mathjax/input/tex/extensions', { recursive: true });
cpSync(path.join(mj, 'output/chtml/fonts/woff-v2'), 'public/mathjax/output/chtml/fonts/woff-v2', {
  recursive: true,
});
