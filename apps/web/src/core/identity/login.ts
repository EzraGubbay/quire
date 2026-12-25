import { checkSessionClaims, type UserRow } from './users';
import { canonicalUuid, makeViewer, type UserRole, type Viewer } from './viewer';

/** The account claims a signed session carries (`session.user`). `sv` and `role` are checked against the row. */
export type SessionClaimSet = Readonly<{ uid: string; sv: unknown; role: unknown; login: string }>;

/**
 * The account claims of a session, or null when it names no account. A session from before accounts carries
 * only a login: it is null here, so it counts as signed out, and its login is never looked up. Synchronous and
 * pure, so the proxy uses it as its whole (claim-only) gate.
 */
export function sessionClaims(session: unknown): SessionClaimSet | null {
  const user = (session as { user?: Record<string, unknown> } | null | undefined)?.user;
  const uid = canonicalUuid(user?.uid);
  if (!uid) return null;
  return { uid, sv: user?.sv, role: user?.role, login: typeof user?.login === 'string' ? user.login : '' };
}

/** The account row behind a session id, at most a few seconds stale (the caller caches it). */
export type LoadUser = (id: string) => Promise<UserRow | null>;

export type SessionUser = Readonly<{ userId: string; role: UserRole; login: string }>;

/**
 * The session checked against its account row: a missing or disabled account, or a session version bumped
 * since sign-in, is null. The role comes from the row, never from the token. `login` falls back to the user id
 * for an account without one, so callers that record a login always get a value.
 */
export async function verifySession(session: unknown, loadUser: LoadUser): Promise<SessionUser | null> {
  const claims = sessionClaims(session);
  if (!claims) return null;
  const verdict = checkSessionClaims(claims, await loadUser(claims.uid));
  if (!verdict.ok) return null;
  return { userId: verdict.userId, role: verdict.role, login: claims.login || verdict.userId };
}

export type WebLogin =
  | Readonly<{ kind: 'local'; login: 'local' }>
  | Readonly<{ kind: 'api-key'; login: 'api-key' }>
  | Readonly<{ kind: 'login'; login: string; userId: string }>;

export type WebLoginInput = Readonly<{
  /** Compared with === 'none' only, as everywhere else: 'GitHub' and '' are not 'none'. */
  authMode: string;
  /** Only callers that accept the master key pass this (Server Actions). Checked before the session, so the master key wins. */
  apiKeyAuthorized?: () => Promise<boolean>;
  /** Lazy: not called under authMode 'none' or when the API key matched. NextAuth is injected through it. */
  session: () => Promise<unknown>;
  /** Called only for a session that names an account. */
  loadUser: LoadUser;
}>;

/** Which web login is this caller? Null means nobody the app allows. */
export async function resolveWebLogin(input: WebLoginInput): Promise<WebLogin | null> {
  if (input.authMode === 'none') return { kind: 'local', login: 'local' };
  if (input.apiKeyAuthorized && (await input.apiKeyAuthorized()))
    return { kind: 'api-key', login: 'api-key' };
  const user = await verifySession(await input.session(), input.loadUser);
  return user === null ? null : { kind: 'login', login: user.login, userId: user.userId };
}

export type ViewerSource = Readonly<{
  /** Compared with === 'none' only. */
  authMode: string;
  /**
   * Auth off with the test switch on only: the user id a test picked, or undefined when it picked none. A pick
   * that is not a live account refuses; it never falls back to the admin.
   */
  testUserId?: () => Promise<string | undefined>;
  /** Auth off: the admin every request acts for (made when missing). */
  localAdmin: () => Promise<UserRow | null>;
  /** Only callers that accept the master key pass this. Checked before the session. */
  apiKeyAuthorized?: () => Promise<boolean>;
  /** The admin the master key acts for, or null when there is none. */
  envKeyAdmin: () => Promise<UserRow | null>;
  /** Lazy: called only when no earlier rule decided. */
  session: () => Promise<unknown>;
  loadUser: LoadUser;
}>;

/** Who does this request act for? Null means nobody the app admits. */
export async function resolveViewer(src: ViewerSource): Promise<Viewer | null> {
  if (src.authMode === 'none') {
    const picked = await src.testUserId?.();
    if (picked !== undefined) {
      const id = canonicalUuid(picked);
      const row = id ? await src.loadUser(id) : null;
      return row && !row.disabledAt ? makeViewer({ userId: row.id, role: row.role, via: 'local' }) : null;
    }
    const admin = await src.localAdmin();
    return admin ? makeViewer({ userId: admin.id, role: 'admin', via: 'local' }) : null;
  }
  if (src.apiKeyAuthorized && (await src.apiKeyAuthorized())) {
    const admin = await src.envKeyAdmin();
    return admin && admin.role === 'admin' && !admin.disabledAt
      ? makeViewer({ userId: admin.id, role: 'admin', via: 'env-key' })
      : null;
  }
  const user = await verifySession(await src.session(), src.loadUser);
  return user ? makeViewer({ userId: user.userId, role: user.role, via: 'session' }) : null;
}

export type AuthBootEnv = Readonly<{
  NODE_ENV?: string;
  AUTH_MODE?: string;
  QUIRE_TEST_AUTH?: string;
  QUIRE_ALLOW_NO_AUTH?: string;
}>;

/**
 * Why a server must not start with these settings, or null. In production, auth off (AUTH_MODE unset means
 * off) and the test-user switch are refused. `QUIRE_ALLOW_NO_AUTH=1` is the explicit exception for a production
 * build that is not reachable by others: the CI end-to-end run and a private local stack.
 */
export function authBootRefusal(env: AuthBootEnv): string | null {
  if (env.NODE_ENV !== 'production' || env.QUIRE_ALLOW_NO_AUTH === '1') return null;
  if ((env.AUTH_MODE ?? 'none') === 'none') {
    return 'AUTH_MODE=none is refused in production: set AUTH_MODE=github.';
  }
  if (env.QUIRE_TEST_AUTH) return 'QUIRE_TEST_AUTH is refused in production.';
  return null;
}

/**
 * The warning a production build logs at boot when `QUIRE_ALLOW_NO_AUTH=1` lets it run with auth off or test
 * users, or null. Loud on purpose: such a server admits anyone who can reach it.
 */
export function authBootWarning(env: AuthBootEnv): string | null {
  if (env.NODE_ENV !== 'production' || env.QUIRE_ALLOW_NO_AUTH !== '1') return null;
  const off = (env.AUTH_MODE ?? 'none') === 'none';
  if (!off && !env.QUIRE_TEST_AUTH) return null;
  return `QUIRE_ALLOW_NO_AUTH=1: this production server runs with ${off ? 'auth off' : 'test users on'} and admits anyone who can reach it. Never expose it.`;
}
