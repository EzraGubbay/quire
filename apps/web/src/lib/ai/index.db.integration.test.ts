// @vitest-environment node
// indexOwner / embeddingsCurrent against a real, migrated Postgres with a mock embedder. Opt-in:
//   QUIRE_DB_TESTS=1 AI_MOCK=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Each test runs inside a transaction that is always rolled back (`inTx`): `db` routes to it while it is open, so
// the chunks and usage rows are never visible to another file and nothing is left behind.
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { documentPages, documents, embeddings, projects } from '@/db/schema';

const scope = vi.hoisted(() => ({ tx: undefined as object | undefined }));
vi.mock('@/db/client', async (orig) => {
  const real = await orig<typeof import('@/db/client')>();
  const routed = new Proxy({} as typeof real.db, {
    get(_t, prop) {
      const target = (scope.tx ?? real.db) as unknown as Record<string | symbol, unknown>;
      const v = target[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { ...real, db: routed };
});

const mock = vi.hoisted(() => ({ calls: [] as number[], failOnCall: 0 }));
vi.mock('./provider', () => ({
  aiConfigured: () => true,
  embed: vi.fn(async (texts: string[]) => {
    mock.calls.push(texts.length);
    if (mock.calls.length === mock.failOnCall) throw new Error('provider down');
    return {
      vectors: texts.map(() => Array.from({ length: 1536 }, () => 0.1)),
      usage: { input: texts.length, cached: 0, output: 0 },
    };
  }),
}));

const { EMBED_BATCH, embeddingsCurrent, indexOwner, ownerChunks } = await import('./index');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
let seq = 0;
class Rollback extends Error {}
async function inTx(fn: () => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      scope.tx = tx;
      try {
        await fn();
      } finally {
        scope.tx = undefined;
      }
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

/** A PDF document whose pages make one chunk each (plus the head chunk from the title). */
async function newDoc(pages: number) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `ai-index-${RUN}-${seq++}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  const [d] = await db
    .insert(documents)
    .values({ projectId: p.id, kind: 'pdf', title: 'it', pageCount: pages })
    .returning();
  if (!d) throw new Error('no doc');
  await db
    .insert(documentPages)
    .values(
      Array.from({ length: pages }, (_, i) => ({ documentId: d.id, pageNo: i + 1, text: `page ${i + 1}` })),
    );
  return { projectId: p.id, id: d.id };
}
const stored = (id: string) =>
  db
    .select({ chunkNo: embeddings.chunkNo, text: embeddings.text })
    .from(embeddings)
    .where(eq(embeddings.ownerId, id))
    .orderBy(asc(embeddings.chunkNo));

beforeEach(() => {
  mock.calls = [];
  mock.failOnCall = 0;
});
afterAll(async () => {
  if (!run) return;
  await getSql().end({ timeout: 5 });
});

describe.skipIf(!run)('indexOwner (db)', () => {
  it('embeds a large document in batches and stores every chunk', () =>
    inTx(async () => {
      const doc = await newDoc(600);
      await indexOwner(doc.projectId, 'document', doc.id);
      expect(mock.calls).toEqual([EMBED_BATCH, EMBED_BATCH, 601 - 2 * EMBED_BATCH]);
      const rows = await stored(doc.id);
      expect(rows.map((r) => r.chunkNo)).toEqual(Array.from({ length: 601 }, (_, i) => i));
      expect(rows[0]?.text).toBe('it');
      expect(rows[600]?.text).toBe('page 600');
    }));

  it('keeps the old chunks when a later batch fails', () =>
    inTx(async () => {
      const doc = await newDoc(600);
      await indexOwner(doc.projectId, 'document', doc.id);
      await db.update(documentPages).set({ text: 'changed' }).where(eq(documentPages.documentId, doc.id));
      mock.calls = [];
      mock.failOnCall = 2;
      await expect(indexOwner(doc.projectId, 'document', doc.id)).rejects.toThrow('provider down');
      const rows = await stored(doc.id);
      expect(rows).toHaveLength(601);
      expect(rows[1]?.text).toBe('page 1');
    }));

  it('says whether the stored chunks still match the document', () =>
    inTx(async () => {
      const doc = await newDoc(2);
      const current = async (model = 'text-embedding-3-small') =>
        embeddingsCurrent(
          doc.projectId,
          'document',
          doc.id,
          await ownerChunks(doc.projectId, 'document', doc.id),
          model,
        );
      expect(await current()).toBe(false);
      await indexOwner(doc.projectId, 'document', doc.id);
      const [row] = await db.select().from(embeddings).where(eq(embeddings.ownerId, doc.id)).limit(1);
      expect(await current(row?.model)).toBe(true);
      expect(await current('another-model')).toBe(false);
      await db.update(documentPages).set({ text: 'edited' }).where(eq(documentPages.documentId, doc.id));
      expect(await current(row?.model)).toBe(false);
    }));
});
