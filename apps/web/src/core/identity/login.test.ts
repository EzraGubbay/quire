import { describe, expect, it, vi } from 'vitest';
import {
  authBootRefusal,
  authBootWarning,
  resolveViewer,
  resolveWebLogin,
  sessionClaims,
  type ViewerSource,
  verifySession,
} from './login';
import type { UserRow } from './users';

const UID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const OTHER = 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const ADMIN = 'c1c2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

const row = (over: Partial<UserRow> = {}): UserRow => ({
  id: UID,
  role: 'user',
  sessionVersion: 0,
  disabledAt: null,
  ...over,
});
const adminRow = row({ id: ADMIN, role: 'admin' });
const sess = (user: Record<string, unknown>) => ({ user, expires: '2099-01-01T00:00:00.000Z' });
const live = (over: Record<string, unknown> = {}) =>
  sess({ uid: UID, sv: 0, role: 'user', login: 'Owner', ...over });
const loadOnly =
  (...rows: UserRow[]) =>
  async (id: string) =>
    rows.find((r) => r.id === id) ?? null;

describe('sessionClaims', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['no user', { expires: 'x' }],
    ['login only (before accounts)', sess({ login: 'Owner' })],
    ['uid not a uuid', sess({ uid: 'u1', login: 'Owner' })],
    ['uid a number', sess({ uid: 42 })],
  ])('%s → null', (_n, session) => {
    expect(sessionClaims(session)).toBeNull();
  });

  it('reads the claims and lower-cases the uid', () => {
    expect(sessionClaims(sess({ uid: UID.toUpperCase(), sv: 3, role: 'admin', login: 'Owner' }))).toEqual({
      uid: UID,
      sv: 3,
      role: 'admin',
      login: 'Owner',
    });
  });

  it('a missing login is empty, never undefined', () => {
    expect(sessionClaims(sess({ uid: UID, sv: 0 }))?.login).toBe('');
  });
});

describe('verifySession', () => {
  it('admits a live account, with the role from the row', async () => {
    const user = await verifySession(live({ role: 'admin' }), loadOnly(row()));
    expect(user).toEqual({ userId: UID, role: 'user', login: 'Owner' });
  });

  it('falls back to the user id when the session has no login', async () => {
    expect((await verifySession(live({ login: '' }), loadOnly(row())))?.login).toBe(UID);
  });

  it.each([
    ['a disabled account', live(), [row({ disabledAt: new Date() })]],
    ['a bumped session version', live({ sv: 0 }), [row({ sessionVersion: 1 })]],
    ['a missing account', live(), []],
    ['a session version that is not a number', live({ sv: '0' }), [row()]],
  ])('refuses %s', async (_n, session, rows) => {
    expect(await verifySession(session, loadOnly(...rows))).toBeNull();
  });

  it('never looks up a session from before accounts', async () => {
    const loadUser = vi.fn(loadOnly(row()));
    expect(await verifySession(sess({ login: 'Owner' }), loadUser)).toBeNull();
    expect(loadUser).not.toHaveBeenCalled();
  });
});

