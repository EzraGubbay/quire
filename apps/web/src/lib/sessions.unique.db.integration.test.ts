// @vitest-environment node
// The unique index on sessions (project_id, kind, number) and how the app reports it, against a real, migrated
// Postgres. Opt-in, like the other db.integration tests:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run sessions.unique.db.integration
// Every row belongs to run-unique projects and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { isSessionNumberConflict } from '@/core/sessions/unique';
import { db, getSql } from '@/db/client';
import { projects, sessions } from '@/db/schema';
import { createSession, SessionNumberTakenError, updateSession } from './sessions';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newCourse(label: string) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `unique-number-${RUN}-${label}`, name: `Unique number ${label}`, kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
const rowById = async (id: string) => (await db.select().from(sessions).where(eq(sessions.id, id)))[0];

describe.skipIf(!run)('unique session numbers (integration)', () => {
  afterAll(async () => {
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    await getSql().end();
  });

  it('refuses a second row with the same course, kind and number', async () => {
    const p = await newCourse('raw');
    const row = { projectId: p.id, kind: 'lecture' as const, number: 3, title: '' };
    await db.insert(sessions).values(row);
    const err = await db
      .insert(sessions)
      .values(row)
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isSessionNumberConflict(err)).toBe(true);
  });

  it('allows the same number for another kind or another course', async () => {
    const p = await newCourse('kinds');
    const q = await newCourse('other');
    await createSession(p.id, { kind: 'lecture', number: 3, title: '' });
    await expect(createSession(p.id, { kind: 'recitation', number: 3, title: '' })).resolves.toMatchObject({
      number: 3,
    });
    await expect(createSession(q.id, { kind: 'lecture', number: 3, title: '' })).resolves.toMatchObject({
      number: 3,
    });
  });

  it('names the clash when an asked-for number is taken', async () => {
    const p = await newCourse('explicit');
    await createSession(p.id, { kind: 'lecture', number: 3, title: '' });
    const err = await createSession(p.id, { kind: 'lecture', number: 3, title: '' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionNumberTakenError);
    expect((err as SessionNumberTakenError).message).toBe('Lecture 3 already exists.');
  });

  it('gives concurrent auto-numbered creates distinct numbers', async () => {
    const p = await newCourse('concurrent');
    const made = await Promise.all([1, 2, 3].map(() => createSession(p.id, { kind: 'lecture', title: '' })));
    expect(made.map((s) => s.number).sort()).toEqual([1, 2, 3]);
  });

  it('refuses an edit onto a taken number and leaves the row alone', async () => {
    const p = await newCourse('edit');
    await createSession(p.id, { kind: 'lecture', number: 1, title: '' });
    const second = await createSession(p.id, { kind: 'lecture', number: 2, title: 'Two' });
    const before = await rowById(second.id);
    await expect(updateSession(p.id, second.id, { number: 1, title: 'Moved' })).rejects.toThrow(
      new SessionNumberTakenError('lecture', 1),
    );
    expect(await rowById(second.id)).toEqual(before);
  });
});
