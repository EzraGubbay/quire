// Data functions behind list_notes, get_note and replace_note: resolve the project in the server's scope, call the
// core note rules, and shape the answer for a model. Errors are thrown as NoteToolError with actionable text; the SDK
// turns them into isError results.
import { folderPaths } from '@/core/folders/tree';
import { stripTitleHeading } from '@/core/markdown/document';
import { noteContexts, noteMarkdown } from '@/core/notes/context';
import { noteVersion, replaceNoteBody } from '@/core/notes/replace';
import { db } from '@/db/client';
import type { Note, Project } from '@/db/schema';
import { indexOwner } from '@/lib/ai/index';
import { listFolders } from '@/lib/documents';
import { getNote, listNotes, syncLinks } from '@/lib/notes';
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
