// Checks a provider key with one authenticated GET. The URL may be user-chosen, so the request goes over the same
// guarded DNS lookup as URL uploads (public https only, no redirects). The response body is never read: providers
// quote keys back in their error text.
import https from 'node:https';
import { PROVIDERS, type ProviderId } from '@/core/ai/registry';
import { assertFetchableUrl, makeGuardedLookup } from '@/lib/mcp/safe-fetch';
import { CredentialError } from './credential-error';

const TIMEOUT_MS = 10_000;

export interface VerifyTarget {
  provider: ProviderId;
  /** The user's URL, for providers that take one. */
  baseUrl: string | null;
  secret: string | null;
}

/** Performs the GET and resolves with the status code. */
export type StatusRequest = (url: URL, headers: Record<string, string>) => Promise<number>;

const guardedStatus: StatusRequest = (url, headers) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        headers,
        agent: false,
        lookup: makeGuardedLookup() as never,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy();
      },
    );
    req.on('error', reject);
    req.end();
  });

export function verifyRequest(target: VerifyTarget): { url: string; headers: Record<string, string> } {
  const { provider, secret } = target;
  const base = (PROVIDERS[provider].baseUrl ?? target.baseUrl ?? '').replace(/\/+$/, '');
  if (provider === 'anthropic')
    return {
      url: `${base}/v1/models`,
      headers: { 'x-api-key': secret ?? '', 'anthropic-version': '2023-06-01' },
    };
  // OpenRouter's model list is public, so it says nothing about the key; `/key` describes the key itself.
  const path = provider === 'openrouter' ? '/key' : '/models';
  return { url: `${base}${path}`, headers: secret ? { authorization: `Bearer ${secret}` } : {} };
}

export async function verifyKey(target: VerifyTarget, request: StatusRequest = guardedStatus): Promise<void> {
  const { url, headers } = verifyRequest(target);
  const vetted = assertFetchableUrl(url);
  let status: number;
  try {
    status = await request(vetted, { ...headers, accept: 'application/json' });
  } catch {
    throw new CredentialError('Could not reach the provider to check this key. Nothing was saved.');
  }
  if (status >= 200 && status < 300) return;
  if (status === 400 || status === 401 || status === 403)
    throw new CredentialError('The provider rejected this key. Nothing was saved.');
  throw new CredentialError(`The provider answered HTTP ${status}, so the key was not saved.`);
}
