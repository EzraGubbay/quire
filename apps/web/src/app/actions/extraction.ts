'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  cancelQueuedExtractions,
  enqueueProjectExtractions,
  type ProjectEnqueueCounts,
} from '@/core/extraction/enqueue';
import { db } from '@/db/client';
import { MAX_ON_THE_FLY_BYTES } from '@/lib/mcp/content';
import { getProjectBySlug, listProjects, projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';

const slugSchema = z.string().min(1).max(200);
const forceSchema = z.boolean().default(false);

function revalidateSettings(base?: string) {
  revalidatePath('/settings');
  if (base) {
    revalidatePath(`${base}/settings`);
    revalidatePath(`${base}/settings/extraction`);
  }
}

/** Queue extraction for the course's decks that are missing or stale (all of them with `force`). */
export async function reextractCourseAction(
  slug: string,
  force = false,
): Promise<ProjectEnqueueCounts | { error: string }> {
  const login = await requireSession();
  const parsed = z.tuple([slugSchema, forceSchema]).safeParse([slug, force]);
  if (!parsed.success) return { error: 'Invalid request.' };
  const project = await getProjectBySlug(parsed.data[0]);
  if (project?.kind !== 'course') return { error: 'Course not found.' };
  const counts = await enqueueProjectExtractions(db, [project.id], {
    force: parsed.data[1],
    requestedBy: login,
    maxPdfBytes: MAX_ON_THE_FLY_BYTES,
  });
  revalidateSettings(projectBase(project));
  return counts;
}

/** The same for every course, archived ones included. */
export async function reextractAllCoursesAction(
  force = false,
): Promise<ProjectEnqueueCounts | { error: string }> {
  const login = await requireSession();
  const parsed = forceSchema.safeParse(force);
  if (!parsed.success) return { error: 'Invalid request.' };
  const courses = await listProjects({ kind: 'course', status: 'all' });
  const counts = await enqueueProjectExtractions(
    db,
    courses.map((c) => c.id),
    { force: parsed.data, requestedBy: login, maxPdfBytes: MAX_ON_THE_FLY_BYTES },
  );
  revalidateSettings();
  return counts;
}

/**
 * Cancel queued and retrying extraction jobs, for one course or (without a slug) every project, research decks
 * included. A running job finishes.
 */
export async function cancelQueuedExtractionsAction(
  slug?: string,
): Promise<{ cancelled: number } | { error: string }> {
  const login = await requireSession();
  const parsed = slugSchema.optional().safeParse(slug);
  if (!parsed.success) return { error: 'Invalid request.' };
  if (parsed.data === undefined) {
    const cancelled = await cancelQueuedExtractions(db, { cancelledBy: login });
    revalidateSettings();
    return { cancelled };
  }
  const project = await getProjectBySlug(parsed.data);
  if (project?.kind !== 'course') return { error: 'Course not found.' };
  const cancelled = await cancelQueuedExtractions(db, { projectId: project.id, cancelledBy: login });
  revalidateSettings(projectBase(project));
  return { cancelled };
}
