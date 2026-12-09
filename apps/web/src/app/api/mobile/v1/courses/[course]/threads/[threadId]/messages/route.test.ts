// @vitest-environment node
// POST /courses/{course}/threads/{threadId}/messages: Idempotency-Key handling and the mapping of turn outcomes.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorEnvelope } from '@/lib/mobile/schema';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', name: 'Algo', kind: 'course' };
const thread = { id: '33333333-3333-4333-8333-333333333333', projectId: course.id };

vi.mock('@/lib/mcp/courses', () => ({ resolveCourse: vi.fn(async () => course) }));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async () => ({ tokenId: 'tok-1', deviceName: 'Phone' })),
}));
vi.mock('@/lib/ai/provider', () => ({ aiConfigured: () => true }));
vi.mock('@/lib/chat', () => ({ getThread: vi.fn(async () => thread), listMessages: vi.fn(async () => []) }));
const startChatTurn = vi.fn(
  async (_a: unknown): Promise<unknown> => ({
    kind: 'stream',
    stream: new ReadableStream(),
    replayed: false,
  }),
);
vi.mock('@/lib/chat-turn', () => ({ startChatTurn }));

const { GET, POST } = await import('./route');
const { getThread } = await import('@/lib/chat');

// POST's declared type includes undefined (lookup's union); every path returns a Response.
const call = async (body: unknown, headers: Record<string, string> = {}) =>
  (await POST(
    new Request('http://localhost/x', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ course: course.slug, threadId: thread.id }) },
  )) as Response;
const inputOf = () => (startChatTurn.mock.calls[0] as unknown as [{ input: unknown }])[0].input;

async function expectError(res: Response, status: number, code: string, retryable: boolean) {
  expect(res.status).toBe(status);
  const e = ErrorEnvelope.parse(await res.json()).error;
  expect(e).toMatchObject({ code, retryable });
  return e;
}

beforeEach(() => startChatTurn.mockClear());

describe('Idempotency-Key header', () => {
  it('without the header there is no client key', async () => {
    await call({ question: 'q' });
    expect(inputOf()).toEqual({ question: 'q' });
  });

  it('passes the trimmed key through', async () => {
    await call({ question: 'q' }, { 'idempotency-key': '  k-1  ' });
    expect(inputOf()).toEqual({ question: 'q', clientKey: 'k-1' });
  });

  it('a blank or 256-character key is 400 and never starts a turn', async () => {
    for (const key of ['   ', 'x'.repeat(256)]) {
      await expectError(
        await call({ question: 'q' }, { 'idempotency-key': key }),
        400,
        'invalid_request',
        false,
      );
    }
    expect(startChatTurn).not.toHaveBeenCalled();
  });

  it('accepts a 255-character key', async () => {
    const res = await call({ question: 'q' }, { 'idempotency-key': 'x'.repeat(255) });
    expect(res.status).toBe(200);
  });

  it('a key with { retry: true } is 400', async () => {
    const e = await expectError(
      await call({ retry: true }, { 'idempotency-key': 'k' }),
      400,
      'invalid_request',
      false,
    );
    expect(e.message).toMatch(/only to \{ question \}/);
    expect(startChatTurn).not.toHaveBeenCalled();
  });

  it('{ retry: true } without a key is passed on as before', async () => {
    await call({ retry: true });
    expect(inputOf()).toEqual({ retry: true });
  });
});

describe('turn outcomes', () => {
  it('busy is 429 rate_limited and retryable', async () => {
    startChatTurn.mockResolvedValueOnce({ kind: 'busy' });
    await expectError(await call({ question: 'q' }, { 'idempotency-key': 'k' }), 429, 'rate_limited', true);
  });

  it('key-reused and not-last are 400 invalid_request, not retryable', async () => {
    for (const kind of ['key-reused', 'not-last']) {
      startChatTurn.mockResolvedValueOnce({ kind });
      await expectError(
        await call({ question: 'q' }, { 'idempotency-key': 'k' }),
        400,
        'invalid_request',
        false,
      );
    }
  });

  it('nothing-to-retry is 400 "Nothing to retry"', async () => {
    startChatTurn.mockResolvedValueOnce({ kind: 'nothing-to-retry' });
    const e = await expectError(await call({ retry: true }), 400, 'invalid_request', false);
    expect(e.message).toBe('Nothing to retry');
  });

  it('a replay is 200 NDJSON with Idempotent-Replayed: true', async () => {
    startChatTurn.mockResolvedValueOnce({ kind: 'stream', stream: new ReadableStream(), replayed: true });
    const res = await call({ question: 'q' }, { 'idempotency-key': 'k' });
    expect(res.status).toBe(200);
    expect(res.headers.get('idempotent-replayed')).toBe('true');
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
  });

  it('a live stream has no replay header', async () => {
    const res = await call({ question: 'q' }, { 'idempotency-key': 'k' });
    expect(res.status).toBe(200);
    expect(res.headers.get('idempotent-replayed')).toBeNull();
  });
});

describe('malformed threadId', () => {
  const req = (method: string) =>
    new Request('http://localhost/x', {
      method,
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify({ question: 'q' }) } : {}),
    });
  const run = (method: 'GET' | 'POST', threadId: string) =>
    ((method === 'GET' ? GET : POST) as (r: Request, c: unknown) => Promise<Response>)(req(method), {
      params: Promise.resolve({ course: course.slug, threadId }),
    });

  beforeEach(() => vi.mocked(getThread).mockClear());

  it.each([
    ['GET', 'abc'],
    ['POST', 'abc'],
    ['GET', '33333333-3333-4333-8333-33333333333'],
    ['POST', '33333333-3333-4333-8333-33333333333'],
  ] as const)('%s %s is 404 without touching the database', async (method, id) => {
    const e = await expectError(await run(method, id), 404, 'not_found', false);
    expect(e.message).toBe('Thread not found');
    expect(getThread).not.toHaveBeenCalled();
    expect(startChatTurn).not.toHaveBeenCalled();
  });

  it('accepts an uppercase uuid', async () => {
    await run('GET', thread.id.toUpperCase());
    expect(getThread).toHaveBeenCalledWith(course.id, thread.id.toUpperCase());
  });
});
