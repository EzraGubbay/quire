// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/db/client', () => ({ db: { execute: h.execute } }));
vi.mock('@/lib/convert', () => ({ convertHealth: async () => 'unset' }));

const { GET } = await import('./route');

beforeEach(() => vi.clearAllMocks());

describe('GET /api/health', () => {
  it('reports ok with the db up', async () => {
    h.execute.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, db: 'up' });
  });

  it('answers 503 with a fixed body and logs the cause when the db fails (the route is public)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cause = new Error('connect ECONNREFUSED 10.0.0.5:5432 user=quire');
    h.execute.mockRejectedValue(cause);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, db: 'down' });
    expect(log).toHaveBeenCalledWith('[health] db check failed:', cause);
  });
});
