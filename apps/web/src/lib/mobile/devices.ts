// Server-side device listing/revocation for the Settings UI. Scoped to the signed-in account: nobody, admins
// included, sees or revokes another account's devices here.
import { and, eq, isNull } from 'drizzle-orm';
import { AUTH_MODE, auth } from '@/auth';
import { resolveWebLogin } from '@/core/identity/login';
import { canonicalUuid } from '@/core/identity/viewer';
import { db } from '@/db/client';
import { mobileTokens } from '@/db/schema';
import { currentViewer } from '@/lib/require-viewer';
import { sharedUserStore } from '@/lib/users';
import { type DeviceOwner, revokeToken } from './auth';
import { type DeviceView, shapeDevices } from './pairing-ui';

/**
 * The signed-in account and the login its devices carry (`local` under AUTH_MODE=none), or null when signed out
 * or when the session's account is missing, disabled or signed out everywhere. Never accepts the API key.
 */
export async function currentWebLogin(): Promise<DeviceOwner | null> {
  const resolved = await resolveWebLogin({
    authMode: AUTH_MODE,
    session: () => auth(),
    loadUser: (id) => sharedUserStore().loadUser(id),
  });
  if (!resolved) return null;
  if (resolved.kind === 'login') return { userId: resolved.userId, login: resolved.login };
  const viewer = await currentViewer();
  return viewer ? { userId: viewer.userId, login: resolved.login } : null;
}

export async function listDevices(owner: DeviceOwner): Promise<DeviceView[]> {
  const rows = await db
    .select({
      id: mobileTokens.id,
      deviceName: mobileTokens.deviceName,
      createdAt: mobileTokens.createdAt,
      lastUsedAt: mobileTokens.lastUsedAt,
      revokedAt: mobileTokens.revokedAt,
    })
    .from(mobileTokens)
    .where(and(eq(mobileTokens.userId, owner.userId), isNull(mobileTokens.revokedAt)));
  return shapeDevices(rows);
}

/** Revoke a device only if it belongs to `owner`. */
export async function revokeOwnedDevice(owner: DeviceOwner, id: string): Promise<void> {
  const deviceId = canonicalUuid(id);
  if (!deviceId) return;
  const [row] = await db
    .select({ id: mobileTokens.id })
    .from(mobileTokens)
    .where(and(eq(mobileTokens.id, deviceId), eq(mobileTokens.userId, owner.userId)))
    .limit(1);
  if (row) await revokeToken(row.id);
}
