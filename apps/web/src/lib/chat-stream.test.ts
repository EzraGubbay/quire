import { describe, expect, it } from 'vitest';
import { BudgetError, ProviderError } from '@/lib/ai/answer';
import {
  type ChatStreamDeps,
  type ChatStreamShape,
  chatEventStream,
  errorKind,
  errorRetryable,
  replayEventStream,
  webStreamShape,
} from './chat-stream';

async function lines(stream: ReadableStream<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  const text = await new Response(stream).text();
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const res = {
  text: 'hi',
  citations: [],
  model: 'm',
  usage: { input: 1, cached: 0, output: 2 },
  costUsd: 0.1,
};

function deps(over: Partial<ChatStreamDeps<string>> = {}): ChatStreamDeps<string> {
  return {
    userMessage: 'U',
    run: async (onDelta) => {
      onDelta('a');
      onDelta('b');
      return res;
    },
    saveAnswer: async () => 'SAVED',
    saveFailure: async (message, partial) => `FAIL:${message}:${partial}`,
    ...over,
  };
}

describe('chatEventStream (web shape)', () => {
  it('emits user, deltas in order, then done', async () => {
    const events = await lines(chatEventStream(deps()));
    expect(events).toEqual([
      { type: 'user', message: 'U' },
      { type: 'delta', text: 'a' },
      { type: 'delta', text: 'b' },
      { type: 'done', message: 'SAVED', fallback: false },
    ]);
  });

  it('emits error with kind and the saved stub, and closes', async () => {
    const events = await lines(
      chatEventStream(
        deps({
          run: async () => {
            throw new Error('boom');
          },
        }),
      ),
    );
    expect(events).toEqual([
      { type: 'user', message: 'U' },
      { type: 'error', message: 'boom', kind: 'other', saved: 'FAIL:boom:' },
    ]);
  });

  it('passes a provider error partial through to saveFailure', async () => {
    const err = new ProviderError('quota hit', 'quota');
    err.partial = 'part';
    const events = await lines(
      chatEventStream(
        deps({
          run: async () => {
            throw err;
          },
        }),
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      kind: 'quota',
      saved: 'FAIL:quota hit:part',
    });
  });
});

const summary = {
  monthToDate: 25,
  cap: 25,
  fraction: 1,
  state: 'capped' as const,
  resetsOn: '1 Dec',
  byTask: [],
  byDay: [],
};

describe('errorRetryable', () => {
  it.each([
    ['budget', new BudgetError(summary, 0.1), false],
    ['provider rate_limit 429', new ProviderError('slow', 'rate_limit', 429), true],
    ['provider quota', new ProviderError('quota', 'quota', 429), false],
    ['provider auth', new ProviderError('key', 'auth', 401), false],
    ['provider other 500', new ProviderError('down', 'other', 500), true],
    ['provider other, no status', new ProviderError('timeout', 'other'), true],
    ['provider other 400', new ProviderError('bad', 'other', 400), false],
    ['plain Error', new Error('boom'), true],
  ])('%s -> %s', (_name, err, expected) => {
    expect(errorRetryable(err)).toBe(expected);
  });
});

describe('chatEventStream failure metadata', () => {
  it('hands saveFailure the kind and retryable it also puts on the error info', async () => {
    const calls: Array<{ kind: string; retryable: boolean }> = [];
    const infos: Array<{ kind: string; retryable: boolean }> = [];
    const shape: ChatStreamShape<string> = {
      user: (m) => m,
      done: (m) => m,
      error: (i) => {
        infos.push({ kind: i.kind, retryable: i.retryable });
        return i.message;
      },
    };
    for (const err of [new BudgetError(summary, 0.1), new Error('boom')]) {
      await lines(
        chatEventStream(
          deps({
            shape,
            run: async () => {
              throw err;
            },
            saveFailure: async (_m, _p, meta) => {
              calls.push(meta);
              return 'S';
            },
          }),
        ),
      );
    }
    expect(calls).toEqual([
      { kind: 'budget', retryable: false },
      { kind: 'other', retryable: true },
    ]);
    expect(infos).toEqual(calls);
  });
});

describe('chatEventStream (custom shape)', () => {
  it('uses the supplied shape for every event', async () => {
    const shape: ChatStreamShape<string> = {
      user: (m) => ({ type: 'user', message: `m-${m}` }),
      done: (m) => ({ type: 'done', message: `m-${m}` }),
      error: (info) => ({
        type: 'error',
        code: 'internal',
        message: info.message,
        kind: info.kind,
      }),
    };
    const events = await lines(
      chatEventStream(
        deps({
          shape,
          run: async () => {
            throw new Error('x');
          },
        }),
      ),
    );
    expect(events).toEqual([
      { type: 'user', message: 'm-U' },
      { type: 'error', code: 'internal', message: 'x', kind: 'other' },
    ]);
  });
});

describe('errorKind', () => {
  it('classifies budget, provider and unknown errors', () => {
    expect(errorKind(new ProviderError('x', 'rate_limit'))).toBe('rate_limit');
    expect(errorKind(new Error('x'))).toBe('other');
    expect(errorKind(Object.create(BudgetError.prototype))).toBe('budget');
  });
});

describe('chatEventStream onClose', () => {
  it('runs once, after done and after the answer was saved', async () => {
    const order: string[] = [];
    const stream = chatEventStream(
      deps({
        saveAnswer: async () => {
          order.push('saved');
          return 'SAVED';
        },
        onClose: () => order.push('closed'),
      }),
    );
    expect(order).toEqual([]);
    await lines(stream);
    expect(order).toEqual(['saved', 'closed']);
  });

  it('runs once, after the failure was saved, when the turn fails', async () => {
    const order: string[] = [];
    const stream = chatEventStream(
      deps({
        run: async () => {
          throw new Error('boom');
        },
        saveFailure: async () => {
          order.push('failure saved');
          return 'F';
        },
        onClose: () => order.push('closed'),
      }),
    );
    await lines(stream);
    expect(order).toEqual(['failure saved', 'closed']);
  });

  it('a throwing hook does not break the stream', async () => {
    const events = await lines(
      chatEventStream(
        deps({
          onClose: () => {
            throw new Error('hook');
          },
        }),
      ),
    );
    expect(events.at(-1)).toMatchObject({ type: 'done' });
  });
});

describe('replayEventStream', () => {
  it('emits exactly user then done, with no deltas', async () => {
    const events = await lines(replayEventStream(webStreamShape<string>(), 'U', 'A', true));
    expect(events).toEqual([
      { type: 'user', message: 'U' },
      { type: 'done', message: 'A', fallback: true },
    ]);
  });

  it('uses the shape it is given', async () => {
    const shape: ChatStreamShape<string> = {
      user: (m) => ({ type: 'user', id: m }),
      done: (m, fallback) => ({ type: 'done', id: m, fallback }),
      error: () => ({}),
    };
    expect(await lines(replayEventStream(shape, 'u1', 'a1', false))).toEqual([
      { type: 'user', id: 'u1' },
      { type: 'done', id: 'a1', fallback: false },
    ]);
  });
});
