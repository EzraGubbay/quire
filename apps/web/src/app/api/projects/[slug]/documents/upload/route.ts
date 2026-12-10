// Background document upload: same server work as uploadPdfAction, but returns JSON so the client can use XHR
// progress and keep the upload running across in-app navigation.
import { ingest } from '@/core/intake/ingest';
import { assertRouteCaller } from '@/lib/assert-caller';
import { intakeDeps } from '@/lib/intake';
import { requestEffects } from '@/lib/intake-effects';
import { getProjectBySlug } from '@/lib/projects';
import { json, readUploadFile } from '@/lib/upload-limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const denied = await assertRouteCaller(req, 'user');
  if (denied) return denied;
  const { slug } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return json({ error: 'Course not found.' }, 404);
  const read = await readUploadFile(req);
  if (read instanceof Response) return read;
  const { file, form } = read;
  const rawFolder = String(form.get('folderId') ?? '');
  const title = String(form.get('title') ?? '').trim();
  let id: string;
  try {
    const result = await ingest(
      {
        projectId: project.id,
        folderId: UUID.test(rawFolder) ? rawFolder : null,
        onDuplicate: 'create',
        file: {
          kind: 'deck',
          fileName: file.name,
          data: new Uint8Array(await file.arrayBuffer()),
          title: title || undefined,
        },
      },
      intakeDeps(requestEffects(project)),
    );
    if (result.section !== 'documents') throw new Error('unexpected ingest result');
    id = result.document.id;
  } catch (err) {
    return json({ error: `Could not read ${file.name}: ${(err as Error).message}` }, 422);
  }
  return json({ id });
}
