// Enqueue, re-extract and cancel helpers for `extract` jobs. Data access only: no Next, no filesystem.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { type JobsExecutor, jobQueue } from '@/core/jobs/queue';
import type { Db } from '@/db/client';
import { documents, jobs, pageExtractions } from '@/db/schema';
import { PDF_V2_EXTRACTOR, PDF_V2_VERSION } from './pdf-v2';
import {
  comparableContentHash,
  EXTRACT_JOB,
  type ExtractPayload,
  extractDedupeKey,
  PDF_V1_VERSION,
  type PlanDoc,
  planExtraction,
  pptxFallback,
  type SkipReason,
} from './plan';
import type { Extractor } from './store';

/** `last_error` of a job cancelled by `login` (who cancelled is recorded for multi-user accounting). */
export const cancelledError = (login: string) => `Cancelled: by ${login}`;
const MAX_ATTEMPTS = 3;

/** `requestedBy`: the acting login, or 'system' for a job that an upload triggered. */
export interface EnqueueOpts {
  force?: boolean;
  requestedBy?: string;
  /** Who the job runs for; omit when the caller has no user. */
  userId?: string;
  /** See `EnqueueOptions.maxQueued`. */
  maxQueued?: number;
}

export type EnqueueResult =
  | { queued: true; jobId: string; created: boolean }
  | { queued: false; skip: { reason: SkipReason; detail: string } };

/** Queue an extraction of one document, or say why it is not eligible. Idempotent while a job for the same version is live. */
export async function enqueueExtraction(
  db: JobsExecutor,
  doc: PlanDoc & { id: string },
  opts: EnqueueOpts = {},
): Promise<EnqueueResult> {
  const plan = planExtraction(doc);
  if ('skip' in plan) return { queued: false, skip: { reason: plan.skip, detail: plan.detail } };
  const payload: ExtractPayload = {
    documentId: doc.id,
    requestedBy: opts.requestedBy ?? 'system',
    ...(opts.force ? { force: true } : {}),
  };
  const { id, created } = await jobQueue(db).enqueue(EXTRACT_JOB, payload, {
    dedupeKey: extractDedupeKey(doc.id, plan.extractor, plan.version),
    maxAttempts: MAX_ATTEMPTS,
    userId: opts.userId,
    maxQueued: opts.maxQueued,
  });
  return { queued: true, jobId: id, created };
}

export interface ProjectEnqueueCounts {
  queued: number;
  alreadyQueued: number;
  upToDate: number;
  ineligible: number;
}

/**
 * Queue every eligible deck of the given projects. Without `force`, a deck whose rows are current (right version,
 * a row per page, the recorded source hash matching the document's when both are known, and the PDF baseline
 * unless the PDF is over `maxPdfBytes`) is left alone. The check reads the database only.
 */
