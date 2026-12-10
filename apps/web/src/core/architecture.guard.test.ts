// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

// The core fence (docs/adr/0001-unified-backend.md, src/core/README.md): core holds business rules
// with no web-framework code. Inject Next-only effects (revalidate, defer) as deps instead.
const CORE = __dirname;
const SRC = path.resolve(CORE, '..');

const FORBIDDEN_MODULES: RegExp[] = [
  /^next(\/.*)?$/,
  /^next-auth(\/.*)?$/,
  /^react(-dom)?(\/.*)?$/,
  /^@\/app(\/.*)?$/,
  /^@\/components(\/.*)?$/,
  /^@\/auth(\.tsx?|\/.*)?$/,
];

const FORBIDDEN_CALLS = new Set([
  'revalidatePath',
  'after',
  'headers',
  // Other Next request/response functions, in case one is re-exported through @/lib.
  'revalidateTag',
  'updateTag',
  'cookies',
  'notFound',
  'redirect',
  'permanentRedirect',
]);

/** Map a relative specifier to its `@/…` form so `../app/x` is fenced like `@/app/x`. */
function normalize(spec: string, fileName: string): string {
  if (!spec.startsWith('.')) return spec;
  const rel = path.relative(SRC, path.resolve(path.dirname(fileName), spec));
  return rel.startsWith('..') ? spec : `@/${rel.split(path.sep).join('/')}`;
}

