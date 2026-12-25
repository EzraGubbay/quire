'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  cancelQueuedExtractions,
  type EnqueueOpts,
  enqueueProjectExtractions,
  type ProjectEnqueueCounts,
} from '@/core/extraction/enqueue';
import { isAdmin } from '@/core/identity/viewer';
import { db } from '@/db/client';
import type { Project } from '@/db/schema';
import { MAX_ON_THE_FLY_BYTES } from '@/lib/mcp/content';
import { getOwnedProjectBySlug, listProjects, projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import { requireViewer } from '@/lib/require-viewer';

/** Runs over every user's courses or jobs: system maintenance, so an admin's alone. */
const ADMIN_ONLY = 'Only an admin can do this.';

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
  const viewer = await requireViewer();
  const login = await requireSession();
  const parsed = z.tuple([slugSchema, forceSchema]).safeParse([slug, force]);
  if (!parsed.success) return { error: 'Invalid request.' };
  const project = await getOwnedProjectBySlug(viewer, parsed.data[0]);
  if (project?.kind !== 'course') return { error: 'Course not found.' };
  const counts = await enqueueProjectExtractions(db, [project.id], {
    force: parsed.data[1],
    requestedBy: login,
    userId: viewer.userId,
    maxPdfBytes: MAX_ON_THE_FLY_BYTES,
  });
  revalidateSettings(projectBase(project));
  return counts;
}

/** Each owner's courses are queued as that owner's jobs, so the job queue stays fair across users. */
async function enqueueByOwner(
  courses: readonly Project[],
  opts: Omit<EnqueueOpts, 'userId'> & { maxPdfBytes: number },
): Promise<ProjectEnqueueCounts> {
  const byOwner = new Map<string | null, string[]>();
  for (const c of courses) byOwner.set(c.ownerUserId, [...(byOwner.get(c.ownerUserId) ?? []), c.id]);
  const total: ProjectEnqueueCounts = { queued: 0, alreadyQueued: 0, upToDate: 0, ineligible: 0 };
  for (const [owner, ids] of byOwner) {
    const c = await enqueueProjectExtractions(db, ids, { ...opts, ...(owner ? { userId: owner } : {}) });
    total.queued += c.queued;
    total.alreadyQueued += c.alreadyQueued;
    total.upToDate += c.upToDate;
    total.ineligible += c.ineligible;
  }
  return total;
}

/** The same for every course of every user, archived ones included. Admin only. */
export async function reextractAllCoursesAction(
  force = false,
): Promise<ProjectEnqueueCounts | { error: string }> {
  const viewer = await requireViewer();
  const login = await requireSession();
  const parsed = forceSchema.safeParse(force);
  if (!parsed.success) return { error: 'Invalid request.' };
  if (!isAdmin(viewer)) return { error: ADMIN_ONLY };
  const courses = await listProjects({ kind: 'course', status: 'all' });
  const counts = await enqueueByOwner(courses, {
    force: parsed.data,
    requestedBy: login,
    maxPdfBytes: MAX_ON_THE_FLY_BYTES,
  });
  revalidateSettings();
  return counts;
}

/**
 * Cancel queued and retrying extraction jobs, for one of the viewer's courses or (without a slug, admin only)
 * every project, research decks included. A running job finishes.
 */
export async function cancelQueuedExtractionsAction(
  slug?: string,
): Promise<{ cancelled: number } | { error: string }> {
  const viewer = await requireViewer();
  const login = await requireSession();
  const parsed = slugSchema.optional().safeParse(slug);
  if (!parsed.success) return { error: 'Invalid request.' };
  if (parsed.data === undefined) {
    if (!isAdmin(viewer)) return { error: ADMIN_ONLY };
    const cancelled = await cancelQueuedExtractions(db, { cancelledBy: login });
    revalidateSettings();
    return { cancelled };
  }
  const project = await getOwnedProjectBySlug(viewer, parsed.data);
  if (project?.kind !== 'course') return { error: 'Course not found.' };
  const cancelled = await cancelQueuedExtractions(db, { projectId: project.id, cancelledBy: login });
  revalidateSettings(projectBase(project));
  return { cancelled };
}
