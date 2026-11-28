import { stat } from 'node:fs/promises';
import { respondWithFile } from '@/core/http/file-response';
import { assertRouteCaller } from '@/lib/assert-caller';
import { getDocument } from '@/lib/documents';
import { filePath } from '@/lib/files';
import { getProjectBySlug } from '@/lib/projects';

export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = {
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  key: 'application/vnd.apple.keynote',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

/** Downloads the uploaded deck (.pptx etc.) that the stored PDF was rendered from. Supports Range, ETag/If-None-Match and HEAD. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string; docId: string }> }) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const { slug, docId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return new Response('Not found', { status: 404 });
  const doc = await getDocument(project.id, docId);
  if (!doc?.originalPath) return new Response('Not found', { status: 404 });
  const abs = filePath(doc.originalPath);
  const info = await stat(abs).catch(() => null);
  if (!info) return new Response('File missing', { status: 404 });
  const ext = doc.originalPath.split('.').pop()?.toLowerCase() ?? '';
  return respondWithFile({
    req,
    body: { absPath: abs, size: info.size, mtimeMs: info.mtimeMs },
    contentType: TYPES[ext] ?? 'application/octet-stream',
    fileName: doc.originalName ?? `${doc.title}.${ext}`,
    disposition: 'attachment',
    cacheControl: 'private, max-age=3600',
  });
}

export const HEAD = GET;
