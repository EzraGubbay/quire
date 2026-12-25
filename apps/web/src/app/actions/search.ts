'use server';

import { getOwnedProjectBySlug, projectBase } from '@/lib/projects';
import { requireViewer } from '@/lib/require-viewer';
import { type SearchHit, searchProject } from '@/lib/search';

export async function searchAction(slug: string, query: string): Promise<SearchHit[]> {
  const viewer = await requireViewer();
  const project = await getOwnedProjectBySlug(viewer, slug);
  if (!project) return [];
  return searchProject(project.id, projectBase(project), query);
}
