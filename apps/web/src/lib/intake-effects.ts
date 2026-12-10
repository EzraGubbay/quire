// Request-scoped effects for core ingest(): background indexing through Next's `after`, revalidation of the project's
// section. Kept apart from lib/intake.ts so the MCP import graph does not gain `next/server`.
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { type IngestEffects, IngestError } from '@/core/intake/ingest';
import type { Project } from '@/db/schema';
import { PdfReadError } from '@/lib/pdf-read-error';
import { projectBase } from '@/lib/projects';
import { RefLookupError } from '@/lib/ref-lookup-error';

export function requestEffects(project: Pick<Project, 'slug' | 'kind'>): IngestEffects {
  return {
    defer: (task) => after(() => task().catch(() => {})),
    revalidate: (section) => revalidatePath(`${projectBase(project)}/${section}`),
  };
}

/**
 * The user-facing text of a failed PDF ingest. Only a PDF-parser failure (`PdfReadError`) is shown verbatim; a
 * database or filesystem error is internal and gets a generic message.
 */
export function ingestErrorText(err: unknown): string {
  if (err instanceof IngestError && err.code === 'not_pdf') return err.message;
  const cause = err instanceof IngestError ? err.cause : err;
  if (cause instanceof PdfReadError) return `Could not read that PDF: ${cause.message}`;
  console.error('[intake] create failed:', cause);
  return 'Could not save that PDF. Try again.';
}

/** The user-facing text of a failed deck create. Conversion trouble is stored on the row, so any throw here is internal. */
export function deckErrorText(err: unknown): string {
  console.error('[intake] deck create failed:', err instanceof IngestError ? (err.cause ?? err) : err);
  return 'Could not save that file. Try again.';
}

/** The user-facing text of a failed PDF attach. Only a PDF-parser failure is shown verbatim. */
export function attachPdfErrorText(err: unknown): string {
  if (err instanceof PdfReadError) return `Could not read that PDF: ${err.message}`;
  console.error('[attach-pdf] attach failed:', err);
  return 'Could not save that PDF. Try again.';
}

/** The user-facing text of a failed paper lookup or download. Only a deliberate `RefLookupError` or a PDF-parser failure is shown. */
export function referenceErrorText(err: unknown): string {
  if (err instanceof RefLookupError) return err.message;
  if (err instanceof PdfReadError) return `Could not read that PDF: ${err.message}`;
  console.error('[import-reference] lookup failed:', err);
  return 'Could not fetch that reference. Try again.';
}
