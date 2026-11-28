import { respondWithFile } from '@/core/http/file-response';
import { documentMarkdown } from '@/core/markdown/document';
import { safeFileName } from '@/core/text/names';
import { assertRouteCaller } from '@/lib/assert-caller';
import { getNote, getNoteBySlug } from '@/lib/notes';
import { getProjectBySlug } from '@/lib/projects';

export const dynamic = 'force-dynamic';

/** The note as a Markdown file (title as heading, body as written, wiki links intact). Supports Range, ETag/If-None-Match and HEAD. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string; noteId: string }> }) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const { slug, noteId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return new Response('Not found', { status: 404 });
  const note = (await getNote(project.id, noteId)) ?? (await getNoteBySlug(project.id, noteId));
  if (!note) return new Response('Not found', { status: 404 });
  return respondWithFile({
    req,
    body: { bytes: Buffer.from(documentMarkdown(note.title, note.body), 'utf8') },
    contentType: 'text/markdown; charset=utf-8',
    fileName: `${safeFileName(note.title, 'note')}.md`,
    disposition: 'attachment',
    cacheControl: 'private, no-store',
  });
}

export const HEAD = GET;
