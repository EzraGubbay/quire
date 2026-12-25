/** Who a request acts for. */

export type UserRole = 'admin' | 'user';

/** The one scope a per-user key carries; course and research access never share a key. */
export type KeyScope = 'course-mcp' | 'research-mcp' | 'api' | 'lemida';

export type Viewer = Readonly<{
  userId: string;
  role: UserRole;
  /** How the caller authenticated. */
  via: 'session' | 'user-key' | 'env-key' | 'device' | 'oauth' | 'local';
  /** Set for key and OAuth callers. */
  keyScope?: KeyScope;
  /** A key restricted to some projects; absent means every project the user owns. */
  projectIds?: readonly string[];
}>;

const SYSTEM_BRAND: unique symbol = Symbol('system');

/** The actor of jobs and backfills, which act for no user. Never hand it to request-handling code. */
export type System = Readonly<{ [SYSTEM_BRAND]: true }>;

export const SYSTEM: System = Object.freeze({ [SYSTEM_BRAND]: true });

export function isAdmin(viewer: Viewer): boolean {
  return viewer.role === 'admin';
}
