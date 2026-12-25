import { headers } from 'next/headers';
import { resolveWebLogin } from '@/core/identity/login';
import { isApiKeyAuthorization } from '@/lib/api-key';

export class UnauthorizedError extends Error {
  constructor() {
    super('Unauthorized');
    this.name = 'UnauthorizedError';
  }
}

/**
 * Every Server Action calls this (or requireViewer) first: actions are directly POSTable, so proxy.ts alone is
 * not enough. Kept for the actions that have not moved to requireViewer: it returns the caller's login ('local'
 * with auth off, 'api-key' for the master key). A session must name a live account whose session version is
 * current, checked against a row cached for up to 30 seconds.
 */
export async function requireSession(): Promise<string> {
  const resolved = await resolveWebLogin({
    // Same default as @/auth. Under AUTH_MODE=none (local dev, e2e, vitest) neither thunk runs, and @/auth is
    // imported lazily, so next-auth is never loaded and headers are never read.
    authMode: process.env.AUTH_MODE ?? 'none',
    apiKeyAuthorized: async () => isApiKeyAuthorization((await headers()).get('authorization')),
    session: async () => (await import('@/auth')).auth(),
    loadUser: async (id) => (await import('@/lib/users')).sharedUserStore().loadUser(id),
  });
  if (resolved) return resolved.login;
  throw new UnauthorizedError();
}
