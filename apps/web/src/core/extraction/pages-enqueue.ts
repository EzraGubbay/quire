// Queueing `pages-sync` jobs. Data access only: no Next, no filesystem.
import { and, asc, eq, inArray } from 'drizzle-orm';
import { type JobsExecutor, jobQueue } from '@/core/jobs/queue';
import { documents } from '@/db/schema';
import { type PagesPlan, planPages } from './pages-store';
import { type EmbeddingsCheck, needsPagesSync, PAGES_SYNC_JOB, pagesSyncDedupeKey } from './pages-sync';
import type { ExtractionPagesMode } from './settings';
import type { ExtractionDb } from './store';

const MAX_ATTEMPTS = 5;

/** Queue one document. `requestedBy`: the acting login, or 'system' for a job another job asked for. */
export async function enqueueDocumentPagesSync(
  db: JobsExecutor,
  documentId: string,
  mode: ExtractionPagesMode,
  requestedBy = 'system',
  opts: { userId?: string; maxQueued?: number } = {},
): Promise<{ id: string; created: boolean }> {
  return jobQueue(db).enqueue(
    PAGES_SYNC_JOB,
    { documentId, requestedBy },
    { ...opts, dedupeKey: pagesSyncDedupeKey(documentId, mode), maxAttempts: MAX_ATTEMPTS },
  );
}

/** The plan of every course PDF document of the projects, in a stable order. Research projects yield none. */
export async function* coursePagePlans(
  db: ExtractionDb,
  projectIds: readonly string[],
  mode: ExtractionPagesMode,
): AsyncGenerator<PagesPlan> {
  if (projectIds.length === 0) return;
  const docs = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(inArray(documents.projectId, [...projectIds]), eq(documents.kind, 'pdf')))
    .orderBy(asc(documents.id));
  for (const { id } of docs) {
    const plan = await planPages(db, id, mode);
    if (plan) yield plan;
  }
}

export interface PagesSyncCounts {
  queued: number;
  alreadyQueued: number;
  upToDate: number;
}

/** Queue every course document of the projects whose rows or chunks differ from what `mode` wants. */
export async function enqueuePagesSync(
  db: ExtractionDb,
  projectIds: readonly string[],
  opts: { mode: ExtractionPagesMode; requestedBy?: string; userId?: string },
  deps: { embeddingsCurrent: EmbeddingsCheck },
): Promise<PagesSyncCounts> {
  const counts: PagesSyncCounts = { queued: 0, alreadyQueued: 0, upToDate: 0 };
  for await (const plan of coursePagePlans(db, projectIds, opts.mode)) {
    if (!(await needsPagesSync(plan, deps.embeddingsCurrent))) {
      counts.upToDate++;
      continue;
    }
    // The pages switch is system maintenance: never stopped by the per-user cap.
    const { created } = await enqueueDocumentPagesSync(db, plan.documentId, opts.mode, opts.requestedBy, {
      userId: opts.userId,
      maxQueued: Number.POSITIVE_INFINITY,
    });
    if (created) counts.queued++;
    else counts.alreadyQueued++;
  }
  return counts;
}