export async function enqueueProjectExtractions(
  db: Db,
  projectIds: readonly string[],
  opts: EnqueueOpts & { maxPdfBytes: number },
): Promise<ProjectEnqueueCounts> {
  const counts: ProjectEnqueueCounts = { queued: 0, alreadyQueued: 0, upToDate: 0, ineligible: 0 };
  if (projectIds.length === 0) return counts;
  const docs = await db
    .select({
      id: documents.id,
      kind: documents.kind,
      filePath: documents.filePath,
      pageCount: documents.pageCount,
      originalPath: documents.originalPath,
      fileSize: documents.fileSize,
      contentHash: documents.contentHash,
    })
    .from(documents)
    .where(and(inArray(documents.projectId, [...projectIds]), eq(documents.kind, 'pdf')));
  const ids = docs.map((d) => d.id);
  const sets = new Map<string, { rows: number; hash: string | null }>();
  if (ids.length > 0) {
    const grouped = await db
      .select({
        documentId: pageExtractions.documentId,
        extractor: pageExtractions.extractor,
        version: pageExtractions.version,
        rows: sql<number>`count(*)::int`,
        hash: sql<string | null>`max(${pageExtractions.sourceHash})`,
      })
      .from(pageExtractions)
      .where(inArray(pageExtractions.documentId, ids))
      .groupBy(pageExtractions.documentId, pageExtractions.extractor, pageExtractions.version);
    for (const g of grouped) {
      sets.set(`${g.documentId}:${g.extractor}:${g.version}`, { rows: g.rows, hash: g.hash });
    }
  }
  const latest = await latestExtractJobs(db, ids);
  for (const doc of docs) {
    const plan = planExtraction(doc);
    if ('skip' in plan) {
      counts.ineligible++;
      continue;
    }
    // A deck pptx-v1 cannot read is counted by the pdf-v2 rows its last job wrote instead.
    const counted: { extractor: Extractor; version: number } = pptxFallback(doc.id, plan, latest.get(doc.id))
      ? { extractor: PDF_V2_EXTRACTOR, version: PDF_V2_VERSION }
      : plan;
    // A PDF over the limit would die at once in the job: it is skipped here, not queued again on every run.
    if (counted.extractor === PDF_V2_EXTRACTOR && (doc.fileSize ?? 0) > opts.maxPdfBytes) {
      counts.ineligible++;
      continue;
    }
    if (!opts.force) {
      const main = sets.get(`${doc.id}:${counted.extractor}:${counted.version}`);
      const base = sets.get(`${doc.id}:pdf-v1:${PDF_V1_VERSION}`);
      const pages = doc.pageCount ?? 0;
      const mainOk =
        main?.rows === pages &&
        (main.hash === null ||
          comparableContentHash(doc, counted.extractor) === null ||
          main.hash === comparableContentHash(doc, counted.extractor));
      const baseOk = (doc.fileSize ?? 0) > opts.maxPdfBytes || base?.rows === pages;
      if (mainOk && baseOk) {
        counts.upToDate++;
        continue;
      }
    }
    // A maintenance run over whole courses: never stopped by the per-user cap unless the caller sets one.
    const r = await enqueueExtraction(db, doc, {
      ...opts,
      maxQueued: opts.maxQueued ?? Number.POSITIVE_INFINITY,
    });
    if (!r.queued) counts.ineligible++;
    else if (r.created) counts.queued++;
    else counts.alreadyQueued++;
  }
  return counts;
}

/**
 * Mark queued and retrying `extract` jobs dead so they never run (a running job finishes). With `projectId`, only
 * jobs whose document belongs to that project. Returns how many were cancelled.
 */
export async function cancelQueuedExtractions(
  db: Db,
  scope: { projectId?: string; cancelledBy?: string } = {},
): Promise<number> {
  const inScope = scope.projectId
    ? sql`${jobs.payload}->>'documentId' in (select ${documents.id}::text from ${documents} where ${documents.projectId} = ${scope.projectId})`
    : sql`true`;
  const rows = await db
    .update(jobs)
    .set({
      status: 'dead',
      lastError: cancelledError(scope.cancelledBy ?? 'system'),
      finishedAt: sql`now()`,
      leaseUntil: null,
      lockedBy: null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(jobs.type, EXTRACT_JOB), inArray(jobs.status, ['queued', 'failed']), inScope))
    .returning({ id: jobs.id });
  return rows.length;
}

export type ExtractJobRow = typeof jobs.$inferSelect;

/** The newest `extract` job of each document, keyed by document id. */
export async function latestExtractJobs(
  db: Db,
  docIds: readonly string[],
): Promise<Map<string, ExtractJobRow>> {
  const out = new Map<string, ExtractJobRow>();
  if (docIds.length === 0) return out;
  const rows = await db
    .selectDistinctOn([sql`${jobs.payload}->>'documentId'`], {
      job: jobs,
    })
    .from(jobs)
    .where(and(eq(jobs.type, EXTRACT_JOB), inArray(sql`${jobs.payload}->>'documentId'`, [...docIds])))
    .orderBy(sql`${jobs.payload}->>'documentId'`, sql`${jobs.createdAt} desc`);
  for (const { job } of rows) {
    const id = (job.payload as { documentId?: string } | null)?.documentId;
    if (id) out.set(id, job);
  }
  return out;
}
