import { describe, expect, it } from 'vitest';
import { describeOp, describeOpParts, describeRepairError, summarizeOps } from './repair-describe';
import type { RepairOp } from './repair-ops';

const L1 = { id: 'a', kind: 'lecture', label: 'Lecture 1' } as const;
const L1b = { id: 'b', kind: 'lecture', label: 'Lecture 1 — Dup' } as const;

describe('describeOp', () => {
  it('words every operation', () => {
    expect(describeOp({ op: 'moveDoc', docId: 'd', docName: 'x.pptx', from: L1b, to: L1 })).toBe(
      "Move 'x.pptx' from Lecture 1 — Dup to Lecture 1",
    );
    expect(describeOp({ op: 'moveNote', noteId: 'n', noteTitle: 'N', from: L1, to: null })).toBe(
      "Unlink note 'N' from Lecture 1 (it stays in Notes)",
    );
    expect(describeOp({ op: 'moveNote', noteId: 'n', noteTitle: 'N', from: L1b, to: L1 })).toBe(
      "Move note 'N' from Lecture 1 — Dup to Lecture 1",
    );
    expect(describeOp({ op: 'retitleDoc', docId: 'd', docName: 'x', from: 'A', to: 'B' })).toBe(
      "Rename deck 'A' to 'B'",
    );
    expect(describeOp({ op: 'createSession', session: { ...L1, id: 'new:1' }, number: 1, title: '' })).toBe(
      'Create Lecture 1 (new)',
    );
    expect(describeOp({ op: 'renumberSession', session: L1, from: 1, to: 7 })).toBe(
      'Renumber Lecture 1 from 1 to 7',
    );
    expect(describeOp({ op: 'retitleSession', session: L1, from: 'A', to: 'B' })).toBe(
      "Rename session 'A' to 'B' (Lecture 1)",
    );
    expect(describeOp({ op: 'deleteSession', session: L1b, number: 1, title: 'Dup' })).toBe(
      'Delete Lecture 1 — Dup (now empty)',
    );
  });
});

describe('summarizeOps', () => {
  const doc = (id: string): RepairOp => ({ op: 'moveDoc', docId: id, docName: id, from: L1b, to: L1 });
  it('counts files and notes, then the delete', () => {
    const ops: RepairOp[] = [
      doc('1'),
      doc('2'),
      doc('3'),
      { op: 'moveNote', noteId: 'n', noteTitle: 'N', from: L1b, to: L1 },
      { op: 'deleteSession', session: L1b, number: 1, title: '' },
    ];
    expect(summarizeOps(ops)).toBe('move 3 files, 1 note, delete 1 session');
  });
  it('handles an empty plan', () => expect(summarizeOps([])).toBe('no changes'));
});

describe('describeRepairError', () => {
  it('has a message for each code and falls back for others', () => {
    for (const c of ['stale_preview', 'conflict', 'newer_repair', 'already_undone', 'not_found', 'internal'])
      expect(describeRepairError(c, 'raw')).not.toBe('raw');
    expect(describeRepairError('number_taken', 'raw')).toBe('raw');
    expect(describeRepairError('conflict', 'Doc x moved.')).toBe('Doc x moved. Nothing was changed.');
    expect(describeRepairError('conflict', 'Doc x moved')).toBe('Doc x moved. Nothing was changed.');
    expect(describeRepairError('conflict', 'Doc x moved.')).not.toMatch(/Preview again/);
    expect(describeRepairError(undefined, 'raw')).toBe('raw');
  });
});

describe('describeOpParts', () => {
  it('keeps user text as separate parts', () => {
    const parts = describeOpParts({ op: 'moveDoc', docId: 'd', docName: 'מה?', from: L1, to: L1b });
    expect(parts).toContainEqual({ text: 'מה?' });
    expect(parts).toContainEqual({ text: 'Lecture 1' });
  });
});
