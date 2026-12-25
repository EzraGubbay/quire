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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The value as a lower-case UUID, or null when it is not one. Ids are compared as strings in memory, so one id
 * must never appear in two casings, and a malformed id must stop before it reaches a uuid column (a 500).
 */
export function canonicalUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.toLowerCase();
  return UUID.test(id) ? id : null;
}

export type ViewerInput = Omit<Viewer, 'userId' | 'projectIds'> &
  Readonly<{ userId: unknown; projectIds?: readonly unknown[] }>;

/**
 * A Viewer with its ids checked and lower-cased. Null when the user id or any project id is not a UUID: a
 * restriction that cannot be read is refused, never dropped. An empty `projectIds` reaches no project.
 */
export function makeViewer(input: ViewerInput): Viewer | null {
  const userId = canonicalUuid(input.userId);
  if (!userId) return null;
  const { projectIds: rawIds, ...rest } = input;
  if (rawIds === undefined) return { ...rest, userId };
  const projectIds = rawIds.map(canonicalUuid);
  if (projectIds.some((id) => id === null)) return null;
  return { ...rest, userId, projectIds: projectIds as string[] };
}

/**
 * A comma-separated list of project ids (such as QUIRE_RESEARCH_LIMITED_PROJECTS), lower-cased. Unset or empty
 * is an empty list. Null when an entry is not a UUID, so a typo makes the key unusable instead of quietly
 * changing what it reaches.
 */
export function parseProjectIds(list: string | undefined): string[] | null {
  const entries = (list ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ids = entries.map(canonicalUuid);
  return ids.some((id) => id === null) ? null : (ids as string[]);
}
