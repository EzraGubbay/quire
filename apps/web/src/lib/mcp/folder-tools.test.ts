// Registration of the folder tools on both servers: names, flags and annotations.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./folders', () => ({}));
vi.mock('./upload', () => ({ UploadError: class extends Error {} }));
const { registerFolderTools } = await import('./folder-tools');
const { COURSE_SCOPE, RESEARCH_SCOPE } = await import('./scope');

type Reg = { description: string; shape: Record<string, unknown>; annotations: Record<string, unknown> };
function register(scope: typeof COURSE_SCOPE) {
  const out = new Map<string, Reg>();
  registerFolderTools(
    {
      tool: (name: string, description: string, shape: Reg['shape'], annotations: Reg['annotations']) =>
        out.set(name, { description, shape, annotations }),
    } as never,
    scope,
    { write: scope.writeEnabled() },
  );
  return out;
}
afterEach(() => vi.unstubAllEnvs());

describe.each([
  { scope: COURSE_SCOPE, arg: 'course', flag: 'MCP_WRITE_ENABLED' },
  { scope: RESEARCH_SCOPE, arg: 'project', flag: 'MCP_RESEARCH_WRITE_ENABLED' },
])('folder tools: $arg', ({ scope, arg, flag }) => {
  it('registers both, taking the reference under the name that server uses', () => {
    const tools = register(scope);
    expect(Object.keys(tools.get('list_folders')?.shape ?? {})).toEqual([arg, 'section']);
    expect(Object.keys(tools.get('create_folder')?.shape ?? {})).toEqual([arg, 'section', 'name', 'parent']);
  });
  it('marks the listing read-only and the create additive and idempotent', () => {
    const tools = register(scope);
    expect(tools.get('list_folders')?.annotations).toEqual({ readOnlyHint: true });
    expect(tools.get('create_folder')?.description).toMatch(/^WRITES to Quire/);
    expect(tools.get('create_folder')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });
  it('hides only create_folder when writes are off', () => {
    vi.stubEnv(flag, 'false');
    expect([...register(scope).keys()]).toEqual(['list_folders']);
  });
});
