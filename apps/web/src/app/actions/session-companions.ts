'use server';

import { type CompanionMark, markOpSchema } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { Viewer } from '@/core/identity/viewer';
import { getOwnedProjectBySlug, projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import { requireViewer } from '@/lib/require-viewer';
import {
  CompanionInputError,
  changeMarks,
  putCompanion,
  setPreQuestionAnswer,
} from '@/lib/session-companions';
import { getSession } from '@/lib/sessions';

export interface CompanionActionResult {
  ok?: true;
  error?: string;
}

const idSchema = z.string().uuid();

/**
 * The viewer's course and session behind a slug and a session id, or the error to return. Another user's course
 * reads as missing. Never throws.
 */
async function courseSession(viewer: Viewer, slug: string, sessionId: string) {
  if (!idSchema.safeParse(sessionId).success) return { error: 'Session not found' } as const;
  const project = await getOwnedProjectBySlug(viewer, slug);
  if (project?.kind !== 'course') return { error: 'Course not found' } as const;
  const session = await getSession(project.id, sessionId);
  if (!session) return { error: 'Session not found' } as const;
  return { project, session } as const;
}

/** Sets, replaces or (with an empty string) removes the session's recording link. */
export async function setRecordingUrlAction(
  slug: string,
  sessionId: string,
  url: string,
): Promise<CompanionActionResult> {
  const viewer = await requireViewer();
  // The row records who wrote it by login.
  const login = await requireSession();
  if (typeof url !== 'string' || url.length > 2048) return { error: 'The link is too long.' };
  const found = await courseSession(viewer, slug, sessionId);
  if ('error' in found) return { error: found.error };
  try {
    await putCompanion(sessionId, { recordingUrl: url.trim() || null }, login);
  } catch (e) {
    if (e instanceof CompanionInputError) return { error: e.message };
    throw e;
  }
  const tab = found.session.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${projectBase(found.project)}/${tab}/${sessionId}`);
  return { ok: true };
}

const answerSchema = z
  .object({
    index: z.number().int().min(0).max(4),
    q: z.string().max(500),
    answer: z.string().max(4000),
  })
  .strict();

/**
 * Autosaves the student's answer to one pre-question. It does not revalidate: a re-render would reset the
 * textareas mid-typing, and the page is dynamic, so a reload is fresh.
 */
export async function savePreQuestionAnswerAction(
  slug: string,
  sessionId: string,
  input: unknown,
): Promise<CompanionActionResult> {
  const viewer = await requireViewer();
  const login = await requireSession();
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const found = await courseSession(viewer, slug, sessionId);
  if ('error' in found) return { error: found.error };
  const { index, q, answer } = parsed.data;
  const saved = await setPreQuestionAnswer(sessionId, index, q, answer, login);
  return saved ? { ok: true } : { error: 'The questions changed; reload the page.' };
}

export interface MarkActionResult {
  marks?: CompanionMark[];
  error?: string;
}

/**
 * Applies one change (add, note, cleared or delete) to the session's "?" marks and returns the stored list. It does
 * not revalidate: the client holds the list, and a re-render on every tap would reset inputs.
 */
export async function changeMarkAction(
  slug: string,
  sessionId: string,
  op: unknown,
): Promise<MarkActionResult> {
  const viewer = await requireViewer();
  const login = await requireSession();
  const parsed = markOpSchema.safeParse(op);
  if (!parsed.success) return { error: 'Invalid mark change' };
  const found = await courseSession(viewer, slug, sessionId);
  if ('error' in found) return { error: found.error };
  try {
    return { marks: await changeMarks(sessionId, parsed.data, login) };
  } catch (e) {
    if (e instanceof CompanionInputError) return { error: e.message };
    throw e;
  }
}
