// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { BootstrapState, UserRow } from '@/core/identity/users';
import { accountClaims, admitSignIn, githubAccount, type SignInDeps } from './sign-in';
import type { NewAccount } from './users';

const ADMIN: UserRow = {
  id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  role: 'admin',
  sessionVersion: 0,
  disabledAt: null,
};
const USER: UserRow = {
  id: 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  role: 'user',
  sessionVersion: 3,
  disabledAt: null,
};
const OFF = new Date('2026-01-01T00:00:00Z');

const owner: NewAccount = { provider: 'github', accountId: '100', login: 'Owner' };
const stranger: NewAccount = { provider: 'github', accountId: '200', login: 'stranger' };

function deps(over: {
  known?: UserRow | null;
  bootstrap?: BootstrapState;
  bind?: boolean;
  created?: UserRow;
  signup?: 'open' | 'paused';
}) {
  const store = {
    findUserByIdentity: vi.fn(async () => over.known ?? null),
    bootstrap: vi.fn(async () => over.bootstrap ?? ({ state: 'bound' } as BootstrapState)),
    bindBootstrap: vi.fn(async () => over.bind ?? true),
    createUser: vi.fn(async () => over.created ?? USER),
    forget: vi.fn(),
  };
  const d: SignInDeps = {
    store,
    signup: vi.fn(async () => over.signup ?? 'paused'),
    allowSignup: vi.fn(async () => true),
  };
  return { d, store };
}

const pending: BootstrapState = { state: 'pending', identityId: 'i1', login: 'owner', user: ADMIN };

describe('admitSignIn', () => {
  it('the owner signs in as before: binds the pending bootstrap admin by login, once', async () => {
    const { d, store } = deps({ bootstrap: pending });
    expect(await admitSignIn(owner, d)).toEqual({ ok: true, user: ADMIN });
    expect(store.bindBootstrap).toHaveBeenCalledWith('i1', owner);
    expect(store.forget).toHaveBeenCalledWith(ADMIN.id);
    expect(store.createUser).not.toHaveBeenCalled();
  });

  it('refuses when another sign-in bound the bootstrap identity first', async () => {
    const { d } = deps({ bootstrap: pending, bind: false });
    expect(await admitSignIn(owner, d)).toEqual({ ok: false, reason: 'bootstrap-taken' });
  });

  it('nobody else signs in while the bootstrap admin is unbound', async () => {
    const { d, store } = deps({ bootstrap: pending, signup: 'open' });
    expect(await admitSignIn(stranger, d)).toEqual({ ok: false, reason: 'bootstrap-pending' });
    expect(store.createUser).not.toHaveBeenCalled();
  });

  it('a known identity is admitted without any write', async () => {
    const { d, store } = deps({ known: USER });
    expect(await admitSignIn(stranger, d)).toEqual({ ok: true, user: USER });
    expect(store.createUser).not.toHaveBeenCalled();
    expect(store.bindBootstrap).not.toHaveBeenCalled();
  });

  it('a disabled known identity is refused', async () => {
    const { d } = deps({ known: { ...USER, disabledAt: OFF } });
    expect(await admitSignIn(stranger, d)).toEqual({ ok: false, reason: 'disabled' });
  });

  it('a second account signs up while signup is open', async () => {
    const { d, store } = deps({ signup: 'open' });
    expect(await admitSignIn(stranger, d)).toEqual({ ok: true, user: USER });
    expect(store.createUser).toHaveBeenCalledWith(stranger);
  });

  it('a second account is refused while signup is paused', async () => {
    const { d, store } = deps({ signup: 'paused' });
    expect(await admitSignIn(stranger, d)).toEqual({ ok: false, reason: 'signup-paused' });
    expect(store.createUser).not.toHaveBeenCalled();
  });

  it('refuses when the account signup returns already exists and is disabled', async () => {
    const { d } = deps({ signup: 'open', created: { ...USER, disabledAt: OFF } });
    expect(await admitSignIn(stranger, d)).toEqual({ ok: false, reason: 'disabled' });
  });
});

describe('githubAccount', () => {
  it('keys the account by the numeric id as a string', () => {
    expect(
      githubAccount({
        id: 583231,
        login: 'Owner',
        email: 'o@example.com',
        name: 'O',
        avatar_url: 'https://a/x',
      }),
    ).toEqual({
      provider: 'github',
      accountId: '583231',
      login: 'Owner',
      email: 'o@example.com',
      displayName: 'O',
      avatarUrl: 'https://a/x',
    });
  });
  it('a missing login is empty and missing details are null', () => {
    expect(githubAccount({ id: 1 })).toMatchObject({
      login: '',
      email: null,
      displayName: null,
      avatarUrl: null,
    });
  });
  it.each([[undefined], [null], [{}], [{ id: '' }], [{ id: null, login: 'Owner' }], [{ id: {} }]])(
    'no id → null (%j)',
    (profile) => {
      expect(githubAccount(profile)).toBeNull();
    },
  );
});

describe('accountClaims', () => {
  it('reads the claims from the account row', async () => {
    const store = { findUserByIdentity: async () => USER };
    expect(await accountClaims('github', '200', store)).toEqual({ uid: USER.id, role: 'user', sv: 3 });
  });
  it('is null for a missing or disabled account', async () => {
    expect(await accountClaims('github', '200', { findUserByIdentity: async () => null })).toBeNull();
    expect(
      await accountClaims('github', '200', {
        findUserByIdentity: async () => ({ ...USER, disabledAt: OFF }),
      }),
    ).toBeNull();
  });
});
