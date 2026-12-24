/**
 * A paper lookup or PDF download failed in a way the user can act on (no record, bad link, file too large, HTTP
 * status). The message is written for the user. A network or parser failure is a plain error and must not be shown.
 * Kept in its own module because many suites mock `@/lib/ingest` with partial exports.
 */
export class RefLookupError extends Error {
  override name = 'RefLookupError';
}
