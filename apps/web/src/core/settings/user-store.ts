// Per-user settings (`user_settings`, one row per user). System-wide settings stay in the `settings` row and
// are written through `./store`; nothing here reads or writes it.
//
// Writes are atomic per key, exactly as in `./store`: a single `INSERT ... ON CONFLICT DO UPDATE` whose SET
// clause merges into the newest row version, so concurrent writers of different keys never overwrite each
// other. These helpers do not authorize anything: the caller passes the id of the user it acts for.
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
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
  /** Admin-set overrides of the quota defaults. The user may read them; only an admin action may write them. */
  limits: object.catch(() => ({})),
});

export type UserSettings = z.infer<typeof userSettingsSchema>;
export type UserSettingsKey = keyof UserSettings;

function assertKey(key: UserSettingsKey): void {
  if (!Object.hasOwn(userSettingsSchema.shape, key)) {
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
  key: UserSettingsKey,
  value: unknown,
): Promise<void> {
  assertKey(key);
  if (value === undefined) throw new RangeError('value must not be undefined');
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
  key: Exclude<UserSettingsKey, 'theme'>,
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
