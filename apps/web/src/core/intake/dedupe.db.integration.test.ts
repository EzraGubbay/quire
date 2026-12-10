// @vitest-environment node
// Content-hash backfill and dedupe lookup against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, type Project, projects } from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
let tmp = '';
const sha = async (b: Uint8Array) => (await import('@/lib/files')).sha256(b);

async function newProject(): Promise<Project> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `intake-dedupe-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}

async function seed(p: Project, name: string, bytes: Uint8Array, opts: { original?: boolean } = {}) {
  const rel = `${p.id}/${name}${opts.original ? '.original.pptx' : '.pdf'}`;
  await mkdir(path.join(tmp, p.id), { recursive: true });
  await writeFile(path.join(tmp, rel), bytes);
  const [d] = await db
    .insert(documents)
    .values({
      projectId: p.id,
      kind: 'pdf',
      title: name,
      fileSize: bytes.length,
      ...(opts.original ? { originalPath: rel } : { filePath: rel }),
    })
    .returning();
  if (!d) throw new Error('no doc');
  return d;
}

const hashOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0]?.contentHash ?? null;

describe.skipIf(!run)('intake dedupe (integration)', () => {
  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-intake-it-'));
    process.env.FILES_DIR = tmp;
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    await getSql().end();
  });

  it('backfill is scoped to the project and hashes a deck from its original', async () => {
    const { backfillContentHashes } = await import('./dedupe');
    const a = await newProject();
    const b = await newProject();
    const deckBytes = new TextEncoder().encode(`deck ${randomUUID()}`);
    const deck = await seed(a, 'deck', deckBytes, { original: true });
    const other = await seed(b, 'other', new TextEncoder().encode(`o ${randomUUID()}`));
    await backfillContentHashes(db, { projectId: a.id });
    expect(await hashOf(deck.id)).toBe(await sha(deckBytes));
    expect(await hashOf(other.id)).toBeNull();
  });

  it('batches of 2 walk every row', async () => {
    const { backfillContentHashes } = await import('./dedupe');
    const p = await newProject();
    const docs = [];
    for (let i = 0; i < 5; i++)
      docs.push(await seed(p, `d${i}`, new TextEncoder().encode(`b${i} ${randomUUID()}`)));
    const out = await backfillContentHashes(db, { projectId: p.id, batch: 2 });
    expect(out.hashed).toBe(5);
    for (const d of docs) expect(await hashOf(d.id)).not.toBeNull();
  });

  it('findDuplicate hits, misses and finds a lazily hashed row', async () => {
    const { findDuplicate } = await import('./dedupe');
    const p = await newProject();
    const bytes = new TextEncoder().encode(`lazy ${randomUUID()}`);
    const d = await seed(p, 'lazy', bytes);
    expect((await findDuplicate(db, p.id, await sha(bytes)))?.id).toBe(d.id);
    expect(await findDuplicate(db, p.id, 'f'.repeat(64))).toBeUndefined();
  });
  it('findDuplicate does not match the same bytes hashed in another project', async () => {
    const { backfillContentHashes, findDuplicate } = await import('./dedupe');
    const a = await newProject();
    const b = await newProject();
    const bytes = new TextEncoder().encode(`shared ${randomUUID()}`);
    const inB = await seed(b, 'shared', bytes);
    await backfillContentHashes(db, { projectId: b.id });
    expect(await hashOf(inB.id)).toBe(await sha(bytes));
    expect(await findDuplicate(db, a.id, await sha(bytes))).toBeUndefined();
    expect((await findDuplicate(db, b.id, await sha(bytes)))?.id).toBe(inB.id);
  });

  it('backfill never overwrites a hash written while it was reading the file', async () => {
    const { backfillContentHashes } = await import('./dedupe');
    const p = await newProject();
    const d = await seed(p, 'race', new TextEncoder().encode(`race ${randomUUID()}`));
    await backfillContentHashes(db, {
      projectId: p.id,
      readFile: async () => {
        await db.update(documents).set({ contentHash: 'written-concurrently' }).where(eq(documents.id, d.id));
        return new TextEncoder().encode('whatever');
      },
    });
    expect(await hashOf(d.id)).toBe('written-concurrently');
  });

  it('the keyset cursor moves past unreadable rows instead of re-reading them forever', async () => {
    const { backfillContentHashes } = await import('./dedupe');
    const p = await newProject();
    const good = await seed(p, 'good', new TextEncoder().encode(`good ${randomUUID()}`));
    for (let i = 0; i < 4; i++) {
      await db.insert(documents).values({
        projectId: p.id,
        kind: 'pdf',
        title: `missing${i}`,
        filePath: `${p.id}/missing${i}.pdf`,
      });
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error('backfill did not terminate')), 3000);
    try {
      const out = await backfillContentHashes(db, { projectId: p.id, batch: 2, signal: abort.signal });
      expect(out).toEqual({ hashed: 1, unreadable: 4 });
    } finally {
      clearTimeout(timer);
    }
    expect(await hashOf(good.id)).not.toBeNull();
  });
});