const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (fileName.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.(js|mjs|cjs)$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

// Vitest APIs that load or replace a module by specifier: `vi.mock('next/cache')` pulls Next into a core test.
const VITEST_MODULE_APIS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock']);

interface Analysis {
  violations: string[];
  /** Every module specifier the file loads, for the import-graph walk. */
  specifiers: { text: string; typeOnly: boolean }[];
}

/** Pure checker: every fence violation in one source file, plus the specifiers it loads. */
function analyse(source: string, fileName = path.join(CORE, 'synthetic.ts')): Analysis {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const out: string[] = [];
  const specifiers: Analysis['specifiers'] = [];
  const at = (n: ts.Node) => `line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const checkSpec = (n: ts.Node, spec: string, typeOnly = false) => {
    specifiers.push({ text: spec, typeOnly });
    const s = normalize(spec, fileName);
    if (FORBIDDEN_MODULES.some((re) => re.test(s))) out.push(`${at(n)}: imports '${spec}'`);
  };
  const visit = (n: ts.Node) => {
    if (
      (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
      n.moduleSpecifier &&
      ts.isStringLiteral(n.moduleSpecifier)
    ) {
      const typeOnly = ts.isImportDeclaration(n) ? !!n.importClause?.isTypeOnly : n.isTypeOnly;
      checkSpec(n, n.moduleSpecifier.text, typeOnly);
    } else if (
      ts.isImportEqualsDeclaration(n) &&
      ts.isExternalModuleReference(n.moduleReference) &&
      ts.isStringLiteral(n.moduleReference.expression)
    ) {
      checkSpec(n, n.moduleReference.expression.text);
    } else if (
      ts.isImportTypeNode(n) &&
      ts.isLiteralTypeNode(n.argument) &&
      ts.isStringLiteral(n.argument.literal)
    ) {
      checkSpec(n, n.argument.literal.text, true);
    } else if (ts.isCallExpression(n)) {
      const [arg] = n.arguments;
      const isLoader =
        n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === 'require');
      const isVitestModuleCall =
        ts.isPropertyAccessExpression(n.expression) &&
        ts.isIdentifier(n.expression.expression) &&
        n.expression.expression.text === 'vi' &&
        VITEST_MODULE_APIS.has(n.expression.name.text);
      if ((isLoader || isVitestModuleCall) && arg && ts.isStringLiteralLike(arg)) checkSpec(n, arg.text);
      else if (ts.isIdentifier(n.expression) && FORBIDDEN_CALLS.has(n.expression.text))
        out.push(`${at(n)}: calls ${n.expression.text}()`);
    } else if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      out.push(`${at(n)}: JSX (implies react/jsx-runtime)`);
    } else if (
      ts.isExpressionStatement(n) &&
      ts.isStringLiteral(n.expression) &&
      /^use (client|server)$/.test(n.expression.text)
    ) {
      out.push(`${at(n)}: '${n.expression.text}' directive`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { violations: out, specifiers };
}

/** Every fence violation in one source file, as `line N: …`. */
function violations(source: string, fileName = path.join(CORE, 'synthetic.ts')): string[] {
  return analyse(source, fileName).violations;
}

const toPosix = (p: string) => p.split(path.sep).join('/');

/**
 * Breadth-first walk of the import graph from `roots`, following every specifier (type-only included) that
 * resolves to a source file under `srcRoot`. Returns file -> the file that first reached it (null for roots).
 * Bare packages are not followed: forbidden ones are flagged at the importing file. Workspace packages live
 * outside `srcRoot` and are not walked.
 */
function reachable(
  roots: string[],
  srcRoot: string,
  options: ts.CompilerOptions,
): Map<string, string | null> {
  const cache = ts.createModuleResolutionCache(srcRoot, (f) => f, options);
  const parent = new Map<string, string | null>(roots.map((r) => [r, null]));
  const queue = [...roots];
  while (queue.length) {
    const file = queue.shift() as string;
    const { specifiers } = analyse(readFileSync(file, 'utf8'), file);
    for (const { text } of specifiers) {
      const { resolvedModule } = ts.resolveModuleName(text, file, options, ts.sys, cache);
      const target = resolvedModule?.resolvedFileName;
      if (!target || resolvedModule.isExternalLibraryImport || target.endsWith('.d.ts')) continue;
      if (path.relative(srcRoot, target).startsWith('..') || parent.has(target)) continue;
      parent.set(target, file);
      queue.push(target);
    }
  }
  return parent;
}

interface TransitiveViolation {
  file: string;
  violation: string;
  chain: string[];
}

/** Fence violations in modules reachable from `roots` but outside core (core files are covered by `scan`). */
function transitive(roots: string[], srcRoot: string, options: ts.CompilerOptions): TransitiveViolation[] {
  const parent = reachable(roots, srcRoot, options);
  const coreDir = path.join(srcRoot, 'core') + path.sep;
  const out: TransitiveViolation[] = [];
  for (const file of parent.keys()) {
    if (file.startsWith(coreDir)) continue;
    const chain: string[] = [];
    for (let f: string | null | undefined = file; f; f = parent.get(f))
      chain.unshift(toPosix(path.relative(srcRoot, f)));
    for (const v of violations(readFileSync(file, 'utf8'), file))
      out.push({
        file: toPosix(path.relative(srcRoot, file)),
        violation: v.replace(/^line \d+: /, ''),
        chain,
      });
  }
  return out;
}

/** Non-test core files: what core loads at runtime. Core tests may set fixtures up through lib shims. */
const isRuntimeFile = (f: string) => !/\.test\.[^/]+$/.test(f);

function appCompilerOptions(): ts.CompilerOptions {
  const webDir = path.resolve(SRC, '..');
  const read = ts.readConfigFile(path.join(webDir, 'tsconfig.json'), ts.sys.readFile);
  return ts.parseJsonConfigFileContent(read.config, ts.sys, webDir).options;
}

// Lib modules core still reaches that break the fence. Shrink only: remove an entry when its module moves into core
// or core stops reaching it. A new violation in a listed file still fails.
const TRANSITIVE_ALLOWLIST: Record<string, { violations: string[]; why: string }> = {
  'lib/projects.ts': {
    violations: ["imports 'next/navigation'", 'calls notFound()'],
    why: 'core/catalog/course-files.ts -> lib/sessions.ts (sessionTitle). Goes when sessionTitle/SESSION_LABEL move into core/sessions.',
  },
};

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SOURCE_FILE.test(e)) out.push(p);
  }
  return out;
}

/** Every violation under `root`, tests and .d.ts included, as `relative/path: line N: …`. */
function scan(root: string): string[] {
  return walk(root).flatMap((f) =>
    violations(readFileSync(f, 'utf8'), f).map((v) => `${path.relative(root, f)}: ${v}`),
  );
}

const MUST_FLAG: [string, string, string?][] = [
  ['next/headers import', "import { headers } from 'next/headers';"],
  ['type-only next/server import', "import type { NextRequest } from 'next/server';"],
  ['next/link import', "import Link from 'next/link';"],
  ['next-auth import', "import NextAuth from 'next-auth';"],
  ['next-auth subpath', "import { getServerSession } from 'next-auth/next';"],
  ['react import', "import { useState } from 'react';"],
  ['react-dom subpath', "import { createRoot } from 'react-dom/client';"],
  ['@/app import', "import { x } from '@/app/actions/documents';"],
  ['@/components import', "import { Button } from '@/components/ui/button';"],
  ['@/auth import', "import { auth } from '@/auth';"],
  ['export * from next', "export * from 'next/cache';"],
  ['named re-export from next', "export { after } from 'next/server';"],
  ['dynamic import', "const m = await import('next/headers');"],
  ['require', "const r = require('react');"],
  ['import = require', "import x = require('next/server');"],
  ['typeof import', "type R = typeof import('react');"],
  ['relative @/app', "import { x } from '../app/actions/documents';", path.join(CORE, 'a.ts')],
  ['relative @/auth', "import { auth } from '../auth';", path.join(CORE, 'a.ts')],
  ['revalidatePath call', "revalidatePath('/projects');"],
  ['after call', 'after(() => work());'],
  ['headers call', 'const h = await headers();'],
  ['notFound call', 'notFound();'],
  ['JSX', 'export const X = () => <div />;', path.join(CORE, 'x.tsx')],
  ['use client directive', "'use client';\nexport const a = 1;"],
  ['vi.mock of a next module', "vi.mock('next/cache', () => ({}));"],
  ['vi.importActual of a next module', "const m = await vi.importActual('next/server');"],
  ['vi.doMock of react', "vi.doMock('react');"],
  ['.mjs importing next', "import { headers } from 'next/headers';", path.join(CORE, 'm.mjs')],
  ['.js calling revalidatePath', "revalidatePath('/');", path.join(CORE, 'legacy.js')],
  ['inline use server directive', "export async function f() { 'use server'; }"],
];

const MUST_PASS: [string, string, string?][] = [
  ['@/db import', "import { db } from '@/db';"],
  ['node builtin', "import path from 'node:path';"],
  ['zod', "import { z } from 'zod';"],
  ['nextra is not next', "import x from 'nextra';"],
  ['@/authz is not @/auth', "import { a } from '@/authz';"],
  ['@/application is not @/app', "import { a } from '@/application/x';"],
  ['react-markdown is not react', "import Md from 'react-markdown';"],
  ['@/lib/next-page', "import { nextPage } from '@/lib/next-page';"],
  ['relative sibling', "import { x } from './sibling';"],
  ['forbidden text in a string', 'const s = "import { headers } from \'next/headers\'";'],
  ['forbidden call in a comment', "// revalidatePath('/x')"],
  ['injected deps', "deps.revalidate('document'); deps.defer(() => 1);"],
  ['web-standard Headers', "const h = new Headers({ a: 'b' }); res.headers.get('etag');"],
  ['headers as a property name', 'export type T = { headers: Record<string, string> };'],
  ['vi.mock of an allowed module', "vi.mock('@/db/client');"],
  ['vi.fn', 'const f = vi.fn();'],
  ['another object named mock', "other.mock('next/cache');"],
  ['tsx without JSX', 'export const n: number = 1;', path.join(CORE, 'n.tsx')],
];

describe('core architecture fence', () => {
  it.each(MUST_FLAG)('flags: %s', (_label, source, fileName) => {
    expect(violations(source, fileName).length).toBeGreaterThanOrEqual(1);
  });

  it('reports the exact line and specifier', () => {
    expect(violations("import { headers } from 'next/headers';")).toEqual(["line 1: imports 'next/headers'"]);
  });

  it.each(MUST_PASS)('allows: %s', (_label, source, fileName) => {
    expect(violations(source, fileName)).toEqual([]);
  });

  describe('scan', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'core-fence-'));
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    it('walks nested dirs and every TS/JS module extension', () => {
      writeFileSync(path.join(tmp, 'ok.ts'), "import path from 'node:path';\nexport const p = path;\n");
      mkdirSync(path.join(tmp, 'deep', 'nested'), { recursive: true });
      writeFileSync(path.join(tmp, 'deep', 'nested', 'bad.tsx'), "import { useState } from 'react';\n");
      writeFileSync(path.join(tmp, 'deep', 'legacy.mjs'), "import { useState } from 'react';\n");
      writeFileSync(path.join(tmp, 'notes.md'), "import 'next/headers'\n");
      expect(scan(tmp).sort()).toEqual(
        [
          `${path.join('deep', 'legacy.mjs')}: line 1: imports 'react'`,
          `${path.join('deep', 'nested', 'bad.tsx')}: line 1: imports 'react'`,
        ].sort(),
      );
    });
  });

  describe('import graph', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'core-graph-'));
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));
    const w = (rel: string, body: string) => {
      mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      writeFileSync(path.join(tmp, rel), body);
    };
    const src = path.join(tmp, 'src');
    const options: ts.CompilerOptions = {
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      module: ts.ModuleKind.ESNext,
      allowJs: true,
      baseUrl: tmp,
      paths: { '@/*': ['src/*'] },
    };

    it('reports every reachable violation outside core with its chain', () => {
      w(
        'src/core/a.ts',
        "import { b } from '@/lib/b';\nimport { d } from '../lib/d.mjs';\nimport '@/lib/cycle1';\nexport const a = [b, d];\n",
      );
      w('src/lib/b.ts', "import { c } from './c';\nimport type { T } from './t';\nexport const b: T = c;\n");
      w(
        'src/lib/c.ts',
        "import { revalidatePath } from 'next/cache';\nexport const c = revalidatePath('/');\n",
      );
      w('src/lib/t.ts', "import type { NextRequest } from 'next/server';\nexport type T = NextRequest;\n");
      w('src/lib/d.mjs', 'export const d = notFound();\n');
      w('src/lib/cycle1.ts', "import './cycle2';\n");
      w('src/lib/cycle2.ts', "import './cycle1';\n");
      w('src/lib/unused.ts', "import 'next';\n");
      const roots = [path.join(src, 'core', 'a.ts')];
      const found = transitive(roots, src, options);
      const key = (v: TransitiveViolation) => `${v.file}|${v.violation}|${v.chain.join(' > ')}`;
      expect(found.map(key).sort()).toEqual(
        [
          "lib/c.ts|imports 'next/cache'|core/a.ts > lib/b.ts > lib/c.ts",
          'lib/c.ts|calls revalidatePath()|core/a.ts > lib/b.ts > lib/c.ts',
          "lib/t.ts|imports 'next/server'|core/a.ts > lib/b.ts > lib/t.ts",
          'lib/d.mjs|calls notFound()|core/a.ts > lib/d.mjs',
        ].sort(),
      );
      expect(
        [...reachable(roots, src, options).keys()].map((f) => toPosix(path.relative(src, f))),
      ).not.toContain('lib/unused.ts');
    });

    it('keeps core tests out of the graph roots', () => {
      expect(['a.ts', 'a.test.ts', 'a.test.tsx'].filter((f) => isRuntimeFile(path.join(CORE, f)))).toEqual([
        'a.ts',
      ]);
    });
  });

  it('sweep sees src/core (not miswired)', () => {
    expect(walk(CORE)).toContain(path.join(CORE, 'architecture.guard.test.ts'));
  });

  it('nothing in src/core breaks the fence', () => {
    expect(scan(CORE)).toEqual([]);
  });

  describe('transitive sweep', () => {
    const options = appCompilerOptions();
    const roots = walk(CORE).filter(isRuntimeFile);
    const found = transitive(roots, SRC, options);

    it('resolves @/ imports into lib and db', () => {
      const files = [...reachable(roots, SRC, options).keys()].map((f) => toPosix(path.relative(SRC, f)));
      expect(files).toContain('lib/sessions.ts');
      expect(files).toContain('db/schema.ts');
    });

    it('no module core reaches breaks the fence, beyond the allowlist', () => {
      const unexpected = found
        .filter((v) => !TRANSITIVE_ALLOWLIST[v.file]?.violations.includes(v.violation))
        .map((v) => `${v.file}: ${v.violation} (via ${v.chain.join(' -> ')})`);
      expect(unexpected).toEqual([]);
    });

    it('the allowlist only lists violations that still exist', () => {
      for (const [file, { violations: listed }] of Object.entries(TRANSITIVE_ALLOWLIST)) {
        const present = found.filter((v) => v.file === file).map((v) => v.violation);
        expect(present.sort(), `${file} is allowlisted but no longer matches`).toEqual([...listed].sort());
      }
    });
  });
});
