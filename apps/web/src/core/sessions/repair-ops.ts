/**
 * Session repair operation model.
 *
 * A repair is a list of small row-level operations. Every operation carries display labels, so the preview,
 * the history list and conflict messages render without joins, even after the rows are gone.
 *
 * Pure on purpose: it lives in core, so it imports only shared types.
 */
import type { SessionKind } from '@quire/shared';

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
  | { op: 'moveNote'; noteId: string; noteTitle: string; from: SessionPtr | null; to: SessionPtr | null }
  | { op: 'retitleDoc'; docId: string; docName: string; from: string; to: string }
  | { op: 'createSession'; session: SessionPtr; number: number; title: string }
  | { op: 'renumberSession'; session: SessionPtr; from: number; to: number; restore?: true }
  | { op: 'retitleSession'; session: SessionPtr; from: string; to: string }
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
