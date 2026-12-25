'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { Viewer } from '@/core/identity/viewer';
import {
  planRepair,
  type RepairOption,
  type RepairPlan,
  RepairPlanError,
  type RepairState,
  repairEffect,
} from '@/core/sessions/repair';
import { applyRepair, RepairConflictError, undoRepair } from '@/core/sessions/repair-apply';
import { type RepairChoice, type RepairOp, repairChoiceSchema } from '@/core/sessions/repair-ops';
import { db } from '@/db/client';
import { getOwnedProjectBySlug, projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import { requireViewer } from '@/lib/require-viewer';
import { loadRepairState } from '@/lib/session-repair';

export interface PreviewResult {
  ok?: true;
  error?: string;
  code?: string;
  plan?: {
    anomalyId: string;
    choice: RepairChoice;
    options: RepairOption[];
    ops: RepairOp[];
    warnings: string[];
    digest: string;
  };
  effect?: { resolved: boolean; introduced: { id: string; kind: string }[] };
  /** Every session of the course, for the "attach to a session" picker. */
  sessions?: { id: string; kind: string; label: string }[];
}

export interface RepairActionResult {
  ok?: true;
  error?: string;
  code?: string;
}

const anomalyIdSchema = z
  .string()
  .max(200)
  .regex(/^(duplicate_number|file_number_mismatch|title_from_other_file|unnumbered_deck|empty_session):/);
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const repairIdSchema = z.string().uuid();

async function courseOr(viewer: Viewer, slug: string) {
  // Another user's course answers exactly like a missing one.
  const project = await getOwnedProjectBySlug(viewer, slug);
  if (!project) return { error: 'Course not found' } as const;
  if (project.kind !== 'course') return { error: 'Session repair is for courses only.' } as const;
  return { project } as const;
}

function parseChoice(choice: unknown): { choice?: RepairChoice } | { error: string } {
  if (choice === undefined || choice === null) return {};
  const parsed = repairChoiceSchema.safeParse(choice);
  return parsed.success ? { choice: parsed.data } : { error: 'Invalid choice' };
}

function planError(err: unknown): { error: string; code?: string } {
  if (err instanceof RepairPlanError || err instanceof RepairConflictError)
    return { error: err.message, code: err.code };
  // Never let an unexpected failure reach the client as a 500: the panel needs a message it can show.
  console.error('session repair failed', err);
  return { error: 'Something went wrong. Nothing was changed.', code: 'internal' };
}

/** Re-plans from fresh data; the client never sends operations. */
async function plan(
  projectId: string,
  anomalyId: string,
  choice: RepairChoice | undefined,
  actor: string,
): Promise<{ state: RepairState; plan: RepairPlan }> {
  const state = await loadRepairState(projectId);
  return { state, plan: planRepair(state, anomalyId, choice, actor) };
}

function revalidateRepair(base: string, ops: RepairOp[]) {
  const paths = new Set<string>([
    '/settings',
    `${base}/settings`,
    `${base}/lectures`,
    `${base}/recitations`,
    `${base}/documents`,
    `${base}/overview`,
  ]);
  for (const op of ops) {
    if (op.op === 'moveNote') paths.add(`${base}/notes`);
    const ptrs =
      op.op === 'moveDoc' || op.op === 'moveNote'
        ? [op.from, op.to]
        : op.op === 'restoreSession'
          ? [{ id: op.snapshot.id, kind: op.snapshot.kind }]
          : op.op === 'retitleDoc'
            ? []
            : [op.session];
    for (const p of ptrs)
      if (p && p.id !== 'new:1')
        paths.add(`${base}/${p.kind === 'lecture' ? 'lectures' : 'recitations'}/${p.id}`);
  }
  for (const p of paths) revalidatePath(p);
}

export async function previewSessionRepairAction(
  slug: string,
  anomalyId: string,
  choice?: unknown,
): Promise<PreviewResult> {
  const viewer = await requireViewer();
  const actor = await requireSession();
  const id = anomalyIdSchema.safeParse(anomalyId);
  const c = parseChoice(choice);
  if (!id.success || 'error' in c) return { error: 'Invalid input' };
  const found = await courseOr(viewer, slug);
  if ('error' in found) return found;
  try {
    const { state, plan: p } = await plan(found.project.id, id.data, c.choice, actor);
    const effect = repairEffect(state, p);
    return {
      ok: true,
      plan: {
        anomalyId: p.anomalyId,
        choice: p.choice,
        options: p.options,
        ops: p.ops,
        warnings: p.warnings,
        digest: p.digest,
      },
      effect: {
        resolved: effect.resolved,
        introduced: effect.introduced.map((a) => ({ id: a.id, kind: a.kind })),
      },
      sessions: state.sessions.map((s) => ({ id: s.id, kind: s.kind, label: s.displayTitle })),
    };
  } catch (err) {
    return planError(err);
  }
}

export async function applySessionRepairAction(
  slug: string,
  anomalyId: string,
  choice: unknown,
  digest: string,
): Promise<RepairActionResult> {
  const viewer = await requireViewer();
  const actor = await requireSession();
  const id = anomalyIdSchema.safeParse(anomalyId);
  const c = parseChoice(choice);
  const d = digestSchema.safeParse(digest);
  if (!id.success || 'error' in c || !d.success) return { error: 'Invalid input' };
  const found = await courseOr(viewer, slug);
  if ('error' in found) return found;
  try {
    const { plan: p } = await plan(found.project.id, id.data, c.choice, actor);
    if (p.digest !== d.data)
      return { error: 'The data changed since the preview. Preview again.', code: 'stale_preview' };
    const applied = await applyRepair(db, found.project.id, p);
    revalidateRepair(projectBase(found.project), applied.ops);
    return { ok: true };
  } catch (err) {
    return planError(err);
  }
}

export async function undoSessionRepairAction(slug: string, repairId: string): Promise<RepairActionResult> {
  const viewer = await requireViewer();
  const actor = await requireSession();
  const id = repairIdSchema.safeParse(repairId);
  if (!id.success) return { error: 'Invalid input' };
  const found = await courseOr(viewer, slug);
  if ('error' in found) return found;
  try {
    const { inverse } = await undoRepair(db, found.project.id, id.data, actor);
    revalidateRepair(projectBase(found.project), inverse);
    return { ok: true };
  } catch (err) {
    return planError(err);
  }
}
