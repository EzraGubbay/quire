// @vitest-environment node
// Run artifacts, assignment files, test PDFs: all serve through the shared responder (Range, ETag, HEAD,
// RFC 6266 Content-Disposition).
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterAll, describe, expect, it, vi } from 'vitest';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-byte-routes-'));
process.env.FILES_DIR = tmp; // lib/files.ts reads it at module load

const project = { id: '22222222-2222-4222-8222-222222222222', slug: 'algo', name: 'Algo', kind: 'course' };
const rows: unknown[] = [];

vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async (s: string) => (s === project.slug ? project : undefined)),
  getProjectById: vi.fn(async () => project),
  listProjects: vi.fn(async () => []),
  projectMeta: vi.fn(() => ({})),
}));
const getArtifact = vi.fn();
const getRun = vi.fn();
vi.mock('@/lib/experiments', () => ({ getArtifact, getRun }));
const listDocuments = vi.fn();
vi.mock('@/lib/documents', () => ({ listDocuments, listFolders: vi.fn(async () => []) }));
const getTest = vi.fn();
vi.mock('@/lib/tests', () => ({ getTest }));
vi.mock('@/db/client', () => {
  const chain: Record<string, unknown> = {};
  for (const k of ['select', 'from', 'innerJoin', 'where']) chain[k] = () => chain;
  chain.limit = async () => rows;
  return { db: chain };
});

const artifactRoute = await import('@/app/api/projects/[slug]/artifacts/[artifactId]/route');
const assignmentRoute = await import(
  '@/app/api/projects/[slug]/assignments/[assignmentId]/files/[fileId]/route'
);
const zipRoute = await import('@/app/api/projects/[slug]/documents/zip/route');
const testPdfRoute = await import('@/app/api/projects/[slug]/tests/[testId]/pdf/route');

const MTIME = new Date('2026-01-01T00:00:00.000Z');
const DATA = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
await mkdir(path.join(tmp, 'p'), { recursive: true });
await writeFile(path.join(tmp, 'p/a.bin'), DATA);
await utimes(path.join(tmp, 'p/a.bin'), MTIME, MTIME);
afterAll(() => rm(tmp, { recursive: true, force: true }));

const HEBREW = 'שלום.pdf';
const HEBREW_ENC = '%D7%A9%D7%9C%D7%95%D7%9D.pdf';
const ETAG = '"64-19b76daa800"';

const get = (url: string, init?: RequestInit) => new Request(`http://x${url}`, init);
const ctx = <T extends object>(o: T) => ({ params: Promise.resolve(o) });
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());

type Route = {
  name: string;
  setup: () => void;
  call: (init?: RequestInit, query?: string) => Promise<Response>;
  head: (init?: RequestInit) => Promise<Response>;
  notFound: () => Promise<Response>;
};

const routes: Route[] = [
  {
    name: 'artifact',
    setup: () => {
      getRun.mockResolvedValue({ id: 'r1' });
      getArtifact.mockResolvedValue({
        id: 'a1',
        runId: 'r1',
        name: HEBREW,
        contentType: 'application/pdf',
        filePath: 'p/a.bin',
      });
    },
    call: (init) =>
      artifactRoute.GET(
        get('/api/projects/algo/artifacts/a1', init),
        ctx({ slug: 'algo', artifactId: 'a1' }),
      ),
    head: (init) =>
      artifactRoute.HEAD(
        get('/api/projects/algo/artifacts/a1', { ...init, method: 'HEAD' }),
        ctx({ slug: 'algo', artifactId: 'a1' }),
      ),
    notFound: async () => {
      getArtifact.mockResolvedValue(undefined);
      return artifactRoute.GET(
        get('/api/projects/algo/artifacts/a1'),
        ctx({ slug: 'algo', artifactId: 'a1' }),
      );
    },
  },
  {
    name: 'assignment file',
    setup: () => {
      rows.length = 0;
      rows.push({ f: { name: HEBREW, contentType: 'application/pdf', filePath: 'p/a.bin' } });
    },
    call: (init) =>
      assignmentRoute.GET(
        get('/api/projects/algo/assignments/x/files/y', init),
        ctx({ slug: 'algo', assignmentId: 'x', fileId: 'y' }),
      ),
    head: (init) =>
      assignmentRoute.HEAD(
        get('/api/projects/algo/assignments/x/files/y', { ...init, method: 'HEAD' }),
        ctx({ slug: 'algo', assignmentId: 'x', fileId: 'y' }),
      ),
    notFound: async () => {
      rows.length = 0;
      return assignmentRoute.GET(
        get('/api/projects/algo/assignments/x/files/y'),
        ctx({ slug: 'algo', assignmentId: 'x', fileId: 'y' }),
      );
    },
  },
  {
    name: 'test pdf',
    setup: () => getTest.mockResolvedValue({ id: 't1', title: 'שלום', pdfPath: 'p/a.bin' }),
    call: (init, query = '') =>
      testPdfRoute.GET(
        get(`/api/projects/algo/tests/t1/pdf${query}`, init),
        ctx({ slug: 'algo', testId: 't1' }),
      ),
    head: (init) =>
      testPdfRoute.HEAD(
        get('/api/projects/algo/tests/t1/pdf', { ...init, method: 'HEAD' }),
        ctx({ slug: 'algo', testId: 't1' }),
      ),
    notFound: async () => {
      getTest.mockResolvedValue(undefined);
      return testPdfRoute.GET(get('/api/projects/algo/tests/t1/pdf'), ctx({ slug: 'algo', testId: 't1' }));
    },
  },
];

