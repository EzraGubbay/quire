// REQUIRED guard: every research tool and resource, wired through the real registerQuireResearchMcp, refuses a
// COURSE project (by slug and by UUID) and a course-minted uploadId. A tool that forgot to pass RESEARCH_SCOPE
// would leak course data to the research key; this test fails if one does.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const COURSE_ID = '22222222-2222-4222-8222-222222222222';
const course = { id: COURSE_ID, slug: 'algo', name: 'Algo', kind: 'course' };
const research = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'kairos',
  name: 'KAIROS',
  kind: 'research',
};
// A research project outside the limited key's list.
const OTHER_ID = '33333333-3333-4333-8333-333333333333';
const other = { id: OTHER_ID, slug: 'private', name: 'PRIVATE', kind: 'research' };
const listProjects = vi.fn(async (): Promise<unknown[]> => []);
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async (s: string) => [research, course, other].find((p) => p.slug === s)),
  getProjectById: vi.fn(async (id: string) => [research, course, other].find((p) => p.id === id)),
  listProjects,
  projectBase: (p: { slug: string }) => `/x/${p.slug}`,
  projectMeta: vi.fn(() => ({})),
}));
const getDocument = vi.fn();
const createMarkdownDocument = vi.fn();
const createPdfDocument = vi.fn();
const createPaperStub = vi.fn();
const listDocuments = vi.fn(async () => []);
vi.mock('@/lib/documents', () => ({
  getDocument,
  getDocumentPages: vi.fn(async () => []),
  listDocuments,
  countDocuments: vi.fn(async () => 0),
  listFolders: vi.fn(async () => []),
  listPracticeExams: vi.fn(async () => []),
  createMarkdownDocument,
  createPdfDocument,
  createPaperStub,
}));
const getNote = vi.fn();
const createNote = vi.fn();
vi.mock('@/lib/notes', () => ({ getNote, createNote, listNotes: vi.fn(async () => []) }));
vi.mock('@/lib/sources', () => ({ listSources: vi.fn(async () => []) }));
vi.mock('@/lib/sessions', () => ({ listSessions: vi.fn(async () => []), sessionTitle: vi.fn() }));
vi.mock('@/lib/homework', () => ({ listAssignments: vi.fn(async () => []) }));
vi.mock('@/lib/lemida/files', () => ({ lemidaFilesByProject: vi.fn(async () => []) }));
vi.mock('@/lib/files', () => ({ readStoredFile: vi.fn(), filePath: vi.fn(), sha256: () => 'h' }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/mcp/upload-store', () => ({
  findPaperByRef: vi.fn(async () => undefined),
  findDuplicatePdf: vi.fn(async () => undefined),
  findNoteByTitle: vi.fn(async () => undefined),
  findMarkdownDoc: vi.fn(async () => undefined),
}));
const resolveReference = vi.fn();
vi.mock('@/lib/ingest', async (orig) => ({
  ...(await orig<typeof import('@/lib/ingest')>()),
  resolveReference,
}));
const fetchPublicPdf = vi.fn();
vi.mock('@/lib/mcp/safe-fetch', async (orig) => ({
  ...(await orig<typeof import('@/lib/mcp/safe-fetch')>()),
  fetchPublicPdf,
}));

const { registerQuireResearchMcp } = await import('./server');
const { createUploadLinkTool: createLinkIn } = await import('@/lib/mcp/upload');
const { COURSE_SCOPE, LIMITED_RESEARCH_SCOPE, RESEARCH_SCOPE } = await import('@/lib/mcp/scope');
const { registerQuireMcp } = await import('@/lib/mcp/server');
const createUploadLinkTool = (a: Parameters<typeof createLinkIn>[0]) => createLinkIn(a, COURSE_SCOPE);
const { __storeForTests } = await import('@/lib/mcp/upload-links');

type Handler = (args: Record<string, unknown>) => Promise<unknown>;
type ResourceHandler = (uri: URL, vars: Record<string, string>) => Promise<unknown>;
type Template = { listCallback?: () => Promise<{ resources: { uri: string }[] }> };
function register(scope: typeof RESEARCH_SCOPE) {
  const tools = new Map<string, Handler>();
  const res = {} as { read: ResourceHandler; template: Template };
  registerQuireResearchMcp(
    {
      tool: (name: string, ...rest: unknown[]) => tools.set(name, rest.at(-1) as Handler),
      resource: (_n: string, template: Template, read: ResourceHandler) => {
        Object.assign(res, { template, read });
      },
    } as never,
    scope,
  );
  return {
    tools,
    res,
    call: (name: string, args: Record<string, unknown>) => (tools.get(name) as Handler)(args),
  };
}
const { tools, call, res } = register(RESEARCH_SCOPE);
const limited = register(LIMITED_RESEARCH_SCOPE);

