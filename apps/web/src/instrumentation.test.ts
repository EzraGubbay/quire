// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runMigrations = vi.fn(async () => {});
const startPushLoop = vi.fn(() => true);
vi.mock('./db/migrate', () => ({ runMigrations }));
const startJobWorker = vi.fn(() => true);
vi.mock('./lib/mobile/push/scheduler', () => ({ startPushLoop }));
vi.mock('./core/jobs/worker', () => ({ startJobWorker }));
vi.mock('./lib/ai/synthesis', () => ({ failStaleGenerating: async () => 0 }));
vi.mock('./lib/ai/tests', () => ({ failStaleTests: async () => 0 }));
const registerGradeTestJob = vi.fn();
const failStaleGrading = vi.fn(async () => 0);
vi.mock('./lib/ai/grading', () => ({ registerGradeTestJob, failStaleGrading }));
const registerOwnerBackfillJob = vi.fn(async () => {});
vi.mock('./lib/owner-backfill-job', () => ({ registerOwnerBackfillJob }));
const registerHashBackfillJob = vi.fn();
vi.mock('./lib/hash-backfill-job', () => ({ registerHashBackfillJob }));
const registerPruneEmptyThreadsJob = vi.fn();
vi.mock('./lib/chat-prune-job', () => ({ registerPruneEmptyThreadsJob }));
const registerPruneChangeLogJob = vi.fn();
vi.mock('./lib/change-log-prune-job', () => ({ registerPruneChangeLogJob }));
const registerRenderCacheGcJob = vi.fn();
vi.mock('./lib/render-cache-gc-job', () => ({ registerRenderCacheGcJob }));
const pruneEmptyThreads = vi.fn(async () => 0);
vi.mock('./lib/chat', () => ({ pruneEmptyThreads }));

const { register } = await import('./instrumentation');

beforeEach(() => {
  runMigrations.mockClear();
  startPushLoop.mockClear();
  startJobWorker.mockReset();
  startJobWorker.mockReturnValue(true);
  registerGradeTestJob.mockClear();
  registerOwnerBackfillJob.mockClear();
  registerHashBackfillJob.mockReset();
  registerPruneEmptyThreadsJob.mockReset();
  registerPruneChangeLogJob.mockReset();
  registerRenderCacheGcJob.mockReset();
  failStaleGrading.mockReset();
  failStaleGrading.mockResolvedValue(0);
  pruneEmptyThreads.mockReset();
  pruneEmptyThreads.mockResolvedValue(0);
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('register', () => {
  it('migrates, then starts the push loop', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '');
    await register();
    expect(runMigrations).toHaveBeenCalledOnce();
    expect(startPushLoop).toHaveBeenCalledOnce();
    expect(runMigrations.mock.invocationCallOrder[0]).toBeLessThan(
      startPushLoop.mock.invocationCallOrder[0] as number,
    );
    expect(pruneEmptyThreads).toHaveBeenCalledOnce();
    expect(runMigrations.mock.invocationCallOrder[0]).toBeLessThan(
      pruneEmptyThreads.mock.invocationCallOrder[0] as number,
    );
  });

  it('still boots when the empty-chat prune fails', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    pruneEmptyThreads.mockRejectedValue(new Error('db down'));
    await expect(register()).resolves.toBeUndefined();
    expect(startPushLoop).toHaveBeenCalledOnce();
  });

  it('starts the push loop under SKIP_MIGRATIONS=1 too', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(runMigrations).not.toHaveBeenCalled();
    expect(pruneEmptyThreads).not.toHaveBeenCalled();
    expect(startPushLoop).toHaveBeenCalledOnce();
  });

  it('starts the jobs worker with signal handlers, also under SKIP_MIGRATIONS=1', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(startJobWorker).toHaveBeenCalledOnce();
    expect(startJobWorker).toHaveBeenCalledWith({ installSignalHandlers: true });
    expect(startPushLoop).toHaveBeenCalledOnce();
  });

  it('registers the hash-backfill job before the worker starts, also under SKIP_MIGRATIONS=1', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(registerHashBackfillJob).toHaveBeenCalledOnce();
    expect(registerHashBackfillJob.mock.invocationCallOrder[0]).toBeLessThan(
      startJobWorker.mock.invocationCallOrder[0] as number,
    );
  });

  it('registers the daily prune job before the worker starts, also under SKIP_MIGRATIONS=1', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(registerPruneEmptyThreadsJob).toHaveBeenCalledOnce();
    expect(registerPruneEmptyThreadsJob.mock.invocationCallOrder[0]).toBeLessThan(
      startJobWorker.mock.invocationCallOrder[0] as number,
    );
  });

  it('still boots when the prune job fails to register', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerPruneEmptyThreadsJob.mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(register()).resolves.toBeUndefined();
    expect(startJobWorker).toHaveBeenCalledOnce();
  });

  it('registers the change-log prune job once on boot', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(registerPruneChangeLogJob).toHaveBeenCalledOnce();
  });

  it('runs the owner backfill before the worker starts, and boots if it fails', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerOwnerBackfillJob.mockRejectedValueOnce(new Error('boom'));
    await expect(register()).resolves.toBeUndefined();
    expect(registerOwnerBackfillJob).toHaveBeenCalledOnce();
    expect(registerOwnerBackfillJob.mock.invocationCallOrder[0]).toBeLessThan(
      startJobWorker.mock.invocationCallOrder[0] as number,
    );
  });

  it('registers the render cache GC job before the worker starts, and boots if it throws', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerRenderCacheGcJob.mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(register()).resolves.toBeUndefined();
    expect(registerRenderCacheGcJob).toHaveBeenCalledOnce();
    expect(registerRenderCacheGcJob.mock.invocationCallOrder[0]).toBeLessThan(
      startJobWorker.mock.invocationCallOrder[0] as number,
    );
  });

  it('still boots when the jobs worker fails to start', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    startJobWorker.mockImplementation(() => {
      throw new Error('nope');
    });
    await expect(register()).resolves.toBeUndefined();
    expect(startPushLoop).toHaveBeenCalledOnce();
  });

  it('registers the grade-test handler before the worker starts, also under SKIP_MIGRATIONS=1', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(registerGradeTestJob).toHaveBeenCalledOnce();
    expect(registerGradeTestJob.mock.invocationCallOrder[0]).toBeLessThan(
      startJobWorker.mock.invocationCallOrder[0] as number,
    );
  });

  it('fails orphaned gradings after migrations, and not under SKIP_MIGRATIONS=1', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '');
    await register();
    expect(failStaleGrading).toHaveBeenCalledOnce();
    expect(runMigrations.mock.invocationCallOrder[0]).toBeLessThan(
      failStaleGrading.mock.invocationCallOrder[0] as number,
    );
    failStaleGrading.mockClear();
    vi.stubEnv('SKIP_MIGRATIONS', '1');
    await register();
    expect(failStaleGrading).not.toHaveBeenCalled();
  });

  it('still boots when the grading cleanup fails', async () => {
    vi.stubEnv('SKIP_MIGRATIONS', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    failStaleGrading.mockRejectedValue(new Error('db down'));
    await expect(register()).resolves.toBeUndefined();
    expect(startJobWorker).toHaveBeenCalledOnce();
  });

  it('does nothing on the edge runtime', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    await register();
    expect(startPushLoop).not.toHaveBeenCalled();
    expect(startJobWorker).not.toHaveBeenCalled();
  });
});
