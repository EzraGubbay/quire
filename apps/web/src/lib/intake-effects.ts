// Request-scoped effects for core ingest(): background indexing through Next's `after`, revalidation of the project's
// section. Kept apart from lib/intake.ts so the MCP import graph does not gain `next/server`.
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { type IngestEffects, IngestError } from '@/core/intake/ingest';
import type { Project } from '@/db/schema';
import { PdfReadError } from '@/lib/pdf-read-error';
import { projectBase } from '@/lib/projects';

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
