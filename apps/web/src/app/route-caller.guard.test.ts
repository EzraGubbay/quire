// @vitest-environment node
// Structural sweep: every exported handler in every app/**/route.ts (except mobile v1, which has its own
// device-auth guard) must start with
//   const denied = await assertRouteCaller(req, '<cap>');
//   if (denied) return denied;
// with the capability literal pinned per file. proxy.ts stays the first layer; this keeps a matcher change or a
// moved route from exposing a handler. Handlers that authenticate another way are allowlisted with a reason.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = __dirname;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const GUARD = 'assertRouteCaller';
const GUARD_MODULE = '@/lib/assert-caller';

/** Capability each file must pin; any file not listed here must use DEFAULT_CAP. */
const DEFAULT_CAP = 'user';
const CAP_OVERRIDES: Record<string, string> = {
  'research/mcp/route.ts': 'research-mcp',
};

/** Handlers that do not use assertRouteCaller. Each entry says why; the sweep checks the claim. */
const ALLOWED: Record<string, { methods: string[]; why: string }> = {
  'api/auth/[...nextauth]/route.ts': {
    methods: ['GET', 'POST'],
    why: 'Auth.js handlers: the sign-in flow itself, public in proxy.ts',
  },
  'api/health/route.ts': {
    methods: ['GET'],
    why: 'liveness probe for the deploy, public, returns no course data',
  },
  'api/upload-links/[token]/route.ts': {
    methods: ['PUT'],
    why: 'authorized solely by a single-use upload token; never reads cookies or the bearer',
  },
  'api/mobile/pairing-codes/route.ts': {
    methods: ['POST'],
    why: 'own stricter check (currentWebLogin: allowed session or local, never an API key)',
  },
};
/** Allowlisted files whose own check must be visible in the handler body. */
const OWN_CHECK: Record<string, string> = {
  'api/mobile/pairing-codes/route.ts': 'currentWebLogin',
};

type Kind = 'guarded' | 'allowlisted';
type Result = { handlers: { method: string; kind: Kind }[]; problems: string[] };

const parse = (name: string, src: string) =>
  ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const hasMod = (n: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === kind);
const isExported = (n: ts.Node) => hasMod(n, ts.SyntaxKind.ExportKeyword);
const isAsync = (n: ts.Node) => hasMod(n, ts.SyntaxKind.AsyncKeyword);
const isIdent = (e: ts.Node | undefined, name?: string): e is ts.Identifier =>
  !!e && ts.isIdentifier(e) && (name === undefined || e.text === name);

function containsCall(node: ts.Node, callee: string): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n) && isIdent(n.expression, callee)) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** Any declaration (function, variable, parameter) named `name` anywhere under `node`. */
function declaresName(node: ts.Node, name: string): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (
      (ts.isFunctionDeclaration(n) && n.name?.text === name) ||
      ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && isIdent(n.name, name))
    )
      found = true;
    else ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return found;
}

/** Statements [0] and [1] must be `const denied = await assertRouteCaller(<req>, '<cap>'); if (denied) return denied;` */
function guardProblem(stmts: readonly ts.Statement[], reqName: string, cap: string): string | null {
  const want = `const denied = await ${GUARD}(${reqName}, '${cap}'); if (denied) return denied;`;
  const s0 = stmts[0];
  if (!s0 || !ts.isVariableStatement(s0)) return `must start with "${want}"`;
  const decls = s0.declarationList.declarations;
  const d = decls[0];
  if (decls.length !== 1 || !d || !isIdent(d.name, 'denied')) return `must start with "${want}"`;
  const init = d.initializer;
  if (!init || !ts.isAwaitExpression(init)) return `must start with "${want}"`;
  const call = init.expression;
  if (!ts.isCallExpression(call) || !isIdent(call.expression, GUARD)) return `must start with "${want}"`;
  if (call.arguments.length !== 2 || !isIdent(call.arguments[0], reqName))
    return `${GUARD} must be called with exactly (${reqName}, '${cap}')`;
  const capArg = call.arguments[1];
  if (!capArg || !ts.isStringLiteral(capArg) || capArg.text !== cap)
    return `wrong capability: this file must use '${cap}'`;
  const s1 = stmts[1];
  if (!s1 || !ts.isIfStatement(s1) || !isIdent(s1.expression, 'denied') || s1.elseStatement)
    return `must start with "${want}"`;
  let t: ts.Statement | undefined = s1.thenStatement;
  if (ts.isBlock(t)) t = t.statements.length === 1 ? t.statements[0] : undefined;
  if (!t || !ts.isReturnStatement(t) || !isIdent(t.expression, 'denied')) return `must start with "${want}"`;
  return null;
}

