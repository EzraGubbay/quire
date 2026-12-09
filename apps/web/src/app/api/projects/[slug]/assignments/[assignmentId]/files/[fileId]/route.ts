import { stat } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { respondWithFile } from '@/core/http/file-response';
import { db } from '@/db/client';
import { assignmentFiles, assignments } from '@/db/schema';
import { assertRouteCaller } from '@/lib/assert-caller';
import { filePath } from '@/lib/files';
import { getProjectBySlug } from '@/lib/projects';

export const dynamic = 'force-dynamic';

/** Downloads a submitted homework file. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ slug: string; assignmentId: string; fileId: string }> },
) {
  const denied = await assertRouteCaller(req, 'user');
  if (denied) return denied;
  const { slug, assignmentId, fileId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return new Response('Not found', { status: 404 });
  const [row] = await db
    .select({ f: assignmentFiles })
    .from(assignmentFiles)
    .innerJoin(assignments, eq(assignments.id, assignmentFiles.assignmentId))
    .where(
      and(
        eq(assignments.projectId, project.id),
        eq(assignments.id, assignmentId),
        eq(assignmentFiles.id, fileId),
      ),
    )
    .limit(1);
  if (!row?.f.filePath) return new Response('Not found', { status: 404 });
  const abs = filePath(row.f.filePath);
  const info = await stat(abs).catch(() => null);
  if (!info) return new Response('File missing', { status: 404 });
  return respondWithFile({
    req,
    body: { absPath: abs, size: info.size, mtimeMs: info.mtimeMs },
    contentType: row.f.contentType,
    fileName: row.f.name,
    disposition: 'attachment',
    cacheControl: 'private, max-age=3600',
  });
}

export const HEAD = GET;
