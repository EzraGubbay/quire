// Shared by the server-action files. Not itself a 'use server' module, so nothing here becomes an action.
import { z } from 'zod';
import { getProjectBySlug } from '@/lib/projects';

export async function projectOr404(slug: string) {
  const project = await getProjectBySlug(slug);
  if (!project) throw new Error('project not found');
  return project;
}

/** A form field holding a uuid, or '' for none. */
export const optionalUuid = z
  .string()
  .uuid()
  .or(z.literal(''))
  .transform((v) => (v === '' ? null : v));

export const folderSchema = z.object({
  slug: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  parentId: optionalUuid,
});
