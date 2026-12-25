import { assertCaller, type RouteCap } from '@/core/identity/assert';

/**
 * Route handlers call this first (defense in depth behind proxy.ts): the same caller rule, re-checked where the
 * data is served, so a matcher change or a public-path mistake cannot expose a handler. Returns the 401 to send,
 * or null when the caller is allowed.
 *
 * Env is read at call time (tests set it per case; prod reads it at runtime), with the same defaults as @/auth
 * and requireSession. @/auth is imported lazily so AUTH_MODE=none never loads next-auth.
 */
export async function assertRouteCaller(req: Request, cap: RouteCap): Promise<Response | null> {
  const verdict = await assertCaller(
    { method: req.method, pathname: new URL(req.url).pathname, headers: req.headers },
    cap,
    {
      env: {
        authMode: process.env.AUTH_MODE ?? 'none',
        githubConfigured: Boolean(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET),
        masterKey: process.env.QUIRE_API_KEY,
        researchKey: process.env.QUIRE_RESEARCH_API_KEY,
        limitedResearchKey: process.env.QUIRE_RESEARCH_LIMITED_KEY,
      },
      session: async () => (await import('@/auth')).auth(),
      loadUser: async (id) => (await import('@/lib/users')).sharedUserStore().loadUser(id),
    },
  );
  return verdict.ok ? null : new Response('Unauthorized', { status: 401 });
}
