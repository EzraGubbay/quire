// Characterization of the course-file loaders over a mocked data layer: the exact JSON (key order included)
// MCP and mobile emit for the same course. Written before the catalog refactor and must stay green after it.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const COURSE_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';
const ARCHIVED_ID = '44444444-4444-4444-8444-444444444444';
const RESEARCH_ID = '11111111-1111-4111-8111-111111111111';
const course = {
  id: COURSE_ID,
  slug: 'parallel',
  name: 'Parallel',
  kind: 'course',
  status: 'active',
  meta: { code: 'C1' },
};
const other = {
  id: OTHER_ID,
  slug: 'other',
  name: 'Other',
  kind: 'course',
  status: 'active',
  meta: { code: 'C2', semester: '2027 A' },
};
const research = { id: RESEARCH_ID, slug: 'kairos', name: 'KAIROS', kind: 'research', meta: {} };
const archived = { id: ARCHIVED_ID, slug: 'old', name: 'Old', kind: 'course', status: 'archived', meta: {} };
const all = [course, other, research, archived];

const getProjectBySlug = vi.fn(async (s: string) => all.find((p) => p.slug === s));
const getProjectById = vi.fn(async (id: string) => all.find((p) => p.id === id));
const listProjects = vi.fn(async () => [course, other]);
vi.mock('@/lib/projects', () => ({
  getProjectBySlug,
  getProjectById,
  listProjects,
  projectMeta: (p: { meta: Record<string, string> }) => ({
    code: p.meta.code ?? '',
    semester: (p.meta as Record<string, string>).semester ?? 'Winter',
    type: 'lecture',
  }),
}));

const doc = (over: Record<string, unknown>) => ({
  projectId: COURSE_ID,
  sessionId: null,
  folderId: null,
  kind: 'pdf',
  pageCount: 10,
  fileSize: 1000,
  filePath: 'a.pdf',
  originalPath: null,
  arxivId: null,
  doi: null,
  sourceUrl: null,
  ...over,
});
const docs = [
  doc({ id: 'd1', title: 'Slides 1', sessionId: 's1', updatedAt: new Date('2026-11-05T10:00:00Z') }),
  doc({
    id: 'd2',
    title: 'Notes',
    kind: 'markdown',
    pageCount: null,
    fileSize: null,
    filePath: null,
    updatedAt: new Date('2026-11-04T10:00:00Z'),
  }),
  doc({ id: 'd3', title: 'Sheet 1', folderId: 'f1', updatedAt: new Date('2026-11-03T10:00:00Z') }),
  doc({
    id: 'd4',
    title: 'Deck',
    filePath: null,
    originalPath: 'b.pptx',
    updatedAt: new Date('2026-11-02T10:00:00Z'),
  }),
  doc({ id: 'd5', title: 'Labelled', updatedAt: new Date('2026-11-01T10:00:00Z') }),
];
const listDocuments = vi.fn(async () => docs);
const countDocuments = vi.fn(async () => docs.length);
vi.mock('@/lib/documents', () => ({
  getDocument: vi.fn(),
  getDocumentPages: vi.fn(async () => []),
  listDocuments,
  countDocuments,
  listFolders: vi.fn(async () => [{ id: 'f1', name: 'Homework' }]),
  listPracticeExams: vi.fn(async () => ({ exams: [], folderId: null })),
}));
const sessionRows = [
  { id: 's1', projectId: COURSE_ID, kind: 'lecture', number: 1, title: 'Intro', date: null },
];
const listSessions = vi.fn(async () => sessionRows);
vi.mock('@/lib/sessions', () => ({
  listSessions,
  listSessionsWithDocuments: vi.fn(async () => []),
  sessionTitle: (s: { kind: string; number: number; title: string | null }) =>
    `${s.kind} ${s.number}${s.title ? ` - ${s.title}` : ''}`,
}));
vi.mock('@/lib/homework', () => ({ listAssignments: vi.fn(async () => []) }));
vi.mock('@/lib/lemida/files', () => ({
  lemidaFilesByProject: vi.fn(async () => [
    { placement: { documentId: 'd5' }, correctedKind: 'book', detectedKind: 'other' },
  ]),
}));
vi.mock('@/lib/notes', () => ({ listNotes: vi.fn(async () => [{ id: 'n1' }, { id: 'n2' }]) }));
vi.mock('@/lib/files', () => ({ readStoredFile: vi.fn(), filePath: vi.fn() }));

const { listCourseFiles, listCourses } = await import('@/lib/mcp/courses');
const { loadCourseDetail, loadCourseFiles, loadCourses } = await import('./courses');

beforeEach(() => vi.clearAllMocks());

