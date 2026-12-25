// The sign-in side of accounts: applies the pure rules in core/identity/users.ts with the user store, for the
// Auth.js callbacks in auth.ts.
import { eq } from 'drizzle-orm';
import {
  decideSignIn,
  type SignInProvider,
  type SignInRefusal,
  type SignupSetting,
  type UserRow,
} from '@/core/identity/users';
import { type Db, db as defaultDb } from '@/db/client';
import { settings } from '@/db/schema';
import { type NewAccount, sharedUserStore, type UserStore } from './users';

/**
 * The system signup switch (`settings.signup`). Anything but 'open', including no value, is paused: new
 * accounts are a launch decision the admin makes, never a default.
 */
export async function readSignupSetting(db: Db = defaultDb): Promise<SignupSetting> {
  const [row] = await db.select({ data: settings.data }).from(settings).where(eq(settings.id, 1)).limit(1);
  return (row?.data as { signup?: unknown } | undefined)?.signup === 'open' ? 'open' : 'paused';
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * The account a GitHub profile names, or null when it has no id. The key is GitHub's numeric id as a string;
 * the login is for display and for binding the bootstrap admin only.
 */
export function githubAccount(profile: unknown): NewAccount | null {
  const p = (profile ?? {}) as Record<string, unknown>;
  if ((typeof p.id !== 'number' && typeof p.id !== 'string') || p.id === '') return null;
  return {
    provider: 'github',
    accountId: String(p.id),
    login: text(p.login) ?? '',
    email: text(p.email),
    displayName: text(p.name),
    avatarUrl: text(p.avatar_url),
  };
}

export type SignInDeps = Readonly<{
  store: Pick<UserStore, 'findUserByIdentity' | 'bootstrap' | 'bindBootstrap' | 'createUser' | 'forget'>;
  signup: () => Promise<SignupSetting>;
  allowSignup: () => Promise<boolean>;
}>;

/** 'bootstrap-taken': another sign-in bound the bootstrap identity first. */
export type SignInFailure = SignInRefusal | 'bootstrap-taken';

export type SignInResult =
  | Readonly<{ ok: true; user: UserRow }>
  | Readonly<{ ok: false; reason: SignInFailure }>;

const defaultDeps = (): SignInDeps => ({
  store: sharedUserStore(),
  signup: () => readSignupSetting(),
  // The per-IP signup limit belongs to the rate-limit story; until then the signup switch is the control.
  allowSignup: async () => true,
});

/** Decides a sign-in and performs its write: binding the bootstrap admin or creating the account. */
export async function admitSignIn(
  account: NewAccount,
  deps: SignInDeps = defaultDeps(),
): Promise<SignInResult> {
  const decision = await decideSignIn(account, {
    findUserByIdentity: (provider, accountId) => deps.store.findUserByIdentity(provider, accountId),
    bootstrap: () => deps.store.bootstrap(),
    signup: deps.signup,
    allowSignup: deps.allowSignup,
  });
  if (!decision.ok) return refused(decision.reason);
  switch (decision.action) {
    case 'admit':
      return { ok: true, user: decision.user };
    case 'bind-bootstrap': {
      // Conditional on the identity still being unbound: a lost race is a refusal, never a second binding.
      if (!(await deps.store.bindBootstrap(decision.identityId, account))) return refused('bootstrap-taken');
      deps.store.forget(decision.user.id);
      return { ok: true, user: decision.user };
    }
    case 'create-user': {
      // Returns the existing account if the identity was created meanwhile, which may be disabled.
      const user = await deps.store.createUser(account);
      return user.disabledAt ? refused('disabled') : { ok: true, user };
    }
  }
}

function refused(reason: SignInFailure): SignInResult {
  // The reason only: a refused profile's login or email is not logged.
  console.warn(`[auth] sign-in refused: ${reason}`);
  return { ok: false, reason };
}

/** The token claims for an admitted account, found by its provider's stable id. Null if it is gone or disabled. */
export async function accountClaims(
  provider: SignInProvider,
  accountId: string,
  store: Pick<UserStore, 'findUserByIdentity'> = sharedUserStore(),
): Promise<{ uid: string; role: UserRow['role']; sv: number } | null> {
  const user = await store.findUserByIdentity(provider, accountId);
  if (!user || user.disabledAt) return null;
  return { uid: user.id, role: user.role, sv: user.sessionVersion };
}
