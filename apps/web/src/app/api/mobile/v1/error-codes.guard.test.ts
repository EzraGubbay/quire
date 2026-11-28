// @vitest-environment node
// Structural sweep: every error code the mobile code can emit must be in the OpenAPI ErrorCode enum, errors leave
// only through fail() in lib/mobile/respond.ts, and no envelope is hand-built elsewhere.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { ERROR_RETRYABLE } from '@/lib/mobile/schema';

/** Roots to walk. Code that moves (for example into `core/`) must be added here. */
const ROOTS = [
  __dirname,
  path.resolve(__dirname, '../../../../lib/mobile'),
  path.resolve(__dirname, '../pairing-codes/route.ts'), // mobile-adjacent route outside v1, still uses fail()
];
const SPEC_PATH = path.resolve(__dirname, '../../../../../../../docs/api/mobile-v1.openapi.yaml');
const DOC_PATH = path.resolve(__dirname, '../../../../../../../docs/mobile-api.md');
const RESPOND = path.join('lib', 'mobile', 'respond.ts');
/** fail() calls that pass a status override (third argument). Each entry says why. */
const STATUS_OVERRIDES: Record<string, string> = {
  'courses/[course]/uploads/route.ts': '413 for an oversize upload (createUpload.413)',
};

const specEnum: string[] = (
  parseYaml(readFileSync(SPEC_PATH, 'utf8')) as { components: { schemas: { ErrorCode: { enum: string[] } } } }
).components.schemas.ErrorCode.enum;

interface Collected {
  failCodes: string[];
  errorCodeForLiterals: string[];
  errorCodeForFound: boolean;
  problems: string[];
}

const isStringLit = (n: ts.Node | undefined): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));

