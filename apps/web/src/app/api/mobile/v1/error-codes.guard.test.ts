// @vitest-environment node
// Structural sweep: every error code the mobile code can emit must be in the OpenAPI ErrorCode enum, errors leave
// only through fail() in lib/mobile/respond.ts, and no envelope is hand-built elsewhere.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

/** Roots to walk. Code that moves (for example into `core/`) must be added here. */
const ROOTS = [__dirname, path.resolve(__dirname, '../../../../lib/mobile')];
const SPEC_PATH = path.resolve(__dirname, '../../../../../../../docs/api/mobile-v1.openapi.yaml');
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

function collect(file: string, src: string, rel: string, into: Collected): void {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const at = (n: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const isRespond = file.endsWith(RESPOND);
  const visit = (n: ts.Node, inErrorCodeFor: boolean): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'fail') {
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
          p.name.getText(sf) === 'error' &&
          ts.isObjectLiteralExpression(p.initializer) &&
          p.initializer.properties.some((q) => q.name?.getText(sf) === 'code'),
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

  it('can fail: a synthetic undocumented code is collected and rejected', () => {
    const c = empty();
    collect('x.ts', "fail('teapot', 'x');", 'x.ts', c);
    expect(c.failCodes).toEqual(['teapot']);
    expect(specEnum).not.toContain('teapot');
    const bad = empty();
    collect('x.ts', "const e = { error: { code: 'internal', message: 'm' } };", 'x.ts', bad);
    expect(bad.problems.length).toBe(1);
  });
});
