// The agent reports a command's outcome here (and heartbeats by doing so).
import { z } from 'zod';
import { apiError, json, readJson } from '@/lib/api';
import { assertRouteCaller } from '@/lib/assert-caller';
import { completeCommand } from '@/lib/lemida/commands';
import { saveLemidaState } from '@/lib/lemida/state';

export const dynamic = 'force-dynamic';

const schema = z.object({
  status: z.enum(['done', 'error']),
  result: z.record(z.string(), z.unknown()).default({}),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return apiError('Invalid command id', 400);
  await saveLemidaState({ agentSeenAt: new Date().toISOString() });
  const body = await readJson(req, schema);
  if (!body.ok) return body.res;
  const applied = await completeCommand(id, body.data.status, body.data.result);
  return json({ ok: true, applied });
}
