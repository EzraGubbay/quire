// @vitest-environment node
// Moving document_pages to the v2 text and back, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// The mode is passed in, so the shared settings row is never written. Every row belongs to run-unique projects and
// is deleted afterwards (the project cascade).
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documentPages, documents, projects } from '@/db/schema';
import { planPages, syncPages } from './pages-store';
import { PPTX_READER_VERSION } from './pptx';
import { readExtraction, UPLOAD_EXTRACTOR, UPLOAD_VERSION, writeExtraction } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };

async function newDoc(
  upload: string[],
  {
    project = 'course',
    ...over
  }: { project?: 'course' | 'research' } & Partial<typeof documents.$inferInsert> = {},
) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `pages-store-${RUN}-${projectIds.length}`, name: 'it', kind: project })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [d] = await db
    .insert(documents)
    .values({
      projectId: p.id,
      kind: 'pdf',
      title: 'Deck',
      filePath: 'x/d.pdf',
      pageCount: upload.length,
      originalPath: 'x/d.original.pptx',
      ...over,
    })
    .returning();
  if (!d) throw new Error('no doc');
  if (upload.length)
    await db
      .insert(documentPages)
      .values(upload.map((text, i) => ({ documentId: d.id, pageNo: i + 1, text })));
  return d.id;
}
const v2 = (id: string, texts: string[]) =>
  writeExtraction(
    db,
    id,
    'pptx-v1',
    PPTX_READER_VERSION,
    texts.map((text, i) => ({ pageNo: i + 1, text, flags })),
  );
const rows = async (id: string) =>
  (
    await db
      .select()
      .from(documentPages)
      .where(eq(documentPages.documentId, id))
      .orderBy(asc(documentPages.pageNo))
  ).map((r) => r.text);
const backup = async (id: string) =>
  (await readExtraction(db, id, UPLOAD_EXTRACTOR, UPLOAD_VERSION))?.pages.map((p) => p.text);

afterAll(async () => {
  if (!run) return;
  if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
  await getSql().end({ timeout: 5 });
});

describe.skipIf(!run)('document_pages flip and restore (db)', () => {
  it('keeps the upload text before writing the v2 text, and gives it back exactly', async () => {
    const id = await newDoc(['old 1', 'old 2']);
    await v2(id, ['new 1', '  ']);
    const written = await syncPages(db, id, 'v2');
    expect(written?.changed).toBe(true);
    expect(await rows(id)).toEqual(['new 1', 'old 2']);
    expect(await backup(id)).toEqual(['old 1', 'old 2']);

    expect((await syncPages(db, id, 'legacy'))?.changed).toBe(true);
    expect(await rows(id)).toEqual(['old 1', 'old 2']);
    expect(await backup(id)).toBeUndefined();
  });

  it('keeps the first upload text across a second flip', async () => {
    const id = await newDoc(['old']);
    await v2(id, ['new']);
    await syncPages(db, id, 'v2');
    await v2(id, ['newer']);
    await syncPages(db, id, 'v2');
    expect(await rows(id)).toEqual(['newer']);
    expect(await backup(id)).toEqual(['old']);
  });

  it('plans without writing, and writes nothing when the rows already match', async () => {
    const id = await newDoc(['same']);
    await v2(id, ['same']);
    const plan = await planPages(db, id, 'v2');
    expect(plan).toMatchObject({
      current: [{ pageNo: 1, text: 'same' }],
      desired: [{ pageNo: 1, text: 'same' }],
    });
    expect((await syncPages(db, id, 'v2'))?.changed).toBe(false);
    expect(await backup(id)).toBeUndefined();
  });

  it('restores a flipped document whose v2 extraction is no longer usable', async () => {
    const id = await newDoc(['old'], { contentHash: 'h1' });
    await writeExtraction(db, id, 'pptx-v1', PPTX_READER_VERSION, [{ pageNo: 1, text: 'new', flags }], {
      sourceHash: 'h1',
    });
    await syncPages(db, id, 'v2');
    await db.update(documents).set({ contentHash: 'h2' }).where(eq(documents.id, id));
    await syncPages(db, id, 'v2');
    expect(await rows(id)).toEqual(['old']);
    expect(await backup(id)).toBeUndefined();
  });

  it('keeps empty upload rows for a document that had none', async () => {
    const id = await newDoc([], { pageCount: 2 });
    await v2(id, ['a', 'b']);
    await syncPages(db, id, 'v2');
    expect(await backup(id)).toEqual(['', '']);
    await syncPages(db, id, 'legacy');
    expect(await rows(id)).toEqual(['', '']);
  });

  it('never touches a research document or a markdown document', async () => {
    const research = await newDoc(['old'], { project: 'research' });
    await v2(research, ['new']);
    expect(await syncPages(db, research, 'v2')).toBeUndefined();
    expect(await rows(research)).toEqual(['old']);
    const md = await newDoc([], { filePath: null, originalPath: null });
    await db.update(documents).set({ kind: 'markdown', markdownBody: 'x' }).where(eq(documents.id, md));
    expect(await planPages(db, md, 'v2')).toBeUndefined();
    expect(await planPages(db, randomUUID(), 'v2')).toBeUndefined();
  });
});
