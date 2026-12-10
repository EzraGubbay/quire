// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  type CacheDirEntry,
  type CacheDoc,
  classifyCacheDir,
  GC_GRACE_MS,
  type GcDeps,
  sweepRenderCaches,
} from './render-cache-gc';

const PROJ = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const NOW = Date.UTC(2026, 11, 10, 2);
const OLD = NOW - 2 * GC_GRACE_MS;
const doc: CacheDoc = { projectId: PROJ, fileSize: 500 };
const stampOf = (d: CacheDoc) => `2:${d.fileSize ?? 0}`;
const entry = (name: string, over: Partial<CacheDirEntry> = {}): CacheDirEntry => ({
  name,
  real: true,
  mtimeMs: OLD,
  ...over,
});
const ctx = (stamp?: string | null) => ({
  projectDir: PROJ,
  now: NOW,
  currentMcpVersion: 3,
  slidesStamp: stampOf,
  stamp,
});

describe('classifyCacheDir', () => {
  const cases: Array<[string, CacheDirEntry, CacheDoc | undefined, string | null | undefined, string]> = [
    ['missing doc', entry(`${DOC}.mcp3-500`), undefined, undefined, 'orphan'],
    ['doc in another project', entry(`${DOC}.mcp3-500`), { ...doc, projectId: 'x' }, undefined, 'orphan'],
    ['old mcp version', entry(`${DOC}.mcp2-500`), doc, undefined, 'old-version'],
    ['current version, wrong size', entry(`${DOC}.mcp3-400`), doc, undefined, 'stale-size'],
    [
      'current version, null size treated as 0',
      entry(`${DOC}.mcp3-0`),
      { ...doc, fileSize: null },
      undefined,
      'keep',
    ],
    ['current version, right size', entry(`${DOC}.mcp3-500`), doc, undefined, 'keep'],
    ['newer version kept', entry(`${DOC}.mcp4-1`), doc, undefined, 'keep'],
    ['slides, matching stamp', entry(`${DOC}.slides`), doc, '2:500', 'keep'],
    ['slides, stale stamp', entry(`${DOC}.slides`), doc, '1:500', 'stale-stamp'],
    ['slides, missing stamp', entry(`${DOC}.slides`), doc, null, 'stale-stamp'],
    ['slides, orphan', entry(`${DOC}.slides`), undefined, null, 'orphan'],
    ['symlink', entry(`${DOC}.mcp2-500`, { real: false }), undefined, undefined, 'keep'],
    ['inside grace window', entry(`${DOC}.mcp2-500`, { mtimeMs: NOW - 1000 }), undefined, undefined, 'keep'],
    ['pdf file', entry(`${DOC}.pdf`), undefined, undefined, 'keep'],
    ['md file', entry(`${DOC}.md`), undefined, undefined, 'keep'],
    ['non-uuid slides', entry('foo.slides'), undefined, undefined, 'keep'],
  ];
  it.each(cases)('%s', (_name, e, d, stamp, expected) => {
    expect(classifyCacheDir(e, d, ctx(stamp))).toBe(expected);
  });
});

