/**
 * Recognises the database refusing a second session with the same course, kind and number.
 *
 * Pure on purpose: it lives in core and imports nothing.
 */

/** The unique index on `sessions (project_id, kind, number)`. The schema must use this exact name. */
export const SESSIONS_NUMBER_UNIQUE = 'sessions_project_kind_number_uq';

/** Whether the error, or one it wraps as `cause` (drizzle does), is a clash on that index. */
export function isSessionNumberConflict(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && typeof e === 'object' && i < 4; i++) {
    const { code, constraint_name, cause } = e as {
      code?: unknown;
      constraint_name?: unknown;
      cause?: unknown;
    };
    if (code === '23505' && constraint_name === SESSIONS_NUMBER_UNIQUE) return true;
    e = cause;
  }
  return false;
}
