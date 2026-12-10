// Differential check for layout v2: compiles every synthetic .tex source in the corpus with pdflatex, lays each page
// out with the layout of a base ref (origin/main by default, read with `git show` into a scratch module) and with the
// working tree, on the same page-reader inputs, and prints every page whose text differs. Layout v1 must not differ
// at all, so a v1 difference is printed too and fails the run.
// Run from apps/web: pnpm exec tsx scripts/layout-v2-diff.mts [--base <ref>] [--json <file>] [name ...]
// The corpus is the .tex sources of src/core/extraction/__fixtures__/tex and scripts/tex-corpus. Pages are cached by
// source hash under node_modules/.cache/layout-v2-diff (PDFLATEX overrides the binary).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { layoutItems as headLayout } from '../src/lib/pdf.ts';
import { type TexPage, texPages } from './tex-pages.mts';

type Layout = typeof headLayout;

const web = fileURLToPath(new URL('..', import.meta.url));
const src = path.join(web, 'src');
const cache = path.join(web, 'node_modules/.cache/layout-v2-diff');
const corpus = [path.join(src, 'core/extraction/__fixtures__/tex'), path.join(web, 'scripts/tex-corpus')];

const args = process.argv.slice(2);
const option = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const base = option('--base') ?? 'origin/main';
const jsonOut = option('--json');
const only = args;

/** The base ref's pdf.ts and pdf-layout.ts, written next to each other with `@/` imports pointed at this tree. */
async function baseLayout(ref: string): Promise<Layout> {
  const sha = execFileSync('git', ['rev-parse', ref], { cwd: web }).toString().trim();
  const dir = path.join(cache, `base-${sha}`);
  mkdirSync(dir, { recursive: true });
  for (const file of ['pdf.ts', 'pdf-layout.ts']) {
    const text = execFileSync('git', ['show', `${sha}:apps/web/src/lib/${file}`], { cwd: web }).toString();
    writeFileSync(path.join(dir, file), text.replaceAll("from '@/", `from '${src}/`));
  }
  const mod = (await import(pathToFileURL(path.join(dir, 'pdf.ts')).href)) as { layoutItems: Layout };
  return mod.layoutItems;
}

async function pagesOf(dir: string, name: string): Promise<TexPage[]> {
  const hash = createHash('sha256')
    .update(readFileSync(path.join(dir, `${name}.tex`)))
    .digest('hex')
    .slice(0, 16);
  const file = path.join(cache, 'pages', `${name}-${hash}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as TexPage[];
  const pages = await texPages(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(pages));
  return pages;
}

/** A line diff (longest common subsequence): `-` lines are the base's, `+` lines the working tree's. */
function diffLines(a: string[], b: string[]): string[] {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      (lcs[i] as number[])[j] =
        a[i] === b[j]
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lcs[i + 1] as number[])[j] as number, (lcs[i] as number[])[j + 1] as number);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (
      i < n &&
      (j >= m || ((lcs[i + 1] as number[])[j] as number) >= ((lcs[i] as number[])[j + 1] as number))
    )
      out.push(`- ${a[i++]}`);
    else out.push(`+ ${b[j++]}`);
  }
  return out;
}

const mainLayout = await baseLayout(base);
const sources = corpus.flatMap((dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.tex'))
        .map((f) => ({ dir, name: f.replace(/\.tex$/, '') }))
    : [],
);
sources.sort((p, q) => p.name.localeCompare(q.name));

interface Diff {
  doc: string;
  page: number;
  base: string;
  head: string;
}
const diffs: Diff[] = [];
let pageCount = 0;
let v1Diffs = 0;
for (const { dir, name } of sources) {
  if (only.length > 0 && !only.some((o) => name.includes(o))) continue;
  const pages = await pagesOf(dir, name);
  pages.forEach((p, n) => {
    pageCount++;
    if (mainLayout(p.items).text !== headLayout(p.items).text) {
      v1Diffs++;
      console.log(`!! v1 differs: ${name} p${n + 1}`);
    }
    const opts = { version: 2 as const, styles: p.styles, fontNames: p.fontNames, rules: p.rules };
    const before = mainLayout(p.items, opts).text;
    const after = headLayout(p.items, opts).text;
    if (before === after) return;
    diffs.push({ doc: name, page: n + 1, base: before, head: after });
    console.log(`== ${name} p${n + 1}`);
    for (const line of diffLines(before.split('\n'), after.split('\n'))) console.log(`   ${line}`);
  });
}
console.log(
  `\n${sources.length} sources, ${pageCount} pages: ${diffs.length} v2 page(s) differ from ${base}, ${v1Diffs} v1`,
);
if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(diffs, null, 1)}\n`);
if (v1Diffs > 0) process.exitCode = 1;