const keyName = (n: ts.PropertyName | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
    ? n.text
    : undefined;

function collect(file: string, src: string, rel: string, into: Collected): void {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const at = (n: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const isRespond = file.endsWith(RESPOND);
  // Local names bound to fail(): the bare name, `import { fail as f2 }` aliases, and `import * as X` namespaces
  // (called as `X.fail(...)`; a plain `x.fail(...)` is the rate limiter and is not an error response).
  const failNames = new Set(['fail']);
  const namespaces = new Set<string>();
  for (const st of sf.statements) {
    const b = ts.isImportDeclaration(st) ? st.importClause?.namedBindings : undefined;
    if (!b) continue;
    if (ts.isNamespaceImport(b)) namespaces.add(b.name.text);
    else
      for (const el of b.elements)
        if ((el.propertyName ?? el.name).text === 'fail') failNames.add(el.name.text);
  }
  const isFailCall = (n: ts.CallExpression) =>
    (ts.isIdentifier(n.expression) && failNames.has(n.expression.text)) ||
    (ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === 'fail' &&
      ts.isIdentifier(n.expression.expression) &&
      namespaces.has(n.expression.expression.text));
  const visit = (n: ts.Node, inErrorCodeFor: boolean): void => {
    if (ts.isCallExpression(n) && isFailCall(n)) {
      const code = n.arguments[0];
      if (isStringLit(code)) into.failCodes.push(code.text);
      else into.problems.push(`${at(n)} non-literal fail() code`);
      if (n.arguments.length > 2 && !(rel in STATUS_OVERRIDES))
        into.problems.push(`${at(n)} fail() status override not allow-listed`);
    }
    if (
      !isRespond &&
      ts.isObjectLiteralExpression(n) &&
      n.properties.some(
        (p) =>
          ts.isPropertyAssignment(p) &&
          keyName(p.name) === 'error' &&
          ts.isObjectLiteralExpression(p.initializer) &&
          p.initializer.properties.some((q) => keyName(q.name) === 'code'),
      )
    )
      into.problems.push(`${at(n)} hand-built error envelope`);
    if ((ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) && n.type.getText(sf) === 'ErrorCode')
      into.problems.push(`${at(n)} cast to ErrorCode`);
    let inFn = inErrorCodeFor;
    if (ts.isFunctionDeclaration(n) && n.name?.text === 'errorCodeFor') {
      into.errorCodeForFound = true;
      inFn = true;
    }
    if (inFn && ts.isReturnStatement(n) && isStringLit(n.expression))
      into.errorCodeForLiterals.push(n.expression.text);
    ts.forEachChild(n, (c) => visit(c, inFn));
  };
  visit(sf, false);
}

function walk(dir: string, out: string[] = []): string[] {
  if (statSync(dir).isFile()) return [dir];
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

const empty = (): Collected => ({
  failCodes: [],
  errorCodeForLiterals: [],
  errorCodeForFound: false,
  problems: [],
});

describe('mobile error codes', () => {
  const all = empty();
  for (const root of ROOTS) {
    for (const f of walk(root)) {
      const c = empty();
      const rel = path.relative(__dirname, f);
      collect(f, readFileSync(f, 'utf8'), rel, c);
      all.failCodes.push(...c.failCodes);
      all.errorCodeForLiterals.push(...c.errorCodeForLiterals);
      all.errorCodeForFound ||= c.errorCodeForFound;
      all.problems.push(...c.problems);
    }
  }

  it('has no structural problems', () => {
    expect(all.problems).toEqual([]);
  });

  it('walks enough fail() calls not to pass vacuously', () => {
    expect(all.failCodes.length).toBeGreaterThanOrEqual(30);
  });

  it('every fail() code is in the OpenAPI ErrorCode enum', () => {
    for (const code of new Set(all.failCodes)) expect(specEnum, `fail('${code}')`).toContain(code);
  });

  it('errorCodeFor only returns documented codes', () => {
    expect(all.errorCodeForFound, 'errorCodeFor not found: add its new location to ROOTS').toBe(true);
    expect(new Set(all.errorCodeForLiterals)).toEqual(
      new Set(['rate_limited', 'ai_unavailable', 'internal']),
    );
    for (const code of all.errorCodeForLiterals) expect(specEnum).toContain(code);
  });

  it('ERROR_RETRYABLE has exactly the codes of the spec enum', () => {
    expect(Object.keys(ERROR_RETRYABLE).sort()).toEqual([...specEnum].sort());
  });

  it('the Retryable column of the docs error table matches ERROR_RETRYABLE', () => {
    const doc = readFileSync(DOC_PATH, 'utf8');
    const rows = [...doc.matchAll(/^\| `([a-z_]+)` \| \d{3} \| (yes|no) \|/gm)];
    expect(rows.map((r) => r[1]).sort()).toEqual([...specEnum].sort());
    for (const [, code, flag] of rows)
      expect(flag === 'yes', code).toBe(ERROR_RETRYABLE[code as keyof typeof ERROR_RETRYABLE]);
  });

  it('can fail: a synthetic undocumented code is collected and rejected', () => {
    const c = empty();
    collect('x.ts', "fail('teapot', 'x');", 'x.ts', c);
    expect(c.failCodes).toEqual(['teapot']);
    expect(specEnum).not.toContain('teapot');
    const bad = empty();
    collect('x.ts', "const e = { error: { code: 'internal', message: 'm' } };", 'x.ts', bad);
    expect(bad.problems.length).toBe(1);
    const quoted = empty();
    collect('x.ts', "const e = { 'error': { 'code': 'internal', message: 'm' } };", 'x.ts', quoted);
    expect(quoted.problems.length).toBe(1);
    const aliased = empty();
    collect('x.ts', "import { fail as f2 } from './respond'; f2('teapot', 'x');", 'x.ts', aliased);
    expect(aliased.failCodes).toEqual(['teapot']);
    const ns = empty();
    collect('x.ts', "import * as R from './respond'; R.fail('teapot', 'x'); limiter.fail('y');", 'x.ts', ns);
    expect(ns.failCodes).toEqual(['teapot']);
  });
});
