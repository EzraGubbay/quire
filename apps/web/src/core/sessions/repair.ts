/**
 * Session repair planner.
 *
 * Turns one integrity anomaly plus a chosen fix into an ordered list of row-level operations
 * (`repair-ops.ts`), and simulates them on plain data so the preview can say what the fix leaves behind.
 * Pure on purpose: it lives in core, reads only the state it is given, and never touches the database.
 *
 * The planner takes the whole course state, not the integrity report: the report lists only the sessions
 * involved in anomalies, while "next free number", "no duplicate" and the note rules need every session.
 *
 * References to a session that a repair leaves alone, on purpose:
 * - `tests.session_ids` has no foreign key. It is read only when a weekly test is generated or retried, and
 *   unknown ids are filtered out there. Undo restores the same session id, so the reference reconnects.
 * - `lemida_files.placement.sessionId` is write-only provenance: nothing reads it back.
 */
import type { SessionKind } from '@quire/shared';
import {
  findSessionAnomalies,
  type IntegrityDocument,
  type IntegrityInput,
  type SessionAnomaly,
  type SessionRef,
} from './integrity';
import { parseSessionName } from './naming';
import { NEW_SESSION, planDigest, type RepairChoice, type RepairOp, type SessionPtr } from './repair-ops';

/** Mirrors `SESSION_LABEL` in `lib/sessions` (core may not import it); a unit test pins the parity. */
export const KIND_LABEL: Record<SessionKind, string> = { lecture: 'Lecture', recitation: 'Recitation' };

/** Mirrors `sessionTitle` in `lib/sessions`: "Lecture 2 — SIMD". */
export const displayTitleOf = (kind: SessionKind, number: number, title: string): string =>
  `${KIND_LABEL[kind]} ${number}${title ? ` — ${title}` : ''}`;

export interface RepairNote {
  id: string;
  title: string;
  /** Null once a repair unlinks the note (it stays in Notes). */
  sessionId: string | null;
  /** The note body has non-whitespace text. */
  hasText: boolean;
  createdAt: Date;
}

export interface RepairState extends IntegrityInput {
  /** Notes tied to a session. */
  notes: RepairNote[];
}

export interface RepairOption {
  choice: RepairChoice;
  label: string;
  isDefault: boolean;
}

export interface RepairPlan {
  anomalyId: string;
  /** The choice with its defaults filled in. */
  choice: RepairChoice;
  options: RepairOption[];
  ops: RepairOp[];
  warnings: string[];
  digest: string;
  /** Who asked for the repair (login), or null for the system. Carried through to the history row. */
  actor: string | null;
}

export type RepairPlanErrorCode =
  | 'anomaly_not_found'
  | 'choice_not_available'
  | 'number_taken'
  | 'bad_session'
  | 'nothing_to_do';

export class RepairPlanError extends Error {
  constructor(
    readonly code: RepairPlanErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RepairPlanError';
  }
}

/**
 * Display-only strings (file names, note titles, session labels) are clipped to the zod caps in `repair-ops.ts`.
 * Titles from file metadata are unbounded, and a stored op that fails its schema could block undo for good.
 * Values the database compares (`from`/`to` of a retitle, session titles) are never clipped.
 */
const clip = (s: string, max = 500): string => (s.length > max ? `${s.slice(0, max - 1)}\u2026` : s);

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byTitleThenId = (a: { title: string; id: string }, b: { title: string; id: string }): number =>
  cmp(a.title, b.title) || cmp(a.id, b.id);
const byAge = (a: RepairNote, b: RepairNote): number =>
  a.createdAt.getTime() - b.createdAt.getTime() || cmp(a.id, b.id);
const ptrOf = (s: { id: string; kind: SessionKind; displayTitle: string }): SessionPtr => ({
  id: s.id,
  kind: s.kind,
  label: clip(s.displayTitle),
});

