'use server';

import { SESSION_KINDS, type SessionKind } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { z } from 'zod';
import { ingest } from '@/core/intake/ingest';
import type { Note, Session } from '@/db/schema';
import { indexOwner, removeOwner } from '@/lib/ai/index';
import { builtinFolder, deleteDocument, getDocument } from '@/lib/documents';
import { intakeDeps } from '@/lib/intake';
import { deckErrorText, requestEffects } from '@/lib/intake-effects';
import { clearSessionNote, createNote, getNote, listNotes, sessionNote, updateNote } from '@/lib/notes';
import { getProjectBySlug, projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import {
  attachDocumentToSession,
  attachWarning,
  createSession,
  deleteSession,
  getSession,
  SESSION_LABEL,
  SessionNumberTakenError,
  sessionFromFileName,
  sessionTitle,
  updateSession,
} from '@/lib/sessions';

export interface ActionState {
  error?: string;
  ok?: boolean;
  created?: number;
  /** A non-blocking note, e.g. a file name that points at a different session than the one it landed in. */
  warning?: string;
}

// Keep this at/under the server-side ceilings (next.config `serverActions.bodySizeLimit` and
// `proxyClientMaxBodySize`, both 100 MB) so an oversized deck is refused with a clear message instead of
// being truncated by the proxy into an "Unexpected end of form" 500. Streaming uploads (tracked separately)
// would let this grow without buffering the whole file in memory.
const MAX_DECK_BYTES = 100 * 1024 * 1024;
const DECK_EXT = /\.(pdf|pptx?|key|odp)$/i;

async function projectOr404(slug: string) {
  const project = await getProjectBySlug(slug);
  if (!project) throw new Error('project not found');
  return project;
}

const kindSchema = z.enum(SESSION_KINDS);
const todayIso = () => new Date().toISOString().slice(0, 10);

const createSchema = z.object({
  slug: z.string().min(1),
  kind: kindSchema,
  number: z.coerce.number().int().min(0).max(999).optional(),
  title: z.string().trim().max(200).default(''),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .or(z.literal(''))
    .default(''),
});

export async function createSessionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const parsed = createSchema.safeParse({
    slug: formData.get('slug'),
    kind: formData.get('kind'),
    number: formData.get('number') || undefined,
    title: formData.get('title') ?? '',
    date: formData.get('date') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await projectOr404(parsed.data.slug);
  if (project.kind !== 'course') return { error: 'Sessions belong to courses.' };
  let s: Session;
  try {
    s = await createSession(project.id, {
      kind: parsed.data.kind,
      number: parsed.data.number,
      title: parsed.data.title,
      date: parsed.data.date || todayIso(),
    });
  } catch (err) {
    if (err instanceof SessionNumberTakenError) return { error: err.message };
    throw err;
  }
  const tab = parsed.data.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${projectBase(project)}/${tab}`);
  redirect(`${projectBase(project)}/${tab}/${s.id}`);
}

/**
 * Drop one or many files on the Lectures/Recitations tab. Each file becomes a session (number and title parsed from
 * its name, date today) with the file attached; `sessionId` attaches every file to an existing session instead.
 */
export async function dropSessionFilesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const slug = String(formData.get('slug') ?? '');
  const kind = kindSchema.safeParse(formData.get('kind'));
  if (!kind.success) return { error: 'Unknown session kind' };
  const sessionId = String(formData.get('sessionId') ?? '') || null;
  const files = formData.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return { error: 'Drop a PDF or PowerPoint file.' };
  for (const f of files) {
    if (!DECK_EXT.test(f.name)) return { error: `${f.name}: only PDF, PPTX, KEY or ODP files are accepted.` };
    if (f.size > MAX_DECK_BYTES) return { error: `${f.name} is larger than 100 MB.` };
  }
  const project = await projectOr404(slug);
  if (project.kind !== 'course') return { error: 'Sessions belong to courses.' };
  const base = projectBase(project);
  let created = 0;
  let firstId: string | null = null;
  const existing = sessionId ? await getSession(project.id, sessionId) : null;
  const warnings: string[] = [];
  // Larger numbers first so "Lecture 10" and "Lecture 2" dropped together land in order either way.
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const file of sorted) {
    const data = new Uint8Array(await file.arrayBuffer());
    let target = sessionId;
    let title: string | undefined;
    let attached: Pick<Session, 'kind' | 'number'> | null | undefined = existing;
    if (!target) {
      const parsed = sessionFromFileName(file.name);
      let s: Session;
      try {
        s = await createSession(project.id, {
          kind: kind.data,
          number: parsed.number,
          title: parsed.title,
          date: todayIso(),
        });
      } catch (err) {
        if (!(err instanceof SessionNumberTakenError)) throw err;
        const taken = `${SESSION_LABEL[err.kind].one} ${err.number}`;
        return { error: `${file.name}: ${err.message} Drop the file on ${taken} to add it there.`, created };
      }
      target = s.id;
      attached = s;
      title = sessionTitle(s);
      created++;
      firstId ??= s.id;
    }
    try {
      await ingest(
        {
          projectId: project.id,
          folderId: null,
          sessionId: target,
          onDuplicate: 'create',
          file: { kind: 'deck', fileName: file.name, data, title },
        },
        intakeDeps(requestEffects(project)),
      );
    } catch (err) {
      return { error: deckErrorText(err, file.name), created };
    }
    const w = attached ? attachWarning(attached, file.name) : undefined;
    if (w) warnings.push(w);
  }
  const tab = kind.data === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${base}/${tab}`);
  revalidatePath(`${base}/documents`);
  if (sessionId) revalidatePath(`${base}/${tab}/${sessionId}`);
  // A warning would be lost on redirect, so a flagged single drop stays on the list.
  if (created === 1 && firstId && files.length === 1 && warnings.length === 0)
    redirect(`${base}/${tab}/${firstId}`);
  return { ok: true, created, ...(warnings.length ? { warning: warnings.join(' ') } : {}) };
}

const patchSchema = z.object({
  number: z.number().int().min(0).max(999).optional(),
  title: z.string().trim().max(200).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

export async function updateSessionAction(
  slug: string,
  id: string,
  patch: z.input<typeof patchSchema>,
): Promise<ActionState> {
  await requireSession();
  const parsed = patchSchema.safeParse(patch);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await projectOr404(slug);
  const s = await getSession(project.id, id);
  if (!s) return { error: 'Not found' };
  try {
    await updateSession(project.id, id, parsed.data);
  } catch (err) {
    if (err instanceof SessionNumberTakenError) return { error: err.message };
    throw err;
  }
  const tab = s.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${projectBase(project)}/${tab}`);
  revalidatePath(`${projectBase(project)}/${tab}/${id}`);
  return { ok: true };
}

export async function deleteSessionAction(slug: string, id: string): Promise<void> {
  await requireSession();
  const project = await projectOr404(slug);
  const s = await getSession(project.id, id);
  if (!s) return;
  await deleteSession(project.id, id);
  const tab = s.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${projectBase(project)}/${tab}`);
  redirect(`${projectBase(project)}/${tab}`);
}

/**
 * Move a deck to a different lecture/recitation (or `null` to unassign it). Validates the target session and
 * revalidates both the source and target detail routes (not just the list pages) so both reflect the move.
 */
export async function moveDeckToSessionAction(
  slug: string,
  documentId: string,
  sessionId: string | null,
): Promise<ActionState> {
  await requireSession();
  const project = await projectOr404(slug);
  const doc = await getDocument(project.id, documentId);
  if (!doc) return { error: 'Deck not found' };
  const target = sessionId ? await getSession(project.id, sessionId) : null;
  if (sessionId && !target) return { error: 'That lecture no longer exists.' };
  const source = doc.sessionId ? await getSession(project.id, doc.sessionId) : null;

  await attachDocumentToSession(project.id, documentId, sessionId);
  const warning = target ? attachWarning(target, doc.originalName ?? doc.title) : undefined;

  const base = projectBase(project);
  revalidatePath(`${base}/lectures`);
  revalidatePath(`${base}/recitations`);
  revalidatePath(`${base}/documents`);
  for (const sess of [source, target]) {
    if (sess) revalidatePath(`${base}/${sess.kind === 'lecture' ? 'lectures' : 'recitations'}/${sess.id}`);
  }
  return { ok: true, ...(warning ? { warning } : {}) };
}

/** Deletes a deck (the PDF/pptx document and its pages); the lecture and its note are untouched. */
export async function deleteDeckAction(slug: string, documentId: string): Promise<void> {
  await requireSession();
  const project = await projectOr404(slug);
  const doc = await getDocument(project.id, documentId);
  await deleteDocument(project.id, documentId);
  await removeOwner(project.id, 'document', documentId);
  revalidatePath(`${projectBase(project)}/documents`);
  const session = doc?.sessionId ? await getSession(project.id, doc.sessionId) : null;
  if (session) {
    const tab = session.kind === 'lecture' ? 'lectures' : 'recitations';
    revalidatePath(`${projectBase(project)}/${tab}/${session.id}`);
    redirect(`${projectBase(project)}/${tab}/${session.id}`);
  }
  redirect(`${projectBase(project)}/documents`);
}

/**
 * Makes an existing note the session's note. Any note currently tied to the session is only unlinked (never
 * deleted) and stays in Notes; the chosen note is tied in its place.
 */
export async function setSessionNoteAction(
  slug: string,
  sessionId: string,
  noteId: string,
): Promise<ActionState & { note?: Note }> {
  await requireSession();
  const project = await projectOr404(slug);
  const s = await getSession(project.id, sessionId);
  if (!s) return { error: 'Session not found' };
  const target = await getNote(project.id, noteId);
  if (!target) return { error: 'Note not found' };
  await clearSessionNote(project.id, sessionId, noteId);
  const updated = await updateNote(project.id, noteId, { sessionId });
  const tab = s.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${projectBase(project)}/${tab}/${sessionId}`);
  revalidatePath(`${projectBase(project)}/notes`);
  return { ok: true, note: updated ?? target };
}

/**
 * Creates a fresh empty note and makes it the session's note. The previously tied note is only unlinked, never
 * deleted — it stays in Notes.
 */
export async function newSessionNoteAction(
  slug: string,
  sessionId: string,
): Promise<ActionState & { note?: Note }> {
  await requireSession();
  const project = await projectOr404(slug);
  const s = await getSession(project.id, sessionId);
  if (!s) return { error: 'Session not found' };
  await clearSessionNote(project.id, sessionId);
  const raw = await builtinFolder(project.id, 'raw');
  const title = `${SESSION_LABEL[s.kind].one} ${s.number}${s.title ? ` — ${s.title}` : ''} notes`;
  const note = await createNote(project.id, title, '', { folderId: raw?.id ?? null, sessionId });
  const tab = s.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${projectBase(project)}/${tab}/${sessionId}`);
  revalidatePath(`${projectBase(project)}/notes`);
  return { ok: true, note };
}

/** Notes offered in the "choose this lecture's note" picker: ready notes, newest first. */
export async function listNoteOptionsAction(
  slug: string,
): Promise<{ id: string; title: string; sessionId: string | null }[]> {
  await requireSession();
  const project = await projectOr404(slug);
  const notes = await listNotes(project.id);
  return notes
    .filter((n) => n.status === 'ready')
    .map((n) => ({ id: n.id, title: n.title, sessionId: n.sessionId }));
}

/** The raw note taken in a session, created in the Raw folder on first use. */
export async function sessionNoteAction(slug: string, sessionId: string): Promise<Note> {
  await requireSession();
  const project = await projectOr404(slug);
  const existing = await sessionNote(project.id, sessionId);
  if (existing) return existing;
  const s = await getSession(project.id, sessionId);
  if (!s) throw new Error('session not found');
  const raw = await builtinFolder(project.id, 'raw');
  const title = `${SESSION_LABEL[s.kind].one} ${s.number}${s.title ? ` — ${s.title}` : ''} notes`;
  const note = await createNote(project.id, title, '', { folderId: raw?.id ?? null, sessionId });
  revalidatePath(`${projectBase(project)}/notes`);
  return note;
}

/** Autosave from the lecture page: body only, no slug change, no redirect. */
export async function saveSessionNoteAction(
  slug: string,
  noteId: string,
  body: string,
): Promise<ActionState> {
  await requireSession();
  const project = await projectOr404(slug);
  const note = await getNote(project.id, noteId);
  if (!note) return { error: 'Note not found' };
  await updateNote(project.id, noteId, { body });
  after(() => indexOwner(project.id, 'note', noteId).catch(() => {}));
  return { ok: true };
}

export type { SessionKind };