describe('course-file loaders (characterization)', () => {
  it('MCP listCourseFiles JSON has no updatedAt', async () => {
    expect(JSON.stringify(await listCourseFiles('parallel'))).toBe(
      '{"course":{"slug":"parallel","name":"Parallel"},"files":[{"fileId":"d1","title":"Slides 1","type":"lecture","session":{"number":1,"title":"lecture 1 - Intro"},"pageCount":10,"sizeBytes":1000,"kind":"pdf","hasPdf":true,"hasOriginal":false,"hasMarkdown":false,"resourceUri":"quire://course/parallel/file/d1"},{"fileId":"d2","title":"Notes","type":"other","pageCount":null,"sizeBytes":null,"kind":"markdown","hasPdf":false,"hasOriginal":false,"hasMarkdown":true,"resourceUri":"quire://course/parallel/file/d2"},{"fileId":"d3","title":"Sheet 1","type":"homework","folder":"Homework","pageCount":10,"sizeBytes":1000,"kind":"pdf","hasPdf":true,"hasOriginal":false,"hasMarkdown":false,"resourceUri":"quire://course/parallel/file/d3"},{"fileId":"d4","title":"Deck","type":"other","pageCount":10,"sizeBytes":1000,"kind":"pdf","hasPdf":false,"hasOriginal":true,"hasMarkdown":false,"resourceUri":"quire://course/parallel/file/d4"},{"fileId":"d5","title":"Labelled","type":"book","pageCount":10,"sizeBytes":1000,"kind":"pdf","hasPdf":true,"hasOriginal":false,"hasMarkdown":false,"resourceUri":"quire://course/parallel/file/d5"}]}',
    );
  });
  it('mobile loadCourseFiles JSON', async () => {
    expect(JSON.stringify(await loadCourseFiles('parallel'))).toBe(
      '[{"fileId":"d1","title":"Slides 1","type":"lecture","session":{"number":1,"title":"lecture 1 - Intro"},"pageCount":10,"sizeBytes":1000,"hasPdf":true,"hasOriginal":false,"hasMarkdown":false,"updatedAt":"2026-11-05T10:00:00.000Z","order":0},{"fileId":"d2","title":"Notes","type":"other","pageCount":null,"sizeBytes":null,"hasPdf":false,"hasOriginal":false,"hasMarkdown":true,"updatedAt":"2026-11-04T10:00:00.000Z","order":1},{"fileId":"d3","title":"Sheet 1","type":"homework","folder":"Homework","pageCount":10,"sizeBytes":1000,"hasPdf":true,"hasOriginal":false,"hasMarkdown":false,"updatedAt":"2026-11-03T10:00:00.000Z","order":2},{"fileId":"d4","title":"Deck","type":"other","pageCount":10,"sizeBytes":1000,"hasPdf":false,"hasOriginal":true,"hasMarkdown":false,"updatedAt":"2026-11-02T10:00:00.000Z","order":3},{"fileId":"d5","title":"Labelled","type":"book","pageCount":10,"sizeBytes":1000,"hasPdf":true,"hasOriginal":false,"hasMarkdown":false,"updatedAt":"2026-11-01T10:00:00.000Z","order":4}]',
    );
  });
  it('mobile loadCourseDetail JSON', async () => {
    expect(JSON.stringify(await loadCourseDetail('parallel'))).toBe(
      '{"slug":"parallel","id":"22222222-2222-4222-8222-222222222222","name":"Parallel","code":"C1","semester":"Winter","type":"lecture","fileCount":5,"semesterKey":null,"counts":{"sessions":{"lecture":1},"files":{"lecture":1,"other":2,"homework":1,"book":1},"notes":2}}',
    );
  });
  it('mobile loadCourses adds semesterKey while the MCP list stays unchanged', async () => {
    expect(JSON.stringify(await loadCourses())).toBe(
      '[{"slug":"parallel","id":"22222222-2222-4222-8222-222222222222","name":"Parallel","code":"C1","semester":"Winter","type":"lecture","fileCount":5,"semesterKey":null},{"slug":"other","id":"33333333-3333-4333-8333-333333333333","name":"Other","code":"C2","semester":"2027 A","type":"lecture","fileCount":5,"semesterKey":{"year":2027,"term":"a","sortKey":20271}}]',
    );
    expect(JSON.stringify(await listCourses())).not.toContain('semesterKey');
  });
  it('a research project resolves to null', async () => {
    expect(await loadCourseFiles('kairos')).toBeNull();
    expect(await loadCourseDetail('kairos')).toBeNull();
  });
  it('an archived course: detail is null, files still load (existing asymmetry)', async () => {
    expect(await loadCourseDetail('old')).toBeNull();
    expect(await loadCourseFiles('old')).not.toBeNull();
  });
});

describe('query counts', () => {
  it('loadCourseFiles resolves once and lists documents once', async () => {
    await loadCourseFiles('parallel');
    expect(listDocuments).toHaveBeenCalledTimes(1);
    expect(getProjectBySlug.mock.calls.length + getProjectById.mock.calls.length).toBe(1);
  });
  it('loadCourseDetail lists documents once and counts no course', async () => {
    await loadCourseDetail('parallel');
    expect(listDocuments).toHaveBeenCalledTimes(1);
    expect(listProjects).not.toHaveBeenCalled();
    expect(countDocuments).not.toHaveBeenCalled();
  });
});
