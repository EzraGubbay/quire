import { fail, ok } from './respond';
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
