import { sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { convertHealth } from '@/lib/convert';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await db.execute(sql`select 1`);
    const gotenberg = await convertHealth();
    return Response.json({ ok: true, db: 'up', gotenberg, version: process.env.QUIRE_VERSION ?? 'dev' });
  } catch (err) {
    // Public and unauthenticated: a fixed body, the cause (host, user, driver text) goes to the log only.
    console.error('[health] db check failed:', err);
    return Response.json({ ok: false, db: 'down' }, { status: 503 });
  }
}
