// The `pages-sync` job: makes one course document's `document_pages` rows what `extraction.pages` wants, then
// embeds them. Safe to run again at any point: it compares what is stored with what should be, so a retry after a
// crash finishes the work and a second run does nothing. Pure over injected deps (`lib/pages-sync-job.ts`).
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { PermanentJobError } from '@/core/jobs/queue';
import type { JobHandler } from '@/core/jobs/worker';
import { samePages } from './pages';
import type { PagesPlan } from './pages-store';
import type { ExtractionPagesMode } from './settings';

export const PAGES_SYNC_JOB = 'pages-sync';
export const PAGES_SYNC_COOLDOWN_MS = 1000;
export const pagesSyncPayload = z.object({
  documentId: z.string().uuid(),
  requestedBy: z.string().default('system'),
});
/** The mode is part of the key, so a switch back while a job runs still queues the job that undoes it. */
export const pagesSyncDedupeKey = (documentId: string, mode: ExtractionPagesMode) =>
  `pages-sync:${documentId}:${mode}`;

/** Whether the stored chunks of a document are the chunks of `plan.desired`. */
export type EmbeddingsCheck = (plan: PagesPlan) => Promise<boolean>;

/** Rows to rewrite, or a kept upload set that is no longer needed. */
const needsWrite = (plan: PagesPlan) =>
  !samePages(plan.current, plan.desired) || Boolean(!plan.v2 && plan.upload);

export async function needsPagesSync(plan: PagesPlan, embeddingsCurrent: EmbeddingsCheck): Promise<boolean> {
  return needsWrite(plan) || !(await embeddingsCurrent(plan));
}

export interface PagesSyncDeps {
  mode(): Promise<ExtractionPagesMode>;
  plan(documentId: string, mode: ExtractionPagesMode): Promise<PagesPlan | undefined>;
  /** `syncPages`: rewrites the rows. */
  write(documentId: string, mode: ExtractionPagesMode): Promise<PagesPlan | undefined>;
  embeddingsCurrent: EmbeddingsCheck;
  /** Throws a `BudgetError` when embedding `plan.desired` would pass the system-wide monthly cap. */
  checkBudget(plan: PagesPlan): Promise<void>;
  reembed(projectId: string, documentId: string): Promise<void>;
  cooldownMs?: number;
}

export function createPagesSyncHandler(deps: PagesSyncDeps): JobHandler<unknown> {
  return async (job, ctx) => {
    const parsed = pagesSyncPayload.safeParse(job.payload);
    if (!parsed.success) throw new PermanentJobError('invalid pages-sync payload');
    const { documentId } = parsed.data;
    const mode = await deps.mode();
    const plan = await deps.plan(documentId, mode);
    if (!plan || !(await needsPagesSync(plan, deps.embeddingsCurrent))) return;
    ctx.signal.throwIfAborted();
    // Before any write: a spent budget must not leave rows whose chunks cannot be remade.
    if (!(await deps.embeddingsCurrent(plan))) {
      try {
        await deps.checkBudget(plan);
      } catch (err) {
        if ((err as Error).name === 'BudgetError') throw new PermanentJobError((err as Error).message);
        throw err;
      }
    }
    const written = needsWrite(plan) ? await deps.write(documentId, mode) : plan;
    if (!written) return;
    ctx.signal.throwIfAborted();
    if (!(await deps.embeddingsCurrent(written))) await deps.reembed(written.projectId, documentId);
    // The work is saved: a stop during the cooldown completes the job.
    await sleep(deps.cooldownMs ?? PAGES_SYNC_COOLDOWN_MS, undefined, { signal: ctx.signal }).catch(() => {});
  };
}