function fakeDeps(
  tree: Record<string, CacheDirEntry[]>,
  docs: Record<string, CacheDoc>,
  over: Partial<GcDeps> = {},
) {
  const removed: string[] = [];
  const logs: string[] = [];
  const lookups: string[][] = [];
  const deps: GcDeps = {
    listProjectDirs: async () => [...Object.keys(tree), 'not-a-uuid'],
    listEntries: async (p) => tree[p] ?? [],
    readStamp: async () => '2:500',
    lookupDocs: async (ids) => {
      lookups.push(ids);
      return new Map(ids.flatMap((i) => (docs[i] ? [[i, docs[i]] as [string, CacheDoc]] : [])));
    },
    dirBytes: async () => 1024 ** 2,
    removeDir: async (rel) => {
      removed.push(rel);
    },
    log: (m) => logs.push(m),
    ...over,
  };
  return { deps, removed, logs, lookups };
}
const opts = (over = {}) => ({
  now: NOW,
  signal: new AbortController().signal,
  currentMcpVersion: 3,
  slidesStamp: stampOf,
  ...over,
});
const docId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('sweepRenderCaches', () => {
  it('removes only what the rules say and tallies reasons', async () => {
    const { deps, removed, logs } = fakeDeps(
      {
        [PROJ]: [
          entry(`${DOC}.mcp2-500`),
          entry(`${DOC}.mcp3-500`),
          entry(`${docId(1)}.mcp3-500`),
          entry(`${DOC}.pdf`),
        ],
      },
      { [DOC]: doc },
    );
    const res = await sweepRenderCaches(deps, opts());
    expect(removed).toEqual([`${PROJ}/${DOC}.mcp2-500`, `${PROJ}/${docId(1)}.mcp3-500`]);
    expect(res).toMatchObject({ scanned: 3, removed: 2, capped: false });
    expect(res.byReason).toEqual({ orphan: 1, 'old-version': 1, 'stale-size': 0, 'stale-stamp': 0 });
    expect(res.bytesFreed).toBe(2 * 1024 ** 2);
    expect(logs).toEqual(['[gc] render caches: removed 2 dir(s), freed 2.0 MB (orphan 1, old-version 1)']);
  });

  it('only lists UUID-named project dirs and leaves a non-UUID dir alone', async () => {
    const listEntries = vi.fn(async (p: string) =>
      p === PROJ || p === 'not-a-uuid' ? [entry(`${docId(1)}.mcp3-1`)] : [],
    );
    const { deps, removed } = fakeDeps({ [PROJ]: [] }, {}, { listEntries });
    await sweepRenderCaches(deps, opts());
    expect(listEntries.mock.calls.map((c) => c[0])).toEqual([PROJ]);
    expect(removed).toEqual([`${PROJ}/${docId(1)}.mcp3-1`]);
  });

  it('stops at the dir cap', async () => {
    const entries = [1, 2, 3, 4].map((n) => entry(`${docId(n)}.mcp3-1`));
    const { deps, removed, logs } = fakeDeps({ [PROJ]: entries }, {});
    const res = await sweepRenderCaches(deps, opts({ maxDirs: 2 }));
    expect(removed).toHaveLength(2);
    expect(res.capped).toBe(true);
    expect(logs.at(-1)).toContain('per-run cap');
  });

  it('stops at the byte cap', async () => {
    const entries = [1, 2, 3, 4].map((n) => entry(`${docId(n)}.mcp3-1`));
    const { deps, removed } = fakeDeps({ [PROJ]: entries }, {});
    const res = await sweepRenderCaches(deps, opts({ maxBytes: 1.5 * 1024 ** 2 }));
    expect(removed).toHaveLength(2);
    expect(res.capped).toBe(true);
  });

  it('throws when aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const { deps, removed } = fakeDeps({ [PROJ]: [entry(`${DOC}.mcp2-1`)] }, {});
    await expect(sweepRenderCaches(deps, opts({ signal: ac.signal }))).rejects.toThrow();
    expect(removed).toEqual([]);
  });

  it('looks documents up in chunks of at most 500 ids', async () => {
    const entries = Array.from({ length: 1100 }, (_, i) => entry(`${docId(i)}.mcp3-1`, { mtimeMs: NOW }));
    const { deps, lookups } = fakeDeps({ [PROJ]: entries }, {});
    await sweepRenderCaches(deps, opts());
    expect(lookups.map((l) => l.length)).toEqual([500, 500, 100]);
  });

  it('keeps going when one removal fails', async () => {
    const removeDir = vi.fn().mockRejectedValueOnce(new Error('EBUSY')).mockResolvedValue(undefined);
    const { deps, logs } = fakeDeps(
      { [PROJ]: [entry(`${docId(1)}.mcp3-1`), entry(`${docId(2)}.mcp3-1`)] },
      {},
      { removeDir },
    );
    const res = await sweepRenderCaches(deps, opts());
    expect(res.removed).toBe(1);
    expect(logs[0]).toContain('remove failed');
  });
});
