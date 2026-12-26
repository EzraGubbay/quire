'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { z } from 'zod';
import { type IngestResult, ingest } from '@/core/intake/ingest';
import { MARKDOWN_EXT, MAX_MARKDOWN_UPLOAD_BYTES } from '@/core/intake/limits';
import { MAX_TITLE } from '@/core/intake/title';
import { type RenameNoteResult, renameNote } from '@/core/notes/rename';
import { db } from '@/db/client';
import type { Note } from '@/db/schema';
import { folderSchema, optionalUuid, ownedProjectOr404 } from '@/lib/action-helpers';
import { indexOwner, removeOwner } from '@/lib/ai/index';
import {
  estimateSynthesis,
  runSynthesis,
  type SynthesisEstimate,
  setSynthesizedFrom,
  startSynthesis,
  synthesizedFrom,
} from '@/lib/ai/synthesis';
import { createFolder, createMarkdownDocument } from '@/lib/documents';
import { intakeDeps } from '@/lib/intake';
import { requestEffects } from '@/lib/intake-effects';
import { markdownFromFile } from '@/lib/mcp/upload';
import { decodeMarkdown } from '@/lib/mobile/uploads';
import {
  createNote,
  deleteNote,
  getNote,
  isNoteFolder,
  moveNote,
  resolveTarget,
  splitWikiName,
  syncLinks,
  updateNote,
} from '@/lib/notes';
import { getOwnedProjectBySlug, projectBase } from '@/lib/projects';
import { requireViewer } from '@/lib/require-viewer';
import { actionErrorText } from '@/lib/user-error';

export interface ActionState {
  error?: string;
  ok?: boolean;
}

/** Also the answer for another project's folder, which must look like a missing one. */
const FOLDER_NOT_FOUND = 'Folder not found.';

const createSchema = z.object({
  slug: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  folderId: optionalUuid.optional(),
});

