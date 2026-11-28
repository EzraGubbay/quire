import { describe, expect, it } from 'vitest';
import {
  NEW_SESSION,
  planDigest,
  type RepairChoice,
  type RepairOp,
  repairChoiceSchema,
  repairOpSchema,
} from './repair-ops';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const D = '33333333-3333-4333-8333-333333333333';
const ptr = (id: string) => ({ id, kind: 'lecture' as const, label: 'Lecture 1' });

const OPS: RepairOp[] = [
  { op: 'moveDoc', docId: D, docName: 'a.pptx', from: ptr(A), to: ptr(NEW_SESSION) },
  { op: 'moveNote', noteId: D, noteTitle: 'n', from: ptr(A), to: null },
  { op: 'retitleDoc', docId: D, docName: 'a.pptx', from: 'x', to: 'y' },
  { op: 'createSession', session: ptr(NEW_SESSION), number: 3, title: 'T' },
  { op: 'renumberSession', session: ptr(A), from: 1, to: 2 },
  { op: 'renumberSession', session: ptr(A), from: 2, to: 1, restore: true },
  { op: 'retitleSession', session: ptr(A), from: '', to: 'T' },
  { op: 'deleteSession', session: ptr(B), number: 1, title: '' },
  {
    op: 'restoreSession',
    snapshot: {
      id: B,
      kind: 'recitation',
      number: 1,
      title: '',
      date: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  },
];

const CHOICES: RepairChoice[] = [
  { kind: 'merge' },
  { kind: 'merge', keepId: A },
  { kind: 'renumber', sessionId: A, number: 7 },
  { kind: 'move_to_named' },
  { kind: 'renumber_session' },
  { kind: 'detach' },
  { kind: 'retitle_from_file' },
  { kind: 'retitle_to_session' },
  { kind: 'move_to_source' },
  { kind: 'attach', sessionId: A },
  { kind: 'delete' },
];

describe('repair op schemas', () => {
  it.each(OPS)('round-trips op %#', (op) => {
    expect(repairOpSchema.parse(JSON.parse(JSON.stringify(op)))).toEqual(op);
  });

  it.each(CHOICES)('round-trips choice %#', (choice) => {
    expect(repairChoiceSchema.parse(JSON.parse(JSON.stringify(choice)))).toEqual(choice);
  });

  it('rejects a non-uuid id, but accepts new:1 where a plan may create a session', () => {
    expect(repairOpSchema.safeParse({ ...OPS[0], docId: 'nope' }).success).toBe(false);
    expect(repairOpSchema.safeParse({ ...OPS[0], from: ptr('nope') }).success).toBe(false);
    expect(repairOpSchema.safeParse(OPS[0]).success).toBe(true);
    // Only a plan creates the placeholder session; a renumber or delete names a real row.
    expect(repairOpSchema.safeParse({ ...OPS[4], session: ptr(NEW_SESSION) }).success).toBe(false);
    expect(repairOpSchema.safeParse({ ...OPS[7], session: ptr(NEW_SESSION) }).success).toBe(false);
  });

  it('rejects numbers outside the stored range (ops) or 0..999 (choices) and unknown ops or choices', () => {
    expect(repairOpSchema.safeParse({ ...OPS[4], to: 1000 }).success).toBe(true);
    expect(repairOpSchema.safeParse({ ...OPS[4], to: 2_147_483_648 }).success).toBe(false);
    expect(repairOpSchema.safeParse({ ...OPS[4], to: -1 }).success).toBe(false);
    expect(repairOpSchema.safeParse({ ...OPS[4], to: 1.5 }).success).toBe(false);
    expect(repairOpSchema.safeParse({ op: 'dropTable' }).success).toBe(false);
    expect(repairChoiceSchema.safeParse({ kind: 'renumber', number: 1000 }).success).toBe(false);
    expect(repairChoiceSchema.safeParse({ kind: 'merge', keepId: 'x' }).success).toBe(false);
    expect(repairChoiceSchema.safeParse({ kind: 'nuke' }).success).toBe(false);
  });
});

describe('planDigest', () => {
  it('is a stable 64-char hex, and sensitive to content and order', () => {
    const d = planDigest(OPS);
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(planDigest(structuredClone(OPS))).toBe(d);
    expect(planDigest([OPS[1] as RepairOp, OPS[0] as RepairOp])).not.toBe(
      planDigest([OPS[0] as RepairOp, OPS[1] as RepairOp]),
    );
    expect(planDigest([{ ...(OPS[2] as RepairOp), to: 'z' } as RepairOp])).not.toBe(
      planDigest([OPS[2] as RepairOp]),
    );
    expect(planDigest([])).toBe(planDigest([]));
  });
});
