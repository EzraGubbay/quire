'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { enqueuePagesSync, type PagesSyncCounts } from '@/core/extraction/pages-enqueue';
import { estimatePagesSwitch, type PagesSwitchEstimate } from '@/core/extraction/pages-estimate';
import {
  EXTRACTION_PAGES_MODES,
  type ExtractionPagesMode,
  setExtractionPagesMode,
} from '@/core/extraction/settings';
import { isAdmin } from '@/core/identity/viewer';
import { db } from '@/db/client';
import { pagesEmbeddingsCurrent, pagesPricing } from '@/lib/pages-sync-job';
import { listProjects } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import { requireViewer } from '@/lib/require-viewer';

const modeSchema = z.enum(EXTRACTION_PAGES_MODES);

/** The switch is system-wide and reaches every user's courses, so only an admin may estimate or make it. */
const ADMIN_ONLY = 'Only an admin can do this.';

/** Every course, archived ones included: the switch is system-wide. */
const courseIds = async () => (await listProjects({ kind: 'course', status: 'all' })).map((c) => c.id);

/** Every course id grouped by owner, so each owner's documents are queued as that owner's jobs. */
async function courseIdsByOwner(): Promise<Map<string | null, string[]>> {
  const byOwner = new Map<string | null, string[]>();
  for (const c of await listProjects({ kind: 'course', status: 'all' }))
    byOwner.set(c.ownerUserId, [...(byOwner.get(c.ownerUserId) ?? []), c.id]);
  return byOwner;
}

/** Dry run of a switch to `mode`: what would change and what re-embedding it would cost. Writes nothing. */
export async function estimatePagesFlipAction(
  mode: unknown,
): Promise<PagesSwitchEstimate | { error: string }> {
  const viewer = await requireViewer();
  const parsed = modeSchema.safeParse(mode);
  if (!parsed.success) return { error: 'Unknown mode.' };
  if (!isAdmin(viewer)) return { error: ADMIN_ONLY };
  try {
    return await estimatePagesSwitch(db, await courseIds(), parsed.data, {
      embeddingsCurrent: pagesEmbeddingsCurrent,
      pricing: pagesPricing,
    });
  } catch {
    return { error: 'Could not estimate the cost.' };
  }
}

/**
 * Switches which text search, AI chat and synthesis read, and queues a sync of every course document that differs.
 * System-wide, not per-user, so admin only. The acting login is recorded next to the mode and in each job; each
 * job runs for its course's owner.
 */
export async function setExtractionPagesModeAction(
  mode: unknown,
): Promise<{ mode: ExtractionPagesMode; counts: PagesSyncCounts } | { error: string }> {
  const viewer = await requireViewer();
  const login = await requireSession();
  const parsed = modeSchema.safeParse(mode);
  if (!parsed.success) return { error: 'Unknown mode.' };
  if (!isAdmin(viewer)) return { error: ADMIN_ONLY };
  try {
    await setExtractionPagesMode(db, parsed.data, { by: login });
  } catch {
    return { error: 'Could not save the setting.' };
  }
  revalidatePath('/settings');
  try {
    const counts: PagesSyncCounts = { queued: 0, alreadyQueued: 0, upToDate: 0 };
    for (const [owner, ids] of await courseIdsByOwner()) {
      const c = await enqueuePagesSync(
        db,
        ids,
        { mode: parsed.data, requestedBy: login, ...(owner ? { userId: owner } : {}) },
        { embeddingsCurrent: pagesEmbeddingsCurrent },
      );
      counts.queued += c.queued;
      counts.alreadyQueued += c.alreadyQueued;
      counts.upToDate += c.upToDate;
    }
    return { mode: parsed.data, counts };
  } catch {
    return {
      error: 'The setting was saved, but the documents could not all be queued. Switch again to retry.',
    };
  }
}