/** True when the statement is `const x = await <own>(...)` or `await <own>(...)`: a top-level, unconditional call. */
function ownCheckIsFirstUnconditional(stmt: ts.Statement | undefined, own: string): boolean {
  let e: ts.Expression | undefined;
  if (stmt && ts.isVariableStatement(stmt)) {
    const decls = stmt.declarationList.declarations;
    e = decls.length === 1 ? decls[0]?.initializer : undefined;
  } else if (stmt && ts.isExpressionStatement(stmt)) {
    e = stmt.expression;
  }
  while (e && (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression;
  return !!e && ts.isCallExpression(e) && isIdent(e.expression, own);
}

function checkRoute(rel: string, src: string): Result {
  const sf = parse(rel, src);
  const problems: string[] = [];
  const handlers: { method: string; kind: Kind }[] = [];
  const allowed = ALLOWED[rel]?.methods ?? [];
  const cap = CAP_OVERRIDES[rel] ?? DEFAULT_CAP;
  const fns = new Map<string, ts.FunctionDeclaration>();
  for (const s of sf.statements) if (ts.isFunctionDeclaration(s) && s.name) fns.set(s.name.text, s);

  // 1. Collect handlers (resolving `export { x as GET }` and `export const HEAD = GET` to a local function).
  const found: { method: string; fn: ts.FunctionDeclaration }[] = [];
  const allowedSeen: string[] = [];
  const resolve = (method: string, local: string) => {
    const fn = fns.get(local);
    if (fn) found.push({ method, fn });
    else problems.push(`${method}: not an alias of a local function declaration`);
  };
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && hasMod(s, ts.SyntaxKind.DefaultKeyword)) {
      problems.push('export default is not allowed in a route file');
    } else if (ts.isFunctionDeclaration(s) && isExported(s) && s.name && METHODS.has(s.name.text)) {
      found.push({ method: s.name.text, fn: s });
    } else if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) {
      for (const spec of s.exportClause.elements) {
        const method = spec.name.text;
        if (!METHODS.has(method)) continue;
        if (s.moduleSpecifier) problems.push(`${method}: re-exported from another module`);
        else resolve(method, (spec.propertyName ?? spec.name).text);
      }
    } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.exportClause) {
      problems.push('export * from another module hides handlers');
    } else if (ts.isVariableStatement(s) && isExported(s)) {
      for (const d of s.declarationList.declarations) {
        if (isIdent(d.name) && METHODS.has(d.name.text)) {
          if (isIdent(d.initializer)) resolve(d.name.text, d.initializer.text);
          else
            problems.push(`${d.name.text}: exported as a variable; use a function declaration or an alias`);
        } else if (ts.isObjectBindingPattern(d.name) && allowed.length > 0) {
          // Allowlisted files may destructure, but only exactly the listed identifiers: plain `{ GET, POST }`,
          // with no rename, default, rest or nested pattern that could bind a handler the sweep cannot see.
          for (const el of d.name.elements) {
            const plain = isIdent(el.name) && !el.propertyName && !el.initializer && !el.dotDotDotToken;
            if (!plain)
              problems.push(
                'destructured export must be plain identifiers (no rename, default, rest or nesting)',
              );
            else if (allowed.includes(el.name.text)) allowedSeen.push(el.name.text);
            else
              problems.push(
                `${el.name.text}: destructured export is only allowed for listed allowlisted handlers`,
              );
          }
        } else if (!isIdent(d.name)) {
          problems.push('exported destructuring hides handlers; use function declarations');
        }
      }
    } else if (ts.isImportEqualsDeclaration(s) && isExported(s)) {
      problems.push(`export import ${s.name.text} = ... hides handlers`);
    } else if (ts.isExportAssignment(s)) {
      problems.push('export default is not allowed in a route file');
    }
  }
  for (const m of allowedSeen) handlers.push({ method: m, kind: 'allowlisted' });

  // 2. Every handler is allowlisted (with its own check visible) or starts with the guard.
  for (const { method, fn } of found) {
    const body = fn.body;
    const first = fn.parameters[0];
    if (!isAsync(fn)) problems.push(`${method}: handler is not async`);
    if (!body) {
      problems.push(`${method}: no body`);
      continue;
    }
    if (allowed.includes(method)) {
      handlers.push({ method, kind: 'allowlisted' });
      if (containsCall(body, GUARD))
        problems.push(`${method}: allowlisted but calls ${GUARD}; remove it from ALLOWED`);
      const own = OWN_CHECK[rel];
      if (own && !ownCheckIsFirstUnconditional(body.statements[0], own))
        problems.push(
          `${method}: its own check ${own}(...) must be the first statement, called unconditionally ("const x = await ${own}()")`,
        );
      continue;
    }
    handlers.push({ method, kind: 'guarded' });
    if (!first || !isIdent(first.name)) {
      problems.push(`${method}: first parameter must be a plain identifier`);
      continue;
    }
    if (declaresName(body, GUARD)) problems.push(`${method}: handler body declares its own ${GUARD}`);
    const p = guardProblem(body.statements, first.name.text, cap);
    if (p) problems.push(`${method}: ${p}`);
  }

  // 3. The guard import must be the real one, with no shadowing declaration.
  if (handlers.some((h) => h.kind === 'guarded')) {
    const imported = sf.statements.some(
      (s) =>
        ts.isImportDeclaration(s) &&
        ts.isStringLiteral(s.moduleSpecifier) &&
        s.moduleSpecifier.text === GUARD_MODULE &&
        s.importClause?.namedBindings &&
        ts.isNamedImports(s.importClause.namedBindings) &&
        s.importClause.namedBindings.elements.some((e) => e.name.text === GUARD && !e.propertyName),
    );
    if (!imported) problems.push(`${GUARD} must be imported unaliased from '${GUARD_MODULE}'`);
    const shadow = sf.statements.some(
      (s) =>
        (ts.isFunctionDeclaration(s) && s.name?.text === GUARD) ||
        (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => isIdent(d.name, GUARD))),
    );
    if (shadow) problems.push(`a local declaration shadows ${GUARD}`);
  }
  return { handlers, problems };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (e === 'route.ts') out.push(p);
  }
  return out;
}

