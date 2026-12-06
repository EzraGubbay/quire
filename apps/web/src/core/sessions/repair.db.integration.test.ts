// @vitest-environment node
// The session_repairs table against a real, migrated Postgres. Opt-in, like the other db.integration tests:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run sessions/repair.db.integration
// Every row belongs to a run-unique project and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, notes, projects, sessionCompanions, sessionRepairs, sessions, tests } from '@/db/schema';
import { loadSessionIntegrity } from '@/lib/session-integrity';
import { loadRepairState } from '@/lib/session-repair';
import { updateSession } from '@/lib/sessions';
import { planRepair } from './repair';
import { applyRepair, RepairConflictError, undoRepair } from './repair-apply';
import type { RepairChoice, RepairOp } from './repair-ops';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

afterAll(async () => {
  if (!run) return;
  for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
  await getSql().end();
});

describe.skipIf(!run)('session_repairs table (integration)', () => {
  it('has the expected columns and index', async () => {
    const cols = await db.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'session_repairs' order by column_name`,
    );
    expect(cols.map((c) => c.column_name)).toEqual(
      [
        'actor_login',
        'anomaly_id',
        'applied_at',
        'choice',
        'created_at',
        'id',
        'inverse',
        'ops',
        'project_id',
        'undone_at',
      ].sort(),
    );
    const idx = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where tablename = 'session_repairs'`,
    );
    expect(idx.map((i) => i.indexname)).toContain('session_repairs_project_idx');
  });

  it('cascades with the project and allows a null actor', async () => {
    const [p] = await db
      .insert(projects)
      .values({ slug: `repair-shape-${RUN}`, name: 'Repair shape', kind: 'course' })
      .returning();
    if (!p) throw new Error('no project');
    projectIds.push(p.id);
    await db.insert(sessionRepairs).values({
      projectId: p.id,
      anomalyId: 'empty_session:x',
      choice: { kind: 'delete' },
      ops: [],
      inverse: [],
    });
    const [row] = await db.select().from(sessionRepairs).where(eq(sessionRepairs.projectId, p.id));
    expect(row?.actorLogin).toBeNull();
    await db.delete(projects).where(eq(projects.id, p.id));
    expect(await db.select().from(sessionRepairs).where(eq(sessionRepairs.projectId, p.id))).toEqual([]);
  });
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

/** Lecture 2 holds two decks, one of which is named "Lecture 3": the repair creates Lecture 3 for it. */
async function moveWithCreateScenario(label: string) {
  const p = await newCourse(label);
  const l2 = await newSession(p.id, 'lecture', 2, '');
  const stray = await newDoc(p.id, 'Lecture 3 — X', { originalName: 'Lecture 3 - X.pptx', sessionId: l2.id });
  await newDoc(p.id, 'Lecture 2 — Y', { originalName: 'Lecture 2 - Y.pptx', sessionId: l2.id });
  return { p, l2, stray, anomalyId: `file_number_mismatch:${stray.id}` };
}

describe.skipIf(!run)('applyRepair and undoRepair (integration)', () => {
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

  it('moves a deck into a created session and undoes it', async () => {
    const { p, l2, stray, anomalyId } = await moveWithCreateScenario('move');
    const before = await rowsOf(p.id);
    const plan = await makePlan(p.id, anomalyId);
    expect(plan.choice.kind).toBe('move_to_named');
    const { repairId, ops } = await applyRepair(db, p.id, plan);
    const created = ops.find((o) => o.op === 'createSession');
    expect(created?.op === 'createSession' && created.session.id).not.toBe('new:1');
    const mid = await rowsOf(p.id);
    expect(mid.sessions).toHaveLength(2);
    expect(mid.docs.find((d) => d.id === stray.id)?.s).not.toBe(l2.id);
    await undoRepair(db, p.id, repairId);
    expect(await rowsOf(p.id)).toMatchObject({ docs: before.docs, notes: before.notes });
    expect((await rowsOf(p.id)).sessions.map((x) => x.id)).toEqual([l2.id]);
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

  it('renumbers a lone mismatched session and undoes it', async () => {
    const p = await newCourse('renum2');
    const s = await newSession(p.id, 'lecture', 2, '');
    const d = await newDoc(p.id, 'Lecture 5 — X', { originalName: 'Lecture 5 - X.pptx', sessionId: s.id });
    const plan = await makePlan(p.id, `file_number_mismatch:${d.id}`);
    expect(plan.choice.kind).toBe('renumber_session');
    const { repairId } = await applyRepair(db, p.id, plan);
    expect((await rowsOf(p.id)).sessions[0]?.number).toBe(5);
    await undoRepair(db, p.id, repairId);
    expect((await rowsOf(p.id)).sessions[0]?.number).toBe(2);
  });

  it('deletes an empty session, unlinks its empty note, and undo relinks it', async () => {
    const p = await newCourse('empty');
    const s = await newSession(p.id, 'lecture', 6, '');
    const n = await newNote(p.id, 'empty-note', '  ', s.id);
    const { repairId } = await applyRepair(db, p.id, await makePlan(p.id, `empty_session:${s.id}`));
    expect((await rowsOf(p.id)).sessions).toEqual([]);
    expect((await rowsOf(p.id)).notes.find((x) => x.id === n.id)?.s).toBeNull();
    await undoRepair(db, p.id, repairId);
    expect((await rowsOf(p.id)).sessions.map((x) => x.id)).toEqual([s.id]);
    expect((await rowsOf(p.id)).notes.find((x) => x.id === n.id)?.s).toBe(s.id);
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

  it('refuses to create a session that appeared after the plan', async () => {
    const { p, anomalyId } = await moveWithCreateScenario('race');
    const plan = await makePlan(p.id, anomalyId);
    await newSession(p.id, 'lecture', 3, 'Other');
    const err = await conflict(applyRepair(db, p.id, plan));
    expect(err.opIndex).toBe(0);
    expect((await rowsOf(p.id)).sessions.filter((x) => x.number === 3)).toHaveLength(1);
    expect(await history(p.id)).toEqual([]);
  });

  describe('undo refusals', () => {
    const refused = async (
      label: string,
      tamper: (c: { p: { id: string }; created: string; doc: string }) => Promise<void>,
    ) => {
      const { p, stray, anomalyId } = await moveWithCreateScenario(label);
      const { repairId, ops } = await applyRepair(db, p.id, await makePlan(p.id, anomalyId));
      const created = ops.find(
        (o): o is Extract<RepairOp, { op: 'createSession' }> => o.op === 'createSession',
      );
      await tamper({ p, created: created?.session.id ?? '', doc: stray.id });
      const before = await rowsOf(p.id);
      await conflict(undoRepair(db, p.id, repairId));
      expect(await rowsOf(p.id)).toEqual(before);
      expect((await history(p.id))[0]?.undoneAt).toBeNull();
    };

    it('(a) the deck moved after the repair', () =>
      refused('ua', async ({ doc }) => {
        await db.update(documents).set({ sessionId: null }).where(eq(documents.id, doc));
      }));
    it('(b) the created session was edited', () =>
      refused('ub', async ({ p, created }) => {
        await updateSession(p.id, created, { title: 'Renamed' });
      }));
    it('(c) a new deck was attached to the created session', () =>
      refused('uc', async ({ p, created }) => {
        await newDoc(p.id, 'late', { sessionId: created });
      }));

    it('(d) a newer repair must be undone first', async () => {
      const p = await newCourse('ud');
      const s1 = await newSession(p.id, 'lecture', 1, '');
      const s2 = await newSession(p.id, 'lecture', 2, '');
      const first = await applyRepair(db, p.id, await makePlan(p.id, `empty_session:${s1.id}`));
      const second = await applyRepair(db, p.id, await makePlan(p.id, `empty_session:${s2.id}`));
      await conflict(undoRepair(db, p.id, first.repairId), 'newer_repair');
      expect((await rowsOf(p.id)).sessions).toEqual([]);
      await undoRepair(db, p.id, second.repairId);
      await undoRepair(db, p.id, first.repairId);
      expect((await rowsOf(p.id)).sessions).toHaveLength(2);
    });

    it('(e) undoing twice is refused', async () => {
      const p = await newCourse('ue');
      const s = await newSession(p.id, 'lecture', 1, '');
      const { repairId } = await applyRepair(db, p.id, await makePlan(p.id, `empty_session:${s.id}`));
      await undoRepair(db, p.id, repairId);
      await conflict(undoRepair(db, p.id, repairId), 'already_undone');
    });
  });

  it('reading progress and note edits do not block undo', async () => {
    const { p, stray, anomalyId } = await moveWithCreateScenario('progress');
    const { repairId } = await applyRepair(db, p.id, await makePlan(p.id, anomalyId));
    await db.update(documents).set({ lastPage: 4, updatedAt: new Date() }).where(eq(documents.id, stray.id));
    await undoRepair(db, p.id, repairId);
    expect((await history(p.id))[0]?.undoneAt).not.toBeNull();
  });

  it('is scoped to the project: another course is never touched', async () => {
    const p1 = await newCourse('scope1');
    const p2 = await newCourse('scope2');
    const s1 = await newSession(p1.id, 'lecture', 1, '');
    const s2 = await newSession(p2.id, 'lecture', 1, '');
    const d1 = await newDoc(p1.id, 'one', { sessionId: s1.id });
    const d2 = await newDoc(p2.id, 'two', { sessionId: s2.id });
    const ptr = (id: string) => ({ id, kind: 'lecture' as const, label: 'Lecture 1' });
    const run = (ops: RepairOp[]) =>
      applyRepair(db, p1.id, { anomalyId: 'empty_session:x', choice: { kind: 'delete' }, ops });
    // A document of the other course, and a session of the other course.
    await conflict(run([{ op: 'moveDoc', docId: d2.id, docName: 'two', from: ptr(s2.id), to: null }]));
    await conflict(run([{ op: 'moveDoc', docId: d1.id, docName: 'one', from: ptr(s1.id), to: ptr(s2.id) }]));
    await conflict(run([{ op: 'deleteSession', session: ptr(s2.id), number: 1, title: '' }]));
    expect(await rowsOf(p2.id)).toMatchObject({ docs: [{ id: d2.id, s: s2.id }] });
    expect((await rowsOf(p1.id)).docs[0]?.s).toBe(s1.id);
  });
});

describe.skipIf(!run)('review fixes (integration)', () => {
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

  it('deletes an empty session numbered 1000 and undoes it', async () => {
    const p = await newCourse('n1000');
    const s = await newSession(p.id, 'lecture', 1000, '');
    const { repairId } = await applyRepair(db, p.id, await makePlan(p.id, `empty_session:${s.id}`));
    expect((await rowsOf(p.id)).sessions).toEqual([]);
    await undoRepair(db, p.id, repairId);
    expect((await rowsOf(p.id)).sessions.map((x) => x.number)).toEqual([1000]);
  });

  it('refuses cleanly when the stored ops would not parse', async () => {
    const p = await newCourse('badparse');
    const s = await newSession(p.id, 'lecture', 5, '');
    const plan = await makePlan(p.id, `empty_session:${s.id}`);
    const bad = plan.ops.map((o) => (o.op === 'deleteSession' ? { ...o, title: 'x'.repeat(100_001) } : o));
    await conflict(applyRepair(db, p.id, { ...plan, ops: bad as RepairOp[] }));
    expect((await rowsOf(p.id)).sessions).toHaveLength(1);
    expect(await history(p.id)).toEqual([]);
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

  it('refuses when a note gains text between the plan and the apply', async () => {
    const p = await newCourse('noteempty');
    const s = await newSession(p.id, 'lecture', 6, '');
    const n = await newNote(p.id, 'late', '', s.id);
    const plan = await makePlan(p.id, `empty_session:${s.id}`);
    await db.update(notes).set({ body: 'now has text' }).where(eq(notes.id, n.id));
    await conflict(applyRepair(db, p.id, plan));
    expect((await rowsOf(p.id)).notes[0]?.s).toBe(s.id);
    expect((await rowsOf(p.id)).sessions).toHaveLength(1);
  });

  it('never deletes an empty session that has a recording companion', async () => {
    const p = await newCourse('companion');
    const s = await newSession(p.id, 'lecture', 6, '');
    await db
      .insert(sessionCompanions)
      .values({ sessionId: s.id, recordingUrl: 'https://video.example.com/a' });
    const err = await conflict(applyRepair(db, p.id, await makePlan(p.id, `empty_session:${s.id}`)));
    expect(err.message).toMatch(/no longer empty/);
    expect((await rowsOf(p.id)).sessions.map((x) => x.id)).toEqual([s.id]);
    const kept = await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id));
    expect(kept.map((c) => c.recordingUrl)).toEqual(['https://video.example.com/a']);
  });

  it('stamps the repair after the lock, in lock order', async () => {
    const { p, stray, anomalyId } = await moveWithCreateScenario('lockorder');
    const plan = await makePlan(p.id, anomalyId);
    let waiting: Promise<{ repairId: string; ops: RepairOp[] }> | undefined;
    let released = '';
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`session_repairs:${p.id}`}, 0))`);
      waiting = applyRepair(db, p.id, plan);
      await new Promise((r) => setTimeout(r, 400));
      const [t] = await tx.execute<{ t: string }>(sql`SELECT clock_timestamp()::text AS t`);
      released = t?.t ?? '';
    });
    const { repairId, ops } = await (waiting as NonNullable<typeof waiting>);
    const [row] = await db.execute<{ ok: boolean; same: boolean }>(sql`
      SELECT r.applied_at >= ${released}::timestamptz AS ok,
             s.updated_at = r.applied_at AS same
      FROM session_repairs r, sessions s
      WHERE r.id = ${repairId}::uuid
        AND s.id = ${(ops.find((o) => o.op === 'createSession') as Extract<RepairOp, { op: 'createSession' }>).session.id}::uuid`);
    expect(row).toEqual({ ok: true, same: true });
    expect(stray.id).toBeTruthy();
  });
});
