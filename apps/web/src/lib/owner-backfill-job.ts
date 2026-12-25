// Gives rows that have no owner to the first admin. It runs at boot (creating that admin if there is none) and
// hourly on the durable jobs queue, because writers that predate accounts still leave the owner empty.
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { jobQueue } from '@/core/jobs/queue';
import { type JobHandler, jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { type Db, db as defaultDb } from '@/db/client';
import {
  aiUsage,
  clientLogs,
  lemidaCommands,
  macros,
  mobilePairingCodes,
  mobileTokens,
  mobileUploadJobs,
  projects,
  users,
} from '@/db/schema';
import { userStore } from './users';

export const OWNER_BACKFILL_JOB = 'owner-backfill';
const HOUR_MS = 60 * 60_000;
const MAX_ATTEMPTS = 3;

export type OwnerCounts = Record<
  | 'projects'
  | 'macros'
  | 'aiUsage'
  | 'clientLogs'
  | 'lemidaCommands'
  | 'mobileTokens'
  | 'mobilePairingCodes'
  | 'mobileUploadJobs',
  number
>;

// Usage with a provider or credential was written for an account: its empty owner means the account was
// deleted, and that spend must not move to the admin.
const legacyUsage = and(isNull(aiUsage.userId), isNull(aiUsage.provider), isNull(aiUsage.credentialId));

/** How many rows still have no owner, per table. */
export async function unownedCounts(db: Db = defaultDb): Promise<OwnerCounts> {
  const tally = async (table: PgTable, where: ReturnType<typeof and>) => {
    const [row] = await db.select({ n: count() }).from(table).where(where);
    return row?.n ?? 0;
  };
  return {
    projects: await tally(projects, isNull(projects.ownerUserId)),
    macros: await tally(macros, isNull(macros.userId)),
    aiUsage: await tally(aiUsage, legacyUsage),
    clientLogs: await tally(clientLogs, isNull(clientLogs.userId)),
    lemidaCommands: await tally(lemidaCommands, isNull(lemidaCommands.userId)),
    mobileTokens: await tally(mobileTokens, isNull(mobileTokens.userId)),
    mobilePairingCodes: await tally(mobilePairingCodes, isNull(mobilePairingCodes.userId)),
    mobileUploadJobs: await tally(mobileUploadJobs, isNull(mobileUploadJobs.userId)),
  };
}

/**
 * Idempotent: only empty owners are filled, and `updated_at` is left alone. Returns the rows changed per
 * table. Updating a course still fires its change-feed trigger, once per course.
 */
export async function backfillOwner(db: Db = defaultDb): Promise<OwnerCounts> {
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'admin'))
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(1);

  const changed = async (query: ReturnType<typeof sql>) => (await db.execute(query)).count;
  // Raw SQL, so no column default or update hook touches anything but the owner.
  const own = (table: PgTable, column: string, where: ReturnType<typeof and>) =>
    admin
      ? changed(sql`update ${table} set ${sql.identifier(column)} = ${admin.id} where ${where}`)
      : Promise.resolve(0);
  // Mobile rows name a login. Only the admin's is matched: these rows all date from the single-owner app, and
  // a login can change hands later. A login that another account's identity also carries (the admin renamed
  // and someone else took the old name) is ambiguous, so it is never matched: that row stays unowned.
  const ownByLogin = (table: PgTable) =>
    admin
      ? changed(sql`
          update ${table} as m set user_id = i.user_id from user_identities i
          where m.user_id is null and i.user_id = ${admin.id} and i.provider = 'github'
            and lower(i.login) = lower(m.owner_login)
            and not exists (
              select 1 from user_identities o
              where o.user_id <> i.user_id and o.provider = 'github' and lower(o.login) = lower(m.owner_login))`)
      : Promise.resolve(0);

  return {
    projects: await own(projects, 'owner_user_id', isNull(projects.ownerUserId)),
    macros: await own(macros, 'user_id', isNull(macros.userId)),
    aiUsage: await own(aiUsage, 'user_id', legacyUsage),
    clientLogs: await own(clientLogs, 'user_id', isNull(clientLogs.userId)),
    lemidaCommands: await own(lemidaCommands, 'user_id', isNull(lemidaCommands.userId)),
    mobileTokens: await ownByLogin(mobileTokens),
    mobilePairingCodes: await ownByLogin(mobilePairingCodes),
    mobileUploadJobs: await ownByLogin(mobileUploadJobs),
  };
}

async function runOwnerBackfill(): Promise<void> {
  if (await userStore().ensureBootstrapAdmin(process.env.ALLOWED_GITHUB_LOGIN ?? '')) {
    console.warn('[owner] created the bootstrap admin');
  }
  // Auth off (never production): requests act for an admin, so make one now (with no sign-in identity) and let
  // the backfill below give it the unowned rows. A no-op when any admin exists.
  if ((process.env.AUTH_MODE ?? 'none') === 'none') await userStore().ensureLocalAdmin();
  const total = Object.values(await backfillOwner()).reduce((a, b) => a + b, 0);
  if (total > 0) console.warn(`[owner] gave ${total} unowned row(s) to the admin`);
}

/** The first whole hour strictly after `now`. */
export function nextHourlyRun(now: Date): Date {
  return new Date((Math.floor(now.getTime() / HOUR_MS) + 1) * HOUR_MS);
}

export interface OwnerBackfillDeps {
  run(): Promise<unknown>;
  scheduleNext(slot?: Date): Promise<unknown>;
}

export function createOwnerBackfillHandler(deps: OwnerBackfillDeps): JobHandler {
  return async (job, ctx) => {
    if (ctx.signal.aborted) throw new Error('owner-backfill aborted');
    await deps.scheduleNext(job.runAfter);
    await deps.run();
  };
}

// Base the next slot on this run's own slot too, so a clock stepped back cannot re-pick the same slot.
const scheduleNext = (slot?: Date) => {
  const runAfter = nextHourlyRun(new Date(Math.max(Date.now(), slot?.getTime() ?? 0)));
  return jobQueue(defaultDb).enqueue(
    OWNER_BACKFILL_JOB,
    {},
    { dedupeKey: runAfter.toISOString(), runAfter, maxAttempts: MAX_ATTEMPTS },
  );
};

export async function registerOwnerBackfillJob(): Promise<void> {
  registerJobHandler(OWNER_BACKFILL_JOB, createOwnerBackfillHandler({ run: runOwnerBackfill, scheduleNext }));
  if (jobsEnabled()) {
    scheduleNext().catch((err) =>
      console.warn('[owner] backfill schedule failed', (err as Error)?.name ?? 'Error'),
    );
  }
  // Also directly, not as a job, so the admin exists before the first request even while jobs are paused.
  await runOwnerBackfill();
}