/** Next serves route.js/jsx/tsx/mjs too (default pageExtensions); the sweep only parses .ts, so none may exist. */
const NON_TS_ROUTE = /^route\.(js|jsx|tsx|mjs|cjs|mts|cts)$/;
function walkAny(dir: string, re: RegExp, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walkAny(p, re, out);
    else if (re.test(e)) out.push(p);
  }
  return out;
}

const rel = (f: string) => path.relative(APP, f).split(path.sep).join('/');
/** Mobile v1 is enforced by api/mobile/v1/require-device.guard.test.ts. */
const routeFiles = () =>
  walk(APP)
    .map(rel)
    .filter((f) => !f.startsWith('api/mobile/v1/'))
    .sort();
const resultFor = (r: string) => checkRoute(r, readFileSync(path.join(APP, r), 'utf8'));

describe('route handler caller guard', () => {
  it('scans the real routes (not vacuous)', () => {
    const files = routeFiles();
    expect(files.length).toBeGreaterThanOrEqual(31);
    const all = files.flatMap((f) => resultFor(f).handlers);
    expect(all.length).toBeGreaterThanOrEqual(45);
    expect(all.filter((h) => h.kind === 'guarded').length).toBeGreaterThanOrEqual(40);
    expect(all.filter((h) => h.kind === 'allowlisted').length).toBe(5);

    // Aliases and the wrapped MCP routes are seen through.
    const note = resultFor('api/projects/[slug]/notes/[noteId]/file/route.ts').handlers;
    expect(note.map((h) => h.method).sort()).toEqual(['GET', 'HEAD']);
    for (const f of ['mcp/route.ts', 'research/mcp/route.ts']) {
      const hs = resultFor(f).handlers;
      expect(hs.map((h) => h.method).sort(), f).toEqual(['DELETE', 'GET', 'POST']);
      expect(hs.every((h) => h.kind === 'guarded')).toBe(true);
    }
  });

  it('has no route file the sweep cannot parse (route.js, .tsx, .mjs, ...)', () => {
    expect(walkAny(APP, NON_TS_ROUTE).map(rel)).toEqual([]);
    expect(NON_TS_ROUTE.test('route.test.ts')).toBe(false);
    expect(NON_TS_ROUTE.test('route.ts')).toBe(false);
    for (const n of ['route.js', 'route.jsx', 'route.tsx', 'route.mjs'])
      expect(NON_TS_ROUTE.test(n), n).toBe(true);
  });

  it('the non-.ts route detector finds a leaked route.js', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'routes-'));
    try {
      mkdirSync(path.join(dir, 'api/zzleak'), { recursive: true });
      writeFileSync(path.join(dir, 'api/zzleak/route.js'), 'export async function GET() {}');
      expect(walkAny(dir, NON_TS_ROUTE).map((f) => path.relative(dir, f))).toEqual(['api/zzleak/route.js']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(routeFiles())('%s: every exported handler asserts its caller first', (f) => {
    expect(resultFor(f).problems).toEqual([]);
  });

  it('pins the capability per file', () => {
    expect(CAP_OVERRIDES).toEqual({ 'research/mcp/route.ts': 'research-mcp' });
    const src = readFileSync(path.join(APP, 'research/mcp/route.ts'), 'utf8');
    expect(src).toContain("assertRouteCaller(req, 'research-mcp')");
    const mcp = readFileSync(path.join(APP, 'mcp/route.ts'), 'utf8');
    expect(mcp).toContain("assertRouteCaller(req, 'user')");
  });

  it('allowlists are not stale', () => {
    const files = new Set(routeFiles());
    for (const f of [...Object.keys(ALLOWED), ...Object.keys(OWN_CHECK), ...Object.keys(CAP_OVERRIDES)])
      expect(files.has(f), `${f} no longer exists`).toBe(true);
    for (const [f, { methods, why }] of Object.entries(ALLOWED)) {
      expect(why.length, f).toBeGreaterThan(10);
      const { handlers } = resultFor(f);
      expect(handlers.map((h) => h.method).sort(), f).toEqual([...methods].sort());
      expect(
        handlers.every((h) => h.kind === 'allowlisted'),
        f,
      ).toBe(true);
    }
  });

  const IMPORT = "import { assertRouteCaller } from '@/lib/assert-caller';\n";
  const G = "const denied = await assertRouteCaller(req, 'user');\n  if (denied) return denied;\n";
  const ok = `${IMPORT}export async function GET(req: Request) {\n  ${G}  return new Response('x');\n}`;
  it.each([
    ['missing guard', `${IMPORT}export async function GET(req: Request) { return new Response('x'); }`],
    [
      'guard not first',
      `${IMPORT}export async function GET(req: Request) {\n  await req.json();\n  ${G}  return new Response('x');\n}`,
    ],
    [
      'wrong capability',
      `${IMPORT}export async function GET(req: Request) {\n  const denied = await assertRouteCaller(req, 'research-mcp');\n  if (denied) return denied;\n  return new Response('x');\n}`,
    ],
    [
      'unknown capability literal',
      `${IMPORT}export async function GET(req: Request) {\n  const denied = await assertRouteCaller(req, 'owner');\n  if (denied) return denied;\n  return new Response('x');\n}`,
    ],
    [
      'result never returned',
      `${IMPORT}export async function GET(req: Request) {\n  const denied = await assertRouteCaller(req, 'user');\n  return new Response('x');\n}`,
    ],
    [
      'not awaited',
      `${IMPORT}export async function GET(req: Request) {\n  const denied = assertRouteCaller(req, 'user');\n  if (denied) return denied;\n  return new Response('x');\n}`,
    ],
    [
      'guarded a different request',
      `${IMPORT}export async function GET(req: Request) {\n  const denied = await assertRouteCaller(other, 'user');\n  if (denied) return denied;\n  return new Response('x');\n}`,
    ],
    [
      'aliased export of an unguarded function',
      `${IMPORT}async function handle(req: Request) { return new Response('x'); }\nexport { handle as POST };`,
    ],
    [
      'HEAD alias of an unguarded function',
      `${IMPORT}async function GET(req: Request) { return new Response('x'); }\nexport const HEAD = GET;`,
    ],
    [
      'array destructured export',
      `${IMPORT}export const [GET] = [async (req: Request) => new Response('x')];`,
    ],
    ['object destructured export in a non-allowlisted file', `${IMPORT}export const { GET } = handlers;`],
    ['export import alias', `${IMPORT}export import GET = ns.handler;`],
    [
      'nested guard shadow in the handler body',
      `${IMPORT}export async function GET(req: Request) {\n  function assertRouteCaller(_r: Request, _c: string) { return null; }\n  ${G}  return new Response('x');\n}`,
    ],
    ['export default', `${ok}\nexport default async function handler() { return new Response('x'); }`],
    ['re-export from another module', "export { GET } from './other';"],
    ['export star', "export * from './other';"],
    [
      'exported arrow variable',
      `${IMPORT}export const GET = async (req: Request) => {\n  ${G}  return new Response('x');\n};`,
    ],
    [
      'guard imported from elsewhere',
      `import { assertRouteCaller } from './fake';\nexport async function GET(req: Request) {\n  ${G}  return new Response('x');\n}`,
    ],
    [
      'local guard shadow',
      `function assertRouteCaller(_r: Request, _c: string) { return null; }\nexport async function GET(req: Request) {\n  ${G}  return new Response('x');\n}`,
    ],
    [
      'non-async handler',
      `${IMPORT}export function GET(req: Request) {\n  ${G}  return new Response('x');\n}`,
    ],
  ])('the checker rejects bypass shapes: %s', (_name, src) => {
    expect(checkRoute('x/route.ts', src).problems.length).toBeGreaterThan(0);
  });

  it('the checker pins the research-mcp capability for its file', () => {
    expect(checkRoute('research/mcp/route.ts', ok).problems.length).toBeGreaterThan(0);
  });

  it('the checker requires the pairing-codes own check to be the first statement', () => {
    const late =
      'export async function POST() {\n  const x = 1;\n  const login = await currentWebLogin();\n  return new Response(String(x + Number(login)));\n}';
    const first =
      'export async function POST() {\n  const login = await currentWebLogin();\n  return new Response(String(login));\n}';
    expect(checkRoute('api/mobile/pairing-codes/route.ts', late).problems.length).toBeGreaterThan(0);
    expect(checkRoute('api/mobile/pairing-codes/route.ts', first).problems).toEqual([]);
  });

  it.each([
    ['if (false)', 'if (false) await currentWebLogin();'],
    ['short-circuit', 'const login = false && (await currentWebLogin());'],
    ['ternary', 'const login = flag ? await currentWebLogin() : null;'],
    ['inside a block', '{ await currentWebLogin(); }'],
    ['inside a try', 'try { await currentWebLogin(); } catch {}'],
  ])('the checker rejects a conditional pairing-codes own check: %s', (_n, stmt) => {
    const src = `export async function POST() {\n  ${stmt}\n  return new Response('x');\n}`;
    expect(checkRoute('api/mobile/pairing-codes/route.ts', src).problems.length).toBeGreaterThan(0);
  });

  it('the checker accepts a bare awaited pairing-codes own check', () => {
    const src = "export async function POST() {\n  await currentWebLogin();\n  return new Response('x');\n}";
    expect(checkRoute('api/mobile/pairing-codes/route.ts', src).problems).toEqual([]);
  });

  it.each([
    ['nested destructure', 'export const { GET, POST, x: { PUT } } = handlers;'],
    ['renamed binding', 'export const { GET, POST: PUT } = handlers;'],
    ['default value', 'export const { GET, POST = fallback } = handlers;'],
    ['rest element', 'export const { GET, ...rest } = handlers;'],
    ['extra non-method name', 'export const { GET, POST, extra } = handlers;'],
    ['method not in the allowlist', 'export const { GET, POST, DELETE } = handlers;'],
  ])('the checker rejects a non-exact allowlisted destructure: %s', (_n, src) => {
    expect(checkRoute('api/auth/[...nextauth]/route.ts', src).problems.length).toBeGreaterThan(0);
  });

  it('the checker accepts the exact allowlisted destructure', () => {
    const r = checkRoute('api/auth/[...nextauth]/route.ts', 'export const { GET, POST } = handlers;');
    expect(r.problems).toEqual([]);
    expect(r.handlers.map((h) => h.method).sort()).toEqual(['GET', 'POST']);
  });

  it('the checker rejects an allowlisted handler that also uses the guard', () => {
    expect(checkRoute('api/health/route.ts', ok).problems.length).toBeGreaterThan(0);
  });

  it('the checker accepts the canonical shapes, aliases included', () => {
    const src = `${ok}\nasync function h(req: Request) {\n  ${G}  return new Response('y');\n}\nexport { h as DELETE };\nexport const HEAD = GET;`;
    const r = checkRoute('x/route.ts', src);
    expect(r.problems).toEqual([]);
    expect(r.handlers.map((h) => h.method).sort()).toEqual(['DELETE', 'GET', 'HEAD']);
  });
});
