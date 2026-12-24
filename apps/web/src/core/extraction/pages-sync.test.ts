import { describe, expect, it } from 'vitest';
import { PermanentJobError } from '@/core/jobs/queue';
import type { PagesPlan } from './pages-store';
import { createPagesSyncHandler, type PagesSyncDeps } from './pages-sync';

const DOC = '11111111-1111-4111-8111-111111111111';
const page = (text: string) => [{ pageNo: 1, text }];

/** A document in memory: its rows, the kept upload text and the text its chunks were made from. */
function fake(start: { rows: string; v2?: string; upload?: string; embedded?: string }) {
  const state = { ...start, embedded: start.embedded ?? start.rows };
  const calls: string[] = [];
  let mode: 'legacy' | 'v2' = 'v2';
  const plan = (m: 'legacy' | 'v2'): PagesPlan => ({
    documentId: DOC,
    projectId: 'p',
    title: 't',
    authors: [],
    abstract: '',
    current: page(state.rows),
    ...(state.upload === undefined ? {} : { upload: page(state.upload) }),
    desired: page(m === 'v2' && state.v2 !== undefined ? state.v2 : (state.upload ?? state.rows)),
    v2: m === 'v2' && state.v2 !== undefined,
  });
  const deps: PagesSyncDeps = {
    mode: async () => mode,
    plan: async (_id, m) => plan(m),
    write: async (_id, m) => {
      calls.push('write');
      const p = plan(m);
      if (p.v2) state.upload ??= state.rows;
      else state.upload = undefined;
      state.rows = p.desired[0]?.text ?? '';
      return { ...p, changed: true };
    },
    embeddingsCurrent: async (p) => p.desired[0]?.text === state.embedded,
    checkBudget: async () => {
      calls.push('budget');
    },
    reembed: async () => {
      calls.push('embed');
      state.embedded = state.rows;
    },
    cooldownMs: 0,
  };
  const run = (signal = new AbortController().signal) =>
    createPagesSyncHandler(deps)({ payload: { documentId: DOC } } as never, {
      signal,
      workerId: 'w',
      heartbeat: async () => true,
    });
  return { deps, state, calls, run, setMode: (m: 'legacy' | 'v2') => (mode = m) };
}

describe('pages-sync job', () => {
  it('writes the v2 rows and embeds them, after checking the budget', async () => {
    const f = fake({ rows: 'old', v2: 'new' });
    await f.run();
    expect(f.calls).toEqual(['budget', 'write', 'embed']);
    expect(f.state).toMatchObject({ rows: 'new', upload: 'old', embedded: 'new' });
  });

  it('does nothing when rows and chunks already match', async () => {
    const f = fake({ rows: 'new', v2: 'new', upload: 'old' });
    await f.run();
    expect(f.calls).toEqual([]);
  });

  it('restores the upload text in legacy mode', async () => {
    const f = fake({ rows: 'new', v2: 'new', upload: 'old' });
    f.setMode('legacy');
    await f.run();
    expect(f.calls).toEqual(['budget', 'write', 'embed']);
    expect(f.state).toMatchObject({ rows: 'old', embedded: 'old' });
    expect(f.state.upload).toBeUndefined();
  });

  it('drops a leftover upload set whose text the rows already hold', async () => {
    const f = fake({ rows: 'old', upload: 'old' });
    f.setMode('legacy');
    await f.run();
    expect(f.calls).toEqual(['write']);
    expect(f.state.upload).toBeUndefined();
  });

  it('embeds on the retry after a stop between the rows and the chunks', async () => {
    const f = fake({ rows: 'old', v2: 'new' });
    const { reembed } = f.deps;
    f.deps.reembed = async () => {
      throw new Error('stopped');
    };
    await expect(f.run()).rejects.toThrow('stopped');
    expect(f.state.rows).toBe('new');
    f.deps.reembed = reembed;
    f.calls.length = 0;
    await f.run();
    expect(f.calls).toEqual(['budget', 'embed']);
    expect(f.state.embedded).toBe('new');
  });

  it('dies without writing when the budget is spent', async () => {
    const f = fake({ rows: 'old', v2: 'new' });
    f.deps.checkBudget = async () => {
      throw Object.assign(new Error('System-wide monthly AI budget reached'), { name: 'BudgetError' });
    };
    await expect(f.run()).rejects.toThrow(PermanentJobError);
    expect(f.calls).toEqual([]);
    expect(f.state.rows).toBe('old');
  });

  it('keeps any other error retryable', async () => {
    const f = fake({ rows: 'old', v2: 'new' });
    f.deps.checkBudget = async () => {
      throw new Error('db down');
    };
    await expect(f.run()).rejects.not.toThrow(PermanentJobError);
  });

  it('completes when stopped during the cooldown: the work is saved', async () => {
    const f = fake({ rows: 'old', v2: 'new' });
    f.deps.cooldownMs = 60_000;
    const stop = new AbortController();
    const { reembed } = f.deps;
    f.deps.reembed = async (p, d) => {
      await reembed(p, d);
      stop.abort();
    };
    await expect(f.run(stop.signal)).resolves.toBeUndefined();
  });

  it('refuses a payload without a document id', async () => {
    const f = fake({ rows: 'old' });
    await expect(createPagesSyncHandler(f.deps)({ payload: {} } as never, {} as never)).rejects.toThrow(
      PermanentJobError,
    );
  });
});
