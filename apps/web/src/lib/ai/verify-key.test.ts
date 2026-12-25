// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { type VerifyTarget, verifyKey, verifyRequest } from './verify-key';

const SECRET = 'sk-test-verify-0123456789abcdef';
const openai: VerifyTarget = { provider: 'openai', baseUrl: null, secret: SECRET };

describe('verifyRequest', () => {
  it('sends the key to the provider model list in that provider shape', () => {
    expect(verifyRequest(openai)).toEqual({
      url: 'https://api.openai.com/v1/models',
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(verifyRequest({ ...openai, provider: 'anthropic' })).toEqual({
      url: 'https://api.anthropic.com/v1/models',
      headers: { 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' },
    });
    expect(verifyRequest({ ...openai, provider: 'google' }).url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/models',
    );
  });

  it('asks OpenRouter about the key, because its model list is public', () => {
    expect(verifyRequest({ ...openai, provider: 'openrouter' }).url).toBe('https://openrouter.ai/api/v1/key');
  });

  it('uses the user URL and sends no header without a key', () => {
    expect(
      verifyRequest({ provider: 'openai-compatible', baseUrl: 'https://llm.example.com/v1/', secret: null }),
    ).toEqual({ url: 'https://llm.example.com/v1/models', headers: {} });
  });
});

describe('verifyKey', () => {
  const failure = (status: number | Error) =>
    verifyKey(openai, async () => {
      if (status instanceof Error) throw status;
      return status;
    }).then(
      () => null,
      (e: Error) => e,
    );

  it('accepts a 2xx answer', async () => {
    expect(await failure(200)).toBeNull();
  });

  it.each([400, 401, 403, 302, 429, 500])('refuses on HTTP %i without quoting the key', async (status) => {
    const err = await failure(status);
    expect(err?.name).toBe('CredentialError');
    expect(err?.message).not.toContain(SECRET);
  });

  it('drops a transport error that quotes the key', async () => {
    const err = await failure(new Error(`bad header: Bearer ${SECRET}`));
    expect(err?.name).toBe('CredentialError');
    expect(err?.message).not.toContain(SECRET);
    expect(err?.cause).toBeUndefined();
  });

  it('never calls a private address', async () => {
    const request = vi.fn(async () => 200);
    await expect(
      verifyKey({ provider: 'openai-compatible', baseUrl: 'https://127.0.0.1/v1', secret: SECRET }, request),
    ).rejects.toThrow(/private/);
    expect(request).not.toHaveBeenCalled();
  });
});
