// @vitest-environment node
// page_extractions store against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique projects and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, pageExtractions, projects } from '@/db/schema';
import {
  deleteExtractions,
  type ExtractedPage,
  type Extractor,
  latestExtraction,
  type PageFlags,
  readExtraction,
  UPLOAD_EXTRACTOR,
  UPLOAD_VERSION,
  writeExtraction,
} from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

const flags = (o: Partial<PageFlags> = {}): PageFlags => ({
  math: false,
  picture: false,
  chart: false,
  smartArt: false,
  table: false,
  ...o,
});
const pg = (pageNo: number, text: string, o: Partial<ExtractedPage> = {}): ExtractedPage => ({
  pageNo,
  text,
  flags: flags(),
  ...o,
});

async function newDoc(): Promise<string> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `extr-store-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [d] = await db
    .insert(documents)
    .values({ projectId: p.id, kind: 'markdown', title: 'd', markdownBody: 'x' })
    .returning();
  if (!d) throw new Error('no doc');
  return d.id;
}
const count = async (documentId: string) =>
  (await db.select().from(pageExtractions).where(eq(pageExtractions.documentId, documentId))).length;

describe.skipIf(!run)('page extraction store (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('round-trips pages in pageNo order with title, flags and source hash', async () => {
    const doc = await newDoc();
    const n = await writeExtraction(
      db,
      doc,
      'pptx-v1',
      1,
      [
        pg(3, 'c', { flags: flags({ table: true }) }),
        pg(1, 'a', { title: 'Intro', flags: flags({ math: true, chart: true }) }),
        pg(2, 'b'),
      ],
      { sourceHash: 'h1' },
    );
    expect(n).toBe(3);
    const got = await readExtraction(db, doc, 'pptx-v1');
    expect(got?.extractor).toBe('pptx-v1');
    expect(got?.version).toBe(1);
    expect(got?.sourceHash).toBe('h1');
    expect(got?.createdAt).toBeInstanceOf(Date);
    expect(got?.pages).toEqual([
      pg(1, 'a', { title: 'Intro', flags: flags({ math: true, chart: true }) }),
      pg(2, 'b'),
      pg(3, 'c', { flags: flags({ table: true }) }),
    ]);
  });

  it('replaces only its own (document, extractor, version) set', async () => {
    const doc = await newDoc();
    const other = await newDoc();
    await writeExtraction(db, doc, 'pptx-v1', 1, [pg(1, 'a'), pg(2, 'b'), pg(3, 'c')]);
    await writeExtraction(db, doc, 'pdf-v2', 1, [pg(1, 'x')]);
    await writeExtraction(db, doc, 'pptx-v1', 2, [pg(1, 'y')]);
    await writeExtraction(db, other, 'pptx-v1', 1, [pg(1, 'z')]);
    await writeExtraction(db, doc, 'pptx-v1', 1, [pg(1, 'new1'), pg(2, 'new2')]);
    expect((await readExtraction(db, doc, 'pptx-v1', 1))?.pages.map((p) => p.text)).toEqual(['new1', 'new2']);
    expect((await readExtraction(db, doc, 'pdf-v2', 1))?.pages.map((p) => p.text)).toEqual(['x']);
    expect((await readExtraction(db, doc, 'pptx-v1', 2))?.pages.map((p) => p.text)).toEqual(['y']);
    expect((await readExtraction(db, other, 'pptx-v1', 1))?.pages.map((p) => p.text)).toEqual(['z']);
  });

  it('reads the highest version by default and an explicit one on request', async () => {
    const doc = await newDoc();
    await writeExtraction(db, doc, 'pptx-v1', 1, [pg(1, 'one')]);
    await writeExtraction(db, doc, 'pptx-v1', 2, [pg(1, 'two')]);
    expect((await readExtraction(db, doc, 'pptx-v1'))?.version).toBe(2);
    expect((await readExtraction(db, doc, 'pptx-v1', 1))?.pages[0]?.text).toBe('one');
    expect(await readExtraction(db, doc, 'pptx-v1', 3)).toBeUndefined();
  });

  it('latestExtraction follows the preference order', async () => {
    const doc = await newDoc();
    const prefer = ['pptx-v1', 'pdf-v2'] as const;
    expect(await latestExtraction(db, doc, prefer)).toBeUndefined();
    await writeExtraction(db, doc, 'pdf-v2', 1, [pg(1, 'pdf')]);
    expect((await latestExtraction(db, doc, prefer))?.extractor).toBe('pdf-v2');
    await writeExtraction(db, doc, 'pptx-v1', 1, [pg(1, 'pptx')]);
    expect((await latestExtraction(db, doc, prefer))?.extractor).toBe('pptx-v1');
    expect((await latestExtraction(db, doc, 'pdf-v2'))?.extractor).toBe('pdf-v2');
  });

  it('an empty write clears the set', async () => {
    const doc = await newDoc();
    await writeExtraction(db, doc, 'pdf-v2', 1, [pg(1, 'a')]);
    expect(await writeExtraction(db, doc, 'pdf-v2', 1, [])).toBe(0);
    expect(await readExtraction(db, doc, 'pdf-v2')).toBeUndefined();
  });

  it('is atomic with the caller transaction', async () => {
    const doc = await newDoc();
    await writeExtraction(db, doc, 'pdf-v2', 1, [pg(1, 'keep')]);
    await expect(
      db.transaction(async (tx) => {
        await writeExtraction(tx, doc, 'pdf-v2', 1, [pg(1, 'lost'), pg(2, 'lost')]);
        tx.rollback();
      }),
    ).rejects.toThrow();
    expect((await readExtraction(db, doc, 'pdf-v2'))?.pages).toEqual([pg(1, 'keep')]);
  });

  it('concurrent writers of one key never mix or collide', async () => {
    const doc = await newDoc();
    const a = [pg(1, 'a1'), pg(2, 'a2'), pg(3, 'a3')];
    const b = [pg(1, 'b1'), pg(2, 'b2')];
    await Promise.all([writeExtraction(db, doc, 'pdf-v2', 1, a), writeExtraction(db, doc, 'pdf-v2', 1, b)]);
    const got = (await readExtraction(db, doc, 'pdf-v2', 1))?.pages;
    expect([a, b]).toContainEqual(got);
  });

  it('deletes every version of the named extractors for one document only', async () => {
    const doc = await newDoc();
    const other = await newDoc();
    for (const id of [doc, other]) {
      await writeExtraction(db, id, 'pdf-v1', 1, [pg(1, 'v1')]);
      await writeExtraction(db, id, 'pdf-v2', 1, [pg(1, 'old')]);
      await writeExtraction(db, id, 'pdf-v2', 3, [pg(1, 'new'), pg(2, 'new')]);
      await writeExtraction(db, id, 'pptx-v1', 5, [pg(1, 'deck')]);
    }
    const sets = async (documentId: string) =>
      (
        await db
          .select()
          .from(pageExtractions)
          .where(eq(pageExtractions.documentId, documentId))
          .orderBy(pageExtractions.extractor, pageExtractions.version, pageExtractions.pageNo)
      ).map((r) => `${r.extractor}@${r.version}:${r.pageNo}`);
    const untouched = await sets(other);

    expect(await deleteExtractions(db, doc, ['pdf-v2', 'pdf-v1'])).toBe(4);
    expect(await sets(doc)).toEqual(['pptx-v1@5:1']);
    expect(await sets(other)).toEqual(untouched);
    expect(await deleteExtractions(db, doc, [])).toBe(0);
    expect(await sets(doc)).toEqual(['pptx-v1@5:1']);
  });

  it('refuses to delete for an unknown extractor', async () => {
    const doc = await newDoc();
    await writeExtraction(db, doc, 'pdf-v2', 1, [pg(1, 'a')]);
    await expect(deleteExtractions(db, doc, ['pdf-v2', 'nope' as Extractor])).rejects.toThrow(RangeError);
    expect(await count(doc)).toBe(1);
  });

  it('round-trips an upload set, the text kept as it was at upload', async () => {
    const doc = await newDoc();
    await writeExtraction(db, doc, UPLOAD_EXTRACTOR, UPLOAD_VERSION, [pg(1, 'a'), pg(2, '')]);
    const got = await readExtraction(db, doc, UPLOAD_EXTRACTOR, UPLOAD_VERSION);
    expect(got?.sourceHash).toBeNull();
    expect(got?.pages).toEqual([pg(1, 'a'), pg(2, '')]);
  });

  it('cascades when the document is deleted', async () => {
    const doc = await newDoc();
    await writeExtraction(db, doc, 'pdf-v2', 1, [pg(1, 'a')]);
    await db.delete(documents).where(eq(documents.id, doc));
    expect(await count(doc)).toBe(0);
  });

  it('rejects a write for a missing document and writes nothing', async () => {
    const ghost = randomUUID();
    await expect(writeExtraction(db, ghost, 'pdf-v2', 1, [pg(1, 'a')])).rejects.toMatchObject({
      cause: { code: '23503' },
    });
    expect(await count(ghost)).toBe(0);
  });
});
