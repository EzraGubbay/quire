// Atomic per-key writes to the settings row (`settings`, id = 1). The row is SYSTEM-WIDE, not per-user: every
// key in `data` applies to the whole deployment, and a future per-user setting would live in its own table or
// key, never in this row reinterpreted.
//
// Why this exists (#180): the old writers read the whole `data` object, merged their key in memory and wrote
// the whole object back, so two concurrent writers of different keys could drop one update. Here each write is
// a single `INSERT ... ON CONFLICT DO UPDATE` whose SET clause is `data || jsonb_build_object(key, value)`.
// Under READ COMMITTED a concurrent UPDATE re-evaluates the SET against the newest row version, so writers of
// different keys never overwrite each other.
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** The database handle, or a transaction of it, so a caller can write inside its own transaction. */
export type SettingsDb = Db | Tx;

const KEY_RE = /^[a-z][a-zA-Z0-9_]{0,63}$/;

function assertKey(key: string): void {
  // Keys come from code, never from users; this guards against a typo or a future caller passing input.
  if (!KEY_RE.test(key)) throw new RangeError(`invalid settings key: ${JSON.stringify(key)}`);
}

/** Replaces `data[key]` with `value`; every other key is untouched. Creates the row when it is missing. */
export async function setSettingsKey(db: SettingsDb, key: string, value: unknown): Promise<void> {
  assertKey(key);
  if (value === undefined) throw new RangeError('value must not be undefined');
  const v = JSON.stringify(value);
  await db.execute(sql`
    insert into settings (id, data) values (1, jsonb_build_object(${key}::text, ${v}::jsonb))
    on conflict (id) do update
      set data = settings.data || jsonb_build_object(${key}::text, ${v}::jsonb), updated_at = now()`);
}

/**
 * Shallow-merges `patch` into the object at `data[key]`, keeping its sibling sub-keys. When the current value
 * is missing or not an object it starts from `{}`. Every other top-level key is untouched.
 */
export async function mergeSettingsKey(
  db: SettingsDb,
  key: string,
  patch: Record<string, unknown>,
): Promise<void> {
  assertKey(key);
  const p = JSON.stringify(patch);
  await db.execute(sql`
    insert into settings (id, data) values (1, jsonb_build_object(${key}::text, ${p}::jsonb))
    on conflict (id) do update
      set data = settings.data || jsonb_build_object(${key}::text,
            (case when jsonb_typeof(settings.data -> ${key}::text) = 'object'
                  then settings.data -> ${key}::text else '{}'::jsonb end) || ${p}::jsonb),
          updated_at = now()`);
}
