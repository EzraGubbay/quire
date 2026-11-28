/**
 * Session repair operation model.
 *
 * A repair is a list of small row-level operations. Every operation carries display labels, so the preview,
 * the history list and conflict messages render without joins, even after the rows are gone.
 *
 * Pure on purpose: it lives in core, so it imports only `zod`, `node:crypto` and shared types.
 */
import { createHash } from 'node:crypto';
import { SESSION_KINDS, type SessionKind } from '@quire/shared';
import { z } from 'zod';

export interface SessionPtr {
  id: string;
  kind: SessionKind;
  /** The session's displayed title at plan time. */
  label: string;
}

/** The one session a plan may create; later operations in the same plan refer to it by this id. */
export const NEW_SESSION = 'new:1';

export type RepairOp =
  | { op: 'moveDoc'; docId: string; docName: string; from: SessionPtr | null; to: SessionPtr | null }
  | {
      op: 'moveNote';
      noteId: string;
      noteTitle: string;
      from: SessionPtr | null;
      to: SessionPtr | null;
      /** The plan relied on this note having no text (it is unlinked or moved as an empty note); apply checks it. */
      requireEmpty?: true;
    }
  | { op: 'retitleDoc'; docId: string; docName: string; from: string; to: string }
  | { op: 'createSession'; session: SessionPtr; number: number; title: string }
  | {
      op: 'renumberSession';
      session: SessionPtr;
      from: number;
      to: number;
      restore?: true;
      /** Inverse-only: the session's `updated_at` before the repair, put back on undo so repairs chain. */
      restoreUpdatedAt?: string;
    }
  | {
      op: 'retitleSession';
      session: SessionPtr;
      from: string;
      to: string;
      /** Inverse-only: see `renumberSession`. */
      restoreUpdatedAt?: string;
    }
  | { op: 'deleteSession'; session: SessionPtr; number: number; title: string }
  /** Inverse-only: puts a deleted session back exactly as it was. */
  | {
      op: 'restoreSession';
      snapshot: {
        id: string;
        kind: SessionKind;
        number: number;
        title: string;
        date: string | null;
        createdAt: string;
        updatedAt: string;
      };
    };

export type RepairChoice =
  | { kind: 'merge'; keepId?: string }
  | { kind: 'renumber'; sessionId?: string; number?: number }
  | { kind: 'move_to_named' }
  | { kind: 'renumber_session' }
  | { kind: 'detach' }
  | { kind: 'retitle_from_file' }
  | { kind: 'retitle_to_session' }
  | { kind: 'move_to_source' }
  | { kind: 'attach'; sessionId?: string }
  | { kind: 'delete' };

const kind = z.enum(SESSION_KINDS);
const uuid = z.string().uuid();
/** A session id in an op: a real uuid, or the placeholder for the session the plan creates. */
const sessionId = z.union([uuid, z.literal(NEW_SESSION)]);
const label = z.string().max(500);
const name = z.string().max(1000);
/** Titles as stored (documents and sessions) are compared against the database, so they are never clipped; generous cap only. */
const title = z.string().max(100_000);
/** Session numbers as stored: any Postgres integer, so a stored op of an odd row still parses on undo. */
const num = z.number().int().min(0).max(2_147_483_647);
/** Numbers the owner may ask for in a repair choice. */
const choiceNum = z.number().int().min(0).max(999);
const ptr = z.object({ id: sessionId, kind, label });
const realPtr = z.object({ id: uuid, kind, label });

/** Zod twin of `RepairOp`; run it on every op read back from the database or the client. */
export const repairOpSchema: z.ZodType<RepairOp> = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('moveDoc'),
    docId: uuid,
    docName: name,
    from: ptr.nullable(),
    to: ptr.nullable(),
  }),
  z.object({
    op: z.literal('moveNote'),
    noteId: uuid,
    noteTitle: name,
    from: ptr.nullable(),
    to: ptr.nullable(),
    requireEmpty: z.literal(true).optional(),
  }),
  z.object({ op: z.literal('retitleDoc'), docId: uuid, docName: name, from: title, to: title }),
  z.object({ op: z.literal('createSession'), session: ptr, number: num, title }),
  z.object({
    op: z.literal('renumberSession'),
    session: realPtr,
    from: num,
    to: num,
    restore: z.literal(true).optional(),
    restoreUpdatedAt: z.string().optional(),
  }),
  z.object({
    op: z.literal('retitleSession'),
    session: ptr,
    from: title,
    to: title,
    restoreUpdatedAt: z.string().optional(),
  }),
  z.object({ op: z.literal('deleteSession'), session: realPtr, number: num, title }),
  z.object({
    op: z.literal('restoreSession'),
    snapshot: z.object({
      id: uuid,
      kind,
      number: num,
      title,
      date: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  }),
]);

/** Zod twin of `RepairChoice`. */
export const repairChoiceSchema: z.ZodType<RepairChoice> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('merge'), keepId: uuid.optional() }),
  z.object({ kind: z.literal('renumber'), sessionId: uuid.optional(), number: choiceNum.optional() }),
  z.object({ kind: z.literal('move_to_named') }),
  z.object({ kind: z.literal('renumber_session') }),
  z.object({ kind: z.literal('detach') }),
  z.object({ kind: z.literal('retitle_from_file') }),
  z.object({ kind: z.literal('retitle_to_session') }),
  z.object({ kind: z.literal('move_to_source') }),
  z.object({ kind: z.literal('attach'), sessionId: uuid.optional() }),
  z.object({ kind: z.literal('delete') }),
]);

/**
 * SHA-256 of the plan, as hex. Apply re-plans from fresh data and compares digests, so a preview that went
 * stale is refused. Ops are built with a fixed key order, so equal plans serialize identically.
 */
export function planDigest(ops: RepairOp[]): string {
  return createHash('sha256').update(JSON.stringify(ops)).digest('hex');
}
