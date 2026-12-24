// Registration of the note tools on both servers: names, flags, annotations and descriptions.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./notes', () => ({}));
vi.mock('./upload', () => ({
  kb: (n: number) => `${n / 1024} KB`,
  uploadLimits: () => ({ maxMarkdownBytes: 524_288 }),
}));
const { registerNoteTools } = await import('./note-tools');
const { COURSE_SCOPE, RESEARCH_SCOPE } = await import('./scope');

type Reg = { description: string; shape: Record<string, unknown>; annotations: Record<string, unknown> };
function register(scope: typeof COURSE_SCOPE, write = scope.writeEnabled()) {
  const out = new Map<string, Reg>();
  registerNoteTools(
    {
      tool: (name: string, description: string, shape: Reg['shape'], annotations: Reg['annotations']) =>
        out.set(name, { description, shape, annotations }),
    } as never,
    scope,
    { write },
  );
  return out;
}
afterEach(() => vi.unstubAllEnvs());

describe('note tools', () => {
  it('gives courses list_notes, and research only what its file list does not cover', () => {
    expect([...register(COURSE_SCOPE).keys()]).toEqual([
      'list_notes',
      'get_note',
      'replace_note',
      'rename_note',
    ]);
    expect([...register(RESEARCH_SCOPE).keys()]).toEqual(['get_note', 'replace_note', 'rename_note']);
  });
  it('takes the project reference under the name that server uses', () => {
    expect(Object.keys(register(COURSE_SCOPE).get('replace_note')?.shape ?? {})).toEqual([
      'course',
      'noteId',
      'version',
      'markdown',
    ]);
    expect(Object.keys(register(RESEARCH_SCOPE).get('rename_note')?.shape ?? {})).toEqual([
      'project',
      'noteId',
      'title',
    ]);
    expect(Object.keys(register(RESEARCH_SCOPE).get('get_note')?.shape ?? {})).toEqual(['project', 'noteId']);
  });
  it.each([COURSE_SCOPE, RESEARCH_SCOPE])(
    'marks replace_note and rename_note destructive and the reads read-only: $kind',
    (scope) => {
      const tools = register(scope);
      for (const name of ['replace_note', 'rename_note']) {
        expect(tools.get(name)?.description).toMatch(/^WRITES to Quire/);
        expect(tools.get(name)?.annotations).toEqual({
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        });
      }
      expect(tools.get('get_note')?.annotations).toEqual({ readOnlyHint: true });
    },
  );
  it.each([
    [COURSE_SCOPE, 'MCP_WRITE_ENABLED'],
    [RESEARCH_SCOPE, 'MCP_RESEARCH_WRITE_ENABLED'],
  ])('hides only the note writes when writes are off: %o %s', (scope, flag) => {
    vi.stubEnv(flag, 'false');
    const names = [...register(scope).keys()];
    expect(names).toContain('get_note');
    expect(names).not.toContain('replace_note');
    expect(names).not.toContain('rename_note');
  });
});
