// Daily garbage collection of the on-disk render caches (core/jobs/render-cache-gc.ts) on the durable jobs queue.
// Same chain as lib/chat-prune-job.ts: the handler schedules the next slot first, then sweeps, so a failing sweep
// keeps the chain alive. Deletion is fenced by the planner (name regex, real dirs only, grace window, per-run caps)
// and by filePath(), which refuses any path outside FILES_DIR.
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import { inArray } from 'drizzle-orm';
import { scheduleDaily } from '@/core/jobs/daily';
import { jobQueue } from '@/core/jobs/queue';
import { CACHE_DIR_RE, type CacheDoc, type GcDeps, sweepRenderCaches } from '@/core/jobs/render-cache-gc';
import { type JobHandler, jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { documents } from '@/db/schema';
import { filePath } from './files';
import { MCP_IMAGE_CACHE, slidesStamp } from './slides';

export const RENDER_CACHE_GC_JOB = 'render-cache-gc';
/** 02:00 UTC: after the empty-thread prune (01:00) and clear of the 03:15 UTC backup cron. */
export const RENDER_CACHE_GC_HOUR_UTC = 2;
const MAX_ATTEMPTS = 3;
const MCP_VERSION = Number(/\d+/.exec(MCP_IMAGE_CACHE)?.[0]);

async function lookupDocsFromDb(ids: string[]): Promise<Map<string, CacheDoc>> {
  const rows = await db
    .select({ id: documents.id, projectId: documents.projectId, fileSize: documents.fileSize })
    .from(documents)
    .where(inArray(documents.id, ids));
  return new Map(rows.map((r) => [r.id, { projectId: r.projectId, fileSize: r.fileSize }]));
}

/** The real filesystem under FILES_DIR; `lookupDocs` is a seam so tests avoid the database. */
export function realDeps(lookupDocs: GcDeps['lookupDocs'] = lookupDocsFromDb): GcDeps {
  return {
    listProjectDirs: async () =>
      (await readdir(filePath(''), { withFileTypes: true }))
        .filter((d) => d.isDirectory())
        .map((d) => d.name),
    listEntries: async (projectDir) => {
      // One unreadable project dir (EACCES) must not abort the whole sweep: skip it and log.
      const dirents = await readdir(filePath(projectDir), { withFileTypes: true }).catch((err) => {
        console.warn('[gc] skipped unreadable project dir', (err as Error)?.name ?? 'Error');
        return [];
      });
      const out = [];
      for (const d of dirents) {
        if (!CACHE_DIR_RE.test(d.name)) continue;
        const st = await lstat(filePath(`${projectDir}/${d.name}`)).catch(() => null);
        if (st) out.push({ name: d.name, real: d.isDirectory() && st.isDirectory(), mtimeMs: st.mtimeMs });
      }
      return out;
    },
    readStamp: async (rel) => readFile(filePath(`${rel}/.stamp`), 'utf8').catch(() => null),
    lookupDocs,
    // Flat: the cache dirs hold only `<n>.jpg` files and a stamp, no subdirectories.
    dirBytes: async (rel) => {
      const names = await readdir(filePath(rel)).catch(() => [] as string[]);
      let total = 0;
      for (const n of names) total += (await lstat(filePath(`${rel}/${n}`)).catch(() => null))?.size ?? 0;
      return total;
    },
    removeDir: (rel) => rm(filePath(rel), { recursive: true, force: true }),
    log: (msg) => console.warn(msg),
  };
}

export interface RenderCacheGcJobDeps {
  scheduleNext(slot?: Date): Promise<unknown>;
  sweep(signal: AbortSignal): Promise<unknown>;
}

export function createRenderCacheGcHandler(deps: RenderCacheGcJobDeps): JobHandler {
  return async (job, ctx) => {
    if (ctx.signal.aborted) throw new Error('render-cache-gc aborted');
    await deps.scheduleNext(job.runAfter);
    await deps.sweep(ctx.signal);
  };
}

// Base the next slot on this run's own slot too, so a clock stepped back cannot re-pick the same slot.
const scheduleNext = (slot?: Date) =>
  scheduleDaily(jobQueue(db), RENDER_CACHE_GC_JOB, {
    hourUtc: RENDER_CACHE_GC_HOUR_UTC,
    now: new Date(Math.max(Date.now(), slot?.getTime() ?? 0)),
    maxAttempts: MAX_ATTEMPTS,
  });

export function registerRenderCacheGcJob(): void {
  registerJobHandler(
    RENDER_CACHE_GC_JOB,
    createRenderCacheGcHandler({
      scheduleNext,
      sweep: (signal) =>
        sweepRenderCaches(realDeps(), {
          now: Date.now(),
          signal,
          currentMcpVersion: MCP_VERSION,
          slidesStamp,
        }),
    }),
  );
  if (!jobsEnabled()) return;
  scheduleNext().catch((err) =>
    console.warn('[gc] render cache schedule failed', (err as Error)?.name ?? 'Error'),
  );
}
