import type { SessionKind } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import { sessionTitle } from '@/lib/sessions';
import type { IntegrityDocument } from './integrity';
import {
  displayTitleOf,
  KIND_LABEL,
  planRepair,
  type RepairNote,
  RepairPlanError,
  type RepairState,
  repairEffect,
  simulateRepair,
} from './repair';
import type { RepairOp } from './repair-ops';

let seq = 0;
const id = (): string => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const day = (n: number): Date => new Date(Date.UTC(2026, 0, n));

function sess(kind: SessionKind, number: number, title: string, age: number, hasNoteText = false) {
  return {
    id: id(),
    kind,
    number,
    title,
    displayTitle: displayTitleOf(kind, number, title),
    createdAt: day(age),
    hasNoteText,
  };
}
const doc = (
  title: string,
  sessionId: string | null,
  extra: Partial<IntegrityDocument> = {},
): IntegrityDocument => ({
  id: id(),
  kind: 'pdf',
  title,
  originalName: null,
  sessionId,
  ...extra,
});
const note = (title: string, sessionId: string, hasText: boolean, age = 1): RepairNote => ({
  id: id(),
  title,
  sessionId,
  hasText,
  createdAt: day(age),
});
const state = (s: Partial<RepairState>): RepairState => {
  const base = { sessions: [], documents: [], notes: [], ...s };
  const text = new Set(base.notes.filter((n) => n.hasText).map((n) => n.sessionId));
  return {
    ...base,
    sessions: base.sessions.map((x) => ({ ...x, hasNoteText: text.has(x.id) || x.hasNoteText })),
  };
};
const types = (ops: RepairOp[]) => ops.map((o) => o.op);
const err = (fn: () => unknown): RepairPlanError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RepairPlanError) return e;
    throw e;
  }
  throw new Error('expected RepairPlanError');
};

describe('labels', () => {
  it('match lib/sessions', () => {
    for (const kind of ['lecture', 'recitation'] as const) {
      expect(KIND_LABEL[kind]).toBe(sessionTitle({ kind, number: 1, title: '' }).split(' ')[0]);
      expect(displayTitleOf(kind, 3, 'SIMD')).toBe(sessionTitle({ kind, number: 3, title: 'SIMD' }));
      expect(displayTitleOf(kind, 3, '')).toBe(sessionTitle({ kind, number: 3, title: '' }));
    }
  });
});

