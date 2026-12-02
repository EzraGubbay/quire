// @vitest-environment node
// Triweekly input honours the learned-through marker, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 AI_MOCK=1 DATABASE_URL=postgres://... pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique projects (children cascade). No writes to the shared settings row.
import { randomUUID } from 'node:crypto';
import type { ProjectMeta } from '@quire/shared';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { notes, projects, sessions } from '@/db/schema';
import { buildTestInput, estimateTest } from './tests';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newCourse(meta: Partial<ProjectMeta>) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `tri-${RUN}-${projectIds.length}`, name: 'Tri', kind: 'course', meta })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [l1, l2] = await db
    .insert(sessions)
    .values([
      { projectId: p.id, kind: 'lecture', number: 1, title: 'One' },
      { projectId: p.id, kind: 'lecture', number: 2, title: 'Two' },
    ])
    .returning();
  if (!l1 || !l2) throw new Error('no sessions');
  const note = (title: string, body: string, sessionId: string | null) => ({
    projectId: p.id,
    title,
    slug: `${title}-${RUN}`,
    body,
    sessionId,
  });
  await db
    .insert(notes)
    .values([
      note('a', `ALPHA-${RUN}`, l1.id),
      note('b', `BETA-${RUN}`, l2.id),
      note('c', `GAMMA-${RUN}`, null),
    ]);
  return p;
}

describe.skipIf(!run)('triweekly learned gate (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('with a marker, covers only learned sessions and drops session-less notes', async () => {
    const p = await newCourse({ learnedThrough: { lecture: 1, recitation: null } });
    const { user } = await buildTestInput(p.id, { kind: 'triweekly', sessionIds: [] });
    expect(user).toContain(`ALPHA-${RUN}`);
    expect(user).not.toContain(`BETA-${RUN}`);
    expect(user).not.toContain(`GAMMA-${RUN}`);
    expect(user).toContain('lecture 1');
    expect(user).not.toContain('lecture 2');
  });

  it('without a marker, keeps the whole course', async () => {
    const p = await newCourse({});
    const { user } = await buildTestInput(p.id, { kind: 'triweekly', sessionIds: [] });
    expect(user).toContain(`ALPHA-${RUN}`);
    expect(user).toContain(`BETA-${RUN}`);
    expect(user).toContain(`GAMMA-${RUN}`);
  });

  it('refuses when a marker is set but no session is learned, at build and estimate', async () => {
    const p = await newCourse({ learnedThrough: { lecture: 0, recitation: null } });
    const msg = 'Mark at least one lecture or recitation as learned before a tri-weekly test.';
    await expect(buildTestInput(p.id, { kind: 'triweekly', sessionIds: [] })).rejects.toThrow(msg);
    await expect(estimateTest(p.id, { kind: 'triweekly', sessionIds: [] })).rejects.toThrow(msg);
  });

  it('leaves weekly tests alone', async () => {
    const p = await newCourse({ learnedThrough: { lecture: 0, recitation: null } });
    const l = (await db.select().from(sessions).where(eq(sessions.projectId, p.id))).find(
      (x) => x.number === 2,
    );
    if (!l) throw new Error('no session');
    const { user } = await buildTestInput(p.id, { kind: 'weekly', sessionIds: [l.id] });
    expect(user).toContain(`BETA-${RUN}`);
  });
});
