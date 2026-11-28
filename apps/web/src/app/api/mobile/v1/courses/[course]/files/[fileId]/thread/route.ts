import { getOrCreateDocumentThread } from '@/core/chat/document-thread';
import { db } from '@/db/client';
import { resolveCourse } from '@/lib/mcp/courses';
import { toThread } from '@/lib/mobile/chat';
import { requireDevice } from '@/lib/mobile/device-auth';
import { fail, ok } from '@/lib/mobile/respond';

export const dynamic = 'force-dynamic';

/** The chat thread the web Ask panel opens for this file, or a new one (201 only when a row was inserted). */
export async function POST(req: Request, ctx: { params: Promise<{ course: string; fileId: string }> }) {
  const a = await requireDevice(req);
  if ('response' in a) return a.response;
  const { course, fileId } = await ctx.params;
  const project = await resolveCourse(course);
  if (project?.kind !== 'course') return fail('not_found', 'Course not found');
  const found = await getOrCreateDocumentThread(db, { projectId: project.id, documentId: fileId });
  if (!found) return fail('not_found', 'File not found');
  return ok(toThread(found.thread, project.slug), found.created ? 201 : 200);
}
