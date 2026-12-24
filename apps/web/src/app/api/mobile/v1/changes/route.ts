import { CHANGES_DEFAULT_LIMIT, CHANGES_MAX_LIMIT, parseCursor, readChanges } from '@/core/changes/feed';
import { db } from '@/db/client';
import { requireDevice } from '@/lib/mobile/device-auth';
import { fail, ok } from '@/lib/mobile/respond';
import type { ChangesPage } from '@/lib/mobile/schema';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const a = await requireDevice(req);
  if ('response' in a) return a.response;
  const params = new URL(req.url).searchParams;
  const rawLimit = params.get('limit');
  const limit = rawLimit === null ? CHANGES_DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > CHANGES_MAX_LIMIT)
    return fail('invalid_request', `limit must be an integer between 1 and ${CHANGES_MAX_LIMIT}`);
  const rawSince = params.get('since');
  const since = rawSince ? parseCursor(rawSince) : undefined;
  if (since === null) return fail('invalid_request', 'since must be a cursor returned by this endpoint');
  const page = await readChanges(db, { since, limit });
  const body: ChangesPage = {
    changes: page.changes.map((c) => ({
      entity: c.entity,
      id: c.entityId,
      op: c.op,
      courseId: c.courseId,
      courseSlug: c.courseSlug,
      changedAt: c.changedAt.toISOString(),
    })),
    next: page.next,
    reset: page.reset,
    hasMore: page.hasMore,
  };
  return ok(body);
}
