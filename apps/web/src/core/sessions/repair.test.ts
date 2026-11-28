import type { SessionKind } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import { sessionTitle } from '@/lib/sessions';
import { findSessionAnomalies as findAnomalies, type IntegrityDocument } from './integrity';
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
        'Lecture 1 will have 2 notes; the lecture page shows the older one. All tied notes stay in Notes.',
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

  it('caps the default renumber target at 999', () => {
    const a = sess('lecture', 999, '', 1);
    const b = sess('lecture', 999, '', 2);
    const s = state({ sessions: [a, b] });
    expect(err(() => planRepair(s, 'duplicate_number:lecture:999', { kind: 'renumber' })).code).toBe(
      'number_taken',
    );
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

  it('unlinks only textless notes, so a text note keeps the session from being deleted', () => {
    const a = { ...sess('lecture', 1, '', 1), hasNoteText: false };
    const empty = note('scratch', a.id, false, 1);
    const real = note('real', a.id, true, 2);
    const s: RepairState = { sessions: [a], documents: [], notes: [empty, real] };
    const plan = planRepair(s, `empty_session:${a.id}`);
    expect(plan.ops.filter((o) => o.op === 'moveNote')).toEqual([
      expect.objectContaining({ noteId: empty.id }),
    ]);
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

describe('planRepair: file_number_mismatch', () => {
  it('renumbers a session that holds only the deck when the number is free (default)', () => {
    const o = sess('lecture', 2, 'SIMD', 1);
    const d = doc('Lecture 7 - Caches', o.id, { originalName: 'Lecture 7 - Caches.pptx' });
    const s = state({ sessions: [o], documents: [d] });
    const plan = planRepair(s, `file_number_mismatch:${d.id}`);
    expect(plan.choice).toEqual({ kind: 'renumber_session' });
    expect(plan.options.map((x) => [x.choice.kind, x.isDefault])).toEqual([
      ['renumber_session', true],
      ['move_to_named', false],
      ['detach', false],
    ]);
    expect(plan.ops).toEqual([
      {
        op: 'renumberSession',
        session: { id: o.id, kind: 'lecture', label: 'Lecture 2 — SIMD' },
        from: 2,
        to: 7,
      },
    ]);
    expect(repairEffect(s, plan)).toEqual({ resolved: true, introduced: [] });
  });

  it('moves into the oldest candidate, and never creates when candidates exist', () => {
    const o = sess('lecture', 2, '', 1);
    const c1 = sess('lecture', 3, 'Sync', 2);
    const d = doc('x', o.id, { originalName: 'Lecture 3.pptx' });
    const other = doc('y', o.id);
    const s = state({ sessions: [o, c1], documents: [d, other] });
    const plan = planRepair(s, `file_number_mismatch:${d.id}`);
    expect(plan.choice).toEqual({ kind: 'move_to_named' });
    expect(types(plan.ops)).toEqual(['moveDoc']);
    expect(plan.ops[0]).toMatchObject({ to: { id: c1.id } });
    expect(plan.options.map((x) => x.choice.kind)).not.toContain('renumber_session');
    expect(repairEffect(s, plan).resolved).toBe(true);
  });

  it('creates the named session when there is none and the session holds other decks', () => {
    const o = sess('lecture', 2, '', 1);
    const d = doc('x', o.id, { originalName: 'Lecture 3 - Sync.pptx' });
    const s = state({ sessions: [o], documents: [d, doc('y', o.id)] });
    const plan = planRepair(s, `file_number_mismatch:${d.id}`);
    expect(types(plan.ops)).toEqual(['createSession', 'moveDoc']);
    expect(plan.ops[0]).toMatchObject({
      number: 3,
      title: 'Sync',
      session: { id: 'new:1', kind: 'lecture' },
    });
    expect(plan.ops[1]).toMatchObject({ to: { id: 'new:1' } });
    expect(repairEffect(s, plan)).toEqual({ resolved: true, introduced: [] });
  });

  it('a different kind keeps the move path, and detach takes the deck out', () => {
    const o = sess('lecture', 2, '', 1);
    const d = doc('x', o.id, { originalName: 'Recitation 2.pptx' });
    const s = state({ sessions: [o], documents: [d] });
    expect(planRepair(s, `file_number_mismatch:${d.id}`).choice).toEqual({ kind: 'move_to_named' });
    const detach = planRepair(s, `file_number_mismatch:${d.id}`, { kind: 'detach' });
    expect(detach.ops).toEqual([
      expect.objectContaining({ op: 'moveDoc', from: expect.anything(), to: null }),
    ]);
  });
});

describe('planRepair: title_from_other_file', () => {
  const setup = (originalName: string | null) => {
    const o = sess('lecture', 2, 'SIMD', 1);
    const src = sess('lecture', 1, 'Locks', 2);
    const d = doc('Lecture 1 — Locks', o.id, { originalName });
    return { o, src, d, s: state({ sessions: [o, src], documents: [d, doc('other', o.id)] }) };
  };

  it('defaults to the own session title, for a PDF and for a pptx', () => {
    for (const name of [null, 'Lecture 2 - SIMD.pptx']) {
      const { d, s } = setup(name);
      const plan = planRepair(s, `title_from_other_file:${d.id}`);
      expect(plan.choice).toEqual({ kind: 'retitle_to_session' });
      expect(plan.ops).toEqual([
        {
          op: 'retitleDoc',
          docId: d.id,
          docName: name ?? 'Lecture 1 — Locks',
          from: 'Lecture 1 — Locks',
          to: 'Lecture 2 — SIMD',
        },
      ]);
      expect(plan.warnings).toEqual(['Wiki links that use the old title will no longer match it.']);
      expect(repairEffect(s, plan).resolved).toBe(true);
    }
  });

  it('offers retitle_from_file only with a file name, and move_to_source only with one source', () => {
    const pdf = setup(null);
    expect(planRepair(pdf.s, `title_from_other_file:${pdf.d.id}`).options.map((x) => x.choice.kind)).toEqual([
      'retitle_to_session',
      'move_to_source',
    ]);
    expect(
      err(() => planRepair(pdf.s, `title_from_other_file:${pdf.d.id}`, { kind: 'retitle_from_file' })).code,
    ).toBe('choice_not_available');
    const pptx = setup('Lecture 2 - SIMD.pptx');
    const fromFile = planRepair(pptx.s, `title_from_other_file:${pptx.d.id}`, { kind: 'retitle_from_file' });
    expect(fromFile.ops[0]).toMatchObject({ op: 'retitleDoc', to: 'Lecture 2 — SIMD' });
    const move = planRepair(pptx.s, `title_from_other_file:${pptx.d.id}`, { kind: 'move_to_source' });
    expect(move.ops).toEqual([
      expect.objectContaining({ op: 'moveDoc', to: expect.objectContaining({ id: pptx.src.id }) }),
    ]);
    // Two sessions carry the title: no single source to move to.
    const dup = sess('lecture', 1, 'Locks', 3);
    const two = state({ ...pptx.s, sessions: [...pptx.s.sessions, dup] });
    expect(
      planRepair(two, `title_from_other_file:${pptx.d.id}`).options.map((x) => x.choice.kind),
    ).not.toContain('move_to_source');
  });

  it('falls back to the file-name title when the session title would re-report the problem', () => {
    // The file says "Trees" while the session is "SIMD" and holds another deck, and the deck carries Lecture 1's title.
    const o = sess('lecture', 2, 'SIMD', 1);
    const src = sess('lecture', 1, 'Locks', 2);
    const d = doc('Lecture 1 — Locks', o.id, { originalName: 'Lecture 2 - Trees.pptx' });
    const s = state({ sessions: [o, src], documents: [d, doc('other', o.id)] });
    const plan = planRepair(s, `title_from_other_file:${d.id}`);
    expect(plan.choice.kind).toBe('retitle_from_file');
    expect(repairEffect(s, plan).resolved).toBe(true);
  });

  it('own_session variant retitles from the file, and nothing_to_do when the title already matches', () => {
    const o = sess('lecture', 2, 'Heaps', 1);
    const d = doc('Lecture 2 — Heaps', o.id, { originalName: 'Lecture 2 - Trees.pptx' });
    const s = state({ sessions: [o], documents: [d, doc('y', o.id)] });
    const plan = planRepair(s, `title_from_other_file:${d.id}`);
    expect(plan.choice).toEqual({ kind: 'retitle_from_file' });
    expect(plan.ops[0]).toMatchObject({ to: 'Lecture 2 — Trees' });
    expect(repairEffect(s, plan).resolved).toBe(true);
  });

  it('reaches nothing_to_do when the file title already equals the deck title', () => {
    const l1 = sess('lecture', 1, 'Locks', 1);
    const l2 = sess('lecture', 2, 'SIMD', 2);
    const d = doc('Lecture 1 — Locks', l2.id, { originalName: 'Lecture 1 - Locks.pptx' });
    const s = state({ sessions: [l1, l2], documents: [d, doc('y', l2.id)] });
    expect(
      err(() => planRepair(s, `title_from_other_file:${d.id}`, { kind: 'retitle_from_file' })).code,
    ).toBe('nothing_to_do');
  });

  it('non-parsing file names use the upload default rule', () => {
    const l1 = sess('lecture', 1, 'Locks', 1);
    const l2 = sess('lecture', 2, 'SIMD', 2);
    const d = doc('Lecture 1 — Locks', l2.id, { originalName: 'My_Fancy-Notes.pptx' });
    const s = state({ sessions: [l1, l2], documents: [d, doc('y', l2.id)] });
    const plan = planRepair(s, `title_from_other_file:${d.id}`, { kind: 'retitle_from_file' });
    expect(plan.ops[0]).toMatchObject({ op: 'retitleDoc', to: 'My Fancy Notes' });
  });

  it('a file with no number keeps the session kind and number, never another session title', () => {
    const o = sess('lecture', 2, 'SIMD', 1);
    const rec = sess('recitation', 2, 'Heaps', 2);
    const d = doc('Recitation 2 — Heaps', o.id, { originalName: 'Tirgul Heaps.pptx' });
    const s = state({ sessions: [o, rec], documents: [d, doc('y', o.id)] });
    const plan = planRepair(s, `title_from_other_file:${d.id}`, { kind: 'retitle_from_file' });
    expect(plan.ops[0]).toMatchObject({ to: 'Lecture 2 — Heaps' });
    expect(repairEffect(s, plan).resolved).toBe(true);
    expect(repairEffect(s, planRepair(s, `title_from_other_file:${d.id}`)).resolved).toBe(true);
  });
});

describe('planRepair: unnumbered_deck', () => {
  it('attaches to the oldest candidate', () => {
    const c1 = sess('lecture', 4, 'A', 1);
    const c2 = sess('lecture', 4, 'B', 2);
    const d = doc('Lecture 4', null);
    const s = state({ sessions: [c1, c2], documents: [d] });
    const plan = planRepair(s, `unnumbered_deck:${d.id}`);
    expect(plan.choice).toEqual({ kind: 'attach', sessionId: c1.id });
    expect(plan.ops).toEqual([
      expect.objectContaining({ op: 'moveDoc', from: null, to: expect.objectContaining({ id: c1.id }) }),
    ]);
  });

  it('creates the numbered session when none exists', () => {
    const d = doc('Recitation 3 - Graphs', null);
    const s = state({ documents: [d] });
    const plan = planRepair(s, `unnumbered_deck:${d.id}`);
    expect(types(plan.ops)).toEqual(['createSession', 'moveDoc']);
    expect(plan.ops[0]).toMatchObject({ number: 3, title: 'Graphs', session: { kind: 'recitation' } });
    expect(repairEffect(s, plan)).toEqual({ resolved: true, introduced: [] });
  });

  it('honours an explicit session, rejects an unknown one, and needs a session when the name has no number', () => {
    const target = sess('lecture', 9, '', 1);
    const d = doc('Lecture notes', null, {
      lemida: { kind: 'lecture', sectionTitle: 'Week 1', fileName: 'x.pdf' },
    });
    const s = state({ sessions: [target], documents: [d] });
    expect(err(() => planRepair(s, `unnumbered_deck:${d.id}`)).code).toBe('choice_not_available');
    expect(
      planRepair(s, `unnumbered_deck:${d.id}`, { kind: 'attach', sessionId: target.id }).ops,
    ).toHaveLength(1);
    expect(
      err(() => planRepair(s, `unnumbered_deck:${d.id}`, { kind: 'attach', sessionId: id() })).code,
    ).toBe('bad_session');
  });
});

describe('property: every default plan resolves its anomaly and never adds a duplicate', () => {
  function fixture(): RepairState {
    const l1a = sess('lecture', 1, 'Locks', 1);
    const l1b = sess('lecture', 1, '', 2);
    const l1c = sess('lecture', 1, 'Locks II', 3);
    const l2 = sess('lecture', 2, 'SIMD', 4);
    const l3 = sess('lecture', 3, 'Caches', 5);
    const r1 = sess('recitation', 1, '', 6);
    const r1b = sess('recitation', 1, '', 7);
    const r2 = sess('recitation', 2, 'Heaps', 8);
    const empty = sess('lecture', 8, '', 9);
    const docs = [
      doc('a', l1a.id, { originalName: 'Lecture 1 - Locks.pptx' }),
      doc('b', l1b.id),
      doc('Lecture 2 — SIMD', l1c.id), // title copy of another session
      doc('Lecture 6 - Pipelines', l2.id, { originalName: 'Lecture 6 - Pipelines.pptx' }), // mismatch, free number, but l2 has more
      doc('only', l2.id),
      doc('Lecture 4 - TLB', l3.id, { originalName: 'Lecture 4 - TLB.pptx' }), // mismatch, alone, free
      doc('Lecture 1 — Locks', r1.id, { originalName: 'Heaps notes.pptx' }), // title copy of other session
      doc('Lecture 3 — Caches', l3.id, { originalName: 'Lecture 3 - Other.pptx' }), // own_session
      doc('r', r2.id, { originalName: 'Recitation 1 - Heaps.pptx' }), // mismatch into a duplicated number
      doc('Lecture 5 - Buses', null), // unnumbered, creates
      doc('Recitation 2', null), // unnumbered, attaches to a candidate
    ];
    return state({
      sessions: [l1a, l1b, l1c, l2, l3, r1, r1b, r2, empty],
      documents: docs,
      notes: [note('n1', l1a.id, false, 1), note('n2', l1b.id, true, 2), note('n3', l1c.id, true, 3)],
    });
  }

  it('holds for every anomaly in the fixture', () => {
    const s = fixture();
    const { anomalies } = findAnomalies(s);
    expect(anomalies.length).toBeGreaterThanOrEqual(8);
    const kinds = new Set(anomalies.map((a) => a.kind));
    expect(kinds).toEqual(
      new Set([
        'duplicate_number',
        'file_number_mismatch',
        'title_from_other_file',
        'unnumbered_deck',
        'empty_session',
      ]),
    );
    for (const a of anomalies) {
      const plan = planRepair(s, a.id);
      const effect = repairEffect(s, plan);
      expect(effect.resolved, a.id).toBe(true);
      expect(
        effect.introduced.filter((x) => x.kind === 'duplicate_number'),
        a.id,
      ).toEqual([]);
      // Every option of every anomaly is at least safe from adding a duplicate number.
      for (const o of plan.options) {
        try {
          const p = planRepair(s, a.id, o.choice);
          expect(
            repairEffect(s, p).introduced.filter((x) => x.kind === 'duplicate_number'),
            a.id,
          ).toEqual([]);
        } catch (e) {
          expect(e).toBeInstanceOf(RepairPlanError);
        }
      }
    }
  });
});