const moveDoc = (
  d: Pick<IntegrityDocument, 'id' | 'title' | 'originalName'>,
  from: SessionPtr | null,
  to: SessionPtr | null,
): RepairOp => ({ op: 'moveDoc', docId: d.id, docName: clip(d.originalName ?? d.title, 1000), from, to });
const moveNote = (n: RepairNote, from: SessionPtr | null, to: SessionPtr | null): RepairOp => ({
  op: 'moveNote',
  noteId: n.id,
  noteTitle: clip(n.title, 1000),
  from,
  to,
  ...(n.hasText ? {} : { requireEmpty: true as const }),
});
const createSessionOp = (kind: SessionKind, number: number, title: string): RepairOp => ({
  op: 'createSession',
  session: { id: NEW_SESSION, kind, label: clip(displayTitleOf(kind, number, title)) },
  number,
  title,
});
const deleteSessionOp = (s: SessionRef): RepairOp => ({
  op: 'deleteSession',
  session: ptrOf(s),
  number: s.number,
  title: s.title,
});

interface Built {
  ops: RepairOp[];
  warnings: string[];
}
interface Planned {
  options: RepairOption[];
  build: (choice: RepairChoice) => Built;
}

/** Plans one anomaly: the options on offer (one is flagged as the default) and how to build the ops for a chosen one. */
function planned(state: RepairState, a: SessionAnomaly): Planned {
  const nextNumber = (kind: SessionKind): number =>
    Math.max(0, ...state.sessions.filter((s) => s.kind === kind).map((s) => s.number)) + 1;
  const docsIn = (sessionId: string) =>
    state.documents.filter((d) => d.sessionId === sessionId).sort(byTitleThenId);
  const notesIn = (sessionId: string) => state.notes.filter((n) => n.sessionId === sessionId).sort(byAge);

  switch (a.kind) {
    case 'duplicate_number': {
      const group = a.sessions;
      const oldest = group[0] as SessionRef;
      const newest = group[group.length - 1] as SessionRef;
      const inGroup = (id: string | undefined): SessionRef => {
        const s = group.find((g) => g.id === id);
        if (!s)
          throw new RepairPlanError('choice_not_available', 'That session is not part of this duplicate.');
        return s;
      };
      return {
        options: [
          {
            choice: { kind: 'merge', keepId: oldest.id },
            label: `Merge into ${oldest.displayTitle} (the oldest)`,
            isDefault: true,
          },
          {
            choice: {
              kind: 'renumber',
              sessionId: newest.id,
              number: Math.min(999, nextNumber(a.sessionKind)),
            },
            label: `Renumber ${newest.displayTitle} to the next free number`,
            isDefault: false,
          },
        ],
        build: (choice) => {
          if (choice.kind === 'merge') return buildMerge(inGroup(choice.keepId));
          if (choice.kind !== 'renumber') throw new RepairPlanError('choice_not_available', 'Not available.');
          const s = inGroup(choice.sessionId);
          const to = choice.number ?? Math.min(999, nextNumber(a.sessionKind));
          const taken = state.sessions.some((x) => x.kind === s.kind && x.number === to);
          if (!Number.isInteger(to) || to < 0 || to > 999 || taken)
            throw new RepairPlanError('number_taken', `${KIND_LABEL[s.kind]} ${to} is not available.`);
          return { ops: [{ op: 'renumberSession', session: ptrOf(s), from: s.number, to }], warnings: [] };
        },
      };

      function buildMerge(keep: SessionRef): Built {
        const drops = group.filter((g) => g.id !== keep.id);
        const keepPtr = ptrOf(keep);
        const ops: RepairOp[] = [];
        const warnings: string[] = [];
        const droppedNotes = drops.flatMap((d) => notesIn(d.id).map((n) => ({ n, from: d })));
        const keptNotes = notesIn(keep.id);
        // The lecture page shows the oldest note tied to a session. If any real text will be tied here,
        // empty notes are unlinked (they stay in Notes) so the page never shows an empty one first.
        const anyText = [...keptNotes, ...droppedNotes.map((x) => x.n)].some((n) => n.hasText);
        if (anyText) for (const n of keptNotes) if (!n.hasText) ops.push(moveNote(n, keepPtr, null));
        for (const d of drops) {
          for (const doc of docsIn(d.id)) ops.push(moveDoc(doc, ptrOf(d), keepPtr));
        }
        for (const { n, from } of droppedNotes) {
          ops.push(moveNote(n, ptrOf(from), anyText && !n.hasText ? null : keepPtr));
        }
        const adopted = drops.find((d) => d.title !== '');
        if (keep.title === '' && adopted)
          ops.push({ op: 'retitleSession', session: keepPtr, from: '', to: adopted.title });
        for (const d of drops) ops.push(deleteSessionOp(d));
        const withText = [...keptNotes, ...droppedNotes.map((x) => x.n)].filter((n) => n.hasText).length;
        if (withText > 1)
          warnings.push(
            `${KIND_LABEL[keep.kind]} ${keep.number} will have ${withText} notes; the ${keep.kind} page shows the older one. All tied notes stay in Notes.`,
          );
        return { ops, warnings };
      }
    }
    case 'empty_session': {
      const s = a.session;
      return {
        options: [{ choice: { kind: 'delete' }, label: `Delete ${s.displayTitle}`, isDefault: true }],
        build: () => ({
          ops: [
            ...notesIn(s.id)
              .filter((n) => !n.hasText)
              .map((n) => moveNote(n, ptrOf(s), null)),
            deleteSessionOp(s),
          ],
          warnings: [],
        }),
      };
    }
    case 'file_number_mismatch': {
      const { document: doc, session: o, fileKind, fileNumber, candidates } = a;
      const parsedTitle = parseSessionName(doc.name)?.title ?? '';
      const named = candidates[0];
      // A session that holds only this deck, with a free number: renumbering keeps the deck and its note together.
      const canRenumber = candidates.length === 0 && fileKind === o.kind && o.documentCount === 1;
      const target = named
        ? named.displayTitle
        : `${displayTitleOf(fileKind, fileNumber, parsedTitle)} (new)`;
      const options: RepairOption[] = [
        ...(canRenumber
          ? [
              {
                choice: { kind: 'renumber_session' } as RepairChoice,
                label: `Renumber ${o.displayTitle} to ${KIND_LABEL[o.kind]} ${fileNumber}`,
                isDefault: true,
              },
            ]
          : []),
        { choice: { kind: 'move_to_named' }, label: `Move the deck to ${target}`, isDefault: !canRenumber },
        { choice: { kind: 'detach' }, label: 'Take the deck out of its session', isDefault: false },
      ];
      return {
        options,
        build: (choice) => {
          const from = ptrOf(o);
          if (choice.kind === 'renumber_session')
            return {
              ops: [{ op: 'renumberSession', session: from, from: o.number, to: fileNumber }],
              warnings: [],
            };
          if (choice.kind === 'detach') return { ops: [moveDoc(doc, from, null)], warnings: [] };
          if (named) return { ops: [moveDoc(doc, from, ptrOf(named))], warnings: [] };
          const create = createSessionOp(fileKind, fileNumber, parsedTitle);
          const created = (create as Extract<RepairOp, { op: 'createSession' }>).session;
          return { ops: [create, moveDoc(doc, from, created)], warnings: [] };
        },
      };
    }
    case 'title_from_other_file': {
      const { document: doc, session: o } = a;
      const hasFile = doc.originalName !== null;
      const retitle = (to: string): RepairOp[] =>
        to === doc.title
          ? []
          : [{ op: 'retitleDoc', docId: doc.id, docName: clip(doc.name, 1000), from: doc.title, to }];
      const fromFile = (): RepairOp[] => retitle(deckTitleFromFile(doc.name, o));
      const toSession = (): RepairOp[] => retitle(o.displayTitle);
      const warn = ['Wiki links that use the old title will no longer match it.'];
      const source = a.sources.length === 1 && a.variant === 'other_session' ? a.sources[0] : undefined;
      const fileOption = (isDefault: boolean): RepairOption => ({
        choice: { kind: 'retitle_from_file' },
        label: 'Retitle the deck from its file name',
        isDefault,
      });
      if (a.variant === 'own_session')
        return {
          options: [fileOption(true)],
          build: () => ({ ops: fromFile(), warnings: warn }),
        };
      // Default: the deck takes its own session's title. If its file name would then still disagree with the
      // session (which re-reports the same problem), the file-name title is the default instead.
      const sessionFixes = repairEffect(state, { anomalyId: a.id, ops: toSession() }).resolved;
      const fileDefault = hasFile && !sessionFixes;
      return {
        options: [
          {
            choice: { kind: 'retitle_to_session' },
            label: `Retitle the deck to ${o.displayTitle}`,
            isDefault: !fileDefault,
          },
          ...(hasFile ? [fileOption(fileDefault)] : []),
          ...(source
            ? [
                {
                  choice: { kind: 'move_to_source' } as RepairChoice,
                  label: `Move the deck to ${source.displayTitle}`,
                  isDefault: false,
                },
              ]
            : []),
        ],
        build: (choice) => {
          if (choice.kind === 'move_to_source' && source)
            return { ops: [moveDoc(doc, ptrOf(o), ptrOf(source))], warnings: [] };
          const ops = choice.kind === 'retitle_from_file' ? fromFile() : toSession();
          return { ops, warnings: warn };
        },
      };
    }
    case 'unnumbered_deck': {
      const { document: doc, candidates } = a;
      const first = candidates[0];
      return {
        options: [
          {
            choice: first ? { kind: 'attach', sessionId: first.id } : { kind: 'attach' },
            label: first ? `Attach the deck to ${first.displayTitle}` : 'Attach the deck to a session',
            isDefault: true,
          },
        ],
        build: (choice) => {
          if (choice.kind !== 'attach') throw new RepairPlanError('choice_not_available', 'Not available.');
          if (choice.sessionId) {
            const s = state.sessions.find((x) => x.id === choice.sessionId);
            if (!s) throw new RepairPlanError('bad_session', 'That session no longer exists.');
            return { ops: [moveDoc(doc, null, ptrOf(s))], warnings: [] };
          }
          if (a.parsedNumber === undefined)
            throw new RepairPlanError('choice_not_available', 'The file name has no number: pick a session.');
          const title = parseSessionName(doc.name)?.title ?? '';
          const create = createSessionOp(a.parsedKind, a.parsedNumber, title);
          const created = (create as Extract<RepairOp, { op: 'createSession' }>).session;
          return { ops: [create, moveDoc(doc, null, created)], warnings: [] };
        },
      };
    }
  }
}