export async function createNoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const viewer = await requireViewer();
  const parsed = createSchema.safeParse({
    slug: formData.get('slug'),
    title: formData.get('title'),
    folderId: formData.get('folderId') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await ownedProjectOr404(viewer, parsed.data.slug);
  if (parsed.data.folderId && !(await isNoteFolder(project.id, parsed.data.folderId)))
    return { error: FOLDER_NOT_FOUND };
  const note = await createNote(project.id, parsed.data.title, '', {
    folderId: parsed.data.folderId ?? null,
  });
  after(() => indexOwner(project.id, 'note', note.id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/notes`);
  redirect(`${projectBase(project)}/notes/${note.slug}?edit=1`);
}

/**
 * Creates a note from an uploaded Markdown file: the leading `# heading` (else the file name) is the title. The same
 * title with the same text answers with the existing note; with other text it is refused, so nothing is overwritten.
 */
export async function uploadNoteAction(
  formData: FormData,
): Promise<ActionState & { noteSlug?: string; duplicate?: boolean }> {
  const viewer = await requireViewer();
  const folderId = optionalUuid.safeParse(formData.get('folderId') ?? '');
  const file = formData.get('file');
  if (!(file instanceof File)) return { error: 'Choose a Markdown file.' };
  if (!MARKDOWN_EXT.test(file.name)) return { error: 'Only Markdown files (.md or .markdown) are accepted.' };
  if (file.size > MAX_MARKDOWN_UPLOAD_BYTES) return { error: 'That file is larger than 2 MB.' };
  const text = decodeMarkdown(new Uint8Array(await file.arrayBuffer()));
  if (text === null) return { error: 'That file is not UTF-8 text.' };
  if (!text.trim()) return { error: 'That file is empty.' };
  const project = await ownedProjectOr404(viewer, String(formData.get('slug') ?? ''));
  if (folderId.success && folderId.data && !(await isNoteFolder(project.id, folderId.data)))
    return { error: FOLDER_NOT_FOUND };
  let result: IngestResult;
  try {
    result = await ingest(
      {
        projectId: project.id,
        folderId: folderId.success ? folderId.data : null,
        onDuplicate: 'return',
        file: { kind: 'note', ...markdownFromFile(text, undefined, file.name) },
      },
      intakeDeps(requestEffects(project)),
    );
    if (result.section !== 'notes') throw new Error('unexpected ingest result');
  } catch (err) {
    return { error: actionErrorText(err, 'note-upload', 'Could not save that note. Try again.') };
  }
  if (result.status === 'title_taken') {
    return {
      error: `A note named “${result.note.title}” already exists with different text. Change the file’s title and try again.`,
    };
  }
  return {
    ok: true,
    noteSlug: result.note.slug,
    ...(result.status === 'duplicate' ? { duplicate: true } : {}),
  };
}

export async function createNoteFolderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const viewer = await requireViewer();
  const parsed = folderSchema.safeParse({
    slug: formData.get('slug'),
    name: formData.get('name'),
    parentId: formData.get('parentId') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await ownedProjectOr404(viewer, parsed.data.slug);
  if (parsed.data.parentId && !(await isNoteFolder(project.id, parsed.data.parentId)))
    return { error: FOLDER_NOT_FOUND };
  await createFolder(project.id, parsed.data.name, parsed.data.parentId, 'notes');
  revalidatePath(`${projectBase(project)}/notes`);
  return { ok: true };
}

export async function moveNoteAction(slug: string, noteId: string, folderId: string | null): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  await moveNote(project.id, noteId, folderId);
  revalidatePath(`${projectBase(project)}/notes`);
}

const patchSchema = z.object({
  // Judged by `renameNote` after the text is saved: refusing a title here would lose the text with it.
  title: z.string().optional(),
  body: z.string().max(2_000_000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).optional(),
});

/** When the note last changed (ISO string), for live read views polling from another device. */
export async function noteVersionAction(slug: string, id: string): Promise<string | null> {
  const viewer = await requireViewer();
  const project = await getOwnedProjectBySlug(viewer, slug);
  if (!project) return null;
  const note = await getNote(project.id, id);
  return note ? note.updatedAt.toISOString() : null;
}

function titleErrorText(r: RenameNoteResult | undefined): string | undefined {
  if (r?.status === 'title-taken') {
    return `Text saved. Title not saved: a ${r.by.kind} named “${r.by.title}” already exists.`;
  }
  if (r?.status === 'invalid-title') {
    return `Text saved. Title not saved: it is empty, longer than ${MAX_TITLE} characters or has a character that cannot be used.`;
  }
  return undefined;
}

/**
 * Saves the editor's text, tags and title. The text is saved first and on its own, so a title that cannot be used
 * never costs the user what they wrote: the old title stays and `titleError` says why.
 */
export async function updateNoteAction(
  slug: string,
  id: string,
  patch: z.input<typeof patchSchema>,
): Promise<ActionState & { noteSlug?: string; titleError?: string }> {
  const viewer = await requireViewer();
  const parsed = patchSchema.safeParse(patch);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await ownedProjectOr404(viewer, slug);
  const { title, ...rest } = parsed.data;
  const saved = await updateNote(project.id, id, rest);
  if (!saved) return { error: 'Note not found' };
  const renamed = title === undefined ? undefined : await renameNote(db, project.id, id, title);
  const row = renamed && 'note' in renamed ? renamed.note : saved;
  const titleError = titleErrorText(renamed);
  after(() => indexOwner(project.id, 'note', id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/notes`);
  revalidatePath(`${projectBase(project)}/notes/${row.slug}`);
  return { ok: true, noteSlug: row.slug, ...(titleError ? { titleError } : {}) };
}

export async function deleteNoteAction(slug: string, id: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  await deleteNote(project.id, id);
  await removeOwner(project.id, 'note', id);
  revalidatePath(`${projectBase(project)}/notes`);
  redirect(`${projectBase(project)}/notes`);
}

/**
 * Follows a [[wiki link]]: opens the note or document it names, creating an empty note when nothing matches.
 * `Name#14` opens a document at page 14; `Name#heading` jumps to that heading in a note.
 */
export async function followWikiLinkAction(slug: string, raw: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  const base = projectBase(project);
  const { name, anchor } = splitWikiName(raw);
  const target = await resolveTarget(project.id, name);
  if (target?.kind === 'document') {
    const page = anchor && /^\d+$/.test(anchor) ? `?page=${anchor}` : '';
    redirect(`${base}/documents/${target.id}${page}`);
  }
  if (target?.kind === 'note') {
    const note = await getNote(project.id, target.id);
    const hash =
      anchor && !/^\d+$/.test(anchor)
        ? `#${encodeURIComponent(anchor.toLowerCase().replace(/\s+/g, '-'))}`
        : '';
    redirect(`${base}/notes/${note?.slug ?? target.id}${hash}`);
  }
  if (target?.kind === 'source') redirect(`${base}/sources`);
  const note = await createNote(project.id, name);
  revalidatePath(`${base}/notes`);
  redirect(`${base}/notes/${note.slug}?edit=1`);
}

/** Turns a note into a Markdown document (same body), deleting the note. */
export async function promoteNoteAction(slug: string, id: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  const note = await getNote(project.id, id);
  if (!note) throw new Error('note not found');
  const doc = await createMarkdownDocument(project.id, note.title, note.body, null);
  await syncLinks(project.id, 'document', doc.id, note.body);
  await deleteNote(project.id, id);
  await removeOwner(project.id, 'note', id);
  after(() => indexOwner(project.id, 'document', doc.id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/notes`);
  revalidatePath(`${projectBase(project)}/documents`);
  redirect(`${projectBase(project)}/documents/${doc.id}`);
}

export async function estimateSynthesisAction(slug: string, rawNoteId: string): Promise<SynthesisEstimate> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  return estimateSynthesis(project.id, rawNoteId);
}

/** Creates the synthesized note at once (generating) and runs the model after the response. */
export async function synthesizeAction(
  slug: string,
  rawNoteId: string,
  title: string,
): Promise<ActionState & { noteSlug?: string }> {
  const viewer = await requireViewer();
  const clean = title.trim().slice(0, 200);
  if (!clean) return { error: 'Give the synthesized note a title.' };
  const project = await ownedProjectOr404(viewer, slug);
  let target: Note;
  try {
    target = await startSynthesis(project.id, rawNoteId, clean);
  } catch (err) {
    return { error: actionErrorText(err, 'synthesis', 'Could not start the synthesis. Try again.') };
  }
  after(() => runSynthesis(project.id, target.id));
  revalidatePath(`${projectBase(project)}/notes`);
  return { ok: true, noteSlug: target.slug };
}

/** Re-runs a failed synthesis into the same note (keeps the title). */
export async function retrySynthesisAction(slug: string, noteId: string): Promise<ActionState> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  const raw = await synthesizedFrom(project.id, noteId);
  if (!raw) return { error: 'This note has no source note to synthesize from.' };
  try {
    const est = await estimateSynthesis(project.id, raw.id);
    const { assertBudget } = await import('@/lib/ai/ledger');
    await assertBudget(est.costUsd);
  } catch (err) {
    return { error: actionErrorText(err, 'synthesis-retry', 'Could not retry the synthesis. Try again.') };
  }
  await updateNote(project.id, noteId, { status: 'generating', error: null });
  after(() => runSynthesis(project.id, noteId));
  revalidatePath(`${projectBase(project)}/notes`);
  return { ok: true };
}

/** Hand-written synthesized notes can point at the raw note they came from. */
export async function setSynthesizedFromAction(
  slug: string,
  noteId: string,
  rawNoteId: string | null,
): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  // Both notes must be this project's: a link naming another project's note is never written.
  if (!(await getNote(project.id, noteId))) return;
  if (rawNoteId && !(await getNote(project.id, rawNoteId))) return;
  await setSynthesizedFrom(project.id, noteId, rawNoteId);
  revalidatePath(`${projectBase(project)}/notes`, 'layout');
}