describe.each(routes)('$name route', (r) => {
  it('serves the full body with RFC 6266 disposition, etag and accept-ranges', async () => {
    r.setup();
    const res = await r.call(undefined, '?download=1');
    expect(res.status).toBe(200);
    expect(await bytes(res)).toEqual(DATA);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="____.pdf"; filename*=UTF-8''${HEBREW_ENC}`,
    );
    expect(res.headers.get('etag')).toBe(ETAG);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-length')).toBe('100');
  });

  it('answers a Range with 206 and content-range', async () => {
    r.setup();
    const res = await r.call({ headers: { range: 'bytes=0-9' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-9/100');
    expect((await bytes(res)).length).toBe(10);
  });

  it('answers HEAD with the same headers and no body', async () => {
    r.setup();
    const res = await r.head();
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(res.headers.get('etag')).toBe(ETAG);
    expect(res.headers.get('content-length')).toBe('100');
  });

  it('still 404s when the record is missing', async () => {
    r.setup();
    expect((await r.notFound()).status).toBe(404);
  });
});

describe('artifact disposition', () => {
  it('no longer percent-encodes inside filename="..."', async () => {
    getRun.mockResolvedValue({ id: 'r1' });
    getArtifact.mockResolvedValue({
      id: 'a1',
      runId: 'r1',
      name: '100% א.csv',
      contentType: 'text/csv',
      filePath: 'p/a.bin',
    });
    const res = await artifactRoute.GET(
      get('/api/projects/algo/artifacts/a1'),
      ctx({ slug: 'algo', artifactId: 'a1' }),
    );
    expect(res.headers.get('content-disposition')).toContain('filename="100_ _.csv"');
    expect(res.headers.get('content-disposition')).not.toMatch(/filename="[^"]*%/);
  });
});

describe('test pdf disposition', () => {
  it('is inline unless ?download is set', async () => {
    getTest.mockResolvedValue({ id: 't1', title: 'Midterm: 1', pdfPath: 'p/a.bin' });
    const res = await testPdfRoute.GET(
      get('/api/projects/algo/tests/t1/pdf'),
      ctx({ slug: 'algo', testId: 't1' }),
    );
    expect(res.headers.get('content-disposition')).toContain('inline; filename="Midterm  1.pdf"');
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600');
  });
});

describe('documents zip route', () => {
  it('uses the shared disposition and the shared markdown builder', async () => {
    listDocuments.mockResolvedValue([
      {
        id: 'd1',
        kind: 'markdown',
        title: 'Title',
        markdownBody: 'body',
        filePath: null,
        originalPath: null,
        folderId: null,
      },
    ]);
    const res = await zipRoute.GET(get('/api/projects/algo/documents/zip'), ctx({ slug: 'algo' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="Algo.zip"; filename*=UTF-8\'\'Algo.zip',
    );
    const zip = await bytes(res);
    // Single entry: local header is 30 bytes + name + extra, followed by the raw deflate stream.
    const nameLen = zip.readUInt16LE(26);
    const extraLen = zip.readUInt16LE(28);
    const start = 30 + nameLen + extraLen;
    const text = zip.readUInt16LE(8) === 0 ? zip.subarray(start) : inflateRawSync(zip.subarray(start));
    expect(zip.subarray(30, 30 + nameLen).toString()).toBe('Title.md');
    expect(text.toString().startsWith('# Title\n\nbody')).toBe(true);
  });
});
