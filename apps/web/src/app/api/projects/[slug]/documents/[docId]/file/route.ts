import { stat } from 'node:fs/promises';
import { respondWithFile } from '@/core/http/file-response';
import { documentMarkdown } from '@/core/markdown/document';
import { safeFileName } from '@/core/text/names';
import { assertRouteCaller } from '@/lib/assert-caller';
import { getDocument } from '@/lib/documents';
import { filePath } from '@/lib/files';
import { getProjectBySlug } from '@/lib/projects';

export const dynamic = 'force-dynamic';

/** Serves the stored PDF (or the Markdown body) for the viewer; `?download=1` sends it as a file in its original format. Supports Range, ETag/If-None-Match and HEAD. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string; docId: string }> }) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const { slug, docId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return new Response('Not found', { status: 404 });
  const doc = await getDocument(project.id, docId);
  if (!doc) return new Response('Not found', { status: 404 });
  const disposition = new URL(req.url).searchParams.get('download') ? 'attachment' : 'inline';
  if (doc.kind === 'markdown') {
    return respondWithFile({
      req,
      body: { bytes: Buffer.from(documentMarkdown(doc.title, doc.markdownBody), 'utf8') },
      contentType: 'text/markdown; charset=utf-8',
      fileName: `${safeFileName(doc.title)}.md`,
      disposition,
      cacheControl: 'private, no-store',
    });
  }
  if (!doc.filePath) return new Response('Not found', { status: 404 });
  const abs = filePath(doc.filePath);
  const info = await stat(abs).catch(() => null);
  if (!info) return new Response('File missing', { status: 404 });
  return respondWithFile({
    req,
    body: { absPath: abs, size: info.size, mtimeMs: info.mtimeMs },
    contentType: 'application/pdf',
    fileName: `${safeFileName(doc.title)}.pdf`,
    disposition,
    cacheControl: 'private, max-age=3600',
  });
}

export const HEAD = GET;
