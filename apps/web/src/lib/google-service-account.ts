// Google service-account credentials from an env var, and the JWT they sign (node:crypto only, no googleapis
// dependency). Shared by the Drive inbox and FCM push. Failures are a fixed enum, never an error message: a message
// could quote the credential, and the updater on the Pi keeps the app's log when a deploy fails.
import { createPrivateKey, sign } from 'node:crypto';

export const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Standard or URL-safe alphabet, optional padding. Buffer.from(…, 'base64') never throws, so check first.
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

export type ServiceAccountFailure<F extends string> =
  | 'missing'
  | 'bad_base64'
  | 'bad_json'
  | 'wrong_type'
  | `missing_field:${F}`
  | 'bad_private_key';

/** Pure. Whitespace (a pasted secret's line breaks) is stripped before decoding. `required` is checked in order. */
export function parseServiceAccount<F extends string>(
  encoded: string | undefined,
  required: readonly F[],
): { ok: true; fields: Record<F, string> } | { ok: false; reason: ServiceAccountFailure<F> } {
  const raw = (encoded ?? '').replace(/\s+/g, '');
  if (!raw) return { ok: false, reason: 'missing' };
  if (!BASE64.test(raw)) return { ok: false, reason: 'bad_base64' };
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    // Deliberately no binding: the error message would quote the credential.
    return { ok: false, reason: 'bad_json' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json))
    return { ok: false, reason: 'bad_json' };
  const sa = json as Record<string, unknown>;
  if (sa.type !== 'service_account') return { ok: false, reason: 'wrong_type' };
  for (const f of required) {
    const v = sa[f];
    if (typeof v !== 'string' || !v.trim()) return { ok: false, reason: `missing_field:${f}` };
  }
  // A key pasted through an extra layer of escaping keeps literal "\n" sequences; PEM needs real newlines.
  const private_key = (sa.private_key as string).replace(/\\n/g, '\n');
  try {
    createPrivateKey(private_key);
  } catch {
    // Deliberately no binding: the error could describe the key.
    return { ok: false, reason: 'bad_private_key' };
  }
  return { ok: true, fields: { ...(sa as Record<F, string>), private_key } };
}

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

/** The self-signed RS256 assertion exchanged for an access token. */
export function buildServiceJwt(
  c: { clientEmail: string; privateKey: string },
  scope: string,
  nowSec: number,
): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({ iss: c.clientEmail, scope, aud: OAUTH_TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }),
  );
  const input = `${header}.${claims}`;
  const sig = sign('RSA-SHA256', Buffer.from(input, 'utf8'), c.privateKey).toString('base64url');
  return `${input}.${sig}`;
}

/** Trades a signed assertion for an access token at Google's token endpoint. Throws what `doFetch` throws. */
export const exchangeAssertion = (doFetch: typeof fetch, assertion: string, timeoutMs: number) =>
  doFetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
