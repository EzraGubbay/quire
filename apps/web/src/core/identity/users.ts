import { isAllowedLogin } from '@/lib/allowed-login';
import type { UserRole } from './viewer';

/** The sign-in and session rules. Pure: every lookup is injected, and the caller performs the writes. */

export type UserRow = Readonly<{
  id: string;
  role: UserRole;
  sessionVersion: number;
  disabledAt: Date | null;
}>;

export type SignInProvider = 'github' | 'google';

export type SignInProfile = Readonly<{
  provider: SignInProvider;
  /** The provider's stable id (GitHub profile.id as a string, Google sub). The only key to an account. */
  accountId: string;
  /** Display only, except for binding the bootstrap identity. May be empty. */
  login: string;
}>;

export type SignupSetting = 'open' | 'paused';

export type BootstrapState =
  /** The first admin exists but has not signed in: its GitHub identity has a login and no account id yet. */
  | Readonly<{ state: 'pending'; identityId: string; login: string; user: UserRow }>
  /** An admin has signed in. */
  | Readonly<{ state: 'bound' }>
  /** No admin has been created. */
  | Readonly<{ state: 'missing' }>;

export type SignInDeps = Readonly<{
  findUserByIdentity: (provider: SignInProvider, accountId: string) => Promise<UserRow | null>;
  bootstrap: () => Promise<BootstrapState>;
  signup: () => Promise<SignupSetting>;
  /** The per-IP signup limiter. Counts an attempt, so it is asked only when an account would be created. */
  allowSignup: () => Promise<boolean>;
}>;

export type SignInRefusal =
  | 'invalid-profile'
  | 'disabled'
  | 'bootstrap-pending'
  | 'signup-paused'
  | 'rate-limited';

export type SignInDecision =
  | Readonly<{ ok: true; action: 'admit'; user: UserRow }>
  /** Store the profile's account id on this identity, then admit. */
  | Readonly<{ ok: true; action: 'bind-bootstrap'; identityId: string; user: UserRow }>
  /** Create a 'user' account and its identity, then admit. */
  | Readonly<{ ok: true; action: 'create-user' }>
  | Readonly<{ ok: false; reason: SignInRefusal }>;

const refuse = (reason: SignInRefusal): SignInDecision => ({ ok: false, reason });

/**
 * May this provider profile sign in? Accounts are never matched by email. Signup is open to anyone unless
 * paused, but nobody can create an account before the first admin has signed in.
 */
export async function decideSignIn(profile: SignInProfile, deps: SignInDeps): Promise<SignInDecision> {
  if (!profile.accountId) return refuse('invalid-profile');

  const known = await deps.findUserByIdentity(profile.provider, profile.accountId);
  if (known) return known.disabledAt ? refuse('disabled') : { ok: true, action: 'admit', user: known };

  const bootstrap = await deps.bootstrap();
  if (bootstrap.state === 'pending') {
    if (profile.provider !== 'github' || !isAllowedLogin(profile.login, bootstrap.login)) {
      return refuse('bootstrap-pending');
    }
    if (bootstrap.user.disabledAt) return refuse('disabled');
    return { ok: true, action: 'bind-bootstrap', identityId: bootstrap.identityId, user: bootstrap.user };
  }
  if (bootstrap.state !== 'bound') return refuse('bootstrap-pending');

  if ((await deps.signup()) !== 'open') return refuse('signup-paused');
  if (!(await deps.allowSignup())) return refuse('rate-limited');
  return { ok: true, action: 'create-user' };
}

/** The session token fields the check reads; a token is input, so nothing about their types is assumed. */
export type SessionClaims = Readonly<{ uid?: unknown; sv?: unknown }>;

export type SessionVerdict =
  | Readonly<{ ok: true; userId: string; role: UserRole }>
  | Readonly<{ ok: false; reason: 'no-claims' | 'user-missing' | 'disabled' | 'session-revoked' }>;

/**
 * Is a signed session still good for this user row? Bumping the row's session version revokes every
 * session issued before. The role comes from the row, so a role change needs no new sign-in.
 */
export function checkSessionClaims(
  claims: SessionClaims | null | undefined,
  userRow: UserRow | null,
): SessionVerdict {
  const uid = claims?.uid;
  if (typeof uid !== 'string' || !uid) return { ok: false, reason: 'no-claims' };
  if (!userRow || userRow.id !== uid) return { ok: false, reason: 'user-missing' };
  if (userRow.disabledAt) return { ok: false, reason: 'disabled' };
  if (claims?.sv !== userRow.sessionVersion) return { ok: false, reason: 'session-revoked' };
  return { ok: true, userId: userRow.id, role: userRow.role };
}
