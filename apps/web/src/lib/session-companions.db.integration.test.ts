// @vitest-environment node
// A session's recording companion against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run session-companions.db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, sessionCompanions, sessions } from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

afterAll(async () => {
  if (!run) return;
  for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
  await getSql().end();
});

async function newCourse(tag: string) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `companion-${tag}-${RUN}`, name: `Companion ${tag}`, kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}

async function newSession(projectId: string, number = 1) {
  const [s] = await db.insert(sessions).values({ projectId, kind: 'lecture', number, title: '' }).returning();
  if (!s) throw new Error('no session');
  return s;
}

describe.skipIf(!run)('session_companions table (integration)', () => {
  it('a bare insert gets empty lists and a null actor', async () => {
    const p = await newCourse('defaults');
    const s = await newSession(p.id);
    const [row] = await db.insert(sessionCompanions).values({ sessionId: s.id }).returning();
    expect(row).toMatchObject({
      sessionId: s.id,
      recordingUrl: null,
      preQuestions: [],
      chapters: [],
      marks: [],
      actorLogin: null,
    });
  });

  it('refuses a non-https url, an over-long url and a non-array list', async () => {
    const p = await newCourse('checks');
    const s = await newSession(p.id);
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, recording_url) values (${s.id}::uuid, 'http://x')`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, recording_url) values (${s.id}::uuid, ${`https://x/${'a'.repeat(2048)}`})`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, pre_questions) values (${s.id}::uuid, '{}'::jsonb)`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, marks) values (${s.id}::uuid, '"x"'::jsonb)`,
      ),
    ).rejects.toThrow();
    expect(await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id))).toEqual(
      [],
    );
  });

  it('accepts an https url', async () => {
    const p = await newCourse('https');
    const s = await newSession(p.id);
    const [row] = await db
      .insert(sessionCompanions)
      .values({ sessionId: s.id, recordingUrl: 'https://video.example.com/x' })
      .returning();
    expect(row?.recordingUrl).toBe('https://video.example.com/x');
  });

  it('is deleted with its session', async () => {
    const p = await newCourse('del-session');
    const s = await newSession(p.id);
    await db.insert(sessionCompanions).values({ sessionId: s.id });
    await db.delete(sessions).where(eq(sessions.id, s.id));
    expect(await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id))).toEqual(
      [],
    );
  });

  it('is deleted with its course', async () => {
    const p = await newCourse('del-project');
    const s = await newSession(p.id);
    await db.insert(sessionCompanions).values({ sessionId: s.id });
    await db.delete(projects).where(eq(projects.id, p.id));
    expect(await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id))).toEqual(
      [],
    );
  });
});
