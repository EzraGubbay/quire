// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ setExtractionMcpMode: vi.fn(), revalidatePath: vi.fn() }));

process.env.AUTH_MODE = 'github';
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: h.revalidatePath }));
vi.mock('@/db/client', () => ({ db: { marker: 'db' } }));
vi.mock('@/core/extraction/settings', async (orig) => ({
  ...(await orig<typeof import('@/core/extraction/settings')>()),
  setExtractionMcpMode: h.setExtractionMcpMode,
}));

describe('setExtractionMcpModeAction without a session', () => {
  beforeEach(() => vi.clearAllMocks());
  it('rejects with UnauthorizedError before validating or writing', async () => {
    const { setExtractionMcpModeAction } = await import('./extraction-mode');
    const { UnauthorizedError } = await import('@/lib/require-session');
    await expect(setExtractionMcpModeAction('v2')).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(setExtractionMcpModeAction('nonsense')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(h.setExtractionMcpMode).not.toHaveBeenCalled();
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('setExtractionMcpModeAction with a session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AUTH_MODE = 'none';
  });

  it.each(['legacy', 'v2'])('accepts %s, records the actor and revalidates', async (mode) => {
    const { setExtractionMcpModeAction } = await import('./extraction-mode');
    expect(await setExtractionMcpModeAction(mode)).toEqual({ mode });
    const [dbArg, m, opts] = h.setExtractionMcpMode.mock.calls[0] ?? [];
    expect(dbArg).toEqual({ marker: 'db' });
    expect(m).toBe(mode);
    expect(typeof opts.by).toBe('string');
    expect(opts.by.length).toBeGreaterThan(0);
    expect(h.revalidatePath).toHaveBeenCalledWith('/settings');
  });

  it.each([undefined, null, 'V2', 'v3', '', 2, { mode: 'v2' }])('rejects the value %j', async (bad) => {
    const { setExtractionMcpModeAction } = await import('./extraction-mode');
    expect(await setExtractionMcpModeAction(bad)).toEqual({ error: 'Unknown mode.' });
    expect(h.setExtractionMcpMode).not.toHaveBeenCalled();
  });

  it('returns an error, not a throw, when the write fails', async () => {
    h.setExtractionMcpMode.mockRejectedValue(new Error('db down'));
    const { setExtractionMcpModeAction } = await import('./extraction-mode');
    expect(await setExtractionMcpModeAction('v2')).toEqual({ error: 'Could not save the setting.' });
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});
