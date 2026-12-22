// Data functions behind list_notes, get_note, replace_note and rename_note: resolve the project in the server's scope,
// call the core note rules, and shape the answer for a model. Errors are thrown as NoteToolError with actionable text;
// the SDK turns them into isError results.
import { inArray } from 'drizzle-orm';
import { folderPaths } from '@/core/folders/tree';
import { MAX_TITLE } from '@/core/intake/title';
import { stripTitleHeading } from '@/core/markdown/document';
import { noteContexts, noteMarkdown } from '@/core/notes/context';
import { renameNote } from '@/core/notes/rename';
import { noteVersion, replaceNoteBody } from '@/core/notes/replace';
import { db } from '@/db/client';
import { annotations, documents, type Note, notes, type Project } from '@/db/schema';
import { indexOwner } from '@/lib/ai/index';
import { listFolders } from '@/lib/documents';
import { extractWikiLinks } from '@/lib/markdown';
import { backlinksTo, getNote, listNotes, resolveTarget, splitWikiName, syncLinks } from '@/lib/notes';
import { UserFacingError } from '@/lib/user-error';
import { type McpScope, resolveProjectIn } from './scope';
import { kb, mcpEffects, normalizeMd, noteUrl, uploadLimits } from './upload';

/** A failure whose message is written for the model. Anything else is an internal error: log it, show a generic text. */
export class NoteToolError extends UserFacingError {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function projectOr(ref: string, scope: McpScope): Promise<Project> {
  const project = await resolveProjectIn(scope, ref);
  if (project) return project;
  const noun = scope.kind === 'course' ? 'course' : 'research project';
  throw new NoteToolError(`No ${noun} found for "${ref}". Call ${scope.listTool} for the valid slugs.`);
}

const noNote = (noteId: string, project: Project, scope: McpScope) =>
  new NoteToolError(`No note "${noteId}" in ${scope.noun} "${project.slug}"`);

async function noteOr(noteId: string, project: Project, scope: McpScope): Promise<Note> {
  // A malformed id would reach a uuid column and come back as a database error.
  const note = UUID_RE.test(noteId) ? await getNote(project.id, noteId) : undefined;
  if (!note) throw noNote(noteId, project, scope);
  return note;
}

/** The path of every notes folder, by id: nested folders can share a name. */
const notePaths = async (projectId: string) => folderPaths(await listFolders(projectId, 'notes'));

export async function listNotesTool(ref: string, scope: McpScope) {
  const project = await projectOr(ref, scope);
  const rows = await listNotes(project.id);
  const [contexts, paths] = await Promise.all([noteContexts(project.id, rows), notePaths(project.id)]);
  return {
    [scope.arg]: { slug: project.slug, name: project.name },
    notes: rows.map((n) => ({
      noteId: n.id,
      title: n.title,
      folder: paths.get(n.folderId ?? '') ?? null,
      session: contexts.get(n.id)?.session ?? null,
      status: n.status,
      updatedAt: n.updatedAt.toISOString(),
    })),
  };
}

export async function getNoteTool(args: { ref: string; noteId: string }, scope: McpScope) {
  const project = await projectOr(args.ref, scope);
  const note = await noteOr(args.noteId, project, scope);
  const paths = await notePaths(project.id);
  return {
    markdown: noteMarkdown(note),
    meta: {
      noteId: note.id,
      title: note.title,
      folder: paths.get(note.folderId ?? '') ?? null,
      version: noteVersion(note),
    },
  };
}

export async function replaceNoteTool(
  args: { ref: string; noteId: string; version: string; markdown: string },
  scope: McpScope,
) {
  const { maxMarkdownBytes } = uploadLimits();
  if (Buffer.byteLength(args.markdown, 'utf8') > maxMarkdownBytes) {
    throw new NoteToolError(`markdown is over the ${kb(maxMarkdownBytes)} limit; edit this note in Quire.`);
  }
  const project = await projectOr(args.ref, scope);
  const current = await noteOr(args.noteId, project, scope);
  const body = stripTitleHeading(normalizeMd(args.markdown), current.title);
  if (!body.trim()) {
    throw new NoteToolError(
      'markdown has no text besides the title. Send the complete new text of the note.',
    );
  }
  const r = await replaceNoteBody(
    db,
    project.id,
    current.id,
    { version: args.version, body },
    { syncLinks: (projectId, kind, id, text) => syncLinks(projectId, kind, id, text) },
  );
  if (r.status === 'conflict') {
    if (r.reason === 'not-found') throw noNote(args.noteId, project, scope);
    if (r.reason === 'generating') {
      throw new NoteToolError(
        'Quire is still writing this note. Wait until its synthesis ends, then read it again.',
      );
    }
    throw new NoteToolError(
      'The note changed since you read it; nothing was written. Call get_note again and apply your changes to ' +
        'the current text.',
    );
  }
  if (r.status === 'replaced') {
    const effects = mcpEffects(project);
    effects.defer(() => indexOwner(project.id, 'note', r.note.id));
    effects.revalidate('notes');
  }
  return {
    status: r.status,
    [scope.arg]: { slug: project.slug, name: project.name },
    noteId: r.note.id,
    title: r.note.title,
    version: noteVersion(r.note),
    openUrl: noteUrl(project, r.note.slug),
  };
}

/** The text of the notes, documents and annotations that link to the note, by id. */
async function linkingTexts(from: { fromId: string }[]): Promise<Map<string, string>> {
  const ids = from.map((b) => b.fromId);
  const rows = await Promise.all([
    db.select({ id: notes.id, text: notes.body }).from(notes).where(inArray(notes.id, ids)),
    db
      .select({ id: documents.id, text: documents.markdownBody })
      .from(documents)
      .where(inArray(documents.id, ids)),
    db
      .select({ id: annotations.id, text: annotations.body })
      .from(annotations)
      .where(inArray(annotations.id, ids)),
  ]);
  return new Map(rows.flat().map((r) => [r.id, r.text ?? '']));
}

/** The items whose text says [[previousTitle]], when that name no longer leads to the note. */
async function brokenLinks(project: Project, note: Note, previousTitle: string) {
  const [target, linking] = await Promise.all([
    resolveTarget(project.id, previousTitle),
    backlinksTo(project.id, 'note', note.id),
  ]);
  if (target?.id === note.id || linking.length === 0) return {};
  const texts = await linkingTexts(linking);
  const old = previousTitle.toLowerCase();
  // The links also include other kinds, such as a synthesized note's, and links that already use the new name.
  const from = linking.filter((b) =>
    extractWikiLinks(texts.get(b.fromId) ?? '').some((n) => splitWikiName(n).name.toLowerCase() === old),
  );
  const unique = [...new Map(from.map((b) => [b.fromId, b])).values()];
  if (unique.length === 0) return {};
  return {
    linkedFrom: unique.map((b) => ({
      kind: b.fromKind,
      ...(b.fromKind === 'note' ? { noteId: b.fromId } : {}),
      ...(b.fromKind === 'document' ? { fileId: b.fromId } : {}),
      title: b.title,
    })),
    next:
      `The items in linkedFrom have a link written as [[${previousTitle}]], which no longer opens this note. Quire ` +
      'did not change their text. Tell the user, and offer to update the notes.',
  };
}

export async function renameNoteTool(args: { ref: string; noteId: string; title: string }, scope: McpScope) {
  const project = await projectOr(args.ref, scope);
  const current = await noteOr(args.noteId, project, scope);
  const r = await renameNote(db, project.id, current.id, args.title);
  if (r.status === 'not-found') throw noNote(args.noteId, project, scope);
  if (r.status === 'invalid-title') {
    throw new NoteToolError(
      `title must be one line of 1-${MAX_TITLE} characters, with something visible in it.`,
    );
  }
  if (r.status === 'title-taken') {
    throw new NoteToolError(
      `This ${scope.noun} already has a ${r.by.kind} named "${r.by.title}" (${r.by.id}). Nothing was renamed; ` +
        'choose another title.',
    );
  }
  if (r.status === 'renamed') {
    const effects = mcpEffects(project);
    effects.defer(() => indexOwner(project.id, 'note', r.note.id));
    effects.revalidate('notes');
  }
  // No version here: the caller may not have read the current text, and a version is the proof that it did.
  return {
    status: r.status,
    [scope.arg]: { slug: project.slug, name: project.name },
    noteId: r.note.id,
    title: r.note.title,
    previousTitle: r.previousTitle,
    openUrl: noteUrl(project, r.note.slug),
    ...(r.status === 'renamed' ? await brokenLinks(project, r.note, r.previousTitle) : {}),
  };
}
