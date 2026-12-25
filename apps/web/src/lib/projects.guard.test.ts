// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Request-handling code resolves projects for a Viewer (lib/projects.ts, getOwned…/listOwnedProjects). The
// trusted lookups and the SYSTEM actor are for jobs and backfills, so no transport may name them.
const SRC = path.resolve(__dirname, '..');
// All of app/ (actions, API and MCP routes, pages), plus the helper the action files share.
const TRANSPORTS = ['app', 'lib/mcp', 'lib/mcp-research', 'lib/mobile'];
const TRANSPORT_FILES = ['lib/action-helpers.ts'];
/** Files excused from the guard, each with its reason. Empty: keep it that way. */
const ALLOWLIST: Record<string, string> = {};

/** Every forbidden name in one source file. */
function violations(source: string): string[] {
  const sf = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && (n.text === 'getProjectByIdInternal' || n.text.endsWith('Unscoped')))
      out.push(n.text);
    // SYSTEM is a common constant name, so only the one from the viewer module counts.
    if (
      (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
      n.moduleSpecifier &&
      ts.isStringLiteral(n.moduleSpecifier) &&
      /(^|\/)(identity\/)?viewer$/.test(n.moduleSpecifier.text)
    ) {
      const bindings = ts.isImportDeclaration(n) ? n.importClause?.namedBindings : n.exportClause;
      // A star import or re-export reaches SYSTEM without naming it.
      if (!bindings || ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings)) out.push('SYSTEM');
      else if (bindings.elements.some((e) => (e.propertyName ?? e.name).text === 'SYSTEM'))
        out.push('SYSTEM');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const files = TRANSPORTS.flatMap((dir) =>
  readdirSync(path.join(SRC, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => `${dir}/${f.split(path.sep).join('/')}`),
).concat(TRANSPORT_FILES);

describe('transports resolve projects for a viewer', () => {
  it.each([
    ["import { getProjectByIdInternal } from '@/lib/projects';", ['getProjectByIdInternal']],
    ["await import('@/lib/projects').then((m) => m.getProjectByIdInternal(id));", ['getProjectByIdInternal']],
    ['await listProjectsUnscoped();', ['listProjectsUnscoped']],
    ["import { SYSTEM } from '@/core/identity/viewer';", ['SYSTEM']],
    ["import { SYSTEM as actor } from '@/core/identity/viewer';", ['SYSTEM']],
    ["import * as v from '@/core/identity/viewer';", ['SYSTEM']],
    ["export * from '@/core/identity/viewer';", ['SYSTEM']],
  ])('catches %s', (source, expected) => {
    expect([...new Set(violations(source))]).toEqual(expected);
  });

  it.each([
    "import { getOwnedProjectBySlug } from '@/lib/projects';",
    "import { isAdmin, type Viewer } from '@/core/identity/viewer';",
    "const SYSTEM = 'a prompt';",
  ])('allows %s', (source) => {
    expect(violations(source)).toEqual([]);
  });

  it('sweeps every transport directory', () => {
    for (const dir of TRANSPORTS)
      expect(
        files.some((f) => f.startsWith(`${dir}/`)),
        dir,
      ).toBe(true);
    for (const dir of ['app/actions', 'app/api', 'app/[side]', 'app/mcp', 'app/research/mcp'])
      expect(
        files.some((f) => f.startsWith(`${dir}/`)),
        dir,
      ).toBe(true);
    for (const f of TRANSPORT_FILES)
      expect(readFileSync(path.join(SRC, f), 'utf8')).toContain('projectOr404');
  });

  it('no transport uses a trusted lookup or the system actor', () => {
    const found = files
      .filter((f) => !ALLOWLIST[f])
      .flatMap((f) => violations(readFileSync(path.join(SRC, f), 'utf8')).map((v) => `${f}: ${v}`));
    expect(found).toEqual([]);
  });
});
