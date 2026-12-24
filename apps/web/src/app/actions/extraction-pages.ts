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
import { db } from '@/db/client';
import { pagesEmbeddingsCurrent, pagesPricing } from '@/lib/pages-sync-job';
import { listProjects } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';

const modeSchema = z.enum(EXTRACTION_PAGES_MODES);

/** Every course, archived ones included: the switch is system-wide. */
const courseIds = async () => (await listProjects({ kind: 'course', status: 'all' })).map((c) => c.id);

/** Dry run of a switch to `mode`: what would change and what re-embedding it would cost. Writes nothing. */
export async function estimatePagesFlipAction(
  mode: unknown,
): Promise<PagesSwitchEstimate | { error: string }> {
  await requireSession();
  const parsed = modeSchema.safeParse(mode);
  if (!parsed.success) return { error: 'Unknown mode.' };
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
 * System-wide, not per-user. The acting login is recorded next to the mode and in each job.
 */
export async function setExtractionPagesModeAction(
  mode: unknown,
): Promise<{ mode: ExtractionPagesMode; counts: PagesSyncCounts } | { error: string }> {
  const login = await requireSession();
  const parsed = modeSchema.safeParse(mode);
  if (!parsed.success) return { error: 'Unknown mode.' };
  try {
    await setExtractionPagesMode(db, parsed.data, { by: login });
  } catch {
    return { error: 'Could not save the setting.' };
  }
  revalidatePath('/settings');
  try {
    const counts = await enqueuePagesSync(
      db,
      await courseIds(),
      { mode: parsed.data, requestedBy: login },
      { embeddingsCurrent: pagesEmbeddingsCurrent },
    );
    return { mode: parsed.data, counts };
  } catch {
    return {
      error: 'The setting was saved, but the documents could not all be queued. Switch again to retry.',
    };
  }
}
