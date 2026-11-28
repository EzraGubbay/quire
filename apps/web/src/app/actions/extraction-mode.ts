'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  EXTRACTION_MCP_MODES,
  type ExtractionMcpMode,
  setExtractionMcpMode,
} from '@/core/extraction/settings';
import { db } from '@/db/client';
import { requireSession } from '@/lib/require-session';

const modeSchema = z.enum(EXTRACTION_MCP_MODES);

/**
 * Switches which extraction text Claude reads. System-wide, not per-user: it applies to every Claude connection.
 * The acting login is recorded next to the mode.
 */
export async function setExtractionMcpModeAction(
  mode: unknown,
): Promise<{ mode: ExtractionMcpMode } | { error: string }> {
  const login = await requireSession();
  const parsed = modeSchema.safeParse(mode);
  if (!parsed.success) return { error: 'Unknown mode.' };
  try {
    await setExtractionMcpMode(db, parsed.data, { by: login });
  } catch {
    return { error: 'Could not save the setting.' };
  }
  revalidatePath('/settings');
  return { mode: parsed.data };
}