const REFUSED = /No (research )?project found/;
beforeEach(() => {
  vi.clearAllMocks();
  process.env.QUIRE_RESEARCH_LIMITED_PROJECTS = research.id;
  __storeForTests().links.clear();
  __storeForTests().statuses.clear();
  getDocument.mockResolvedValue({ id: 'd1', kind: 'markdown', title: 'T', markdownBody: 'b' });
  getNote.mockResolvedValue({ title: 'T', body: 'b' });
  resolveReference.mockResolvedValue({ title: 'X', arxivId: '1706.03762', pdfUrl: null });
});

describe.each([
  ['a course slug', 'algo', { call, res }],
  ['a course UUID', COURSE_ID, { call, res }],
  ['an unlisted project slug, limited key', 'private', limited],
  ['an unlisted project UUID, limited key', OTHER_ID, limited],
  ['a course slug, limited key', 'algo', limited],
])('every research tool refuses %s', (_label, ref, { call, res }) => {
  const cases: [string, Record<string, unknown>][] = [
    ['list_project_files', { project: ref }],
    ['get_file', { project: ref, fileId: 'd1' }],
    ['get_file', { project: ref, fileId: 'd1', format: 'pdf' }],
    ['get_file', { project: ref, fileId: 'd1', format: 'markdown' }],
    ['get_file', { project: ref, fileId: 'd1', format: 'original' }],
    ['get_page_images', { project: ref, fileId: 'd1', pages: '1' }],
    ['get_note', { project: ref, noteId: 'n1' }],
    ['replace_note', { project: ref, noteId: 'n1', version: 'v', markdown: 'text' }],
    ['rename_note', { project: ref, noteId: 'n1', title: 'New' }],
    ['list_folders', { project: ref }],
    ['create_folder', { project: ref, section: 'notes', name: 'X' }],
    ['upload_markdown', { project: ref, markdown: '# T\n\nbody' }],
    ['upload_markdown', { project: ref, markdown: '# T\n\nbody', section: 'documents' }],
    ['upload_pdf', { project: ref, url: 'https://example.com/a.pdf' }],
    ['add_paper', { project: ref, reference: '1706.03762' }],
    ['create_upload_link', { project: ref, section: 'notes', filename: 'a.md' }],
  ];
  it('covers every registered tool that takes a project', () => {
    const covered = new Set([...cases.map(([name]) => name), 'list_projects', 'get_upload_status']);
    expect([...covered].sort()).toEqual([...tools.keys()].sort());
  });
  it.each(cases)('%s', async (name, args) => {
    await expect(call(name, args)).rejects.toThrow(REFUSED);
    expect(getDocument).not.toHaveBeenCalled();
    expect(getNote).not.toHaveBeenCalled();
    expect(createMarkdownDocument).not.toHaveBeenCalled();
    expect(createNote).not.toHaveBeenCalled();
    expect(createPdfDocument).not.toHaveBeenCalled();
    expect(createPaperStub).not.toHaveBeenCalled();
    expect(fetchPublicPdf).not.toHaveBeenCalled();
    expect(__storeForTests().links.size).toBe(0);
  });
  it('resources/read', async () => {
    await expect(
      res.read(new URL(`quire://research/${ref}/file/d1`), { slug: ref, docId: 'd1' }),
    ).rejects.toThrow(REFUSED);
    expect(getDocument).not.toHaveBeenCalled();
  });
});

describe('research server', () => {
  it('registers none of the course quick-test tools', () => {
    for (const name of ['create_test', 'get_test_submission', 'post_test_feedback'])
      expect(tools.has(name)).toBe(false);
  });
});

