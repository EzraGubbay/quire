// @vitest-environment node
// The Auth.js callbacks: sign-in goes through the account rules, the token carries the account claims, and a
// token from before accounts is dropped instead of being upgraded by its login.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Callbacks = {
  signIn: (a: unknown) => Promise<boolean>;
  jwt: (a: unknown) => Promise<Record<string, unknown> | null>;
  session: (a: unknown) => { user: Record<string, unknown> };
};
const h = vi.hoisted(() => ({
  config: undefined as undefined | { callbacks: Callbacks },
  admit: vi.fn(),
  claims: vi.fn(),
}));
vi.mock('next-auth', () => ({
  default: (config: typeof h.config) => {
    h.config = config;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock('next-auth/providers/github', () => ({ default: {} }));
vi.mock('@/lib/sign-in', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sign-in')>()),
  admitSignIn: h.admit,
  accountClaims: h.claims,
}));

const UID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const GITHUB = { provider: 'github', type: 'oauth', providerAccountId: '583231' };

async function callbacks(): Promise<Callbacks> {
  await import('./auth');
  if (!h.config) throw new Error('config not captured');
  return h.config.callbacks;
}

beforeEach(() => {
  h.admit.mockReset();
  h.claims.mockReset();
});

describe('signIn callback', () => {
  it('passes the GitHub account, keyed by the numeric id as a string, to the account rules', async () => {
    h.admit.mockResolvedValue({ ok: true, user: { id: UID } });
    const { signIn } = await callbacks();
    expect(
      await signIn({ account: GITHUB, profile: { id: 583231, login: 'Owner', email: 'o@example.com' } }),
    ).toBe(true);
    expect(h.admit).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'github', accountId: '583231', login: 'Owner' }),
    );
  });

  it('refuses what the account rules refuse', async () => {
    h.admit.mockResolvedValue({ ok: false, reason: 'signup-paused' });
    const { signIn } = await callbacks();
    expect(await signIn({ account: GITHUB, profile: { id: 7, login: 'someone' } })).toBe(false);
  });

  it.each([
    ['no profile', { account: GITHUB }],
    ['a profile without an id', { account: GITHUB, profile: { login: 'Owner' } }],
    ['another provider', { account: { provider: 'other' }, profile: { id: 1, login: 'Owner' } }],
    ['no account', { profile: { id: 1, login: 'Owner' } }],
  ])('refuses %s without asking the rules', async (_n, args) => {
    const { signIn } = await callbacks();
    expect(await signIn(args)).toBe(false);
    expect(h.admit).not.toHaveBeenCalled();
  });
});

describe('jwt callback', () => {
  it('at sign-in, puts the account claims and the login on the token', async () => {
    h.claims.mockResolvedValue({ uid: UID, role: 'admin', sv: 2 });
    const { jwt } = await callbacks();
    const token = await jwt({
      token: { sub: 'x' },
      account: GITHUB,
      profile: { id: 583231, login: 'Owner' },
    });
    expect(token).toEqual({ sub: 'x', uid: UID, role: 'admin', sv: 2, login: 'Owner' });
    expect(h.claims).toHaveBeenCalledWith('github', '583231');
  });

  it('at sign-in, issues no token when the account cannot be found again', async () => {
    h.claims.mockResolvedValue(null);
    const { jwt } = await callbacks();
    expect(await jwt({ token: {}, account: GITHUB, profile: { id: 1, login: 'Owner' } })).toBeNull();
  });

  it('later, keeps a token that names an account, without any lookup', async () => {
    const { jwt } = await callbacks();
    const token = { uid: UID, role: 'user', sv: 0, login: 'Owner' };
    expect(await jwt({ token })).toBe(token);
    expect(h.claims).not.toHaveBeenCalled();
  });

  it('drops a token from before accounts (login only), and never looks its login up', async () => {
    const { jwt } = await callbacks();
    expect(await jwt({ token: { login: 'Owner', sub: '1' } })).toBeNull();
    expect(h.claims).not.toHaveBeenCalled();
    expect(h.admit).not.toHaveBeenCalled();
  });
});

describe('session callback', () => {
  it('copies the account claims to session.user', async () => {
    const { session } = await callbacks();
    const out = session({
      session: { user: { name: 'n' }, expires: 'e' },
      token: { uid: UID, role: 'user', sv: 1, login: 'Owner', secret: 'nope' },
    });
    expect(out.user).toEqual({ name: 'n', uid: UID, role: 'user', sv: 1, login: 'Owner' });
  });
});
