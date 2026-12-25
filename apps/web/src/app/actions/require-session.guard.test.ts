// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../..');
const ACTIONS = __dirname;

const hasExport = (n: ts.Node) =>
  ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

/** The guards an action may start with, and the only module each may be imported from. */
const GUARDS: Readonly<Record<string, string>> = {
  requireSession: '@/lib/require-session',
  requireViewer: '@/lib/require-viewer',
};

/** The guard names this file imports from their real modules (a local look-alike never counts). */
function importedGuards(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
    const bindings = s.importClause?.namedBindings;
    if (s.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      const imported = (el.propertyName ?? el.name).text;
      // Aliased imports are not accepted: the call must read as the guard's own name.
      if (!el.isTypeOnly && !el.propertyName && GUARDS[imported] === s.moduleSpecifier.text)
        names.add(imported);
    }
  }
  return names;
}

function isGuardCall(e: ts.Expression, guards: Set<string>): boolean {
  const inner = ts.isAwaitExpression(e) ? e.expression : null;
  return (
    !!inner &&
    ts.isCallExpression(inner) &&
    ts.isIdentifier(inner.expression) &&
    guards.has(inner.expression.text)
  );
}

/**
 * First statement must be `await requireSession();`, `const x = await requireSession();`, or the same with
 * requireViewer, the guard imported from its own module.
 */
function startsWithGuard(body: ts.Block, guards: Set<string>): boolean {
  const first = body.statements[0];
  if (!first) return false;
  if (ts.isExpressionStatement(first)) return isGuardCall(first.expression, guards);
  if (ts.isVariableStatement(first)) {
    const d = first.declarationList.declarations[0];
    return !!d?.initializer && isGuardCall(d.initializer, guards);
  }
  return false;
}

/** The problems the guard rule finds in one action module's source. */
function problemsIn(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const guards = importedGuards(sf);
  const problems: string[] = [];
  for (const s of sf.statements) {
    if (ts.isVariableStatement(s) && hasExport(s))
      problems.push('exported variable (use an async function declaration)');
    if (ts.isExportAssignment(s)) problems.push('export default');
    if (ts.isExportDeclaration(s) && !s.isTypeOnly) problems.push('re-export of values');
    if (ts.isFunctionDeclaration(s) && hasExport(s)) {
      const name = s.name?.text ?? 'default';
      const isAsync = !!ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
      if (!isAsync) problems.push(`${name} is not async`);
      else if (!s.body || !startsWithGuard(s.body, guards))
        problems.push(`${name} does not start with await requireViewer() or requireSession()`);
    }
  }
  return problems;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

// Every non-test module under app/actions, nested ones included.
function actionFiles() {
  return walk(ACTIONS).filter((f) => !/\.test\.tsx?$/.test(f));
}

describe('Server Action session guard', () => {
  const files = actionFiles();

  it('scans the real action modules (not vacuous)', () => {
    expect(files.length).toBeGreaterThanOrEqual(19);
    const names: string[] = [];
    for (const f of files) {
      const sf = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
      for (const s of sf.statements)
        if (ts.isFunctionDeclaration(s) && hasExport(s) && s.name) names.push(s.name.text);
    }
    expect(names).toContain('deleteDocumentAction');
    expect(names.length).toBeGreaterThanOrEqual(100);
  });

  it.each(files.map((f) => [path.basename(f), f]))(
    '%s: every exported action starts with requireViewer() or requireSession()',
    (_n, f) => {
      const source = readFileSync(f, 'utf8');
      const sf = ts.createSourceFile(f, source, ts.ScriptTarget.Latest, true);
      const first = sf.statements[0];
      expect(
        first &&
          ts.isExpressionStatement(first) &&
          ts.isStringLiteral(first.expression) &&
          first.expression.text,
      ).toBe('use server');
      expect(problemsIn(f, source)).toEqual([]);
    },
  );

  describe('the rule itself (synthetic modules)', () => {
    const mod = (imports: string, body: string) =>
      `'use server';\n${imports}\nexport async function a() {\n${body}\n}\n`;
    it.each([
      [
        'requireSession, imported',
        "import { requireSession } from '@/lib/require-session';",
        'await requireSession();',
      ],
      [
        'requireViewer, imported',
        "import { requireViewer } from '@/lib/require-viewer';",
        'const v = await requireViewer();',
      ],
    ])('accepts %s', (_n, imports, body) => {
      expect(problemsIn('x.ts', mod(imports, body))).toEqual([]);
    });
    it.each([
      ['a local requireViewer', 'const requireViewer = async () => ({});', 'await requireViewer();'],
      [
        'requireViewer from the wrong module',
        "import { requireViewer } from '@/lib/require-session';",
        'await requireViewer();',
      ],
      [
        'an aliased import',
        "import { requireViewer as requireSession } from '@/lib/require-viewer';",
        'await requireSession();',
      ],
      [
        'a type-only import',
        "import type { requireViewer } from '@/lib/require-viewer';",
        'await requireViewer();',
      ],
      ['no await', "import { requireViewer } from '@/lib/require-viewer';", 'requireViewer();'],
      [
        'a later guard',
        "import { requireViewer } from '@/lib/require-viewer';",
        'const x = 1;\nawait requireViewer();',
      ],
    ])('refuses %s', (_n, imports, body) => {
      expect(problemsIn('x.ts', mod(imports, body))).toHaveLength(1);
    });
  });

  it("no 'use server' outside app/actions (inline actions would be unguarded)", () => {
    const offenders: string[] = [];
    for (const f of walk(SRC)) {
      if (f.startsWith(ACTIONS + path.sep) || /\.test\.tsx?$/.test(f)) continue;
      const sf = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
      const visit = (n: ts.Node) => {
        if (
          ts.isExpressionStatement(n) &&
          ts.isStringLiteral(n.expression) &&
          n.expression.text === 'use server'
        ) {
          offenders.push(path.relative(SRC, f));
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });
});
