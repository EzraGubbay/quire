// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const registerJobHandler = vi.fn();
const jobsEnabled = vi.fn(() => true);
vi.mock('@/core/jobs/worker', () => ({ registerJobHandler, jobsEnabled }));
const enqueue = vi.fn(async (..._args: unknown[]) => ({ id: 'j', created: true }));
vi.mock('@/core/jobs/queue', () => ({ jobQueue: () => ({ enqueue }) }));
vi.mock('@/db/client', () => ({ db: {} }));
const pruneEmptyThreads = vi.fn(async () => 0);
vi.mock('./chat', () => ({ pruneEmptyThreads }));

const { createPruneEmptyThreadsHandler, registerPruneEmptyThreadsJob, PRUNE_EMPTY_THREADS_JOB } =
  await import('./chat-prune-job');

const ctx = (aborted = false) =>
  ({ signal: { aborted } as AbortSignal, workerId: 'w', heartbeat: async () => true }) as never;
const job = {} as never;

afterEach(() => {
  registerJobHandler.mockClear();
  enqueue.mockClear();
  jobsEnabled.mockReturnValue(true);
  vi.restoreAllMocks();
});

describe('createPruneEmptyThreadsHandler', () => {
  it('schedules the next slot before pruning', async () => {
    const scheduleNext = vi.fn(async () => {});
    const prune = vi.fn(async () => 0);
    await createPruneEmptyThreadsHandler({ prune, scheduleNext, log: () => {} })(job, ctx());
    expect(scheduleNext.mock.invocationCallOrder[0]).toBeLessThan(
      prune.mock.invocationCallOrder[0] as number,
    );
  });

  it('propagates a prune error after the next slot was scheduled', async () => {
    const scheduleNext = vi.fn(async () => {});
    const prune = vi.fn(async () => {
      throw new Error('db down');
    });
    await expect(
      createPruneEmptyThreadsHandler({ prune, scheduleNext, log: () => {} })(job, ctx()),
    ).rejects.toThrow('db down');
    expect(scheduleNext).toHaveBeenCalledOnce();
  });

  it('throws without pruning when aborted', async () => {
    const scheduleNext = vi.fn(async () => {});
    const prune = vi.fn(async () => 0);
    await expect(
      createPruneEmptyThreadsHandler({ prune, scheduleNext, log: () => {} })(job, ctx(true)),
    ).rejects.toThrow();
    expect(prune).not.toHaveBeenCalled();
    expect(scheduleNext).not.toHaveBeenCalled();
  });

  it('logs only when something was removed', async () => {
    const log = vi.fn();
    const scheduleNext = async () => {};
    await createPruneEmptyThreadsHandler({ prune: async () => 0, scheduleNext, log })(job, ctx());
    expect(log).not.toHaveBeenCalled();
    await createPruneEmptyThreadsHandler({ prune: async () => 3, scheduleNext, log })(job, ctx());
    expect(log).toHaveBeenCalledWith('[chat] daily prune removed 3 empty chat(s)');
  });
});

describe('registerPruneEmptyThreadsJob', () => {
  it('registers the handler and seeds the first slot when jobs are enabled', async () => {
    registerPruneEmptyThreadsJob();
    expect(registerJobHandler).toHaveBeenCalledWith(PRUNE_EMPTY_THREADS_JOB, expect.any(Function));
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
    expect(enqueue.mock.calls[0]?.[0]).toBe(PRUNE_EMPTY_THREADS_JOB);
  });

  it('registers but does not schedule when JOBS_ENABLED is off', async () => {
    jobsEnabled.mockReturnValue(false);
    registerPruneEmptyThreadsJob();
    expect(registerJobHandler).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(enqueue).not.toHaveBeenCalled();
  });
});
