// Wires the `hash-backfill` job (core/intake/hash-backfill.ts) to the database and file store, registers it with the
// jobs worker, and queues one run per boot. A run with nothing left to hash is a single query.
import { backfillContentHashes } from '@/core/intake/dedupe';
import { createHashBackfillHandler, HASH_BACKFILL_JOB } from '@/core/intake/hash-backfill';
import { jobQueue } from '@/core/jobs/queue';
import { jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';

export function registerHashBackfillJob(): void {
  registerJobHandler(
    HASH_BACKFILL_JOB,
    createHashBackfillHandler({
      backfill: ({ signal, onBatch }) => backfillContentHashes(db, { signal, onBatch }),
      log: (message) => console.warn(message),
    }),
  );
  if (!jobsEnabled()) return;
  // Deduped on a live run; a finished run does not block the next boot's enqueue.
  jobQueue(db)
    .enqueue(HASH_BACKFILL_JOB, {}, { dedupeKey: 'hash-backfill', maxAttempts: 3 })
    .catch((err) => console.warn('[hash-backfill] enqueue failed', (err as Error)?.name ?? 'Error'));
}
