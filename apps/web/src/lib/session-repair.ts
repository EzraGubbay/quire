import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { RepairNote, RepairState } from '@/core/sessions/repair';
import type { RepairChoice, RepairOp } from '@/core/sessions/repair-ops';
import { db } from '@/db/client';
import { notes, sessionRepairs } from '@/db/schema';
import { loadIntegrityInputs } from '@/lib/session-integrity';

/**
 * The course state a repair is planned from: the integrity input plus every note tied to a session.
 * Each session's `hasNoteText` is derived from the same notes query that feeds the notes list, so the two
 * cannot disagree when a note is autosaved between two reads. Read-only.
 */
export async function loadRepairState(projectId: string): Promise<RepairState> {
  const [inputs, noteRows] = await Promise.all([
    loadIntegrityInputs([projectId]),
    db
      .select({
        id: notes.id,
        title: notes.title,
        sessionId: notes.sessionId,
        createdAt: notes.createdAt,
        hasText: sql<boolean>`${notes.body} ~ '[^[:space:]]'`,
      })
      .from(notes)
      .where(and(eq(notes.projectId, projectId), isNotNull(notes.sessionId))),
  ]);
  const input = inputs.get(projectId) ?? { sessions: [], documents: [] };
  const list: RepairNote[] = noteRows.map((n) => ({
    id: n.id,
    title: n.title,
    sessionId: n.sessionId,
    hasText: n.hasText,
    createdAt: n.createdAt,
  }));
  const textual = new Set(list.filter((n) => n.hasText).map((n) => n.sessionId));
  return {
    ...input,
    sessions: input.sessions.map((s) => ({ ...s, hasNoteText: textual.has(s.id) })),
    notes: list,
  };
}

export interface SessionRepairEntry {
  id: string;
  anomalyId: string;
  choice: RepairChoice;
  ops: RepairOp[];
  actorLogin: string | null;
  appliedAt: Date;
  undoneAt: Date | null;
  /** True only for the newest repair that has not been undone: undo goes newest first. */
  canUndo: boolean;
}

/** Recent repairs of one course, newest first. Read-only. */
export async function listSessionRepairs(projectId: string, limit = 10): Promise<SessionRepairEntry[]> {
  const rows = await db
    .select()
    .from(sessionRepairs)
    .where(eq(sessionRepairs.projectId, projectId))
    .orderBy(desc(sessionRepairs.appliedAt), desc(sessionRepairs.id))
    .limit(limit);
  const newestActive = rows.find((r) => r.undoneAt === null)?.id;
  return rows.map((r) => ({
    id: r.id,
    anomalyId: r.anomalyId,
    choice: r.choice,
    ops: r.ops,
    actorLogin: r.actorLogin,
    appliedAt: r.appliedAt,
    undoneAt: r.undoneAt,
    canUndo: r.id === newestActive,
  }));
}
