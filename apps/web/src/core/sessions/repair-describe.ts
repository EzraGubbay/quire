import type { RepairOp, SessionPtr } from './repair-ops';

/** Plain-language wording for repair operations and for the errors a repair can return. Pure and client-safe. */

/** A sentence as parts: plain words, and user-supplied text (titles, file names) that a renderer must isolate. */
export type OpPart = string | { text: string };

const at = (p: SessionPtr | null): OpPart => (p === null ? 'no session' : { text: p.label });
const isNew = (p: SessionPtr) => p.id === 'new:1';
const noun = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const q = (text: string): OpPart[] => ["'", { text }, "'"];

/**
 * One sentence for one operation as parts, e.g. "Move 'Lecture 3.pptx' from Lecture 2 to Lecture 3". Titles are
 * separate parts so they can be rendered in a bidi isolate: a Hebrew title ending in "?" must not reorder the
 * English around it.
 */
export function describeOpParts(op: RepairOp): OpPart[] {
  switch (op.op) {
    case 'moveDoc':
      return ['Move ', ...q(op.docName), ' from ', at(op.from), ' to ', at(op.to)];
    case 'moveNote':
      return op.to === null
        ? ['Unlink note ', ...q(op.noteTitle), ' from ', at(op.from), ' (it stays in Notes)']
        : ['Move note ', ...q(op.noteTitle), ' from ', at(op.from), ' to ', at(op.to)];
    case 'retitleDoc':
      return ['Rename deck ', ...q(op.from), ' to ', ...q(op.to)];
    case 'createSession':
      return ['Create ', { text: op.session.label }, isNew(op.session) ? ' (new)' : ''];
    case 'renumberSession':
      return ['Renumber ', { text: op.session.label }, ` from ${op.from} to ${op.to}`];
    case 'retitleSession':
      return ['Rename session ', ...q(op.from), ' to ', ...q(op.to), ' (', { text: op.session.label }, ')'];
    case 'deleteSession':
      return ['Delete ', { text: op.session.label }, ' (now empty)'];
    case 'restoreSession':
      return [
        `Restore ${op.snapshot.kind} ${op.snapshot.number}`,
        ...(op.snapshot.title ? [' \u2014 ', { text: op.snapshot.title }] : []),
      ];
  }
}

/** The same sentence as plain text. */
export function describeOp(op: RepairOp): string {
  return describeOpParts(op)
    .map((p) => (typeof p === 'string' ? p : p.text))
    .join('');
}

/** A short count line for a whole plan, e.g. "move 3 files, 1 note; delete 1 session". */
export function summarizeOps(ops: RepairOp[]): string {
  const n = (f: (o: RepairOp) => boolean) => ops.filter(f).length;
  const parts = [
    ['move', n((o) => o.op === 'moveDoc'), 'file'],
    ['move', n((o) => o.op === 'moveNote' && o.to !== null), 'note'],
    ['unlink', n((o) => o.op === 'moveNote' && o.to === null), 'note'],
    ['rename', n((o) => o.op === 'retitleDoc'), 'deck'],
    ['create', n((o) => o.op === 'createSession'), 'session'],
    ['renumber', n((o) => o.op === 'renumberSession'), 'session'],
    ['rename', n((o) => o.op === 'retitleSession'), 'session'],
    ['delete', n((o) => o.op === 'deleteSession'), 'session'],
    ['restore', n((o) => o.op === 'restoreSession'), 'session'],
  ] as const;
  // "move 3 files, 1 note" reads better than "move 3 files, move 1 note": repeat a verb only when it changes.
  let last = '';
  const out: string[] = [];
  for (const [verb, count, word] of parts) {
    if (count === 0) continue;
    out.push(`${verb === last ? '' : `${verb} `}${noun(count, word)}`);
    last = verb;
  }
  return out.length === 0 ? 'no changes' : out.join(', ');
}

const sentence = (m: string) => (/[.!?]\s*$/.test(m) ? m.trim() : `${m.trim()}.`);

/**
 * Messages for the codes the repair actions return. A conflict keeps the server's specific message (it names what
 * changed) and says nothing was written. An unknown code falls back to the server's own message.
 */
export function describeRepairError(code: string | undefined, fallback: string): string {
  switch (code) {
    case 'stale_preview':
      return 'The data changed since the preview. Nothing was changed. Preview again to see the current plan.';
    case 'conflict':
      return `${sentence(fallback)} Nothing was changed.`;
    case 'newer_repair':
      return 'A newer repair exists. Undo repairs newest first.';
    case 'already_undone':
      return 'This repair was already undone.';
    case 'not_found':
      return 'That repair no longer exists.';
    case 'internal':
      return 'Something went wrong. Nothing was changed.';
    default:
      return fallback;
  }
}

export const UNDO_BLOCKED_REASON = 'Undo newer repairs first: repairs are undone newest first.';
