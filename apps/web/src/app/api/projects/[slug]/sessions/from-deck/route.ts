// Drop-a-deck-as-a-new-session: the streaming twin of dropSessionFilesAction's no-sessionId path. The session's number
// and title come from the file name; the body is spooled to disk rather than buffered by a Server Action.
import { SESSION_KINDS } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { ingest } from '@/core/intake/ingest';
import type { Document, Session } from '@/db/schema';
import { assertRouteCaller } from '@/lib/assert-caller';
import { intakeDeps } from '@/lib/intake';
import { deckErrorText, requestEffects } from '@/lib/intake-effects';
import { getProjectBySlug, projectBase } from '@/lib/projects';
import {
  attachWarning,
  createSession,
  deleteSession,
  SESSION_LABEL,
  SessionNumberTakenError,
  sessionFromFileName,
  sessionTitle,
} from '@/lib/sessions';
import { deckFile, json, readDeckUpload } from '@/lib/upload-limits';
import { discardSpool } from '@/lib/upload-spool';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Concurrent drops would each read max(number) before either inserts; take the next number one at a time.
let creating: Promise<unknown> = Promise.resolve();
function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = creating.then(task);
  creating = run.catch(() => {});
  return run;
}

export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const denied = await assertRouteCaller(req, 'user');
  if (denied) return denied;
  const { slug } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return json({ error: 'Course not found.' }, 404);
  if (project.kind !== 'course') return json({ error: 'Sessions belong to courses.' }, 400);
  const kind = SESSION_KINDS.find((k) => k === req.headers.get('x-upload-kind'));
  if (!kind) return json({ error: 'Unknown session kind' }, 400);
  // Raw body only: a multipart body would be buffered whole by req.formData(). (A chunked raw body is fine: spoolBody
  // enforces the size cap while it streams.)
  if ((req.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/'))
    return json({ error: 'Send the file as the raw request body.' }, 415);
  const read = await readDeckUpload(req);
  if (read instanceof Response) return read;
  const { name, spool } = read;
  let session: Session | null = null;
  let doc: Document;
  try {
    const parsed = sessionFromFileName(name);
    const created = await serially(() =>
      createSession(project.id, {
        kind,
        number: parsed.number,
        title: parsed.title,
        date: new Date().toISOString().slice(0, 10),
      }),
    );
    session = created;
    const result = await ingest(
      {
        projectId: project.id,
        folderId: null,
        sessionId: created.id,
        onDuplicate: 'create',
        file: await deckFile(read, sessionTitle(created)),
      },
      intakeDeps(requestEffects(project)),
    );
    if (result.section !== 'documents') throw new Error('unexpected ingest result');
    doc = result.document;
  } catch (err) {
    // A failed deck must not leave an empty session behind. `session` is still null when createSession itself threw,
    // so the session that already holds a taken number is never deleted.
    if (session) await deleteSession(project.id, session.id).catch(() => {});
    if (err instanceof SessionNumberTakenError) {
      const taken = `${SESSION_LABEL[err.kind].one} ${err.number}`;
      return json({ error: `${name}: ${err.message} Drop the file on ${taken} to add it there.` }, 422);
    }
    return json({ error: deckErrorText(err, name) }, 422);
  } finally {
    await discardSpool(spool);
  }
  const base = projectBase(project);
  const tab = kind === 'lecture' ? 'lectures' : 'recitations';
  revalidatePath(`${base}/${tab}`);
  revalidatePath(`${base}/documents`);
  const warning = attachWarning(session, name);
  // `id` is the new session (what the client opens); `documentId` is the attached deck.
  return json({ id: session.id, documentId: doc.id, ...(warning ? { warning } : {}) });
}
