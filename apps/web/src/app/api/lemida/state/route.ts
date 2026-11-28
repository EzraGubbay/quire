// The agent posts its session-probe result and sync summary here; also a heartbeat.
import { z } from 'zod';
import { json, readJson } from '@/lib/api';
import { assertRouteCaller } from '@/lib/assert-caller';
import { getLemidaState, type LemidaState, saveLemidaState } from '@/lib/lemida/state';

export const dynamic = 'force-dynamic';

/** Current session + heartbeat, read by the global status dot in the courses chrome (it polls this). */
export async function GET(req: Request) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const state = await getLemidaState();
  return json({
    sessionStatus: state.sessionStatus,
    checkedAt: state.checkedAt,
    agentSeenAt: state.agentSeenAt,
    lastSyncAt: state.lastSyncAt,
    lastSyncSummary: state.lastSyncSummary,
  });
}

const schema = z.object({
  sessionStatus: z.enum(['unknown', 'valid', 'expired']).optional(),
  lastSyncSummary: z.string().max(500).optional(),
  lastSyncAt: z.string().optional(),
});

export async function POST(req: Request) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const body = await readJson(req, schema);
  if (!body.ok) return body.res;
  const now = new Date().toISOString();
  const patch: Partial<LemidaState> = { agentSeenAt: now };
  if (body.data.sessionStatus) {
    patch.sessionStatus = body.data.sessionStatus;
    patch.checkedAt = now;
  }
  if (body.data.lastSyncSummary !== undefined) patch.lastSyncSummary = body.data.lastSyncSummary;
  if (body.data.lastSyncAt !== undefined) patch.lastSyncAt = body.data.lastSyncAt;
  await saveLemidaState(patch);
  return json({ ok: true });
}
