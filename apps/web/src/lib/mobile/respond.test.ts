// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { okWithEtag } from './respond';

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
