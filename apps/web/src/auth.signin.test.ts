// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: undefined as undefined | { callbacks: { signIn: (a: unknown) => unknown } },
}));
vi.mock('next-auth', () => ({
  default: (config: typeof h.config) => {
    h.config = config;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock('next-auth/providers/github', () => ({ default: {} }));

async function signInWith(allowed: string | undefined) {
  vi.resetModules();
  if (allowed === undefined) delete process.env.ALLOWED_GITHUB_LOGIN;
  else process.env.ALLOWED_GITHUB_LOGIN = allowed;
  await import('./auth');
  const signIn = h.config?.callbacks.signIn;
  if (!signIn) throw new Error('signIn callback not captured');
  return (profile: unknown) => signIn({ profile });
}

describe('auth signIn callback (uses the shared allowed-login check)', () => {
  it('allows the configured login, case-insensitively', async () => {
    const signIn = await signInWith('Owner');
    expect(signIn({ login: 'OWNER' })).toBe(true);
    expect(signIn({ login: 'owner' })).toBe(true);
  });
  it('refuses another login and a missing login', async () => {
    const signIn = await signInWith('Owner');
    expect(signIn({ login: 'mallory' })).toBe(false);
    expect(signIn({})).toBe(false);
    expect(signIn(undefined)).toBe(false);
    expect(signIn({ login: '' })).toBe(false);
  });
  it('refuses everyone when the allow-list is empty or unset', async () => {
    expect((await signInWith(''))({ login: 'Owner' })).toBe(false);
    expect((await signInWith(undefined))({ login: 'Owner' })).toBe(false);
  });
});