describe('resolveWebLogin', () => {
  const make = (over: Partial<Parameters<typeof resolveWebLogin>[0]> = {}) => {
    const session = vi.fn(async () => live() as unknown);
    const apiKeyAuthorized = vi.fn(async () => false);
    const loadUser = vi.fn(loadOnly(row()));
    return {
      session,
      apiKeyAuthorized,
      loadUser,
      input: { authMode: 'GitHub', session, loadUser, ...over },
    };
  };

  it("authMode 'none' is local and calls no thunk", async () => {
    const { input, session, apiKeyAuthorized, loadUser } = make({ authMode: 'none' });
    expect(await resolveWebLogin({ ...input, apiKeyAuthorized })).toEqual({ kind: 'local', login: 'local' });
    expect(session).not.toHaveBeenCalled();
    expect(apiKeyAuthorized).not.toHaveBeenCalled();
    expect(loadUser).not.toHaveBeenCalled();
  });

  it.each(['GitHub', '', 'None', 'NONE', ' none', 'none '])("authMode %j is not 'none'", async (authMode) => {
    const { input, session } = make({ authMode });
    expect(await resolveWebLogin(input)).toEqual({ kind: 'login', login: 'Owner', userId: UID });
    expect(session).toHaveBeenCalled();
  });

  it('a matching API key resolves to api-key and never consults the session', async () => {
    const { input, session } = make();
    expect(await resolveWebLogin({ ...input, apiKeyAuthorized: async () => true })).toEqual({
      kind: 'api-key',
      login: 'api-key',
    });
    expect(session).not.toHaveBeenCalled();
  });

  it('a non-matching API key falls through to the session', async () => {
    const { input, apiKeyAuthorized } = make();
    expect(await resolveWebLogin({ ...input, apiKeyAuthorized })).toMatchObject({ kind: 'login' });
    expect(apiKeyAuthorized).toHaveBeenCalled();
  });

  it('any live account is admitted, whatever its login', async () => {
    const { input } = make({ session: async () => live({ login: 'mallory' }) });
    expect(await resolveWebLogin(input)).toEqual({ kind: 'login', login: 'mallory', userId: UID });
  });

  it.each([
    ['login only (before accounts)', sess({ login: 'Owner' })],
    ['no session', null],
    ['disabled account', live({ uid: OTHER })],
  ])('%s resolves to null', async (_n, s) => {
    const { input } = make({
      session: async () => s,
      loadUser: loadOnly(row(), row({ id: OTHER, disabledAt: new Date() })),
    });
    expect(await resolveWebLogin(input)).toBeNull();
  });
});

describe('resolveViewer', () => {
  const make = (over: Partial<ViewerSource> = {}) => {
    const src = {
      authMode: 'github',
      localAdmin: vi.fn(async () => adminRow as UserRow | null),
      apiKeyAuthorized: vi.fn(async () => false),
      envKeyAdmin: vi.fn(async () => adminRow as UserRow | null),
      session: vi.fn(async () => live() as unknown),
      loadUser: vi.fn(loadOnly(row(), adminRow, row({ id: OTHER, disabledAt: new Date() }))),
      ...over,
    };
    return src;
  };

  it('a live session is a session viewer with the role from the row', async () => {
    expect(await resolveViewer(make({ session: async () => live({ role: 'admin' }) }))).toEqual({
      userId: UID,
      role: 'user',
      via: 'session',
    });
  });

  it.each([
    ['login only (before accounts)', sess({ login: 'Owner' })],
    ['a bumped session version', live({ sv: -1 })],
    ['a disabled account', live({ uid: OTHER })],
    ['no session', null],
  ])('refuses %s', async (_n, s) => {
    expect(await resolveViewer(make({ session: async () => s }))).toBeNull();
  });

  it('the master key acts for the admin and never reads the session', async () => {
    const src = make({ apiKeyAuthorized: async () => true });
    expect(await resolveViewer(src)).toEqual({ userId: ADMIN, role: 'admin', via: 'env-key' });
    expect(src.session).not.toHaveBeenCalled();
  });

  it.each([
    ['no admin', null],
    ['a disabled admin', { ...adminRow, disabledAt: new Date() }],
    ['a row that is not an admin', row()],
  ])('the master key is refused with %s', async (_n, admin) => {
    expect(
      await resolveViewer(make({ apiKeyAuthorized: async () => true, envKeyAdmin: async () => admin })),
    ).toBeNull();
  });

  describe("authMode 'none'", () => {
    it('acts for the local admin and reads no session or key', async () => {
      const src = make({ authMode: 'none' });
      expect(await resolveViewer(src)).toEqual({ userId: ADMIN, role: 'admin', via: 'local' });
      expect(src.session).not.toHaveBeenCalled();
      expect(src.apiKeyAuthorized).not.toHaveBeenCalled();
    });

    it('refuses when no local admin can be had', async () => {
      expect(await resolveViewer(make({ authMode: 'none', localAdmin: async () => null }))).toBeNull();
    });

    it('a test can pick a live user, in any casing', async () => {
      const src = make({ authMode: 'none', testUserId: async () => UID.toUpperCase() });
      expect(await resolveViewer(src)).toEqual({ userId: UID, role: 'user', via: 'local' });
      expect(src.localAdmin).not.toHaveBeenCalled();
    });

    it.each([
      ['a malformed id', 'u1'],
      ['an unknown user', 'd1c2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'],
      ['a disabled user', OTHER],
      ['an empty pick', ''],
    ])('a pick of %s refuses instead of falling back to the admin', async (_n, picked) => {
      const src = make({ authMode: 'none', testUserId: async () => picked });
      expect(await resolveViewer(src)).toBeNull();
      expect(src.localAdmin).not.toHaveBeenCalled();
    });

    it('no pick acts for the local admin', async () => {
      const src = make({ authMode: 'none', testUserId: async () => undefined });
      expect((await resolveViewer(src))?.userId).toBe(ADMIN);
    });
  });
});

