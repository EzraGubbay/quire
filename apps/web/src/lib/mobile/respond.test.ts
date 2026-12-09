// @vitest-environment node
import { fail, ok, okWithEtag } from './respond';
import { ERROR_CODES, ERROR_RETRYABLE, ErrorEnvelope } from './schema';

describe('ok', () => {
  it('returns the data as JSON with status 200 by default', async () => {
    const res = ok({ a: 1 });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ a: 1 });
  });

  it('honours an explicit status', async () => {
    const res = ok({ id: 'x' }, 201);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 'x' });
  });

  it('serialises arrays at the top level', async () => {
    expect(await ok([1, 2]).json()).toEqual([1, 2]);
  });
});

describe('fail', () => {
  it('builds the exact { error: { code, message, retryable } } envelope', async () => {
    const res = fail('not_found', 'No such course', 404);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'No such course', retryable: false },
    });
  });

  it.each(ERROR_CODES)('emits a valid envelope for code %s', async (code) => {
    const body = await fail(code, 'm', 400).json();
    expect(ErrorEnvelope.safeParse(body).success).toBe(true);
    expect(body.error.code).toBe(code);
  });

  it.each(ERROR_CODES)('sets retryable to the default of code %s', async (code) => {
    const body = await fail(code, 'm', 400).json();
    expect(body.error.retryable).toBe(ERROR_RETRYABLE[code]);
  });

  it('marks unauthorized and ai_unavailable not retryable, rate_limited and internal retryable', async () => {
    const retryable = async (code: (typeof ERROR_CODES)[number]) =>
      (await fail(code, 'm').json()).error.retryable;
    expect(await retryable('unauthorized')).toBe(false);
    expect(await retryable('ai_unavailable')).toBe(false);
    expect(await retryable('rate_limited')).toBe(true);
    expect(await retryable('internal')).toBe(true);
  });

  it('keeps retryable false on the 413 status override', async () => {
    const res = fail('invalid_request', 'too big', 413);
    expect(res.status).toBe(413);
    expect((await res.json()).error.retryable).toBe(false);
  });

  it('defaults the HTTP status from the code when omitted', () => {
    expect(fail('unauthorized', 'x').status).toBe(401);
    expect(fail('not_found', 'x').status).toBe(404);
    expect(fail('invalid_request', 'x').status).toBe(400);
    expect(fail('rate_limited', 'x').status).toBe(429);
    expect(fail('ai_unavailable', 'x').status).toBe(503);
    expect(fail('internal', 'x').status).toBe(500);
  });
});

const req = (inm?: string) =>
  new Request('http://localhost/x', { headers: inm ? { 'if-none-match': inm } : {} });
const data = { a: 1, b: ['x'] };

describe('okWithEtag', () => {
  it('same data gives the same ETag, different data a different one', () => {
    const e1 = okWithEtag(req(), data).headers.get('etag');
    expect(e1).toMatch(/^"[0-9a-f]{32}"$/);
    expect(okWithEtag(req(), { ...data }).headers.get('etag')).toBe(e1);
    expect(okWithEtag(req(), { a: 2 }).headers.get('etag')).not.toBe(e1);
  });

  it('200 carries the JSON body and cache headers', async () => {
    const res = okWithEtag(req(), data);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(await res.json()).toEqual(data);
  });

  it.each([
    ['exact', (e: string) => e],
    ['weak', (e: string) => `W/${e}`],
    ['list', (e: string) => `"other", ${e}`],
    ['star', () => '*'],
  ])('%s If-None-Match answers 304 with no body', async (_n, mk) => {
    const etag = okWithEtag(req(), data).headers.get('etag') as string;
    const res = okWithEtag(req(mk(etag)), data);
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(etag);
    expect(await res.text()).toBe('');
  });

  it('a stale If-None-Match answers 200 with the body', async () => {
    const res = okWithEtag(req('"stale"'), data);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(data);
  });
});
