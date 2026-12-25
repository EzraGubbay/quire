import { describe, expect, it, vi } from 'vitest';
import {
  type BootstrapState,
  checkSessionClaims,
  decideSignIn,
  type SignInDecision,
  type SignInProfile,
  type SignupSetting,
  type UserRow,
} from './users';

const user = (over: Partial<UserRow> = {}): UserRow => ({
  id: 'u1',
  role: 'user',
  sessionVersion: 0,
  disabledAt: null,
  ...over,
});
const admin = user({ id: 'a1', role: 'admin' });
const off = new Date('2026-01-01T00:00:00Z');

const github: SignInProfile = { provider: 'github', accountId: '1001', login: 'Owner' };

const BOUND: BootstrapState = { state: 'bound' };
const MISSING: BootstrapState = { state: 'missing' };
const pending = (over: Partial<UserRow> = {}, login = 'Owner'): BootstrapState => ({
  state: 'pending',
  identityId: 'i1',
  login,
  user: { ...admin, ...over },
});

type World = {
  identity?: UserRow | null;
  bootstrap?: BootstrapState;
  signup?: SignupSetting;
  withinLimit?: boolean;
};

function deps({ identity = null, bootstrap = BOUND, signup = 'open', withinLimit = true }: World) {
  return {
    findUserByIdentity: vi.fn(async () => identity),
    bootstrap: vi.fn(async () => bootstrap),
    signup: vi.fn(async () => signup),
    allowSignup: vi.fn(async () => withinLimit),
  };
}

const refuse = (reason: string) => ({ ok: false, reason }) as SignInDecision;
const bind: SignInDecision = { ok: true, action: 'bind-bootstrap', identityId: 'i1', user: admin };
const create: SignInDecision = { ok: true, action: 'create-user' };

describe('decideSignIn', () => {
  it.each<[string, SignInProfile, World, SignInDecision]>([
    ['empty account id', { ...github, accountId: '' }, {}, refuse('invalid-profile')],
    ['known identity', github, { identity: user() }, { ok: true, action: 'admit', user: user() }],
    ['known identity, disabled', github, { identity: user({ disabledAt: off }) }, refuse('disabled')],
    [
      'known identity while signup is paused',
      github,
      { identity: user(), signup: 'paused' },
      { ok: true, action: 'admit', user: user() },
    ],
    [
      'known identity while the bootstrap is pending',
      github,
      { identity: user(), bootstrap: pending() },
      { ok: true, action: 'admit', user: user() },
    ],
    ['owner binds the bootstrap', github, { bootstrap: pending() }, bind],
    ['owner binds, other casing', { ...github, login: 'oWNER' }, { bootstrap: pending() }, bind],
    ['owner binds while signup is paused', github, { bootstrap: pending(), signup: 'paused' }, bind],
    ['bootstrap user disabled', github, { bootstrap: pending({ disabledAt: off }) }, refuse('disabled')],
    [
      'other login while pending',
      { ...github, login: 'mallory' },
      { bootstrap: pending() },
      refuse('bootstrap-pending'),
    ],
    [
      'same login, google',
      { ...github, provider: 'google' },
      { bootstrap: pending() },
      refuse('bootstrap-pending'),
    ],
    [
      'empty logins never match',
      { ...github, login: '' },
      { bootstrap: pending({}, '') },
      refuse('bootstrap-pending'),
    ],
    ['no bootstrap at all', github, { bootstrap: MISSING }, refuse('bootstrap-pending')],
    ['new account, signup open', github, {}, create],
    ['new google account, no login', { provider: 'google', accountId: 'g1', login: '' }, {}, create],
    ['new account, signup paused', github, { signup: 'paused' }, refuse('signup-paused')],
    [
      'unknown setting counts as paused',
      github,
      { signup: 'other' as SignupSetting },
      refuse('signup-paused'),
    ],
    ['new account, over the limit', github, { withinLimit: false }, refuse('rate-limited')],
  ])('%s', async (_name, profile, world, expected) => {
    expect(await decideSignIn(profile, deps(world))).toEqual(expected);
  });

  it('looks the identity up by provider and account id', async () => {
    const d = deps({});
    await decideSignIn(github, d);
    expect(d.findUserByIdentity).toHaveBeenCalledWith('github', '1001');
  });

  it.each<[string, World]>([
    ['known identity', { identity: user() }],
    ['bootstrap binding', { bootstrap: pending() }],
    ['bootstrap pending', { bootstrap: MISSING }],
    ['signup paused', { signup: 'paused' }],
  ])('does not spend a signup attempt: %s', async (_name, world) => {
    const d = deps(world);
    await decideSignIn(github, d);
    expect(d.allowSignup).not.toHaveBeenCalled();
  });
});

describe('checkSessionClaims', () => {
  const claims = { uid: 'u1', sv: 2 };
  const row = user({ sessionVersion: 2 });
  const ok = { ok: true, userId: 'u1', role: 'user' };

  it.each<[string, Parameters<typeof checkSessionClaims>[0], UserRow | null, unknown]>([
    ['current session', claims, row, ok],
    ['role comes from the row', { ...claims, role: 'admin' } as typeof claims, row, ok],
    ['no claims', null, row, { ok: false, reason: 'no-claims' }],
    ['no uid (token from before users)', { sv: 2 }, row, { ok: false, reason: 'no-claims' }],
    ['empty uid', { uid: '', sv: 2 }, row, { ok: false, reason: 'no-claims' }],
    ['user deleted', claims, null, { ok: false, reason: 'user-missing' }],
    [
      'row of another user',
      claims,
      user({ id: 'u2', sessionVersion: 2 }),
      { ok: false, reason: 'user-missing' },
    ],
    ['disabled', claims, { ...row, disabledAt: off }, { ok: false, reason: 'disabled' }],
    [
      'bumped session version',
      claims,
      { ...row, sessionVersion: 3 },
      { ok: false, reason: 'session-revoked' },
    ],
    ['claim ahead of the row', { uid: 'u1', sv: 3 }, row, { ok: false, reason: 'session-revoked' }],
    ['missing sv', { uid: 'u1' }, user(), { ok: false, reason: 'session-revoked' }],
    ['sv as a string', { uid: 'u1', sv: '2' }, row, { ok: false, reason: 'session-revoked' }],
  ])('%s', (_name, c, r, expected) => {
    expect(checkSessionClaims(c, r)).toEqual(expected);
  });
});
