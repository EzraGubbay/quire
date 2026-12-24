// @vitest-environment node
// Sessions that share a number. The unique index on (project_id, kind, number) refuses new ones, but a
// database may hold repairs made before it existed, and the checks and repairs for such rows must keep
// working. These tests seed duplicates, so they drop the index first and recreate it at the end. That is only
// safe when no other test file runs at the same time:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
// The file name deliberately falls outside the `db.integration` filter. If a run dies before the cleanup, the
// database is left without the index (the migrator will not recreate it). Remove the duplicate rows, then run:
//   CREATE UNIQUE INDEX sessions_project_kind_number_uq ON sessions USING btree (project_id, kind, number);
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import {
  assignments,
  documents,
  folders,
  lemidaFiles,
  notes,
  projects,
  sessionRepairs,
  sessions,
  tests,
} from '@/db/schema';
import { putSessionCompanion } from '@/lib/mcp/companion';
import { courseIntegritySummaries, loadIntegrityInputs, loadSessionIntegrity } from '@/lib/session-integrity';
import { loadRepairState } from '@/lib/session-repair';
import { planRepair } from './repair';
import { applyRepair, RepairConflictError, undoRepair } from './repair-apply';
import type { RepairChoice } from './repair-ops';
import { SESSIONS_NUMBER_UNIQUE } from './unique';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

beforeAll(async () => {
  if (!run) return;
  await db.execute(sql`DROP INDEX IF EXISTS ${sql.identifier(SESSIONS_NUMBER_UNIQUE)}`);
});

