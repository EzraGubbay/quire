// Differential check for layout v2: compiles every synthetic .tex source in the corpus with pdflatex, lays each page
// out with the layout of a base ref (origin/main by default, read with `git show` into a scratch module) and with the
// working tree, on the same page-reader inputs, and prints every page whose text differs. Layout v1 must not differ
// at all, so a v1 difference is printed too and fails the run.
// Every differing v2 page is looked up in the verdicts file (scripts/tex-corpus/verdicts.json, keyed by "doc pN" and
// the first 12 hex digits of the sha256 of the working tree's text): a page judged WORSE than the base, or one with
// no verdict for its current text, fails the run. So does a verdict other than BETTER, WORSE or NEUTRAL, a missing
// corpus directory, or a run that matches no page; verdicts that no longer match a differing page are listed.
// Run from apps/web: pnpm exec tsx scripts/layout-v2-diff.mts [--base <ref>] [--json <file>] [--verdicts <file>] [name ...]
// The corpus is the .tex sources of src/core/extraction/__fixtures__/tex and scripts/tex-corpus. Pages are cached by
// the hash of the source, of the page reader (tex-pages.mts, pdf-rules.ts) and of the pdf.js version, under
// node_modules/.cache/layout-v2-diff (PDFLATEX overrides the binary).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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
const verdictFile = option('--verdicts') ?? path.join(web, 'scripts/tex-corpus/verdicts.json');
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

/** What the cached pages depend on besides the source: the page reader's code and the pdf.js version. */
const readerKey = createHash('sha256')
  .update(readFileSync(fileURLToPath(new URL('./tex-pages.mts', import.meta.url))))
  .update(readFileSync(path.join(src, 'core/extraction/pdf-rules.ts')))
  .update((createRequire(import.meta.url)('pdfjs-dist/package.json') as { version: string }).version)
  .digest();

async function pagesOf(dir: string, name: string): Promise<TexPage[]> {
  const hash = createHash('sha256')
    .update(readFileSync(path.join(dir, `${name}.tex`)))
    .update(readerKey)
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

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
for (const dir of corpus) if (!existsSync(dir)) fail(`corpus directory missing: ${dir}`);
const mainLayout = await baseLayout(base);
const sources = corpus.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.tex'))
    .map((f) => ({ dir, name: f.replace(/\.tex$/, '') })),
);
sources.sort((p, q) => p.name.localeCompare(q.name));

const VERDICTS = ['BETTER', 'WORSE', 'NEUTRAL'] as const;
type Verdict = (typeof VERDICTS)[number];
/** "doc pN" → sha12 of the working tree's text → [verdict, one-line reason]. */
const verdicts = JSON.parse(readFileSync(verdictFile, 'utf8')) as Record<
  string,
  Record<string, [Verdict, string]>
>;
for (const [key, byHash] of Object.entries(verdicts)) {
  for (const [hash, entry] of Object.entries(byHash)) {
    if (!Array.isArray(entry) || !(VERDICTS as readonly string[]).includes(entry[0] as string)) {
      fail(`bad verdict for ${key} ${hash}: ${JSON.stringify(entry)} (expected BETTER, WORSE or NEUTRAL)`);
    }
  }
}
const usedVerdicts = new Set<string>();
const sha12 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);
const tally: Record<Verdict | 'UNREVIEWED', number> = { BETTER: 0, WORSE: 0, NEUTRAL: 0, UNREVIEWED: 0 };

interface Diff {
  doc: string;
  page: number;
  base: string;
  head: string;
  verdict: Verdict | 'UNREVIEWED';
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
    const key = `${name} p${n + 1}`;
    const hash = sha12(after);
    const [verdict, reason] = verdicts[key]?.[hash] ?? ['UNREVIEWED' as const, 'no verdict for this text'];
    if (verdicts[key]?.[hash]) usedVerdicts.add(`${key} ${hash}`);
    tally[verdict]++;
    diffs.push({ doc: name, page: n + 1, base: before, head: after, verdict });
    console.log(`== ${key} ${hash} ${verdict}: ${reason}`);
    for (const line of diffLines(before.split('\n'), after.split('\n'))) console.log(`   ${line}`);
  });
}
console.log(
  `\n${sources.length} sources, ${pageCount} pages: ${diffs.length} v2 page(s) differ from ${base}, ${v1Diffs} v1`,
);
console.log(
  `verdicts: ${tally.BETTER} BETTER, ${tally.WORSE} WORSE, ${tally.NEUTRAL} NEUTRAL, ${tally.UNREVIEWED} UNREVIEWED`,
);
// A filtered run sees only some pages, so only a full run can tell a verdict is stale.
const stale =
  only.length > 0
    ? []
    : Object.entries(verdicts).flatMap(([key, byHash]) =>
        Object.keys(byHash)
          .map((hash) => `${key} ${hash}`)
          .filter((k) => !usedVerdicts.has(k)),
      );
if (stale.length > 0) console.log(`stale verdicts (no differing page has this text): ${stale.join(', ')}`);
if (pageCount === 0) fail(`no page matched${only.length > 0 ? ` ${only.join(' ')}` : ''}`);
if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(diffs, null, 1)}\n`);
if (v1Diffs > 0 || tally.WORSE > 0 || tally.UNREVIEWED > 0) process.exitCode = 1;
