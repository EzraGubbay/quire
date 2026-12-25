// @vitest-environment node
// The session companion tools' logic against a real, migrated Postgres. Opt-in, like the other db.integration
// tests:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade).
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
let tmp = '';
if (run) {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-mcp-companion-'));
  process.env.FILES_DIR = tmp;
}

describe.skipIf(!run)('MCP session companion tools (integration)', () => {
  let slug = '';
  let lectureId = '';
  let ownDoc = '';
  const chapters = [
    { start: 300, end: 600, label: 'proof', action: 'try-first', summary: 'Second part' },
    { start: 0, end: 300, label: 'recap', action: 'skip', summary: 'First part' },
  ] as const;

  beforeAll(async () => {
    const { createCourse } = await import('@/lib/projects');
    const { createSession } = await import('@/lib/sessions');
    const { createMarkdownDocument } = await import('@/lib/documents');
    const mk = (name: string) =>
      createCourse({
        name: `${name} ${RUN}`,
        description: '',
        type: 'mixed',
        code: 'X1',
        semester: '2026A',
        links: [],
      });
    const course = await mk('Companion IT');
    projectIds.push(course.id);
    slug = course.slug;
    lectureId = (await createSession(course.id, { kind: 'lecture', number: 1, title: 'Intro' })).id;
    ownDoc = (await createMarkdownDocument(course.id, 'Summary', '# Summary\n', null)).id;
  });
  afterAll(async () => {
    const { db, getSql } = await import('@/db/client');
    const { projects } = await import('@/db/schema');
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    await rm(tmp, { recursive: true, force: true });
    await getSql().end();
  });

  const count = async () => {
    const { db } = await import('@/db/client');
    const { sessionCompanions } = await import('@/db/schema');
    return (await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, lectureId)))
      .length;
  };
  const args = () => ({ course: slug, session: { kind: 'lecture', number: 1 } as const });

  it('a put then a get returns the stored state, chapters sorted, marks untouched', async () => {
    const { putSessionCompanion, getSessionCompanion } = await import('./companion');
    expect(await count()).toBe(0);
    const put = await putSessionCompanion({
      ...args(),
      recordingUrl: 'https://video.example.com/lecture-1',
      chapters: chapters.map((c) => ({
        ...c,
        refs: c.start === 0 ? [{ fileId: ownDoc, page: 3 }] : undefined,
      })),
    });
    expect(put.changed).toEqual(['recordingUrl', 'chapters']);
    const got = await getSessionCompanion(args());
    expect(got.recordingUrl).toBe('https://video.example.com/lecture-1');
    expect(got.chapters.map((c) => c.start)).toEqual([0, 300]);
    expect(got.chapters[0]?.refs).toEqual([{ fileId: ownDoc, page: 3 }]);
    expect(got.marks).toEqual([]);
    expect(got.session).toMatchObject({ kind: 'lecture', number: 1, title: 'Intro' });
  });
});
