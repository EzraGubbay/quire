// @vitest-environment node
// The guarded extraction write against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// The file read is injected from a map, so no file store is needed. Every row belongs to run-unique projects and is
// deleted afterwards (the project cascade).
import { createHash, randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, projects } from '@/db/schema';
import {
  type ExpectedSource,
  type ExtractionSet,
  type SourceSnapshot,
  writeExtractionsIfCurrent,
} from './commit';
import { deleteExtractions, readExtraction, writeExtraction } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const PDF = new Uint8Array([1, 2, 3, 4]);

async function newDoc(): Promise<{ doc: SourceSnapshot; files: Map<string, Uint8Array> }> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `commit-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [d] = await db
    .insert(documents)
    .values({ projectId: p.id, kind: 'pdf', title: 'Deck', filePath: `${p.id}/d.pdf`, pageCount: 2 })
    .returning();
  if (!d) throw new Error('no doc');
  return {
    doc: { id: d.id, filePath: d.filePath, originalPath: d.originalPath, pageCount: d.pageCount },
    files: new Map([[`${p.id}/d.pdf`, PDF]]),
  };
}
const store = (files: Map<string, Uint8Array>) => {
  const get = (rel: string) => {
    const bytes = files.get(rel);
    if (!bytes) throw new Error(`no file ${rel}`);
    return bytes;
  };
  return {
    read: vi.fn(async (rel: string) => get(rel)),
    size: vi.fn(async (rel: string) => get(rel).byteLength),
  };
};
const pages = (text: string) => [1, 2].map((pageNo) => ({ pageNo, text: `${text} ${pageNo}`, flags }));
const sets = (): ExtractionSet[] => [
  { extractor: 'pdf-v2', version: 1, pages: pages('v2'), sourceHash: sha(PDF) },
  { extractor: 'pdf-v1', version: 1, pages: pages('v1'), sourceHash: sha(PDF) },
];
const stored = async (id: string, extractor: 'pdf-v2' | 'pdf-v1') => {
  const e = await readExtraction(db, id, extractor, 1);
  return e && { sourceHash: e.sourceHash, texts: e.pages.map((p) => p.text) };
};

afterAll(async () => {
  if (!run) return;
  if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
  await getSql().end({ timeout: 5 });
});

describe.skipIf(!run)('writeExtractionsIfCurrent (db)', () => {
  const write = (
    doc: SourceSnapshot,
    files: Map<string, Uint8Array>,
    expected: ExpectedSource = { pdfHash: sha(PDF) },
    what: ExtractionSet[] = sets(),
  ) => writeExtractionsIfCurrent(db, store(files), doc, what, expected);

  it('writes every set while the document holds the source that was read', async () => {
    const { doc, files } = await newDoc();
    expect(await write(doc, files)).toBe(true);
    expect(await stored(doc.id, 'pdf-v2')).toEqual({ sourceHash: sha(PDF), texts: ['v2 1', 'v2 2'] });
    expect(await stored(doc.id, 'pdf-v1')).toEqual({ sourceHash: sha(PDF), texts: ['v1 1', 'v1 2'] });
  });

  it.each([
    ['page count', { pageCount: 3 }],
    ['file path', { filePath: 'elsewhere/d.pdf' }],
    ['original', { originalPath: 'elsewhere/d.original.pptx' }],
  ])('writes nothing when the %s of the row changed', async (_name, change) => {
    const { doc, files } = await newDoc();
    await writeExtraction(db, doc.id, 'pdf-v2', 1, pages('old'), { sourceHash: 'old' });
    await db.update(documents).set(change).where(eq(documents.id, doc.id));
    expect(await write(doc, files)).toBe(false);
    expect(await stored(doc.id, 'pdf-v2')).toEqual({ sourceHash: 'old', texts: ['old 1', 'old 2'] });
    expect(await stored(doc.id, 'pdf-v1')).toBeUndefined();
  });

  it('writes nothing when the file was overwritten under an unchanged row', async () => {
    const { doc, files } = await newDoc();
    files.set(doc.filePath as string, new Uint8Array([4, 3, 2, 1]));
    expect(await write(doc, files)).toBe(false);
    expect(await stored(doc.id, 'pdf-v2')).toBeUndefined();
  });

  it('writes nothing when the document is gone', async () => {
    const { doc, files } = await newDoc();
    await db.delete(documents).where(eq(documents.id, doc.id));
    expect(await write(doc, files)).toBe(false);
  });

  it('compares only the row when no PDF was read', async () => {
    const { doc, files } = await newDoc();
    files.set(doc.filePath as string, new Uint8Array([4, 3, 2, 1]));
    expect(await write(doc, files, {})).toBe(true);
    expect((await stored(doc.id, 'pdf-v2'))?.texts).toEqual(['v2 1', 'v2 2']);
  });

  it.each([
    ['longer', new Uint8Array([1, 2, 3, 4, 5])],
    ['shorter', new Uint8Array([1, 2])],
  ])('does not read a file that is %s than the one the job read', async (_name, other) => {
    const { doc, files } = await newDoc();
    files.set(doc.filePath as string, other);
    const io = store(files);
    const expected = { pdfHash: sha(PDF), pdfSize: PDF.byteLength };
    expect(await writeExtractionsIfCurrent(db, io, doc, sets(), expected)).toBe(false);
    expect(io.read).not.toHaveBeenCalled();
    expect(await stored(doc.id, 'pdf-v2')).toBeUndefined();
  });

  it('still hashes a file of the same size', async () => {
    const { doc, files } = await newDoc();
    const expected = { pdfHash: sha(PDF), pdfSize: PDF.byteLength };
    expect(await write(doc, files, expected)).toBe(true);
    files.set(doc.filePath as string, new Uint8Array([4, 3, 2, 1]));
    expect(await write(doc, files, expected, [])).toBe(false);
  });

  it('compares the size alone when the job has no hash', async () => {
    const { doc, files } = await newDoc();
    const io = store(files);
    expect(await writeExtractionsIfCurrent(db, io, doc, [], { pdfSize: PDF.byteLength })).toBe(true);
    expect(await writeExtractionsIfCurrent(db, io, doc, [], { pdfSize: PDF.byteLength + 1 })).toBe(false);
    expect(io.read).not.toHaveBeenCalled();
  });

  it('only checks when there are no sets', async () => {
    const { doc, files } = await newDoc();
    expect(await write(doc, files, { pdfHash: sha(PDF) }, [])).toBe(true);
    files.set(doc.filePath as string, new Uint8Array([4, 3, 2, 1]));
    expect(await write(doc, files, { pdfHash: sha(PDF) }, [])).toBe(false);
  });

  it('finds a set the run wrote missing once its rows are dropped', async () => {
    const { doc, files } = await newDoc();
    const expected: ExpectedSource = {
      pdfHash: sha(PDF),
      present: [
        { extractor: 'pdf-v2', version: 1 },
        { extractor: 'pdf-v1', version: 1 },
      ],
    };
    expect(await write(doc, files)).toBe(true);
    expect(await write(doc, files, expected, [])).toBe(true);
    // The same file attached again: the rows go, the row and the bytes stay as they were.
    await deleteExtractions(db, doc.id, ['pdf-v1']);
    expect(await write(doc, files, expected, [])).toBe(false);
  });

  it('writes all sets or none', async () => {
    const { doc, files } = await newDoc();
    const [first, second] = sets() as [ExtractionSet, ExtractionSet];
    const duplicate = { ...second, pages: [...second.pages, ...second.pages] };
    await expect(write(doc, files, { pdfHash: sha(PDF) }, [first, duplicate])).rejects.toThrow(
      'duplicate pageNo',
    );
    expect(await stored(doc.id, 'pdf-v2')).toBeUndefined();
    expect(await stored(doc.id, 'pdf-v1')).toBeUndefined();
  });
});