/** The title a deck gets from its file name, the way an upload names it: "Lecture 3 — Sync". */
function deckTitleFromFile(name: string, o: { kind: SessionKind; number: number }): string {
  const p = parseSessionName(name);
  // A file that names no number says nothing about the session's number, so it keeps the session's kind and number.
  if (p) return displayTitleOf(p.number === undefined ? o.kind : p.kind, p.number ?? o.number, p.title);
  return name
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
}

/** Applies ops to a copy of the state. Pure; mirrors what the database writes, including the FK set-null. */
export function simulateRepair(state: RepairState, ops: RepairOp[]): RepairState {
  const next = structuredClone(state);
  const asId = (p: SessionPtr | null): string | null => (p ? p.id : null);
  for (const op of ops) {
    switch (op.op) {
      case 'moveDoc': {
        const d = next.documents.find((x) => x.id === op.docId);
        if (d) d.sessionId = asId(op.to);
        break;
      }
      case 'moveNote': {
        const n = next.notes.find((x) => x.id === op.noteId);
        if (n) n.sessionId = asId(op.to);
        break;
      }
      case 'retitleDoc': {
        const d = next.documents.find((x) => x.id === op.docId);
        if (d) d.title = op.to;
        break;
      }
      case 'createSession':
        next.sessions.push({
          id: op.session.id,
          kind: op.session.kind,
          number: op.number,
          title: op.title,
          displayTitle: displayTitleOf(op.session.kind, op.number, op.title),
          createdAt: new Date(8.64e15),
          hasNoteText: false,
        });
        break;
      case 'renumberSession': {
        const s = next.sessions.find((x) => x.id === op.session.id);
        if (s) {
          s.number = op.to;
          s.displayTitle = displayTitleOf(s.kind, s.number, s.title);
        }
        break;
      }
      case 'retitleSession': {
        const s = next.sessions.find((x) => x.id === op.session.id);
        if (s) {
          s.title = op.to;
          s.displayTitle = displayTitleOf(s.kind, s.number, s.title);
        }
        break;
      }
      case 'restoreSession': {
        const { snapshot: s } = op;
        next.sessions.push({
          id: s.id,
          kind: s.kind,
          number: s.number,
          title: s.title,
          displayTitle: displayTitleOf(s.kind, s.number, s.title),
          createdAt: new Date(s.createdAt),
          hasNoteText: false,
        });
        break;
      }
      case 'deleteSession': {
        next.sessions = next.sessions.filter((x) => x.id !== op.session.id);
        for (const d of next.documents) if (d.sessionId === op.session.id) d.sessionId = null;
        for (const n of next.notes) if (n.sessionId === op.session.id) n.sessionId = null;
        break;
      }
    }
  }
  const textual = new Set(next.notes.filter((n) => n.hasText && n.sessionId).map((n) => n.sessionId));
  for (const s of next.sessions) s.hasNoteText = textual.has(s.id);
  return next;
}

