// @vitest-environment node
// A repair or an undo that hits a taken session number reports a conflict, not a raw database error.
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { applyRepair, RepairConflictError, undoRepair } from './repair-apply';
import { NEW_SESSION, type RepairOp } from './repair-ops';
import { SESSIONS_NUMBER_UNIQUE } from './unique';

const PROJECT = '00000000-0000-4000-8000-000000000001';
const REPAIR = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-000000000003';
const lecture1 = { id: SESSION, kind: 'lecture' as const, label: 'Lecture 1' };
const dbError = (code: string, constraint_name?: string) =>
  new Error('query failed', { cause: { code, constraint_name } });
const taken = () => dbError('23505', SESSIONS_NUMBER_UNIQUE);

/** A database whose `execute` calls answer in order; an Error in the list rejects. */
function fakeDb(...answers: (unknown[] | Error)[]): Db {
  const execute = vi.fn(async () => {
    const next = answers.shift() ?? [];
    if (next instanceof Error) throw next;
    return next;
  });
  const tx = { execute, transaction: <T>(cb: (t: unknown) => Promise<T>): Promise<T> => cb(tx) };
  return tx as unknown as Db;
}

/** The lock, the clock and the stored history row that every undo reads first. */
const undoing = (inverse: RepairOp, ...answers: (unknown[] | Error)[]) =>
  undoRepair(
    fakeDb(
      [],
      [{ at: '2026-01-01 00:00:00+00' }],
      [{ inverse: [inverse], undone_at: null, newer: false }],
      ...answers,
    ),
    PROJECT,
    REPAIR,
  ).catch((e) => e);

const renumberBack: RepairOp = { op: 'renumberSession', restore: true, session: lecture1, from: 5, to: 1 };
const restore: RepairOp = {
  op: 'restoreSession',
  snapshot: {
    id: SESSION,
    kind: 'lecture',
    number: 1,
    title: '',
    date: null,
    createdAt: '2026-01-01 00:00:00+00',
    updatedAt: '2026-01-01 00:00:00+00',
  },
};

describe('a taken number during a repair', () => {
  it('refuses to undo a renumber', async () => {
    const err = await undoing(renumberBack, [{ u: 'x' }], taken());
    expect(err).toBeInstanceOf(RepairConflictError);
    expect(err).toMatchObject({
      code: 'conflict',
      message: 'Lecture 1 changed after the repair, or number 1 is taken.',
    });
  });

  it('refuses to restore a merged session', async () => {
    const err = await undoing(restore, taken());
    expect(err).toBeInstanceOf(RepairConflictError);
    expect(err).toMatchObject({
      code: 'conflict',
      message: 'Cannot restore Lecture 1: another Lecture 1 exists now.',
    });
  });

  it('refuses to apply a create', async () => {
    const create: RepairOp = {
      op: 'createSession',
      session: { ...lecture1, id: NEW_SESSION },
      number: 1,
      title: '',
    };
    const db = fakeDb([], [{ at: '2026-01-01 00:00:00+00' }], taken());
    const err = await applyRepair(db, PROJECT, {
      anomalyId: 'a',
      choice: { kind: 'attach' },
      ops: [create],
    }).catch((e) => e);
    expect(err).toBeInstanceOf(RepairConflictError);
    expect(err).toMatchObject({ code: 'conflict', message: 'Lecture 1 already exists now.' });
  });

  it('lets any other database error through', async () => {
    const other = dbError('23503');
    expect(await undoing(renumberBack, [{ u: 'x' }], other)).toBe(other);
  });
});
