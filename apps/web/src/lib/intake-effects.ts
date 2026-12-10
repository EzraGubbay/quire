// Request-scoped effects for core ingest(): background indexing through Next's `after`, revalidation of the project's
// section. Kept apart from lib/intake.ts so the MCP import graph does not gain `next/server`.
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { type IngestEffects, IngestError } from '@/core/intake/ingest';
import type { Project } from '@/db/schema';
import { projectBase } from '@/lib/projects';

export function requestEffects(project: Pick<Project, 'slug' | 'kind'>): IngestEffects {
  return {
    defer: (task) => after(() => task().catch(() => {})),
    revalidate: (section) => revalidatePath(`${projectBase(project)}/${section}`),
  };
}

/** The user-facing text of a failed PDF ingest. */
export function ingestErrorText(err: unknown): string {
  if (err instanceof IngestError && err.code === 'not_pdf') return err.message;
  return `Could not read that PDF: ${(err as Error)?.message ?? String(err)}`;
}