const anomalyIds = (state: RepairState): Set<string> =>
  new Set(findSessionAnomalies(state).anomalies.map((x) => x.id));

/** What the plan leaves behind: is the anomaly gone, and which new anomalies appear. */
export function repairEffect(
  state: RepairState,
  plan: Pick<RepairPlan, 'anomalyId' | 'ops'>,
): { resolved: boolean; introduced: SessionAnomaly[] } {
  const before = anomalyIds(state);
  const after = findSessionAnomalies(simulateRepair(state, plan.ops)).anomalies;
  return {
    resolved: !after.some((x) => x.id === plan.anomalyId),
    introduced: after.filter((x) => !before.has(x.id)),
  };
}

/**
 * Plans the repair for one anomaly. With no `choice` it uses the default option. Throws `RepairPlanError`
 * when the anomaly is gone, the choice is not offered or not possible, or the plan would add a duplicate number.
 */
export function planRepair(
  state: RepairState,
  anomalyId: string,
  choice?: RepairChoice,
  actor: string | null = null,
): RepairPlan {
  const anomaly = findSessionAnomalies(state).anomalies.find((x) => x.id === anomalyId);
  if (!anomaly) throw new RepairPlanError('anomaly_not_found', 'That problem is already fixed.');
  const { options, build } = planned(state, anomaly);
  const base = choice ? options.find((o) => o.choice.kind === choice.kind) : options.find((o) => o.isDefault);
  if (!base) throw new RepairPlanError('choice_not_available', 'That fix is not available for this problem.');
  const defined = Object.fromEntries(Object.entries(choice ?? {}).filter(([, v]) => v !== undefined));
  const chosen = { ...base.choice, ...defined } as RepairChoice;
  const { ops, warnings } = build(chosen);
  if (ops.length === 0) throw new RepairPlanError('nothing_to_do', 'Nothing to change.');
  const dupBefore = anomalyIds(state);
  const gained = findSessionAnomalies(simulateRepair(state, ops)).anomalies.some(
    (x) => x.kind === 'duplicate_number' && !dupBefore.has(x.id),
  );
  if (gained) throw new RepairPlanError('number_taken', 'That number is already used by another session.');
  return { anomalyId, choice: chosen, options, ops, warnings, digest: planDigest(ops), actor };
}
