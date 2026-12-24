// @vitest-environment node
// The dry-run estimate of switching document_pages, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every test runs inside a transaction that is rolled back, so nothing leaks.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { type Db, db, getSql } from '@/db/client';
import { documentPages, documents, projects } from '@/db/schema';
import { estimatePagesSwitch } from './pages-estimate';
import { PPTX_READER_VERSION } from './pptx';
import { writeExtraction } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);

class Rollback extends Error {}

afterAll(async () => {
  if (!run) return;
  await getSql().end({ timeout: 5 });
});

describe.skipIf(!run)('pages switch estimate (db)', () => {
  it('prices a seeded deck and writes nothing', async () => {
    let got: unknown;
    let rows: string[] = [];
    try {
      await db.transaction(async (handle) => {
        const tx = handle as unknown as Db;
        const [p] = await tx
          .insert(projects)
          .values({ slug: `pages-est-${RUN}`, name: 'it', kind: 'course' })
          .returning();
        const [d] = await tx
          .insert(documents)
          .values({
            projectId: p?.id as string,
            kind: 'pdf',
            title: 'it',
            filePath: 'x/d.pdf',
            pageCount: 1,
            originalPath: 'x/d.original.pptx',
          })
          .returning();
        const id = d?.id as string;
        await tx.insert(documentPages).values({ documentId: id, pageNo: 1, text: 'old' });
        const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };
        await writeExtraction(tx, id, 'pptx-v1', PPTX_READER_VERSION, [
          { pageNo: 1, text: 'new text', flags },
        ]);
        got = await estimatePagesSwitch(tx, [p?.id as string], 'v2', {
          embeddingsCurrent: async () => false,
          pricing: async () => ({
            model: 'm',
            usd: (tokens) => (tokens * 0.02) / 1_000_000,
            mtdUsd: 0.5,
            capUsd: 25,
          }),
        });
        rows = (await tx.select().from(documentPages).where(eq(documentPages.documentId, id))).map(
          (r) => r.text,
        );
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(got).toEqual({
      mode: 'v2',
      docs: 1,
      changedDocs: 1,
      pages: 1,
      changedPages: 1,
      // The head chunk 'it' and the page chunk 'new text'.
      chunks: 2,
      chars: 10,
      tokensTypical: 3,
      tokensCeiling: 7,
      usdTypical: (3 * 0.02) / 1_000_000,
      usdCeiling: (7 * 0.02) / 1_000_000,
      model: 'm',
      mtdUsd: 0.5,
      capUsd: 25,
    });
    expect(rows).toEqual(['old']);
  });
});