describe('planRepair: duplicate_number', () => {
  it('merges two sessions into the oldest by default', () => {
    const a = sess('lecture', 1, 'Locks', 1);
    const b = sess('lecture', 1, 'Locks', 2);
    const s = state({ sessions: [a, b], documents: [doc('z', b.id), doc('a', b.id), doc('k', a.id)] });
    const plan = planRepair(s, 'duplicate_number:lecture:1');
    expect(plan.choice).toEqual({ kind: 'merge', keepId: a.id });
    expect(plan.options.map((o) => o.choice.kind)).toEqual(['merge', 'renumber']);
    expect(plan.options[0]?.isDefault).toBe(true);
    expect(types(plan.ops)).toEqual(['moveDoc', 'moveDoc', 'deleteSession']);
    expect(plan.ops.map((o) => (o.op === 'moveDoc' ? o.docName : ''))).toEqual(['a', 'z', '']);
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.actor).toBeNull();
    expect(repairEffect(s, plan)).toEqual({ resolved: true, introduced: [] });
  });

  it('carries the actor through', () => {
    const s = state({ sessions: [sess('lecture', 1, '', 1), sess('lecture', 1, '', 2)] });
    expect(planRepair(s, 'duplicate_number:lecture:1', undefined, 'sam').actor).toBe('sam');
  });

  it('merges three members and keeps the chosen newer one', () => {
    const [a, b, c] = [
      sess('lecture', 2, '', 1),
      sess('lecture', 2, '', 2),
      sess('lecture', 2, '', 3),
    ] as const;
    const s = state({ sessions: [a, b, c], documents: [doc('d', a.id)] });
    const three = planRepair(s, 'duplicate_number:lecture:2');
    expect(types(three.ops)).toEqual(['deleteSession', 'deleteSession']);
    const keepNewer = planRepair(s, 'duplicate_number:lecture:2', { kind: 'merge', keepId: c.id });
    expect(types(keepNewer.ops)).toEqual(['moveDoc', 'deleteSession', 'deleteSession']);
    expect(keepNewer.ops.filter((o) => o.op === 'deleteSession').map((o) => o.session.id)).toEqual([
      a.id,
      b.id,
    ]);
    expect(repairEffect(s, keepNewer).resolved).toBe(true);
    expect(err(() => planRepair(s, 'duplicate_number:lecture:2', { kind: 'merge', keepId: id() })).code).toBe(
      'choice_not_available',
    );
  });

  it('adopts the title of a dropped session when the kept one has none', () => {
    const a = sess('lecture', 1, '', 1);
    const b = sess('lecture', 1, 'Threads', 2);
    const plan = planRepair(state({ sessions: [a, b] }), 'duplicate_number:lecture:1');
    expect(types(plan.ops)).toEqual(['retitleSession', 'deleteSession']);
    expect(plan.ops[0]).toMatchObject({ op: 'retitleSession', from: '', to: 'Threads' });
  });

  describe('note rule', () => {
    const mk = (keepText: boolean, dropText: boolean) => {
      const a = sess('lecture', 1, '', 1);
      const b = sess('lecture', 1, '', 2);
      const kn = note('keep note', a.id, keepText, 1);
      const dn = note('drop note', b.id, dropText, 2);
      return { a, b, kn, dn, s: state({ sessions: [a, b], notes: [kn, dn] }) };
    };
    it('(a) drop has text, keep is empty: the empty note is unlinked, the real one moves', () => {
      const { a, kn, dn, s } = mk(false, true);
      const plan = planRepair(s, 'duplicate_number:lecture:1');
      expect(plan.ops.filter((o) => o.op === 'moveNote')).toEqual([
        expect.objectContaining({ noteId: kn.id, to: null }),
        expect.objectContaining({ noteId: dn.id, to: expect.objectContaining({ id: a.id }) }),
      ]);
      expect(plan.warnings).toEqual([]);
    });
    it('(b) both have text: both stay tied, with a warning', () => {
      const { a, s } = mk(true, true);
      const plan = planRepair(s, 'duplicate_number:lecture:1');
      expect(plan.ops.filter((o) => o.op === 'moveNote')).toHaveLength(1);
      expect(plan.ops.find((o) => o.op === 'moveNote')).toMatchObject({ to: { id: a.id } });
      expect(plan.warnings).toEqual([
        'Lecture 1 will have 2 notes; the lecture page shows the older one. Both stay in Notes.',
      ]);
    });
    it('(c) both empty: the dropped note moves, nothing unlinked', () => {
      const { a, s } = mk(false, false);
      const plan = planRepair(s, 'duplicate_number:lecture:1');
      expect(plan.ops.filter((o) => o.op === 'moveNote')).toEqual([
        expect.objectContaining({ to: expect.objectContaining({ id: a.id }) }),
      ]);
    });
    it('never deletes a note: the simulation keeps every note', () => {
      const { s } = mk(false, true);
      const plan = planRepair(s, 'duplicate_number:lecture:1');
      expect(simulateRepair(s, plan.ops).notes).toHaveLength(2);
    });
  });

  it('renumbers the newest to max+1 and refuses a taken number', () => {
    const a = sess('lecture', 1, '', 1);
    const b = sess('lecture', 1, '', 2);
    const c = sess('lecture', 4, '', 3);
    const s = state({ sessions: [a, b, c] });
    const plan = planRepair(s, 'duplicate_number:lecture:1', { kind: 'renumber' });
    expect(plan.choice).toEqual({ kind: 'renumber', sessionId: b.id, number: 5 });
    expect(plan.ops).toEqual([
      { op: 'renumberSession', session: { id: b.id, kind: 'lecture', label: 'Lecture 1' }, from: 1, to: 5 },
    ]);
    expect(repairEffect(s, plan).resolved).toBe(true);
    expect(err(() => planRepair(s, 'duplicate_number:lecture:1', { kind: 'renumber', number: 4 })).code).toBe(
      'number_taken',
    );
    expect(
      err(() => planRepair(s, 'duplicate_number:lecture:1', { kind: 'renumber', number: 1000 })).code,
    ).toBe('number_taken');
    // Recitation numbers are a separate space.
    expect(planRepair(s, 'duplicate_number:lecture:1', { kind: 'renumber', number: 6 }).ops).toHaveLength(1);
  });

  it('renumbering one of three members leaves the duplicate, and the effect says so', () => {
    const [a, b, c] = [
      sess('lecture', 1, '', 1),
      sess('lecture', 1, '', 2),
      sess('lecture', 1, '', 3),
    ] as const;
    const s = state({ sessions: [a, b, c] });
    const plan = planRepair(s, 'duplicate_number:lecture:1', { kind: 'renumber' });
    expect(repairEffect(s, plan).resolved).toBe(false);
  });
});

describe('planRepair: empty_session and errors', () => {
  it('deletes an empty session and unlinks its textless notes', () => {
    const a = sess('recitation', 2, '', 1);
    const n = note('scratch', a.id, false);
    const s = state({ sessions: [a], notes: [n] });
    const plan = planRepair(s, `empty_session:${a.id}`);
    expect(types(plan.ops)).toEqual(['moveNote', 'deleteSession']);
    expect(plan.ops[0]).toMatchObject({ noteId: n.id, to: null });
    expect(repairEffect(s, plan)).toEqual({ resolved: true, introduced: [] });
  });

  it('rejects an unknown anomaly and a choice the anomaly does not offer', () => {
    const a = sess('lecture', 1, '', 1);
    const s = state({ sessions: [a] });
    expect(err(() => planRepair(s, 'duplicate_number:lecture:9')).code).toBe('anomaly_not_found');
    expect(err(() => planRepair(s, `empty_session:${a.id}`, { kind: 'merge' })).code).toBe(
      'choice_not_available',
    );
  });
});
