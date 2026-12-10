/**
 * The bytes are not a readable PDF. The message comes from the PDF parser and is safe to show to a user or model.
 * Any other failure while creating a PDF document (database, filesystem) is an internal error and must not be shown.
 * Kept in its own module because many suites mock `@/lib/documents` and `@/lib/pdf` with partial exports.
 */
export class PdfReadError extends Error {
  override name = 'PdfReadError';
}
