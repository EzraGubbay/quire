import { type CallerEnv, type CallerRequest, classify } from './caller';
import { allowedSessionLogin } from './login';

/**
 * What a route handler requires of its caller.
 * - 'owner': what the proxy admits on a non-public path: auth off, the master key, or the allowed session.
 * - 'research-mcp': auth off or the research key (never the master key, never a session).
 */
export type RouteCap = 'owner' | 'research-mcp';

export type AssertDeps = Readonly<{
  env: CallerEnv;
  /** The ALLOWED_GITHUB_LOGIN value; an empty string allows nobody. */
  allowedLogin: string;
  /** Lazy session lookup (NextAuth is injected here). Called only when a session decides the outcome. */
  session: () => Promise<unknown>;
}>;

export type CallerVerdict =
  | Readonly<{ ok: true; via: 'local' | 'master-key' | 'research-key' | 'session'; login?: string }>
  | Readonly<{ ok: false }>;

const DENY: CallerVerdict = { ok: false };

/**
 * The proxy's caller rule, re-checked inside a route handler (defense in depth): a matcher change or a public
 * path mistake must not expose the handler. Pure: the environment and the session lookup are injected.
 */
export async function assertCaller(
  req: CallerRequest,
  cap: RouteCap,
  deps: AssertDeps,
): Promise<CallerVerdict> {
  const { kind } = classify(req, deps.env);
  switch (kind) {
    case 'local':
      return { ok: true, via: 'local' };
    case 'master-key':
      return cap === 'owner' ? { ok: true, via: 'master-key' } : DENY;
    case 'research-key':
      return cap === 'research-mcp' ? { ok: true, via: 'research-key' } : DENY;
    case 'needs-session': {
      if (cap !== 'owner') return DENY;
      const login = allowedSessionLogin(await deps.session(), deps.allowedLogin);
      return login === null ? DENY : { ok: true, via: 'session', login };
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
