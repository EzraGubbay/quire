import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { authBootRefusal, resolveViewer } from '@/core/identity/login';
import type { Viewer } from '@/core/identity/viewer';
import { isApiKeyAuthorization } from '@/lib/api-key';
import { UnauthorizedError } from '@/lib/require-session';

/**
 * Header or cookie a test uses to act as a user (its id), honoured only with AUTH_MODE=none and QUIRE_TEST_AUTH=1,
 * both of which a production server refuses at boot.
 */
export const TEST_USER_HEADER = 'quire-test-user';

async function testUserId(): Promise<string | undefined> {
  if (process.env.QUIRE_TEST_AUTH !== '1') return undefined;
  const fromHeader = (await headers()).get(TEST_USER_HEADER);
  if (fromHeader !== null) return fromHeader;
  return (await cookies()).get(TEST_USER_HEADER)?.value;
}

/**
 * Who this request acts for, or null when nobody the app admits. Resolved once per request. A session is
 * checked against its account row (cached up to 30 seconds): a disabled account or a session version bumped
 * since sign-in is refused. With auth off, every request acts for the local admin (made when missing).
 */
export const currentViewer = cache(async (): Promise<Viewer | null> => {
  // Defense in depth behind the boot refusal: a refused setting never resolves anyone.
  if (authBootRefusal(process.env)) return null;
  const store = (await import('@/lib/users')).sharedUserStore();
  return resolveViewer({
    // Same default as @/auth. @/auth is imported lazily, so auth off never loads next-auth.
    authMode: process.env.AUTH_MODE ?? 'none',
    testUserId,
    localAdmin: () => store.ensureLocalAdmin(),
    apiKeyAuthorized: async () => isApiKeyAuthorization((await headers()).get('authorization')),
    envKeyAdmin: () => store.oldestAdmin(),
    session: async () => (await import('@/auth')).auth(),
    loadUser: (id) => store.loadUser(id),
  });
});

/** Server Actions and server code that acts for a user call this first. Throws UnauthorizedError. */
export async function requireViewer(): Promise<Viewer> {
  const viewer = await currentViewer();
  if (!viewer) throw new UnauthorizedError();
  return viewer;
}
