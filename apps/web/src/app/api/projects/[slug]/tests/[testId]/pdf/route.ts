import { stat } from 'node:fs/promises';
import { respondWithFile } from '@/core/http/file-response';
import { safeFileName } from '@/core/text/names';
import { assertRouteCaller } from '@/lib/assert-caller';
import { filePath } from '@/lib/files';
import { getProjectBySlug } from '@/lib/projects';
import { getTest } from '@/lib/tests';

export const dynamic = 'force-dynamic';

/** The generated test as a PDF (for paper or an iPad pen app). */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string; testId: string }> }) {
  const denied = await assertRouteCaller(req, 'user');
  if (denied) return denied;
  const { slug, testId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return new Response('Not found', { status: 404 });
  const t = await getTest(project.id, testId);
  if (!t?.pdfPath) return new Response('No PDF for this test (use the print view)', { status: 404 });
  const abs = filePath(t.pdfPath);
  const info = await stat(abs).catch(() => null);
  if (!info) return new Response('File missing', { status: 404 });
  const disposition = new URL(req.url).searchParams.get('download') ? 'attachment' : 'inline';
  return respondWithFile({
    req,
    body: { absPath: abs, size: info.size, mtimeMs: info.mtimeMs },
    contentType: 'application/pdf',
    fileName: `${safeFileName(t.title, 'test')}.pdf`,
    disposition,
    cacheControl: 'private, max-age=3600',
  });
}

export const HEAD = GET;
