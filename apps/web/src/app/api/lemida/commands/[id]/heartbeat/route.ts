// Lease proof-of-life: the engine posts here every ~30 s while a command runs.
import { z } from 'zod';
import { apiError, json } from '@/lib/api';
import { assertRouteCaller } from '@/lib/assert-caller';
import { heartbeatCommand } from '@/lib/lemida/commands';
import { saveLemidaState } from '@/lib/lemida/state';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return apiError('Invalid command id', 400);
  await saveLemidaState({ agentSeenAt: new Date().toISOString() });
  const active = await heartbeatCommand(id);
  return json({ ok: true, active });
}
