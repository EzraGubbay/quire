// @vitest-environment node
// Jobs carry a user and claims are fair across users, against a real, migrated Postgres. Opt-in like
// queue.db.integration.test.ts. Every job belongs to this run's types and every user row to this run, and
// claims only look at this run's types, so parallel test files do not influence the order.
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { jobs, users } from '@/db/schema';
import { JobQueueFullError, jobQueue, MAX_QUEUED_PER_USER } from './queue';
import { createJobWorker, type JobContext } from './worker';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const type = (name: string) => `it-${RUN}-${name}`;
const q = jobQueue(db);
const userIds: string[] = [];
let a = '';
let b = '';
let c = '';

const row = async (id: string) => {
  const [r] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!r) throw new Error(`no job ${id}`);
  return r;
};
async function newUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ displayName: `it-${RUN}` })
    .returning({ id: users.id });
  if (!u) throw new Error('no user');
  userIds.push(u.id);
  return u.id;
}
/** Claim and complete until nothing is left; returns each claimed job's `n`. */
async function drain(t: string, limit = 50): Promise<string[]> {
  const order: string[] = [];
  while (order.length < limit) {
    const job = await q.claimNext('w1', [t]);
    if (!job) break;
    order.push((job.payload as { n: string }).n);
    await q.complete(job.id, 'w1');
  }
  return order;
}

beforeAll(async () => {
  if (!run) return;
  a = await newUser();
  b = await newUser();
  c = await newUser();
});
afterEach(async () => {
  if (run) await db.execute(sql`delete from jobs where type like ${`it-${RUN}-%`}`);
});
afterAll(async () => {
  if (!run) return;
  await db.delete(users).where(inArray(users.id, userIds));
  await getSql().end();
});

describe.skipIf(!run)('jobs carry the user', () => {
  it('records the enqueuing user, and leaves it null when the caller has none', async () => {
    const t = type('record');
    const mine = await q.enqueue(t, {}, { userId: a });
    const system = await q.enqueue(t, {});
    expect((await row(mine.id)).userId).toBe(a);
    expect((await row(system.id)).userId).toBeNull();
  });

  it('a large backlog of one user does not delay another: B is claimed second', async () => {
    const t = type('flood');
    for (let i = 1; i <= 20; i++) await q.enqueue(t, { n: `A${i}` }, { userId: a });
    await q.enqueue(t, { n: 'B1' }, { userId: b });
    expect((await drain(t, 4)).join(' ')).toBe('A1 B1 A2 A3');
  });

  it('interleaves users round robin, oldest job first within a user', async () => {
    const t = type('robin');
    for (const n of ['A1', 'A2', 'A3']) await q.enqueue(t, { n }, { userId: a });
    for (const n of ['B1', 'B2']) await q.enqueue(t, { n }, { userId: b });
    for (const n of ['C1']) await q.enqueue(t, { n }, { userId: c });
    expect(await drain(t)).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'A3']);
  });

  it('jobs without a user share one turn of their own, apart from every user', async () => {
    const t = type('system');
    for (const n of ['S1', 'S2', 'S3']) await q.enqueue(t, { n });
    await q.enqueue(t, { n: 'A1' }, { userId: a });
    await q.enqueue(t, { n: 'A2' }, { userId: a });
    expect(await drain(t)).toEqual(['S1', 'A1', 'S2', 'A2', 'S3']);
  });

  it('a released claim does not cost the user a turn', async () => {
    const t = type('released');
    await q.enqueue(t, { n: 'A1' }, { userId: a });
    await q.enqueue(t, { n: 'B1' }, { userId: b });
    const first = await q.claimNext('w1', [t]);
    await q.release(first!.id, 'w1');
    // Release also moves run_after to now; both users are still unserved, so B's older job is next.
    expect(await drain(t)).toEqual(['B1', 'A1']);
  });

  it('two claimers at once take different jobs', async () => {
    const t = type('race');
    await q.enqueue(t, { n: 'A1' }, { userId: a });
    await q.enqueue(t, { n: 'B1' }, { userId: b });
    const got = await Promise.all([q.claimNext('w1', [t]), q.claimNext('w2', [t])]);
    expect(new Set(got.map((j) => j?.id)).size).toBe(2);
  });

  it('the worker hands the job user to the handler', async () => {
    const t = type('ctx');
    const seen: unknown[] = [];
    const handlers = new Map([
      [
        t,
        async (_job: unknown, ctx: JobContext) => {
          seen.push(ctx.userId);
        },
      ],
    ]);
    const worker = createJobWorker({ queue: q, paused: async () => false, handlers });
    await q.enqueue(t, {}, { userId: a });
    expect(await worker.tick()).toBe('ran');
    await q.enqueue(t, {});
    expect(await worker.tick()).toBe('ran');
    expect(seen).toEqual([a, null]);
  });
});

describe.skipIf(!run)('queued jobs cap per user', () => {
  it('defaults to 200', () => {
    expect(MAX_QUEUED_PER_USER).toBe(200);
  });

  it('refuses a user over the cap, but not other users, system jobs or a dedupe hit', async () => {
    const t = type('cap');
    const opts = { userId: a, maxQueued: 2 };
    const first = await q.enqueue(t, {}, { ...opts, dedupeKey: `${RUN}-d` });
    await q.enqueue(t, {}, opts);
    await expect(q.enqueue(t, {}, opts)).rejects.toThrow(JobQueueFullError);
    expect(await q.enqueue(t, {}, { ...opts, dedupeKey: `${RUN}-d` })).toEqual({
      id: first.id,
      created: false,
    });
    expect((await q.enqueue(t, {}, { userId: b, maxQueued: 2 })).created).toBe(true);
    expect((await q.enqueue(t, {}, { maxQueued: 0 })).created).toBe(true);
    // Running and finished jobs do not count.
    const claimed = await q.claimNext('w1', [t]);
    expect(claimed?.userId).toBe(a);
    expect((await q.enqueue(t, {}, opts)).created).toBe(true);
  });
});
