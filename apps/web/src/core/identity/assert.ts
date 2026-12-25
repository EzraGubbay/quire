import { type CallerEnv, type CallerRequest, classify } from './caller';
import { type LoadUser, verifySession } from './login';

/**
 * What a route handler requires of its caller.
 * - 'user': any authenticated principal: what the proxy admits on a non-public path (auth off, the master key,
 *   or a session whose account is live). Ownership checks come later; this names the role, not who owns what.
 * - 'research-mcp': auth off or the research key (never the master key, never a session).
 */
export type RouteCap = 'user' | 'research-mcp';

export type AssertDeps = Readonly<{
  env: CallerEnv;
  /** Lazy session lookup (NextAuth is injected here). Called only when a session decides the outcome. */
  session: () => Promise<unknown>;
  /** The account row behind a session; called only for a session that names an account. */
  loadUser: LoadUser;
}>;

/**
 * The resolved caller. `via` uses the WebLogin vocabulary ('api-key' is the master key); login and userId are
 * null unless a session named a live account.
 */
export type Principal = Readonly<{
  via: 'local' | 'api-key' | 'research-key' | 'session';
  login: string | null;
  userId: string | null;
}>;

export type CallerVerdict = Readonly<{ ok: true; principal: Principal }> | Readonly<{ ok: false }>;

const DENY: CallerVerdict = { ok: false };

const keyCaller = (via: Principal['via']): CallerVerdict => ({
  ok: true,
  principal: { via, login: null, userId: null },
});

/**
 * The proxy's caller rule, re-checked inside a route handler (defense in depth): a matcher change or a public
 * path mistake must not expose the handler. Unlike the proxy it also checks the session's account row, so a
 * disabled account or a revoked session is refused here. Pure: the environment and the lookups are injected.
 */
export async function assertCaller(
  req: CallerRequest,
  cap: RouteCap,
  deps: AssertDeps,
): Promise<CallerVerdict> {
  const { kind } = classify(req, deps.env);
  switch (kind) {
    case 'local':
      return keyCaller('local');
    case 'master-key':
      return cap === 'user' ? keyCaller('api-key') : DENY;
    case 'research-key':
      return cap === 'research-mcp' ? keyCaller('research-key') : DENY;
    case 'needs-session': {
      if (cap !== 'user') return DENY;
      const user = await verifySession(await deps.session(), deps.loadUser);
      return user === null
        ? DENY
        : { ok: true, principal: { via: 'session', login: user.login, userId: user.userId } };
    }
    case 'public':
    case 'unconfigured':
      // A handler that asserts is never a public route; if the classifier ever says so, still refuse.
      return DENY;
    default: {
      const unmapped: never = kind;
      void unmapped;
      return DENY;
    }
  }
}
