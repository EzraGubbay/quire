import type { Document, Session } from '@/db/schema';
import {
  buildCourseFiles,
  buildLabelContext,
  type CatalogSources,
  labelDocument,
  loadCourseCatalog,
} from './course-files';

const at = new Date('2026-11-01T08:00:00Z');
const doc = (over: Partial<Document> = {}): Document =>
  ({
    id: 'd1',
    title: 'T',
    kind: 'pdf',
    pageCount: 3,
    fileSize: 99,
    filePath: 'a.pdf',
    originalPath: null,
    sessionId: null,
    folderId: null,
    arxivId: null,
    doi: null,
    sourceUrl: null,
    updatedAt: at,
    ...over,
  }) as Document;
const session = { id: 's1', kind: 'lecture', number: 2, title: 'SIMD' } as Session;
const empty = { sessions: [], folders: [], practiceExamFolderId: null, assignments: [], lemida: [] };

describe('buildLabelContext', () => {
  it('lets correctedKind beat detectedKind and drops rows without a placed document', () => {
    const ctx = buildLabelContext({
      ...empty,
      lemida: [
        { placement: { documentId: 'a' }, correctedKind: 'exam', detectedKind: 'book' },
        { placement: { documentId: 'b' }, correctedKind: null, detectedKind: 'paper' },
        { placement: null, correctedKind: 'exam', detectedKind: 'exam' },
        { placement: {}, correctedKind: 'exam', detectedKind: 'exam' },
      ] as never,
    });
    expect([...ctx.lemidaByDocId]).toEqual([
      ['a', 'exam'],
      ['b', 'paper'],
    ]);
  });
  it('filters null assignment ids and maps folders and sessions', () => {
    const ctx = buildLabelContext({
      ...empty,
      sessions: [session],
      folders: [{ id: 'f1', name: 'Homework' }],
      practiceExamFolderId: 'fx',
      assignments: [
        { sheetDocumentId: 'x', returnedDocumentId: null },
        { sheetDocumentId: null, returnedDocumentId: 'y' },
      ],
    });
    expect([...ctx.homeworkDocIds]).toEqual(['x', 'y']);
    expect(ctx.folderNameById.get('f1')).toBe('Homework');
    expect(ctx.sessionsById.get('s1')).toBe(session);
    expect(ctx.practiceExamFolderId).toBe('fx');
  });
});

describe('labelDocument', () => {
  it('labels a session deck before anything else', () => {
    const ctx = buildLabelContext({ ...empty, sessions: [session] });
    expect(labelDocument(doc({ sessionId: 's1' }), ctx)).toEqual({
      type: 'lecture',
      session: { number: 2, title: 'Lecture 2 — SIMD' },
    });
  });
});

describe('buildCourseFiles', () => {
  const ctx = buildLabelContext(empty);
  const uri = (id: string) => `quire://course/c/file/${id}`;
  it('emits keys in the MCP order with the mobile-only updatedAt and order last', () => {
    const [f] = buildCourseFiles({ docs: [doc()], ctx, resourceUri: uri });
    expect(Object.keys(f as object)).toEqual([
      'fileId',
      'title',
      'type',
      'session',
      'folder',
      'pageCount',
      'sizeBytes',
      'kind',
      'hasPdf',
      'hasOriginal',
      'hasMarkdown',
      'resourceUri',
      'updatedAt',
      'order',
    ]);
  });
  it('derives the representation flags', () => {
    const files = buildCourseFiles({
      docs: [
        doc({ id: 'a' }),
        doc({ id: 'b', kind: 'markdown', filePath: null }),
        doc({ id: 'c', filePath: null, originalPath: 'o.pptx' }),
      ],
      ctx,
      resourceUri: uri,
    });
    expect(files.map((f) => [f.hasPdf, f.hasOriginal, f.hasMarkdown])).toEqual([
      [true, false, false],
      [false, false, true],
      [false, true, false],
    ]);
  });
  it('uses the injected uri builder, passes updatedAt through and keeps input order', () => {
    const files = buildCourseFiles({ docs: [doc({ id: 'z' }), doc({ id: 'a' })], ctx, resourceUri: uri });
    expect(files.map((f) => f.fileId)).toEqual(['z', 'a']);
    expect(files[0]?.resourceUri).toBe('quire://course/c/file/z');
    expect(files[0]?.updatedAt).toBe(at);
  });
  it('numbers files by their position in the given list, not by title or date', () => {
    const files = buildCourseFiles({
      docs: [
        doc({ id: 'z', title: 'Zeta', updatedAt: new Date('2026-11-03T00:00:00Z') }),
        doc({ id: 'a', title: 'Alpha', updatedAt: new Date('2026-11-05T00:00:00Z') }),
        doc({ id: 'm', title: 'Mu', updatedAt: new Date('2026-11-01T00:00:00Z') }),
      ],
      ctx,
      resourceUri: uri,
    });
    expect(files.map((f) => [f.fileId, f.order])).toEqual([
      ['z', 0],
      ['a', 1],
      ['m', 2],
    ]);
  });
});

describe('loadCourseCatalog', () => {
  it('reads every source exactly once with the project id', async () => {
    const src: CatalogSources = {
      listDocuments: vi.fn(async () => [doc()]),
      listSessions: vi.fn(async () => []),
      listFolders: vi.fn(async () => []),
      practiceExamFolderId: vi.fn(async () => null),
      listAssignments: vi.fn(async () => []),
      lemidaFiles: vi.fn(async () => []),
    };
    const files = await loadCourseCatalog('p1', src, (id) => id);
    expect(files).toHaveLength(1);
    for (const fn of Object.values(src)) {
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith('p1');
    }
  });
});