describe('get_upload_status', () => {
  it('refuses a course-minted uploadId and shows a research-minted one', async () => {
    const c = await createUploadLinkTool({ course: 'algo', section: 'notes', filename: 'a.md' });
    expect(await call('get_upload_status', { uploadId: c.uploadId })).toMatchObject({
      content: [{ text: expect.stringContaining('Unknown uploadId') }],
    });
    const r = (await call('create_upload_link', {
      project: 'kairos',
      section: 'notes',
      filename: 'a.md',
    })) as { content: { text: string }[] };
    const { uploadId } = JSON.parse(r.content[0]?.text as string);
    expect(await call('get_upload_status', { uploadId })).toMatchObject({
      content: [{ text: expect.stringContaining('"state": "pending"') }],
    });
  });
});

describe('the limited key', () => {
  const json = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]?.text ?? '');

  it('lists only its projects, in list_projects and in resources/list', async () => {
    listProjects.mockResolvedValue([research, other]);
    listDocuments.mockResolvedValue([{ id: 'd1', title: 'T', kind: 'markdown' }] as never);
    const slugs = async (c: typeof call) =>
      json(await c('list_projects', {})).projects.map((p: { slug: string }) => p.slug);
    expect(await slugs(limited.call)).toEqual(['kairos']);
    expect(await slugs(call)).toEqual(['kairos', 'private']);
    const uris = async (r: typeof res) =>
      (await r.template.listCallback?.())?.resources.map((x) => x.uri.split('/')[3]);
    expect(await uris(limited.res)).toEqual(['kairos']);
    expect(await uris(res)).toEqual(['kairos', 'private']);
  });

  it('answers an unlisted project exactly like a missing one', async () => {
    const message = async (project: string) =>
      limited.call('list_project_files', { project }).catch((e: Error) => e.message.replace(project, 'X'));
    expect(await message('private')).toBe(await message('missing'));
  });

  it('has the same tools, and reads and writes its own project', async () => {
    expect([...limited.tools.keys()]).toEqual([...tools.keys()]);
    createNote.mockResolvedValue({ id: 'n9', title: 'T', folderId: null });
    expect(
      json(await limited.call('upload_markdown', { project: 'kairos', markdown: '# T\n\nb' })),
    ).toMatchObject({
      status: 'created',
    });
    expect(await limited.call('get_file', { project: research.id, fileId: 'd1' })).toBeDefined();
  });

  it.each([undefined, '', ' , ', 'kairos'])('reaches nothing when its list is %j', async (list) => {
    if (list === undefined) delete process.env.QUIRE_RESEARCH_LIMITED_PROJECTS;
    else process.env.QUIRE_RESEARCH_LIMITED_PROJECTS = list;
    await expect(limited.call('list_project_files', { project: 'kairos' })).rejects.toThrow(REFUSED);
  });

  it('cannot see the status of an upload into an unlisted project', async () => {
    const mint = async (project: string) =>
      json(await call('create_upload_link', { project, section: 'notes', filename: 'a.md' })).uploadId;
    const status = async (uploadId: string) =>
      ((await limited.call('get_upload_status', { uploadId })) as { content: { text: string }[] }).content[0]
        ?.text;
    expect(await status(await mint('private'))).toContain('Unknown uploadId');
    const own = await status(await mint('kairos'));
    expect(own).toContain('"state": "pending"');
    expect(own).not.toContain('projectId');
  });
});

describe('reverse: the course server never reveals a research-minted uploadId', () => {
  it('get_upload_status on the course server says Unknown uploadId', async () => {
    const courseTools = new Map<string, Handler>();
    registerQuireMcp({
      tool: (name: string, ...rest: unknown[]) => courseTools.set(name, rest.at(-1) as Handler),
      resource: vi.fn(),
    } as never);
    const r = (await call('create_upload_link', {
      project: 'kairos',
      section: 'notes',
      filename: 'a.md',
    })) as {
      content: { text: string }[];
    };
    const { uploadId } = JSON.parse(r.content[0]?.text as string);
    expect(await (courseTools.get('get_upload_status') as Handler)({ uploadId })).toMatchObject({
      content: [{ text: expect.stringContaining('Unknown uploadId') }],
    });
  });
});

describe('sanity: research projects work through the same tools', () => {
  it('get_file reads a research document', async () => {
    const r = (await call('get_file', { project: 'kairos', fileId: 'd1' })) as {
      content: { text: string }[];
    };
    expect(r.content[0]?.text).toContain('# T');
  });
});

describe('the research server does not register the course index tools', () => {
  it('has neither put_course_index nor get_course_index', () => {
    expect(tools.has('put_course_index')).toBe(false);
    expect(tools.has('get_course_index')).toBe(false);
  });
});
