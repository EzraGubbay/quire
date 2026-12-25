// @vitest-environment node
// Migration 0024 renumbers duplicate sessions before it builds the unique index. Each test rewinds sessions to
// the pre-migration indexes, seeds rows, runs the shipped SQL file statement by statement in one transaction
// (as drizzle does at boot), and rolls everything back. The index DDL locks the whole table, so this runs in
// the serial step, never beside other test files.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { asc, inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { SESSIONS_NUMBER_UNIQUE } from '@/core/sessions/unique';
import { db, getSql } from './client';
import { changeLog, projects, sessions } from './schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const statements = readFileSync(
  path.resolve(__dirname, '../../drizzle/0024_first_marvel_zombies.sql'),
  'utf8',
).split('--> statement-breakpoint');

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Seed = { kind: 'lecture' | 'recitation'; number: number; second: number; id?: string };
const stamp = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
const rollback = new Error('rollback');

/** Seeds one course per list, migrates, hands the transaction to `check`, then rolls back. */
async function migrated(courses: Seed[][], check: (tx: Tx, ids: string[][]) => Promise<void>) {
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`DROP INDEX ${sql.identifier(SESSIONS_NUMBER_UNIQUE)}`);
      await tx.execute(sql`CREATE INDEX sessions_project_idx ON sessions (project_id, kind, number)`);
      const ids: string[][] = [];
      for (const seeds of courses) {
        const slug = `dedupe-${randomUUID()}`;
        const [p] = await tx.insert(projects).values({ slug, name: slug, kind: 'course' }).returning();
        if (!p) throw new Error('no project');
        const rows = seeds.map((s) => ({
          id: s.id ?? randomUUID(),
          projectId: p.id,
          kind: s.kind,
          number: s.number,
          title: 'synthetic',
          createdAt: stamp(s.second),
          updatedAt: stamp(s.second),
        }));
        await tx.insert(sessions).values(rows);
        ids.push(rows.map((r) => r.id));
      }
      // Flush the seed rows' own deferred triggers, so only the migration's events are pending below.
      await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);
      await tx.delete(changeLog).where(inArray(changeLog.entityId, ids.flat()));
      for (const statement of statements) await tx.execute(sql.raw(statement));
      await check(tx, ids);
      throw rollback;
    })
    .catch((e: unknown) => {
      if (e !== rollback) throw e;
    });
}

/** The seeded sessions in seed order. */
async function read(tx: Tx, ids: string[]) {
  const rows = await tx.select().from(sessions).where(inArray(sessions.id, ids)).orderBy(asc(sessions.id));
  return ids.map((id) => rows.find((r) => r.id === id));
}
const logged = async (tx: Tx, ids: string[]) =>
  (
    await tx
      .select({ id: changeLog.entityId })
      .from(changeLog)
      .where(inArray(changeLog.entityId, ids))
      .orderBy(asc(changeLog.id))
  ).map((r) => r.id);
const indexNames = async (tx: Tx) =>
  (
    await tx.execute<{ indexname: string }>(
      sql`SELECT indexname FROM pg_indexes WHERE tablename = 'sessions' ORDER BY indexname`,
    )
  ).map((r) => r.indexname);

afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)('migration 0024 dedupes sessions (serial)', () => {
  it('moves newer duplicates to the next free number, oldest first, and builds the index', async () => {
    const [low, high] = [randomUUID(), randomUUID()].sort() as [string, string];
    const lecture = (number: number, second: number, id?: string): Seed => ({
      kind: 'lecture',
      number,
      second,
      id,
    });
    await migrated(
      [
        // The next number is taken.
        [lecture(1, 0), lecture(1, 1), lecture(2, 2)],
        // Three in one group, seeded out of age order; another kind may reuse the numbers.
        [lecture(1, 2), lecture(1, 0), lecture(1, 1), { kind: 'recitation', number: 2, second: 3 }],
        // Two groups, the first one's duplicate has to jump over the second.
        [lecture(1, 0), lecture(1, 1), lecture(2, 2), lecture(2, 3)],
        // Same createdAt: the lower id stays.
        [lecture(4, 0, high), lecture(4, 0, low)],
      ],
      async (tx, ids) => {
        const numbers = [];
        for (const course of ids) numbers.push((await read(tx, course)).map((r) => r?.number));
        expect(numbers).toEqual([
          [1, 3, 2],
          [3, 1, 2, 2],
          [1, 3, 2, 4],
          [5, 4],
        ]);

        const [oldest, moved] = await read(tx, ids[0] as string[]);
        expect(oldest?.updatedAt).toEqual(stamp(0));
        expect(moved?.updatedAt.getTime()).toBeGreaterThan(stamp(1).getTime());
        expect(moved).toMatchObject({ title: 'synthetic', createdAt: stamp(1) });
        // The change feed learns about the renumbered row and only that row.
        expect(await logged(tx, ids[0] as string[])).toEqual([(ids[0] as string[])[1]]);

        expect(await indexNames(tx)).toContain(SESSIONS_NUMBER_UNIQUE);
        expect(await indexNames(tx)).not.toContain('sessions_project_idx');
      },
    );
  });

  it('leaves a database without duplicates untouched', async () => {
    await migrated(
      [
        [
          { kind: 'lecture', number: 1, second: 0 },
          { kind: 'lecture', number: 3, second: 1 },
          { kind: 'recitation', number: 1, second: 2 },
        ],
      ],
      async (tx, ids) => {
        const rows = await read(tx, ids[0] as string[]);
        expect(rows.map((r) => [r?.number, r?.updatedAt])).toEqual([
          [1, stamp(0)],
          [3, stamp(1)],
          [1, stamp(2)],
        ]);
        expect(await logged(tx, ids[0] as string[])).toEqual([]);
        expect(await indexNames(tx)).toContain(SESSIONS_NUMBER_UNIQUE);
      },
    );
  });
});
