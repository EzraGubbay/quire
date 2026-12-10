// @vitest-environment node
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { chmod, lutimes, mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tmp = mkdtempSync(path.join(tmpdir(), 'gc-job-'));
const outside = mkdtempSync(path.join(tmpdir(), 'gc-outside-'));
process.env.FILES_DIR = tmp;
vi.mock('@/db/client', () => ({ db: {} }));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const PROJ = '11111111-1111-4111-8111-111111111111';
const LIVE = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';
const LINKED = '44444444-4444-4444-8444-444444444444';
const STALE = '55555555-5555-4555-8555-555555555555';

describe('render cache GC against a real directory tree', () => {
  let realDeps: typeof import('./render-cache-gc-job').realDeps;
  let sweepRenderCaches: typeof import('@/core/jobs/render-cache-gc').sweepRenderCaches;
  let slidesStamp: typeof import('./slides').slidesStamp;
  const old = new Date(Date.now() - 3 * 60 * 60_000);

  async function cacheDir(name: string, files: Record<string, string>) {
    const dir = path.join(tmp, PROJ, name);
    await mkdir(dir, { recursive: true });
    for (const [f, body] of Object.entries(files)) await writeFile(path.join(dir, f), body);
    await utimes(dir, old, old);
    return dir;
  }

  beforeAll(async () => {
    ({ realDeps } = await import('./render-cache-gc-job'));
    ({ sweepRenderCaches } = await import('@/core/jobs/render-cache-gc'));
    ({ slidesStamp } = await import('./slides'));
  });

  it('removes only orphaned and stale caches', async () => {
    const orphan = await cacheDir(`${GONE}.mcp2-100`, { '1.jpg': 'x'.repeat(1000) });
    const oldVersion = await cacheDir(`${LIVE}.mcp2-100`, { '1.jpg': 'x'.repeat(500) });
    const live = await cacheDir(`${LIVE}.mcp3-100`, { '1.jpg': 'ok' });
    const staleSlides = await cacheDir(`${STALE}.slides`, { '1.jpg': 'x'.repeat(200) });
    const freshSlides = await cacheDir(`${LIVE}.slides`, {
      '1.jpg': 'ok',
      '.stamp': slidesStamp({ fileSize: 100 }),
    });
    const pdf = path.join(tmp, PROJ, `${LIVE}.pdf`);
    await writeFile(pdf, 'pdf');
    await writeFile(path.join(outside, 'precious.txt'), 'keep me');
    const link = path.join(tmp, PROJ, `${LINKED}.mcp2-1`);
    await symlink(outside, link);
    // Age the link itself, so the grace period no longer protects it: only the real-directory check does.
    await lutimes(link, old, old);

    const docs = new Map([
      [LIVE, { projectId: PROJ, fileSize: 100 }],
      [STALE, { projectId: PROJ, fileSize: 100 }],
    ]);
    const logs: string[] = [];
    const deps = {
      ...realDeps(
        async (ids) => new Map(ids.flatMap((i) => (docs.has(i) ? [[i, docs.get(i)] as never] : []))),
      ),
      log: (m: string) => logs.push(m),
    };
    const res = await sweepRenderCaches(deps, {
      now: Date.now(),
      signal: new AbortController().signal,
      currentMcpVersion: 3,
      slidesStamp,
    });

    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(oldVersion)).toBe(false);
    expect(existsSync(staleSlides)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(freshSlides)).toBe(true);
    expect(existsSync(pdf)).toBe(true);
    expect(existsSync(path.join(outside, 'precious.txt'))).toBe(true);
    expect(existsSync(path.join(tmp, PROJ, `${LINKED}.mcp2-1`))).toBe(true);
    expect(res.removed).toBe(3);
    expect(res.bytesFreed).toBe(1700);
    expect(logs[0]).toContain('removed 3 dir(s)');
  });

  it.skipIf(process.getuid?.() === 0)(
    'skips an unreadable project dir and still sweeps the others',
    async () => {
      const BAD_PROJ = '66666666-6666-4666-8666-666666666666';
      const badDir = path.join(tmp, BAD_PROJ);
      await mkdir(badDir, { recursive: true });
      const orphan = await cacheDir(`${GONE}.mcp2-777`, { '1.jpg': 'x' });
      await chmod(badDir, 0o000);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const deps = { ...realDeps(async () => new Map()), log: () => {} };
        await expect(
          sweepRenderCaches(deps, {
            now: Date.now(),
            signal: new AbortController().signal,
            currentMcpVersion: 3,
            slidesStamp,
          }),
        ).resolves.toBeDefined();
        expect(existsSync(orphan)).toBe(false);
        expect(warn).toHaveBeenCalledWith('[gc] skipped unreadable project dir', expect.any(String));
      } finally {
        await chmod(badDir, 0o755);
        warn.mockRestore();
      }
    },
  );
});

describe('createRenderCacheGcHandler', () => {
  it('schedules the next slot before sweeping, and skips both when aborted', async () => {
    const { createRenderCacheGcHandler } = await import('./render-cache-gc-job');
    const scheduleNext = vi.fn(async () => {});
    const sweep = vi.fn(async () => {});
    const handler = createRenderCacheGcHandler({ scheduleNext, sweep });
    const ctx = (aborted: boolean) => ({ signal: { aborted } as AbortSignal }) as never;
    await handler({} as never, ctx(false));
    expect(scheduleNext.mock.invocationCallOrder[0]).toBeLessThan(
      sweep.mock.invocationCallOrder[0] as number,
    );
    await expect(handler({} as never, ctx(true))).rejects.toThrow();
    expect(sweep).toHaveBeenCalledOnce();
  });
});