// Delete the duplicates first: a leftover one then fails this hook loudly instead of leaving the index off.
afterAll(async () => {
  if (!run) return;
  if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS ${sql.identifier(SESSIONS_NUMBER_UNIQUE)} ON sessions USING btree (project_id, kind, number)`,
  );
  await getSql().end();
});

async function newCourse(label: string) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `repair-apply-${RUN}-${label}`, name: `Repair apply ${label}`, kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
// Each fixture session gets its own whole-second createdAt: the loader reads dates with millisecond
// precision, so sessions inserted in the same millisecond would tie and "oldest" would be a coin flip.
let sessionClock = 0;
async function newSession(projectId: string, kind: 'lecture' | 'recitation', number: number, title: string) {
  const createdAt = new Date(Date.UTC(2026, 0, 1) + ++sessionClock * 1000);
  const [x] = await db.insert(sessions).values({ projectId, kind, number, title, createdAt }).returning();
  if (!x) throw new Error('no session');
  return x;
}
async function newDoc(projectId: string, title: string, extra: Partial<typeof documents.$inferInsert> = {}) {
  const [d] = await db
    .insert(documents)
    .values({ projectId, kind: 'pdf', title, ...extra })
    .returning();
  if (!d) throw new Error('no doc');
  return d;
}
async function newNote(projectId: string, title: string, body: string, sessionId: string | null) {
  const [n] = await db.insert(notes).values({ projectId, title, slug: title, body, sessionId }).returning();
  if (!n) throw new Error('no note');
  return n;
}
const makePlan = async (projectId: string, anomalyId: string, choice?: RepairChoice) =>
  planRepair(await loadRepairState(projectId), anomalyId, choice, 'tester');
const rowsOf = async (projectId: string) => ({
  sessions: (await db.select().from(sessions).where(eq(sessions.projectId, projectId))).sort((a, b) =>
    a.id.localeCompare(b.id),
  ),
  docs: (
    await db
      .select({ id: documents.id, s: documents.sessionId, t: documents.title })
      .from(documents)
      .where(eq(documents.projectId, projectId))
  ).sort((a, b) => a.id.localeCompare(b.id)),
  notes: (
    await db.select({ id: notes.id, s: notes.sessionId }).from(notes).where(eq(notes.projectId, projectId))
  ).sort((a, b) => a.id.localeCompare(b.id)),
});
const history = (projectId: string) =>
  db.select().from(sessionRepairs).where(eq(sessionRepairs.projectId, projectId));
const conflict = async (p: Promise<unknown>, code = 'conflict') => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RepairConflictError);
  expect((err as RepairConflictError).code).toBe(code);
  return err as RepairConflictError;
};

describe.skipIf(!run)('repairs of legacy duplicate sessions (serial)', () => {
  it('merges duplicate sessions and undoes it exactly', async () => {
    const p = await newCourse('merge');
    const a = await newSession(p.id, 'lecture', 1, 'Threads');
    const b = await newSession(p.id, 'lecture', 1, 'Locks');
    await newDoc(p.id, 'Lecture 1 — Threads', { originalName: 'Lecture 1 - Threads.pptx', sessionId: a.id });
    await newDoc(p.id, 'Lecture 1 — Locks', { originalName: 'Lecture 1 - Locks.pptx', sessionId: b.id });
    const emptyA = await newNote(p.id, 'a-empty', '', a.id);
    const textB = await newNote(p.id, 'b-text', 'real notes', b.id);
    const [t] = await db
      .insert(tests)
      .values({ projectId: p.id, kind: 'weekly', title: 'T', sessionIds: [b.id] })
      .returning();
    const before = await rowsOf(p.id);
    const reportBefore = await loadSessionIntegrity(p.id);

    const plan = await makePlan(p.id, 'duplicate_number:lecture:1');
    expect(plan.choice).toMatchObject({ kind: 'merge', keepId: a.id });
    const { repairId } = await applyRepair(db, p.id, plan);

    const after = await rowsOf(p.id);
    expect(after.sessions.map((x) => x.id)).toEqual([a.id]);
    expect(after.docs.every((d) => d.s === a.id)).toBe(true);
    expect(after.notes.find((n) => n.id === textB.id)?.s).toBe(a.id);
    expect(after.notes.find((n) => n.id === emptyA.id)?.s).toBeNull();
    const [tAfter] = await db
      .select()
      .from(tests)
      .where(eq(tests.id, t?.id ?? ''));
    expect(tAfter?.sessionIds).toEqual([b.id]);
    const rows = await history(p.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: repairId, actorLogin: 'tester', undoneAt: null });
    expect((await loadSessionIntegrity(p.id)).counts.duplicate_number).toBe(0);

    await undoRepair(db, p.id, repairId);
    const restored = await rowsOf(p.id);
    const strip = (r: typeof before) => ({
      ...r,
      sessions: r.sessions.map(({ updatedAt: _u, ...rest }) => rest),
    });
    expect(strip(restored)).toEqual(strip(before));
    expect(await loadSessionIntegrity(p.id)).toEqual(reportBefore);
    expect((await history(p.id))[0]?.undoneAt).not.toBeNull();
  });

  it('renumbers a duplicate and undo brings the duplicate back', async () => {
    const p = await newCourse('renum');
    const a = await newSession(p.id, 'lecture', 1, 'A');
    const b = await newSession(p.id, 'lecture', 1, 'B');
    await newDoc(p.id, 'a', { sessionId: a.id });
    await newDoc(p.id, 'b', { sessionId: b.id });
    const plan = await makePlan(p.id, 'duplicate_number:lecture:1', { kind: 'renumber' });
    const { repairId } = await applyRepair(db, p.id, plan);
    expect((await rowsOf(p.id)).sessions.map((x) => x.number).sort()).toEqual([1, 2]);
    await undoRepair(db, p.id, repairId);
    expect((await rowsOf(p.id)).sessions.map((x) => x.number)).toEqual([1, 1]);
  });

  it('rolls everything back when an operation conflicts mid-plan', async () => {
    const p = await newCourse('mid');
    const a = await newSession(p.id, 'lecture', 1, 'T');
    const b = await newSession(p.id, 'lecture', 1, 'U');
    await newDoc(p.id, 'a1', { sessionId: a.id });
    const b1 = await newDoc(p.id, 'b1', { sessionId: b.id });
    const b2 = await newDoc(p.id, 'b2', { sessionId: b.id });
    const plan = await makePlan(p.id, 'duplicate_number:lecture:1');
    await db.update(documents).set({ sessionId: null }).where(eq(documents.id, b2.id));
    const err = await conflict(applyRepair(db, p.id, plan));
    expect(err.opIndex).toBe(1);
    const [d1] = await db.select().from(documents).where(eq(documents.id, b1.id));
    expect(d1?.sessionId).toBe(b.id);
    expect(await history(p.id)).toEqual([]);
  });

  it('merges sessions with a 1500-character title and undoes it', async () => {
    const p = await newCourse('longtitle');
    const a = await newSession(p.id, 'lecture', 1, '');
    const long = 'x'.repeat(1500);
    const b = await newSession(p.id, 'lecture', 1, long);
    await newDoc(p.id, 'da', { sessionId: a.id });
    await newDoc(p.id, 'db', { sessionId: b.id });
    const { repairId } = await applyRepair(db, p.id, await makePlan(p.id, 'duplicate_number:lecture:1'));
    expect((await rowsOf(p.id)).sessions.map((x) => [x.id, x.title])).toEqual([[a.id, long]]);
    await undoRepair(db, p.id, repairId);
    const back = (await rowsOf(p.id)).sessions;
    expect(back.map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    expect(back.find((x) => x.id === b.id)?.title).toBe(long);
    expect(back.find((x) => x.id === a.id)?.title).toBe('');
  });

  it('chained repairs undo in order: the inverse restores updated_at', async () => {
    const p = await newCourse('chain');
    const a = await newSession(p.id, 'lecture', 1, 'A');
    const b = await newSession(p.id, 'lecture', 1, '');
    const c = await newSession(p.id, 'lecture', 2, 'Cc');
    await newDoc(p.id, 'da', { sessionId: a.id });
    await newDoc(p.id, 'db', { sessionId: b.id });
    await newDoc(p.id, 'dc', { sessionId: c.id });
    const one = await applyRepair(
      db,
      p.id,
      await makePlan(p.id, 'duplicate_number:lecture:1', { kind: 'renumber' }),
    );
    expect((await rowsOf(p.id)).sessions.find((x) => x.id === b.id)?.number).toBe(3);
    await db.update(sessions).set({ number: 3 }).where(eq(sessions.id, c.id));
    const two = await applyRepair(
      db,
      p.id,
      await makePlan(p.id, 'duplicate_number:lecture:3', { kind: 'merge', keepId: b.id }),
    );
    expect((await rowsOf(p.id)).sessions.find((x) => x.id === b.id)?.title).toBe('Cc');
    await undoRepair(db, p.id, two.repairId);
    await undoRepair(db, p.id, one.repairId);
    expect((await rowsOf(p.id)).sessions.find((x) => x.id === b.id)?.number).toBe(1);
  });
});

describe.skipIf(!run)('session integrity loader (serial)', () => {
  async function newCourse(label: string, status: 'active' | 'archived' = 'active') {
    const [p] = await db
      .insert(projects)
      .values({
        slug: `session-check-${RUN}-${label}`,
        name: `Session check ${label}`,
        kind: 'course',
        status,
      })
      .returning();
    if (!p) throw new Error('no project');
    projectIds.push(p.id);
    return p;
  }
  async function newSession(
    projectId: string,
    kind: 'lecture' | 'recitation',
    number: number,
    title: string,
  ) {
    const [s] = await db.insert(sessions).values({ projectId, kind, number, title }).returning();
    if (!s) throw new Error('no session');
    return s;
  }
  // Rows are ordered by id: without ORDER BY, Postgres may return them in a different order between the two reads.
  const snapshot = async (projectId: string) => ({
    sessions: await db
      .select()
      .from(sessions)
      .where(eq(sessions.projectId, projectId))
      .orderBy(asc(sessions.id)),
    documents: await db
      .select()
      .from(documents)
      .where(eq(documents.projectId, projectId))
      .orderBy(asc(documents.id)),
    notes: await db.select().from(notes).where(eq(notes.projectId, projectId)).orderBy(asc(notes.id)),
  });

  it('reports every seeded anomaly, skips the exclusions, and writes nothing', async () => {
    const A = await newCourse('a');
    const B = await newCourse('b');
    const C = await newCourse('c', 'archived');
    const pid = A.id;

    const l1 = await newSession(pid, 'lecture', 1, 'Threads');
    const l1b = await newSession(pid, 'lecture', 1, 'Locks');
    const l2 = await newSession(pid, 'lecture', 2, 'Memory');
    const l3 = await newSession(pid, 'lecture', 3, 'Sync');
    const l6 = await newSession(pid, 'lecture', 6, '');
    const l4 = await newSession(pid, 'lecture', 4, 'Paging');
    await newDoc(pid, 'Lecture 1 — Threads', { originalName: 'Lecture 1 - Threads.pptx', sessionId: l1.id });
    const b1 = await newDoc(pid, 'Lecture 3 — Sync', { sessionId: l2.id });
    await newDoc(pid, 'Lecture 4 — Paging', { originalName: 'Lecture 4 - Paging.pptx', sessionId: l4.id });
    const c2 = await newDoc(pid, 'Lecture 4 — Paging', {
      originalName: 'Lecture 4 - TLB.pptx',
      sessionId: l4.id,
    });
    await db
      .insert(notes)
      .values({ projectId: pid, title: 'n1', slug: 'n1', body: 'hello', sessionId: l3.id });
    await db
      .insert(notes)
      .values({ projectId: pid, title: 'n2', slug: 'n2', body: '  \n ', sessionId: l6.id });

    const e1 = await newDoc(pid, 'Course overview');
    const e2 = await newDoc(pid, 'Recitation 2 - Graphs');
    const e3 = await newDoc(pid, 'Lecture 9 - sheet');
    await newDoc(pid, 'Lecture 8 - exam', { examMeta: {} });
    const [practice] = await db
      .insert(folders)
      .values({ projectId: pid, name: 'Practice exams', builtin: 'practice_exams' })
      .returning();
    await newDoc(pid, 'Lecture 7 - midterm', { folderId: practice?.id });
    const e6 = await newDoc(pid, 'misc');
    await db.insert(assignments).values({ projectId: pid, title: 'hw', sheetDocumentId: e3.id });

    const lemida = (documentId: string, over: Partial<typeof lemidaFiles.$inferInsert>) =>
      db.insert(lemidaFiles).values({
        projectId: pid,
        fileName: 'f.pdf',
        sha256: randomUUID(),
        status: 'imported',
        placement: { documentId },
        ...over,
      });
    await lemida(e1.id, { detectedKind: 'lecture', sectionTitle: 'הרצאות' });
    await lemida(e2.id, { detectedKind: 'lecture', status: 'duplicate' });
    await lemida(e6.id, { detectedKind: 'lecture', correctedKind: 'homework' });

    const bs = await newSession(B.id, 'lecture', 1, 'Threads');
    await newDoc(B.id, 'Lecture 1 — Threads', { sessionId: bs.id });
    await newSession(C.id, 'lecture', 1, 'Threads');
    await newSession(C.id, 'lecture', 1, 'Threads');

    const before = await snapshot(pid);
    const report = await loadSessionIntegrity(pid);
    const ids = report.anomalies.map((a) => a.id).sort();
    expect(ids).toEqual(
      [
        'duplicate_number:lecture:1',
        `file_number_mismatch:${b1.id}`,
        `title_from_other_file:${b1.id}`,
        `title_from_other_file:${c2.id}`,
        `unnumbered_deck:${e1.id}`,
        `unnumbered_deck:${e2.id}`,
        `empty_session:${l1b.id}`,
        `empty_session:${l6.id}`,
      ].sort(),
    );
    expect(report.anomalies.find((a) => a.id === `title_from_other_file:${b1.id}`)).toMatchObject({
      sources: [{ displayTitle: 'Lecture 3 — Sync' }],
    });

    expect((await loadSessionIntegrity(B.id)).anomalies).toEqual([]);
    expect((await loadIntegrityInputs([])).size).toBe(0);

    const summaries = await courseIntegritySummaries();
    const a = summaries.find((s) => s.projectId === A.id);
    const b = summaries.find((s) => s.projectId === B.id);
    const c = summaries.find((s) => s.projectId === C.id);
    expect(a).toMatchObject({ problems: 6, duplicates: 1, notices: 2, archived: false });
    expect(a?.href).toBe(`/c/${A.slug}/settings#session-check`);
    expect(b).toMatchObject({ problems: 0, notices: 0, duplicates: 0 });
    expect(c).toMatchObject({ archived: true, duplicates: 1 });

    expect(await snapshot(pid)).toEqual(before);
  });
});

describe.skipIf(!run)('session companion tools on a legacy duplicate (serial)', () => {
  it('refuses to pick between two sessions with the same number', async () => {
    const p = await newCourse('companion-dup');
    await newSession(p.id, 'recitation', 1, 'Warm-up');
    await newSession(p.id, 'recitation', 1, 'Warm-up copy');
    await expect(
      putSessionCompanion({ course: p.slug, session: { kind: 'recitation', number: 1 }, recordingUrl: null }),
    ).rejects.toThrow(
      `Course "${p.slug}" has 2 recitations numbered 1. Fix the duplicate with the session check in the course settings, then call again.`,
    );
  });
});
