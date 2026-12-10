// Registration of the write tools (flag, descriptions, annotations) and their error semantics end to end
// through the real MCP SDK over an in-memory transport.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/documents', () => ({
  createMarkdownDocument: vi.fn(),
  createPdfDocument: vi.fn(),
  listFolders: vi.fn(),
}));
vi.mock('@/lib/notes', () => ({ createNote: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('./upload-store', () => ({
  findNoteByTitle: vi.fn(),
  findMarkdownDoc: vi.fn(),
  findDuplicatePdf: vi.fn(),
}));
vi.mock('./courses', () => ({
  resolveCourse: vi.fn(async () => ({ id: 'p1', slug: 'c1', name: 'C1', kind: 'course' })),
  resolveFile: vi.fn(),
  readFileBytes: vi.fn(),
  listCourses: vi.fn(),
  listCourseFiles: vi.fn(),
  listAllFileResources: vi.fn(),
}));

const { registerQuireMcp } = await import('./server');

async function connect() {
  const server = new McpServer({ name: 'test', version: '0' });
  registerQuireMcp(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'c', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

afterEach(() => {
  delete process.env.MCP_WRITE_ENABLED;
});

describe('write tool registration', () => {
  it('lists the write tool by default, with WRITES descriptions and non-destructive annotations', async () => {
    const { tools } = await (await connect()).listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ['upload_markdown', 'upload_pdf', 'create_upload_link']) {
      const t = byName.get(name);
      expect(t?.description).toMatch(/^WRITES to Quire/);
      expect(t?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
      });
    }
    expect(byName.get('upload_markdown')?.annotations?.idempotentHint).toBe(true);
    expect(byName.get('upload_pdf')?.annotations?.openWorldHint).toBe(true);
    expect(byName.get('upload_markdown')?.annotations?.openWorldHint).toBe(false);
    for (const name of [
      'list_courses',
      'list_course_files',
      'get_file',
      'get_page_images',
      'get_upload_status',
    ]) {
      expect(byName.get(name)?.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('lists the quick-test tools with the right annotations', async () => {
    const { tools } = await (await connect()).listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ['create_test', 'post_test_feedback']) {
      const t = byName.get(name);
      expect(t?.description).toMatch(/^WRITES to Quire/);
      expect(t?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      });
    }
    expect(byName.get('get_test_submission')?.annotations?.readOnlyHint).toBe(true);
  });

  it.each(['false', '0', 'off', 'No'])('hides the write tools when MCP_WRITE_ENABLED=%s', async (v) => {
    process.env.MCP_WRITE_ENABLED = v;
    const names = (await (await connect()).listTools()).tools.map((t) => t.name);
    for (const n of [
      'upload_markdown',
      'upload_pdf',
      'create_upload_link',
      'get_upload_status',
      'create_test',
      'get_test_submission',
      'post_test_feedback',
    ])
      expect(names).not.toContain(n);
    expect(names).toEqual(
      expect.arrayContaining(['list_courses', 'list_course_files', 'get_file', 'get_page_images']),
    );
  });
});

describe('session companion tool registration', () => {
  it('lists put as a destructive-but-idempotent write and get as read-only', async () => {
    const { tools } = await (await connect()).listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    const put = byName.get('put_session_companion');
    expect(put?.description).toMatch(/^WRITES to Quire/);
    expect(put?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(byName.get('get_session_companion')?.annotations?.readOnlyHint).toBe(true);
  });

  it.each(['false', '0', 'off', 'No'])('hides only put when MCP_WRITE_ENABLED=%s', async (v) => {
    process.env.MCP_WRITE_ENABLED = v;
    const names = (await (await connect()).listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('put_session_companion');
    expect(names).toContain('get_session_companion');
  });
});

describe('error semantics through the SDK', () => {
  it('errors when the write flag is off', async () => {
    process.env.MCP_WRITE_ENABLED = 'false';
    const res = await (await connect()).callTool({
      name: 'upload_markdown',
      arguments: { course: 'c1', markdown: '# T\nb' },
    });
    expect(res.isError).toBe(true);
  });

  it('returns a missing required argument as an isError text result', async () => {
    const res = await (await connect()).callTool({ name: 'upload_markdown', arguments: { course: 'c1' } });
    expect(res.isError).toBe(true);
    expect((res.content as { type: string }[])[0]?.type).toBe('text');
  });

  it('returns a tool-level failure (no title) as an isError text result', async () => {
    const res = await (await connect()).callTool({
      name: 'upload_markdown',
      arguments: { course: 'c1', markdown: 'no heading here' },
    });
    expect(res.isError).toBe(true);
    const content = res.content as { type: string; text: string }[];
    expect(content).toHaveLength(1);
    expect(content[0]?.text).toMatch(/No title/);
  });
});

describe('upload_pdf through the SDK', () => {
  it('errors without a url, and refuses a private address, as isError text', async () => {
    const client = await connect();
    const noUrl = await client.callTool({ name: 'upload_pdf', arguments: { course: 'c1' } });
    expect(noUrl.isError).toBe(true);
    const priv = await client.callTool({
      name: 'upload_pdf',
      arguments: { course: 'c1', url: 'https://127.0.0.1/x.pdf' },
    });
    expect(priv.isError).toBe(true);
    const content = priv.content as { type: string; text: string }[];
    expect(content).toHaveLength(1);
    expect(content[0]?.text).not.toContain('127.0.0.1');
  });
});

describe('internal upload errors through the SDK', () => {
  it('shows a generic isError text for a storage failure, never the path', async () => {
    const store = await import('./upload-store');
    vi.mocked(store.findNoteByTitle).mockRejectedValueOnce(new Error("ENOSPC: open '/data/files/x'"));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await (await connect()).callTool({
      name: 'upload_markdown',
      arguments: { course: 'c1', markdown: '# T\nbody' },
    });
    expect(res.isError).toBe(true);
    const content = res.content as { type: string; text: string }[];
    expect(content).toHaveLength(1);
    expect(content[0]?.text).not.toContain('/data/');
    expect(content[0]?.text).toMatch(/upload failed on the server/);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('internal errors on the other upload tools', () => {
  it.each([
    ['upload_pdf', { course: 'c1', url: 'https://example.com/x.pdf' }],
    ['create_upload_link', { course: 'c1', section: 'documents', filename: 'x.pdf' }],
  ])('%s answers a generic isError text when the course lookup fails', async (name, args) => {
    const courses = await import('./courses');
    vi.mocked(courses.resolveCourse).mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await (await connect()).callTool({ name, arguments: args });
    expect(res.isError).toBe(true);
    const content = res.content as { type: string; text: string }[];
    expect(content[0]?.text).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
    expect(content[0]?.text).toMatch(/upload failed on the server/);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('create_upload_link through the SDK', () => {
  it('rejects a .docx with a single isError text item', async () => {
    const res = await (await connect()).callTool({
      name: 'create_upload_link',
      arguments: { course: 'c1', section: 'documents', filename: 'x.docx' },
    });
    expect(res.isError).toBe(true);
    const content = res.content as { type: string; text: string }[];
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('text');
  });
});

describe('no tool accepts file bytes', () => {
  it('has no base64, data or bytes input on any tool', async () => {
    const { tools } = await (await connect()).listTools();
    const banned = /base64|bytes|^data$|^file$|^blob$/i;
    for (const t of tools) {
      for (const field of Object.keys(t.inputSchema.properties ?? {})) {
        // put_course_index.data is structured JSON for a course index, not file bytes.
        if (t.name === 'put_course_index' && field === 'data') continue;
        expect(field, `${t.name}.${field}`).not.toMatch(banned);
      }
    }
  });
});

describe('course index tools', () => {
  it('lists put as a destructive, idempotent write and get as read-only', async () => {
    const byName = new Map((await (await connect()).listTools()).tools.map((t) => [t.name, t]));
    const put = byName.get('put_course_index');
    expect(put?.description).toMatch(/^WRITES to Quire/);
    expect(put?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('get_course_index')?.annotations?.readOnlyHint).toBe(true);
  });

  it('keeps get and hides put when MCP_WRITE_ENABLED=false', async () => {
    process.env.MCP_WRITE_ENABLED = 'false';
    const names = (await (await connect()).listTools()).tools.map((t) => t.name);
    expect(names).toContain('get_course_index');
    expect(names).not.toContain('put_course_index');
  });

  it('rejects a malformed key at the SDK boundary as an isError result', async () => {
    const res = await (await connect()).callTool({
      name: 'get_course_index',
      arguments: { course: 'c1', key: 'Bad Key' },
    });
    expect(res.isError).toBe(true);
  });
});
