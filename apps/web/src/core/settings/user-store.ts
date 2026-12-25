// Per-user settings (`user_settings`, one row per user). System-wide settings stay in the `settings` row and
// are written through `./store`; nothing here reads or writes it.
//
// Writes are atomic per key, exactly as in `./store`: a single `INSERT ... ON CONFLICT DO UPDATE` whose SET
// clause merges into the newest row version, so concurrent writers of different keys never overwrite each
// other. The general writers do not authorize anything: the caller passes the id of the user it acts for.
//
// The one exception is `limits`. It sits in the user's row because quota checks read it per user, but it is
// the admin's to set: a user may read their limits and must never change them. So the general writers refuse
// the key, and `setUserLimits` is its only writer: it takes the acting viewer and refuses anyone who is not an
// admin. A user-facing action can then pass any `UserWritableKey` through without opening a way to lift quotas.
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isAdmin, type Viewer } from '@/core/identity/viewer';
import { db as defaultDb } from '@/db/client';
import { userSettings } from '@/db/schema';
import type { SettingsDb } from './store';

const object = z.record(z.string(), z.unknown());

// A missing or malformed key falls back alone, so one bad value never resets the others. The objects stay
// open here: the module that owns a key validates its contents.
const userSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']).catch('system'),
  /** null until the user configures AI, which is what enables the admin's fallback to the system settings. */
  ai: object.nullable().catch(null),
  lemida: object.catch(() => ({})),
  notifications: object.catch(() => ({})),
  /** Admin-set overrides of the quota defaults. The user may read them; only `setUserLimits` writes them. */
  limits: object.catch(() => ({})),
});

export type UserSettings = z.infer<typeof userSettingsSchema>;
export type UserSettingsKey = keyof UserSettings;
/** The keys the general writers accept. `limits` is written only through `setUserLimits`. */
export type UserWritableKey = Exclude<UserSettingsKey, 'limits'>;

function assertKey(key: UserWritableKey): void {
  if ((key as string) === 'limits' || !Object.hasOwn(userSettingsSchema.shape, key)) {
    throw new RangeError(`invalid user settings key: ${JSON.stringify(key)}`);
  }
}

/** The user's settings, with defaults for everything they never set. Creates no row. */
export async function getUserSettings(userId: string, db: SettingsDb = defaultDb): Promise<UserSettings> {
  const [row] = await db
    .select({ data: userSettings.data })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return userSettingsSchema.parse(row?.data ?? {});
}

/** Replaces `data[key]` with `value`; every other key is untouched. Creates the row when it is missing. */
export async function setUserSettingsKey(
  db: SettingsDb,
  userId: string,
  key: UserWritableKey,
  value: unknown,
): Promise<void> {
  assertKey(key);
  if (value === undefined) throw new RangeError('value must not be undefined');
  await upsertKey(db, userId, key, value);
}

/**
 * Replaces `userId`'s quota overrides with `limits` (an omitted override falls back to the system default).
 * Fails closed: throws, writing nothing, unless `actor` is an admin.
 */
export async function setUserLimits(
  db: SettingsDb,
  actor: Viewer,
  userId: string,
  limits: Record<string, unknown>,
): Promise<void> {
  if (!isAdmin(actor)) throw new Error('only an admin may set user limits');
  await upsertKey(db, userId, 'limits', limits);
}

async function upsertKey(
  db: SettingsDb,
  userId: string,
  key: UserSettingsKey,
  value: unknown,
): Promise<void> {
  const v = JSON.stringify(value);
  await db.execute(sql`
    insert into user_settings (user_id, data) values (${userId}, jsonb_build_object(${key}::text, ${v}::jsonb))
    on conflict (user_id) do update
      set data = user_settings.data || jsonb_build_object(${key}::text, ${v}::jsonb), updated_at = now()`);
}

/**
 * Shallow-merges `patch` into the object at `data[key]`, keeping its sibling sub-keys. When the current value
 * is missing or not an object it starts from `{}`. Every other top-level key is untouched.
 */
export async function mergeUserSettingsKey(
  db: SettingsDb,
  userId: string,
  key: Exclude<UserWritableKey, 'theme'>,
  patch: Record<string, unknown>,
): Promise<void> {
  assertKey(key);
  const p = JSON.stringify(patch);
  await db.execute(sql`
    insert into user_settings (user_id, data) values (${userId}, jsonb_build_object(${key}::text, ${p}::jsonb))
    on conflict (user_id) do update
      set data = user_settings.data || jsonb_build_object(${key}::text,
            (case when jsonb_typeof(user_settings.data -> ${key}::text) = 'object'
                  then user_settings.data -> ${key}::text else '{}'::jsonb end) || ${p}::jsonb),
          updated_at = now()`);
}
