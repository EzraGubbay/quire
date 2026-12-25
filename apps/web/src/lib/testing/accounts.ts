// Synthetic accounts for auth unit tests: sessions that name an account, and a user store double that serves
// their rows. Mock '@/lib/users' with `usersModuleDouble` where a test signs in through a session.
import type { UserRow } from '@/core/identity/users';

export const OWNER_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
export const OTHER_ID = 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
export const DISABLED_ID = 'c1c2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

export const TEST_ACCOUNTS: readonly UserRow[] = [
  { id: OWNER_ID, role: 'admin', sessionVersion: 0, disabledAt: null },
  { id: OTHER_ID, role: 'user', sessionVersion: 0, disabledAt: null },
  { id: DISABLED_ID, role: 'user', sessionVersion: 0, disabledAt: new Date('2026-01-01T00:00:00Z') },
];

/** A session as Auth.js returns it after sign-in: the account claims on `user`. */
export function accountSession(uid: string, login: string, over: Record<string, unknown> = {}) {
  return { user: { uid, sv: 0, role: 'user', login, ...over }, expires: '2099-01-01T00:00:00.000Z' };
}

/** A session from before accounts: a login and nothing else. */
export function legacySession(login: string) {
  return { user: { login }, expires: '2099-01-01T00:00:00.000Z' };
}

export const testUserStore = {
  loadUser: async (id: string) => TEST_ACCOUNTS.find((a) => a.id === id) ?? null,
  forget: () => {},
  ensureLocalAdmin: async () => TEST_ACCOUNTS[0] as UserRow,
};

/** The '@/lib/users' module, with the shared store replaced by `testUserStore`. */
export const usersModuleDouble = { sharedUserStore: () => testUserStore };
