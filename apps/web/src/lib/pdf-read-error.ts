/**
 * The bytes are not a readable PDF. The message comes from the PDF parser and is safe to show to a user or model.
 * Any other failure while creating a PDF document (database, filesystem) is an internal error and must not be shown.
 * Kept in its own module because many suites mock `@/lib/documents` and `@/lib/pdf` with partial exports.
 */
export class PdfReadError extends Error {
  override name = 'PdfReadError';
}

/** pdf.js error names whose text describes the file. */
const ABOUT_THE_FILE = new Set(['InvalidPDFException', 'PasswordException', 'FormatError']);

/**
 * What to throw for a failure of the PDF reader: a `PdfReadError` when the file is to blame, else the error itself,
 * because its text can name server paths (a missing module, for example).
 */
export function pdfReadError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  if (ABOUT_THE_FILE.has(err.name)) return new PdfReadError(err.message, { cause: err });
  // pdf.js's wrapper for anything it did not expect while reading the file.
  if (err.name === 'UnknownErrorException')
    return new PdfReadError('The file may be damaged.', { cause: err });
  return err;
}
