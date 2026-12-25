import type { ProjectKind } from '@quire/shared';
import { notFound } from 'next/navigation';
import type { Project } from '@/db/schema';
import { getProjectBySlug } from '@/lib/projects';

/** The project a page is for; a 404 when the slug is unknown or, given `kind`, when it is of the other kind. */
export async function requireProject(slug: string, kind?: ProjectKind): Promise<Project> {
  const project = await getProjectBySlug(slug);
  if (!project || (kind && project.kind !== kind)) notFound();
  return project;
}
