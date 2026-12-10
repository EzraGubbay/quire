import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConvertUnavailable, officeToPdf } from './convert';

describe('Gotenberg post', () => {
  beforeEach(() => {
    process.env.GOTENBERG_URL = 'http://gotenberg.test';
  });
  afterEach(() => {
    delete process.env.GOTENBERG_URL;
    vi.unstubAllGlobals();
  });

  it('refuses redirects so undici does not tee the request body into memory', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await officeToPdf(new Uint8Array([1, 2]), 'deck.pptx');
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.redirect).toBe('error');
  });

  it('maps a redirect error to ConvertUnavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      }),
    );
    await expect(officeToPdf(new Uint8Array([1]), 'deck.pptx')).rejects.toBeInstanceOf(ConvertUnavailable);
  });
});
