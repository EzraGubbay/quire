'use server';

import {
  CLASSIFY_FORMATS,
  courseCreateSchema,
  GRADING_MODES,
  parseCourseLinks,
  projectCreateSchema,
  projectMetaSchema,
  SESSION_KINDS,
  type SessionKind,
} from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  createCourse,
  createProject,
  getProjectById,
  getProjectBySlug,
  homeFor,
  projectBase,
  setLearnedThrough,
  setProjectStatus,
  setQuickTestSettings,
  updateProject,
} from '@/lib/projects';
import { requireSession } from '@/lib/require-session';

export interface ActionState {
  error?: string;
  ok?: boolean;
}

export async function createProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const parsed = projectCreateSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await createProject(parsed.data);
  revalidatePath('/research');
  redirect(`${projectBase(project)}/overview`);
}

export async function createCourseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const parsed = courseCreateSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description') ?? '',
    type: formData.get('type') ?? 'mixed',
    code: formData.get('code') ?? '',
    semester: formData.get('semester') ?? '',
    links: parseCourseLinks(String(formData.get('links') ?? '')),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const course = await createCourse(parsed.data);
  revalidatePath('/courses');
  redirect(`${projectBase(course)}/overview`);
}

/** Archive or restore. Purely a list filter: the workspace stays reachable by URL and editable. */
export async function setProjectStatusAction(id: string, status: 'active' | 'archived'): Promise<void> {
  await requireSession();
  const project = await getProjectById(id);
  if (!project) return;
  await setProjectStatus(id, status);
  revalidatePath(homeFor(project.kind));
  revalidatePath('/');
}

export async function updateCourseMetaAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = String(formData.get('id') ?? '');
  const project = await getProjectById(id);
  if (!project) return { error: 'Course not found' };
  // learnedThrough, classifyFormat and gradingMode are not form fields: omit them so the merge in updateProject
  // keeps the stored values. They have dedicated actions.
  const meta = projectMetaSchema
    .omit({ learnedThrough: true, classifyFormat: true, gradingMode: true })
    .safeParse({
      type: formData.get('type') ?? 'mixed',
      code: formData.get('code') ?? '',
      semester: formData.get('semester') ?? '',
      links: parseCourseLinks(String(formData.get('links') ?? '')),
    });
  if (!meta.success) return { error: meta.error.issues[0]?.message ?? 'Invalid input' };
  const name = String(formData.get('name') ?? project.name).trim() || project.name;
  const description = String(formData.get('description') ?? project.description).trim();
  await updateProject(id, {
    name: name.slice(0, 120),
    description: description.slice(0, 2000),
    meta: meta.data,
  });
  revalidatePath(projectBase(project), 'layout');
  revalidatePath(homeFor(project.kind));
  return { ok: true };
}

/** Kept for callers that still want the old redirecting behaviour. */
export async function archiveProjectAction(id: string): Promise<void> {
  await requireSession();
  await setProjectStatusAction(id, 'archived');
  redirect('/');
}

/**
 * Sets (or, with null, clears) the "learned through" marker for one session kind. Dedicated action so the
 * course-details form never has to carry the marker.
 */
export async function setLearnedThroughAction(
  slug: string,
  kind: SessionKind,
  number: number | null,
): Promise<ActionState> {
  await requireSession();
  if (!SESSION_KINDS.includes(kind)) return { error: 'Unknown session kind' };
  if (number !== null && (!Number.isInteger(number) || number < 0 || number > 999)) {
    return { error: 'Invalid session number' };
  }
  const project = await getProjectBySlug(slug);
  if (!project || project.kind !== 'course') return { error: 'Course not found' };
  await setLearnedThrough(project.id, kind, number);
  revalidatePath(projectBase(project), 'layout');
  return { ok: true };
}

const quickTestSettingsSchema = z
  .object({
    classifyFormat: z.enum(CLASSIFY_FORMATS).nullable().optional(),
    gradingMode: z.enum(GRADING_MODES).optional(),
  })
  .strict()
  .refine((p) => p.classifyFormat !== undefined || p.gradingMode !== undefined, {
    message: 'Nothing to change',
  });

/**
 * Sets the per-course quick-test settings (classify format override, grading mode). Per course, shared by everyone
 * with access to it. A null classifyFormat clears the override so the course type's default applies again.
 */
export async function setQuickTestSettingsAction(slug: string, patch: unknown): Promise<ActionState> {
  await requireSession();
  const parsed = quickTestSettingsSchema.safeParse(patch);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid settings' };
  const project = await getProjectBySlug(slug);
  if (!project || project.kind !== 'course') return { error: 'Course not found' };
  await setQuickTestSettings(project.id, parsed.data);
  revalidatePath(projectBase(project), 'layout');
  return { ok: true };
}
