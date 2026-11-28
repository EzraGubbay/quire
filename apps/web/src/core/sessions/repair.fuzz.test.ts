import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { findSessionAnomalies } from './integrity';
import {
  displayTitleOf,
  planRepair,
  type RepairNote,
  RepairPlanError,
  type RepairState,
  repairEffect,
  simulateRepair,
} from './repair';
import {
  NEW_SESSION,
  type RepairChoice,
  type RepairOp,
  repairChoiceSchema,
  repairOpSchema,
} from './repair-ops';

/** Seeded generator: a failing seed is reproducible. */
function rng(seed: number) {
  let x = seed;
  const next = () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x / 0x7fffffff;
  };
  const pick = <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)] as T;
  return { next, pick };
}

const KINDS = ['lecture', 'recitation'] as const;
const TITLES = ['', 'Locks', 'SIMD', 'Caches', 'Heaps', 'Intro'];

function genState(seed: number): RepairState {
  const { next, pick } = rng(seed);
  const sessions = Array.from({ length: 1 + Math.floor(next() * 7) }, () => {
    const kind = pick(KINDS);
    const number = Math.floor(next() * 4) + (next() < 0.1 ? 0 : 1);
    const title = pick(TITLES);
    return {
      id: randomUUID(),
      kind,
      number,
      title,
      displayTitle: displayTitleOf(kind, number, title),
      createdAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(next() * 5))),
      hasNoteText: false,
    };
  });
  const documents = Array.from({ length: Math.floor(next() * 8) }, () => {
    const sess = next() < 0.75 ? pick(sessions) : null;
    const k = pick(KINDS);
    const n = 1 + Math.floor(next() * 5);
    const t = pick(TITLES);
    const label =
      k === 'lecture' ? pick(['Lecture', 'Lec', 'lecture']) : pick(['Recitation', 'Tirgul', 'rec']);
    const fileName = pick([
      `${label} ${n} - ${t || 'X'}.pptx`,
      `${label} ${t || 'Y'}.pdf`,
      `${t || 'notes'}_part.pptx`,
      `${label}${n}.pdf`,
    ]);
    const other = pick(sessions);
    const own = sess ?? other;
    const how = pick(['file', 'own', 'other', 'random'] as const);
    const title =
      how === 'own'
        ? own.displayTitle
        : how === 'other'
          ? other.displayTitle
          : how === 'random'
            ? pick(TITLES) || 'Untitled'
            : fileName
                .replace(/\.[A-Za-z0-9]{1,5}$/, '')
                .replace(/[_-]+/g, ' ')
                .trim();
    const isPdf = next() < 0.5;
    return {
      id: randomUUID(),
      kind: 'pdf' as const,
      title,
      originalName: isPdf && next() < 0.7 ? null : fileName,
      sessionId: sess ? sess.id : null,
      ...(next() < 0.1 ? { role: 'assignment' as const } : {}),
    };
  });
  const notes: RepairNote[] = Array.from({ length: Math.floor(next() * 5) }, () => ({
    id: randomUUID(),
    title: `note ${Math.floor(next() * 100)}`,
    sessionId: pick(sessions).id,
    hasText: next() < 0.5,
    createdAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(next() * 5))),
  }));
  const textual = new Set(notes.filter((x) => x.hasText).map((x) => x.sessionId));
  for (const s of sessions) s.hasNoteText = textual.has(s.id);
  return { sessions, documents, notes };
}

