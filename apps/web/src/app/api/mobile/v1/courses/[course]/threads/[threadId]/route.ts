import { deleteThread, getThread } from '@/lib/chat';
import { resolveCourse } from '@/lib/mcp/courses';
import { requireDevice } from '@/lib/mobile/device-auth';
import { fail } from '@/lib/mobile/respond';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(req: Request, ctx: { params: Promise<{ course: string; threadId: string }> }) {
  const a = await requireDevice(req);
  if ('response' in a) return a.response;
  const { course, threadId } = await ctx.params;
  const project = await resolveCourse(course);
  if (project?.kind !== 'course') return fail('not_found', 'Course not found');
  if (!UUID.test(threadId) || !(await getThread(project.id, threadId)))
    return fail('not_found', 'Thread not found');
  await deleteThread(project.id, threadId);
  return new Response(null, { status: 204 });
}
