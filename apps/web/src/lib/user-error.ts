/**
 * An error whose message is written for the user (validation, budget, a precondition they can fix) and is safe to
 * show as-is. Any other error is internal: `actionErrorText` logs it and returns generic text instead.
 * Kept in its own module because many suites mock the libs that throw it with partial exports.
 */
export class UserFacingError extends Error {
  override name = 'UserFacingError';
}

/** The text a Server Action returns for a caught error: a deliberate message as-is, anything else logged and replaced by `fallback`. */
export function actionErrorText(err: unknown, scope: string, fallback: string): string {
  if (err instanceof UserFacingError) return err.message;
  console.error(`[${scope}] failed:`, err);
  return fallback;
}
