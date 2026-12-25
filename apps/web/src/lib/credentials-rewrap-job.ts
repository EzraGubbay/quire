// After a new key is put at the front of the key ring, moves every stored credential's data key onto it. Queued at
// each boot; with nothing to move it is a single query, so it is safe to repeat.
import { jobQueue } from '@/core/jobs/queue';
import { type JobHandler, jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { loadKeyRing, type RewrapResult, rewrapCredentials } from '@/lib/ai/credentials';

export const CREDENTIALS_REWRAP_JOB = 'credentials-rewrap';

export interface RewrapJobDeps {
  /** Null when no key ring is configured. */
  rewrap(signal: AbortSignal): Promise<RewrapResult | null>;
  log(msg: string): void;
}

export function createRewrapHandler(deps: RewrapJobDeps): JobHandler {
  return async (_job, ctx) => {
    const done = await deps.rewrap(ctx.signal);
    if (done && (done.rewrapped || done.failed || done.stranded))
      deps.log(
        `[credentials] rewrap: ${done.rewrapped} moved, ${done.failed} unreadable, ${done.stranded} on a missing key`,
      );
  };
}

export function registerCredentialsRewrapJob(): void {
  registerJobHandler(
    CREDENTIALS_REWRAP_JOB,
    createRewrapHandler({
      rewrap: async (signal) => {
        const ring = loadKeyRing();
        return ring ? rewrapCredentials(ring, { signal }) : null;
      },
      log: (msg) => console.warn(msg),
    }),
  );
  const ring = loadKeyRing();
  if (!ring || !jobsEnabled()) return;
  jobQueue(db)
    .enqueue(CREDENTIALS_REWRAP_JOB, {}, { dedupeKey: ring.activeId, maxAttempts: 3 })
    .catch((err) => console.warn('[credentials] rewrap enqueue failed', (err as Error)?.name ?? 'Error'));
}
