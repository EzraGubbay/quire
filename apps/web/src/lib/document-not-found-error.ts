/**
 * The document (or paper stub) a request names does not exist in the course. The message is written for the user.
 * Kept in its own module because many suites mock `@/lib/documents` with partial exports.
 */
export class DocumentNotFoundError extends Error {
  override name = 'DocumentNotFoundError';
  constructor(message = 'Document not found.') {
    super(message);
  }
}
