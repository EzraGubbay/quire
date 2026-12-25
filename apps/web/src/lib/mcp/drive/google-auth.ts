// Service-account token source for the Drive inbox. Errors are fixed-text
// DriveErrors: nothing derived from the key, the assertion, the token or a response body is ever kept.
import { buildServiceJwt, exchangeAssertion } from '@/lib/google-service-account';

export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const TOKEN_SKEW_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export type DriveErrorCode =
  | 'AUTH_REJECTED'
  | 'UNAVAILABLE'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'NOT_VISIBLE'
  | 'DOWNLOAD_BLOCKED'
  | 'FORBIDDEN'
  | 'TOO_LARGE'
  | 'EXPORT_TOO_LARGE'
  | 'BAD_RESPONSE';

const MESSAGES: Record<DriveErrorCode, string> = {
  AUTH_REJECTED:
    "Quire's Google Drive access is misconfigured (the service account was rejected). Tell the user to check the Drive inbox setup.",
  UNAVAILABLE: 'Google Drive is temporarily unavailable; retry in a minute.',
  NETWORK: 'Could not reach Google Drive; retry in a minute.',
  TIMEOUT: 'Google Drive took too long to answer; retry in a minute.',
  NOT_VISIBLE: 'Quire cannot see that Drive file.',
  DOWNLOAD_BLOCKED:
    "The file's owner has turned off downloading for viewers, so Quire cannot read it. Save an unrestricted copy in the Quire Inbox and retry with the new file id.",
  FORBIDDEN:
    'Google Drive refused to give Quire that file. If its owner or a Workspace policy restricts it, save an unrestricted copy in the Quire Inbox and retry with the new file id; otherwise retry later.',
  TOO_LARGE: 'The Drive file is larger than Quire accepts.',
  EXPORT_TOO_LARGE:
    "Google could not export that document as Markdown because it is over Google's 10 MB export limit.",
  BAD_RESPONSE: 'Google Drive returned an unexpected answer; retry in a minute.',
};

export class DriveError extends Error {
  constructor(readonly code: DriveErrorCode) {
    super(MESSAGES[code]);
    this.name = 'DriveError';
  }
}

type Fetch = typeof globalThis.fetch;

/** Network failures carry no detail worth keeping; the class is fixed, never the message. */
export const networkError = (e: unknown): DriveError =>
  new DriveError((e as { name?: string })?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK');

export interface TokenSource {
  getToken(): Promise<string>;
  clear(): void;
}

export function serviceTokenSource(
  config: { clientEmail: string; privateKey: string },
  opts: { fetch?: Fetch; now?: () => number; scope?: string } = {},
): TokenSource {
  const doFetch: Fetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
  const now = opts.now ?? Date.now;
  const scope = opts.scope ?? DRIVE_READONLY_SCOPE;
  let cached: { token: string; expiresAtMs: number } | null = null;
  return {
    clear() {
      cached = null;
    },
    async getToken() {
      if (cached && now() < cached.expiresAtMs - TOKEN_SKEW_MS) return cached.token;
      let assertion: string;
      try {
        assertion = buildServiceJwt(config, scope, Math.floor(now() / 1000));
      } catch {
        throw new DriveError('AUTH_REJECTED');
      }
      let res: Response;
      try {
        res = await exchangeAssertion(doFetch, assertion, REQUEST_TIMEOUT_MS);
      } catch (e) {
        throw networkError(e);
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new DriveError(res.status === 429 || res.status >= 500 ? 'UNAVAILABLE' : 'AUTH_REJECTED');
      }
      const body = (await res.json().catch(() => null)) as {
        access_token?: unknown;
        expires_in?: unknown;
      } | null;
      if (typeof body?.access_token !== 'string' || !body.access_token) throw new DriveError('BAD_RESPONSE');
      const ttlS = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
      cached = { token: body.access_token, expiresAtMs: now() + ttlS * 1000 };
      return cached.token;
    },
  };
}
