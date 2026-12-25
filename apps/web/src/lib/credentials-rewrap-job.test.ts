// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createRewrapHandler } from './credentials-rewrap-job';

const ctx = { signal: new AbortController().signal, workerId: 'w', heartbeat: async () => true };
const job = {} as never;

describe('credentials-rewrap handler', () => {
  it('reports counts when something moved or is stuck', async () => {
    const log = vi.fn();
    await createRewrapHandler({ rewrap: async () => ({ rewrapped: 2, failed: 0, stranded: 1 }), log })(
      job,
      ctx,
    );
    expect(log).toHaveBeenCalledWith('[credentials] rewrap: 2 moved, 0 unreadable, 1 on a missing key');
  });

  it('stays quiet with nothing to do or no key ring', async () => {
    const log = vi.fn();
    await createRewrapHandler({ rewrap: async () => ({ rewrapped: 0, failed: 0, stranded: 0 }), log })(
      job,
      ctx,
    );
    await createRewrapHandler({ rewrap: async () => null, log })(job, ctx);
    expect(log).not.toHaveBeenCalled();
  });
});
