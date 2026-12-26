// Push configuration (ADR 0003 §3.3, §5). Reads FCM_SERVICE_ACCOUNT_JSON_BASE64 once per process. The disabled
// reason is a fixed enum and is the only thing ever logged: never `err.message` (a JSON.parse error quotes its
// input, which is key material, and the updater on the Pi keeps the app's log when a deploy fails).
import { parseServiceAccount, type ServiceAccountFailure } from '@/lib/google-service-account';

const REQUIRED = ['project_id', 'client_email', 'private_key'] as const;
export type DisabledReason = ServiceAccountFailure<(typeof REQUIRED)[number]>;

export type PushConfig =
  | { enabled: true; transport: 'fcm'; projectId: string; clientEmail: string; privateKey: string }
  | { enabled: true; transport: 'fake' }
  | { enabled: false; reason: DisabledReason };

export type FcmConfig = Extract<PushConfig, { transport: 'fcm' }>;

/** Pure: env → config. */
export function parsePushConfig(env: Record<string, string | undefined>): PushConfig {
  if (env.PUSH_TRANSPORT === 'fake') return { enabled: true, transport: 'fake' };
  const sa = parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON_BASE64, REQUIRED);
  if (!sa.ok) return { enabled: false, reason: sa.reason };
  return {
    enabled: true,
    transport: 'fcm',
    projectId: sa.fields.project_id,
    clientEmail: sa.fields.client_email,
    privateKey: sa.fields.private_key,
  };
}

const g = globalThis as unknown as { __quirePushConfig?: PushConfig };

/** Memoised config for this process. Logs once: `[push] disabled: <reason>` or the active transport. */
export function pushConfig(env: Record<string, string | undefined> = process.env): PushConfig {
  if (g.__quirePushConfig) return g.__quirePushConfig;
  const c = parsePushConfig(env);
  g.__quirePushConfig = c;
  if (!c.enabled) console.warn(`[push] disabled: ${c.reason}`);
  else console.log(`[push] enabled (${c.transport} transport)`);
  return c;
}

/** Tests only: forget the memoised config. */
export function resetPushConfig() {
  g.__quirePushConfig = undefined;
}