describe('authBootRefusal', () => {
  it.each([
    ['development, auth off', { NODE_ENV: 'development', AUTH_MODE: 'none' }, false],
    ['test, test users on', { NODE_ENV: 'test', AUTH_MODE: 'none', QUIRE_TEST_AUTH: '1' }, false],
    ['production, github', { NODE_ENV: 'production', AUTH_MODE: 'github' }, false],
    ['production, auth off', { NODE_ENV: 'production', AUTH_MODE: 'none' }, true],
    ['production, AUTH_MODE unset', { NODE_ENV: 'production' }, true],
    [
      'production, github with test users',
      { NODE_ENV: 'production', AUTH_MODE: 'github', QUIRE_TEST_AUTH: '1' },
      true,
    ],
    [
      'production, test users with any value',
      { NODE_ENV: 'production', AUTH_MODE: 'github', QUIRE_TEST_AUTH: 'yes' },
      true,
    ],
    [
      'production, auth off, explicit exception',
      { NODE_ENV: 'production', AUTH_MODE: 'none', QUIRE_ALLOW_NO_AUTH: '1' },
      false,
    ],
    [
      'production, test users, explicit exception',
      { NODE_ENV: 'production', AUTH_MODE: 'none', QUIRE_TEST_AUTH: '1', QUIRE_ALLOW_NO_AUTH: '1' },
      false,
    ],
    [
      'production, exception must be exactly 1',
      { NODE_ENV: 'production', AUTH_MODE: 'none', QUIRE_ALLOW_NO_AUTH: 'true' },
      true,
    ],
  ])('%s', (_n, env, refused) => {
    expect(authBootRefusal(env) !== null).toBe(refused);
  });
});

describe('authBootWarning', () => {
  it.each([
    [
      'development, auth off',
      { NODE_ENV: 'development', AUTH_MODE: 'none', QUIRE_ALLOW_NO_AUTH: '1' },
      false,
    ],
    [
      'production, github, flag set',
      { NODE_ENV: 'production', AUTH_MODE: 'github', QUIRE_ALLOW_NO_AUTH: '1' },
      false,
    ],
    ['production, auth off, no flag (refused instead)', { NODE_ENV: 'production', AUTH_MODE: 'none' }, false],
    [
      'production, auth off, flag set',
      { NODE_ENV: 'production', AUTH_MODE: 'none', QUIRE_ALLOW_NO_AUTH: '1' },
      true,
    ],
    ['production, AUTH_MODE unset, flag set', { NODE_ENV: 'production', QUIRE_ALLOW_NO_AUTH: '1' }, true],
    [
      'production, test users, flag set',
      { NODE_ENV: 'production', AUTH_MODE: 'github', QUIRE_TEST_AUTH: '1', QUIRE_ALLOW_NO_AUTH: '1' },
      true,
    ],
  ])('%s', (_n, env, warns) => {
    expect(authBootWarning(env) !== null).toBe(warns);
  });
});
