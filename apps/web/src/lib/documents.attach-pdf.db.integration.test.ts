// @vitest-environment node
// attachPdf against a real, migrated Postgres: a new PDF drops the kept upload text. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// The PDF reader, the file store and the extract enqueue are mocked; only the database is real.
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readExtraction, UPLOAD_EXTRACTOR, UPLOAD_VERSION, writeExtraction } from '@/core/extraction/store';
import { db, getSql } from '@/db/client';
import { documentPages, documents, projects } from '@/db/schema';

vi.mock('@/core/extraction/enqueue', () => ({ enqueueExtraction: vi.fn(async () => ({ queued: false })) }));
vi.mock('@/lib/pdf', () => ({ extractPdf: async () => ({ pages: ['fresh'], pageCount: 1 }) }));
vi.mock('@/lib/files', () => ({ storeFile: async () => 'x/new.pdf', sha256: () => 'h' }));
vi.mock('@/lib/convert', () => ({ ConvertUnavailable: class extends Error {}, officeToPdf: vi.fn() }));

const { attachPdf } = await import('./documents');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const projectIds: string[] = [];

afterAll(async () => {
  if (!run) return;
  for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
  await getSql().end({ timeout: 5 });
});

describe.skipIf(!run)('attachPdf and the kept upload text (db)', () => {
  it('replaces the rows with the new text and drops the upload set', async () => {
    const [p] = await db
      .insert(projects)
      .values({ slug: `attach-pdf-${randomUUID().slice(0, 8)}`, name: 'it', kind: 'course' })
      .returning();
    if (!p) throw new Error('no project');
    projectIds.push(p.id);
    const [d] = await db
      .insert(documents)
      .values({ projectId: p.id, kind: 'pdf', title: 'd', filePath: 'x/old.pdf', pageCount: 2 })
      .returning();
    if (!d) throw new Error('no doc');
    await db.insert(documentPages).values([1, 2].map((pageNo) => ({ documentId: d.id, pageNo, text: 'v2' })));
    const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };
    await writeExtraction(db, d.id, UPLOAD_EXTRACTOR, UPLOAD_VERSION, [{ pageNo: 1, text: 'first', flags }]);
    await writeExtraction(db, d.id, 'pdf-v2', 3, [{ pageNo: 1, text: 'old pdf', flags }]);
    await writeExtraction(db, d.id, 'pptx-v1', 5, [{ pageNo: 1, text: 'deck', flags }]);

    await attachPdf(p.id, d.id, new Uint8Array([1]));

    const rows = await db
      .select()
      .from(documentPages)
      .where(eq(documentPages.documentId, d.id))
      .orderBy(asc(documentPages.pageNo));
    expect(rows.map((r) => r.text)).toEqual(['fresh']);
    expect(await readExtraction(db, d.id, UPLOAD_EXTRACTOR, UPLOAD_VERSION)).toBeUndefined();
    // Rows read from the old PDF go; rows read from the deck original stay.
    expect(await readExtraction(db, d.id, 'pdf-v2', 3)).toBeUndefined();
    expect(await readExtraction(db, d.id, 'pptx-v1', 5)).toBeDefined();
  });
});
