// @vitest-environment node
// Which failures of the PDF reader are about the user's file (shown) and which are Quire's own (logged, never shown).
import { describe, expect, it } from 'vitest';
import { extractPdf } from './pdf';
import { PdfReadError, pdfReadError } from './pdf-read-error';

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

describe('pdfReadError', () => {
  it('shows what the real reader says about a damaged file', async () => {
    const err = await extractPdf(new TextEncoder().encode('%PDF-1.4\nnot really a pdf')).catch((e) => e);
    const shown = pdfReadError(err);
    expect(shown).toBeInstanceOf(PdfReadError);
    expect((shown as Error).message).toBe('Invalid PDF structure.');
    expect((shown as Error).cause).toBe(err);
  });
  it('shows that a file needs a password', () => {
    expect(pdfReadError(named('PasswordException', 'No password given'))).toMatchObject({
      name: 'PdfReadError',
      message: 'No password given',
    });
  });
  it('replaces the text of an error the reader could not classify', () => {
    const shown = pdfReadError(named('UnknownErrorException', 'Unable to load data at: /app/node_modules/x'));
    expect(shown).toBeInstanceOf(PdfReadError);
    expect((shown as Error).message).toBe('The file may be damaged.');
  });
  it("passes on Quire's own failures unchanged", () => {
    const own = new Error("Cannot find module '/app/node_modules/pdfjs-dist/x.mjs'");
    expect(pdfReadError(own)).toBe(own);
  });
});