/** Replays ops one by one the way apply will: every precondition must hold in the evolving state. */
function walk(state: RepairState, ops: RepairOp[]): string | null {
  let cur = structuredClone(state);
  let created = false;
  for (const [i, op] of ops.entries()) {
    const sid = (p: { id: string } | null) => (p ? p.id : null);
    if (op.op === 'moveDoc') {
      const d = cur.documents.find((x) => x.id === op.docId);
      if (!d || d.sessionId !== sid(op.from)) return `op${i} moveDoc from mismatch`;
      if (op.to && !cur.sessions.some((s) => s.id === op.to?.id)) return `op${i} moveDoc to missing session`;
    } else if (op.op === 'moveNote') {
      const n = cur.notes.find((x) => x.id === op.noteId);
      if (!n || n.sessionId !== sid(op.from)) return `op${i} moveNote from mismatch`;
      if (op.to === null && n.hasText) return `op${i} unlinks a note with text`;
    } else if (op.op === 'retitleDoc') {
      if (cur.documents.find((x) => x.id === op.docId)?.title !== op.from)
        return `op${i} retitleDoc mismatch`;
    } else if (op.op === 'createSession') {
      if (created) return 'two creates';
      created = true;
      if (cur.sessions.some((s) => s.kind === op.session.kind && s.number === op.number))
        return `op${i} create into taken number`;
    } else if (op.op === 'renumberSession') {
      const s = cur.sessions.find((x) => x.id === op.session.id);
      if (!s || s.number !== op.from) return `op${i} renumber mismatch`;
      if (cur.sessions.some((x) => x.id !== s.id && x.kind === s.kind && x.number === op.to))
        return `op${i} renumber into taken`;
    } else if (op.op === 'retitleSession') {
      if (cur.sessions.find((x) => x.id === op.session.id)?.title !== op.from)
        return `op${i} retitleSession mismatch`;
    } else if (op.op === 'deleteSession') {
      const s = cur.sessions.find((x) => x.id === op.session.id);
      if (!s || s.number !== op.number || s.title !== op.title) return `op${i} delete mismatch`;
      if (cur.documents.some((d) => d.sessionId === s.id)) return `op${i} delete with documents still tied`;
      if (cur.notes.some((n) => n.sessionId === s.id)) return `op${i} delete with notes still tied`;
    } else return 'restore in a forward plan';
    cur = simulateRepair(cur, [op]);
  }
  return null;
}

const dupCounts = (s: RepairState) => {
  const m = new Map<string, number>();
  for (const x of s.sessions) m.set(`${x.kind}:${x.number}`, (m.get(`${x.kind}:${x.number}`) ?? 0) + 1);
  return m;
};

function check(s: RepairState, anomalyId: string, choice: RepairChoice | undefined, tag: string): string[] {
  const bad: string[] = [];
  let plan: ReturnType<typeof planRepair>;
  try {
    plan = planRepair(s, anomalyId, choice);
  } catch (e) {
    if (e instanceof RepairPlanError) return [];
    return [`${tag} threw a non-plan error: ${String(e)}`];
  }
  if (!repairChoiceSchema.safeParse(plan.choice).success) bad.push(`${tag} choice fails zod`);
  for (const op of plan.ops)
    if (!repairOpSchema.safeParse(op).success) bad.push(`${tag} op fails zod: ${op.op}`);
  const w = walk(s, plan.ops);
  if (w) bad.push(`${tag} ${w}`);
  const after = simulateRepair(s, plan.ops);
  const before = dupCounts(s);
  for (const [k, c] of dupCounts(after))
    if (c > Math.max(before.get(k) ?? 0, 1)) bad.push(`${tag} duplicate grows ${k}`);
  if (after.documents.length !== s.documents.length || after.notes.length !== s.notes.length)
    bad.push(`${tag} lost rows`);
  if (choice === undefined) {
    const kind = anomalyId.split(':')[0];
    const { resolved } = repairEffect(s, plan);
    if (!resolved && kind !== 'file_number_mismatch' && kind !== 'title_from_other_file')
      bad.push(`${tag} default does not resolve`);
  }
  return bad;
}

describe('property: seeded random course states', () => {
  it('every plan replays cleanly, adds no duplicate, loses no row, and defaults resolve', () => {
    const failures: string[] = [];
    let anomalies = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const s = genState(seed);
      for (const a of findSessionAnomalies(s).anomalies) {
        anomalies++;
        failures.push(...check(s, a.id, undefined, `seed ${seed} ${a.id} default`));
        let options: RepairChoice[] = [];
        try {
          options = planRepair(s, a.id).options.map((o) => o.choice);
        } catch {
          // The default itself may be unavailable (for example an unnumbered deck with no number).
        }
        for (const c of options) failures.push(...check(s, a.id, c, `seed ${seed} ${a.id} ${c.kind}`));
        if (a.kind === 'duplicate_number')
          for (const m of a.sessions)
            failures.push(...check(s, a.id, { kind: 'merge', keepId: m.id }, `seed ${seed} keep`));
      }
    }
    expect(anomalies).toBeGreaterThan(500);
    expect(failures.slice(0, 5)).toEqual([]);
  });
});
