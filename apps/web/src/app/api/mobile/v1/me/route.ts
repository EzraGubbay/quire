import { UPLOAD_LIMITS } from '@/core/intake/limits';
import { requireDevice } from '@/lib/mobile/device-auth';
import { ok } from '@/lib/mobile/respond';
import { API_VERSION } from '@/lib/mobile/schema';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const a = await requireDevice(req);
  if ('response' in a) return a.response;
  const p = a.principal;
  return ok({
    login: p.login,
    userId: p.userId,
    displayName: p.displayName,
    apiVersion: API_VERSION,
    device: { id: p.tokenId, name: p.deviceName, createdAt: p.createdAt.toISOString() },
    limits: {
      uploadPdfMaxBytes: UPLOAD_LIMITS.pdfMaxBytes,
      uploadMarkdownMaxBytes: UPLOAD_LIMITS.markdownMaxBytes,
    },
  });
}
