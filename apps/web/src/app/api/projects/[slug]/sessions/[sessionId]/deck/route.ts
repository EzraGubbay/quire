// Background deck attach for an existing session: the route-handler twin of dropSessionFilesAction's sessionId path.
import { revalidatePath } from 'next/cache';
import { ingest } from '@/core/intake/ingest';
import type { Document } from '@/db/schema';
import { assertRouteCaller } from '@/lib/assert-caller';
import { intakeDeps } from '@/lib/intake';
import { requestEffects } from '@/lib/intake-effects';
import { getProjectBySlug, projectBase } from '@/lib/projects';
import { attachWarning, getSession } from '@/lib/sessions';
import { json, readUploadFile } from '@/lib/upload-limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ slug: string; sessionId: string }> }) {
  const denied = await assertRouteCaller(req, 'user');
  if (denied) return denied;
  const { slug, sessionId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return json({ error: 'Course not found.' }, 404);
  const session = await getSession(project.id, sessionId).catch(() => null);
  if (!session) return json({ error: 'Session not found.' }, 404);
  const read = await readUploadFile(req);
  if (read instanceof Response) return read;
  const { file } = read;
  let doc: Document;
  try {
    const result = await ingest(
      {
        projectId: project.id,
        folderId: null,
        sessionId: session.id,
        onDuplicate: 'create',
        file: { kind: 'deck', fileName: file.name, data: new Uint8Array(await file.arrayBuffer()) },
      },
      intakeDeps(requestEffects(project)),
    );
    if (result.section !== 'documents') throw new Error('unexpected ingest result');
    doc = result.document;
  } catch (err) {
    return json({ error: `${file.name}: ${(err as Error).message}` }, 422);
  }
  const base = projectBase(project);
  const tab = session.kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${base}/${tab}`);
  revalidatePath(`${base}/${tab}/${session.id}`);
  const warning = attachWarning(session, file.name);
  return json(warning ? { id: doc.id, warning } : { id: doc.id });
}
