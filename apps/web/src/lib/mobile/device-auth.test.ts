import { describe, expect, it, vi } from 'vitest';
import type { Principal } from './auth';
import { requireDevice } from './device-auth';

const principal: Principal = {
  login: 'local',
  userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  displayName: null,
  tokenId: 'd1',
  deviceName: 'Pixel',
  createdAt: new Date(),
};

describe('requireDevice', () => {
  it('returns the principal when authenticate succeeds', async () => {
    const r = await requireDevice(new Request('http://x'), vi.fn().mockResolvedValue(principal));
    expect(r).toEqual({ principal });
  });

  it('returns a 401 unauthorized envelope otherwise', async () => {
    const r = await requireDevice(new Request('http://x'), vi.fn().mockResolvedValue(null));
    expect('response' in r).toBe(true);
    if (!('response' in r)) return;
    expect(r.response.status).toBe(401);
    const body = await r.response.json();
    expect(body.error.code).toBe('unauthorized');
    expect(typeof body.error.message).toBe('string');
    expect(r.response.headers.get('www-authenticate')).toBe('Bearer');
  });
});
