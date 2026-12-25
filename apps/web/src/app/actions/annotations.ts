'use server';

import { anchorSchema, annotationTypeSchema } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import type { Annotation } from '@/db/schema';
import { ownedProjectOr404 } from '@/lib/action-helpers';
import { indexOwner, removeOwner } from '@/lib/ai/index';
import { createAnnotation, deleteAnnotation, listAnnotations, updateAnnotation } from '@/lib/annotations';
import { getDocument } from '@/lib/documents';
import { syncLinks } from '@/lib/notes';
import { projectBase } from '@/lib/projects';
import { requireViewer } from '@/lib/require-viewer';

const createSchema = z.object({
  documentId: z.string().uuid(),
  type: annotationTypeSchema.default('note'),
  body: z.string().max(20000).default(''),
  anchor: anchorSchema.nullable().default(null),
});

export async function createAnnotationAction(
  slug: string,
  input: z.input<typeof createSchema>,
): Promise<Annotation> {
  const viewer = await requireViewer();
  const parsed = createSchema.parse(input);
  const project = await ownedProjectOr404(viewer, slug);
  // Another project's document reads as missing, like an id that names nothing.
  if (!(await getDocument(project.id, parsed.documentId))) throw new Error('document not found');
  const row = await createAnnotation(project.id, parsed);
  if (parsed.body) await syncLinks(project.id, 'annotation', row.id, parsed.body);
  after(() => indexOwner(project.id, 'annotation', row.id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/documents/${parsed.documentId}`);
  return row;
}

const patchSchema = z.object({
  type: annotationTypeSchema.optional(),
  body: z.string().max(20000).optional(),
});

export async function updateAnnotationAction(
  slug: string,
  documentId: string,
  id: string,
  patch: z.input<typeof patchSchema>,
): Promise<void> {
  const viewer = await requireViewer();
  const parsed = patchSchema.parse(patch);
  const project = await ownedProjectOr404(viewer, slug);
  // Links and the index are written only for an annotation of this document in this project.
  // getDocument first: a malformed document id is a miss, not a database error.
  const doc = await getDocument(project.id, documentId);
  if (!doc || !(await listAnnotations(project.id, doc.id)).some((a) => a.id === id)) return;
  await updateAnnotation(project.id, id, parsed);
  if (parsed.body !== undefined) await syncLinks(project.id, 'annotation', id, parsed.body);
  after(() => indexOwner(project.id, 'annotation', id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/documents/${documentId}`);
}

export async function deleteAnnotationAction(slug: string, documentId: string, id: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  await deleteAnnotation(project.id, id);
  await removeOwner(project.id, 'annotation', id);
  revalidatePath(`${projectBase(project)}/documents/${documentId}`);
}
