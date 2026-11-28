// @vitest-environment node
// The session repair loaders against a real, migrated Postgres. Opt-in, like the other db.integration tests:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run session-repair.db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { planRepair } from '@/core/sessions/repair';
import { applyRepair } from '@/core/sessions/repair-apply';
import { db, getSql } from '@/db/client';
import { notes, projects, sessions } from '@/db/schema';
import { listSessionRepairs, loadRepairState } from './session-repair';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

describe.skipIf(!run)('session repair loaders (integration)', () => {
  afterAll(async () => {
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    await getSql().end();
  });

  const course = async (label: string) => {
    const [p] = await db
      .insert(projects)
      .values({ slug: `repair-load-${RUN}-${label}`, name: `Repair load ${label}`, kind: 'course' })
      .returning();
    if (!p) throw new Error('no project');
    projectIds.push(p.id);
    return p;
  };

  it('derives hasText from the note body, and session text flags from the same rows', async () => {
    const p = await course('state');
    const [s1, s2, s3] = await db
      .insert(sessions)
      .values([1, 2, 3].map((n) => ({ projectId: p.id, kind: 'lecture' as const, number: n, title: '' })))
      .returning();
    if (!s1 || !s2 || !s3) throw new Error('no sessions');
    await db.insert(notes).values([
      { projectId: p.id, title: 'real', slug: 'real', body: ' x ', sessionId: s1.id },
      { projectId: p.id, title: 'blank', slug: 'blank', body: ' \n\t ', sessionId: s2.id },
      { projectId: p.id, title: 'loose', slug: 'loose', body: 'text', sessionId: null },
    ]);
    const state = await loadRepairState(p.id);
    expect(state.notes.map((n) => [n.title, n.hasText]).sort()).toEqual([
      ['blank', false],
      ['real', true],
    ]);
    const flags = Object.fromEntries(state.sessions.map((s) => [s.number, s.hasNoteText]));
    expect(flags).toEqual({ 1: true, 2: false, 3: false });
  });

  it('lists repairs newest first with canUndo only on the newest active one', async () => {
    const p = await course('history');
    const a = await db
      .insert(sessions)
      .values({ projectId: p.id, kind: 'lecture', number: 1, title: '' })
      .returning();
    const b = await db
      .insert(sessions)
      .values({ projectId: p.id, kind: 'lecture', number: 2, title: '' })
      .returning();
    const apply = async (id: string) =>
      applyRepair(
        db,
        p.id,
        planRepair(await loadRepairState(p.id), `empty_session:${id}`, undefined, 'tester'),
      );
    const first = await apply(a[0]?.id ?? '');
    const second = await apply(b[0]?.id ?? '');
    const list = await listSessionRepairs(p.id);
    expect(list.map((r) => r.id)).toEqual([second.repairId, first.repairId]);
    expect(list.map((r) => r.canUndo)).toEqual([true, false]);
    expect(list[0]?.actorLogin).toBe('tester');
    expect(await listSessionRepairs(p.id, 1)).toHaveLength(1);
  });
});
