// Env -> Drive-inbox config. Mirrors lib/mobile/push/config.ts: a fixed-enum failure reason, never an error
// message (a message could quote the credential, and the updater on the Pi keeps the app's log when a deploy fails).
import { parseServiceAccount } from '@/lib/google-service-account';

export type DriveConfig =
  | {
      enabled: true;
      clientEmail: string;
      privateKey: string;
      inboxFolderId: string;
      maxPdfBytes: number;
      maxMdBytes: number;
    }
  | { enabled: false; reason: string };

export type EnabledDriveConfig = Extract<DriveConfig, { enabled: true }>;

export const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
const MB = 1024 * 1024;
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

/** Pure: env -> config. */
export function parseDriveConfig(env: Record<string, string | undefined>): DriveConfig {
  const sa = parseServiceAccount(env.DRIVE_SERVICE_ACCOUNT_JSON_BASE64, ['client_email', 'private_key']);
  if (!sa.ok) return { enabled: false, reason: sa.reason };
  const folder = (env.QUIRE_DRIVE_INBOX_FOLDER_ID ?? '').trim();
  if (!folder) return { enabled: false, reason: 'missing_folder' };
  if (!DRIVE_ID_RE.test(folder)) return { enabled: false, reason: 'bad_folder' };
  return {
    enabled: true,
    clientEmail: sa.fields.client_email,
    privateKey: sa.fields.private_key,
    inboxFolderId: folder,
    maxPdfBytes: num(env.DRIVE_IMPORT_MAX_PDF_BYTES, 80 * MB),
    maxMdBytes: num(env.DRIVE_IMPORT_MAX_MD_BYTES, 2 * MB),
  };
}

const g = globalThis as unknown as { __quireDriveConfig?: DriveConfig };

/** Memoised config for this process. Logs once: `[drive] disabled: <reason>` or `[drive] enabled`. */
export function driveConfig(env: Record<string, string | undefined> = process.env): DriveConfig {
  if (g.__quireDriveConfig) return g.__quireDriveConfig;
  const c = parseDriveConfig(env);
  g.__quireDriveConfig = c;
  if (!c.enabled) console.warn(`[drive] disabled: ${c.reason}`);
  else console.log('[drive] enabled');
  return c;
}

/** Tests only: forget the memoised config. */
export function resetDriveConfig() {
  g.__quireDriveConfig = undefined;
}
