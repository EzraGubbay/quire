// @vitest-environment node
// What a client sees when a tool or resource fails, through the real SDK.
import { type McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { connectMcp } from '@/lib/testing/mcp-golden';
import { UserFacingError } from '@/lib/user-error';

const reportError = vi.fn((_err: unknown, _ctx: unknown) => 'ab12cd34');
vi.mock('@/lib/error-log', async (orig) => ({
  ...(await orig<typeof import('@/lib/error-log')>()),
  reportError,
}));
const { InternalToolError, safely, withSafeErrors } = await import('./safe-errors');

const SQL = 'Failed query: select "id" from "documents" params: x';
const fail = { current: new Error(SQL) as Error };
const client = await connectMcp((raw: McpServer) => {
  const server = withSafeErrors(raw, 'mcp course');
  const boom = async () => {
    throw fail.current;
  };
  server.tool('with_args', 'd', { id: z.string() }, { readOnlyHint: true }, boom);
  server.tool('no_args', 'd', boom);
  server.tool('fine', 'd', {}, async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }));
  server.resource(
    'r',
    new ResourceTemplate('t://{id}', { list: safely('mcp course', 'resources/list', boom) }),
    boom,
  );
});
const call = async (name: string, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { isError: r.isError, text: (r.content as { text: string }[])[0]?.text ?? '' };
};

beforeEach(() => {
  reportError.mockClear();
  fail.current = new Error(SQL);
});

describe('withSafeErrors', () => {
  it('hides an internal error, gives a reference, and logs the original with the arguments', async () => {
    const r = await call('with_args', { id: 'x' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Quire could not complete this/);
    expect(r.text).toContain('ab12cd34');
    expect(r.text).not.toMatch(/query|select|documents|database|server/i);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(fail.current, {
      where: 'mcp course',
      tool: 'with_args',
      args: { id: 'x' },
    });
  });

  it('passes a message written for the user through, unlogged', async () => {
    fail.current = new UserFacingError('No course found for "x"');
    expect((await call('with_args', { id: 'x' })).text).toBe('No course found for "x"');
    expect(reportError).not.toHaveBeenCalled();
  });

  it("uses a tool's own text for an internal error and logs what caused it", async () => {
    const cause = new Error(SQL);
    fail.current = new InternalToolError('The upload failed on the server. Try again.', { cause });
    const { text } = await call('with_args', { id: 'x' });
    expect(text).toMatch(/^The upload failed on the server\. Try again\. .*ab12cd34/);
    expect(reportError.mock.calls[0]?.[0]).toBe(cause);
  });

  it('never logs the request object the SDK passes to a tool without arguments (it holds the key)', async () => {
    await call('no_args');
    expect(reportError.mock.calls[0]?.[1]).toEqual({ where: 'mcp course', tool: 'no_args', args: undefined });
  });

  it('covers resource reads and listings', async () => {
    for (const p of [client.readResource({ uri: 't://1' }), client.listResources()]) {
      const e = (await p.catch((x: Error) => x)) as Error;
      expect(e.message).toContain('ab12cd34');
      expect(e.message).not.toContain('select');
    }
    expect(reportError.mock.calls.map((c) => (c[1] as { args: unknown }).args)).toEqual(['t://1', undefined]);
  });

  it('leaves a working tool alone', async () => {
    expect(await call('fine')).toMatchObject({ text: 'ok' });
  });
});
