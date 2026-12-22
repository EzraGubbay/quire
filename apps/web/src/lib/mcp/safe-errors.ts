// The one place that decides what an MCP client sees when something fails. Both servers register their tools and
// resources through withSafeErrors, so a new tool is covered without doing anything: a UserFacingError's text passes
// through, and anything else is logged in full (lib/error-log.ts) and replaced by a plain sentence with a reference.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { reportError } from '@/lib/error-log';
import { UserFacingError } from '@/lib/user-error';

const DEFAULT_TEXT = 'Quire could not complete this because of a problem on its side. Try again in a minute.';

/** An internal error (its `cause`) with a tool's own text for the client. The cause is logged, never shown. */
export class InternalToolError extends Error {}

export const withReference = (text: string, ref: string): string =>
  `${text} If it keeps happening, report this code: ${ref}`;

type Handler = (...args: never[]) => unknown;

/** Wraps one handler. `argsOf` picks what may be logged from its arguments. */
export function safely<H extends Handler>(
  where: string,
  tool: string,
  handler: H,
  argsOf: (args: unknown[]) => unknown = () => undefined,
): H {
  const wrapped = async (...args: never[]) => {
    try {
      return await handler(...args);
    } catch (err) {
      if (err instanceof UserFacingError) throw err;
      const own = err instanceof InternalToolError;
      const ref = reportError(own ? (err.cause ?? err) : err, { where, tool, args: argsOf(args) });
      throw new UserFacingError(withReference(own ? err.message : DEFAULT_TEXT, ref));
    }
  };
  return wrapped as unknown as H;
}

/**
 * The first argument of a tool or resource handler. A tool registered without a shape gets the SDK's request object
 * there instead, whose headers hold the caller's key: never log that.
 */
function firstArg([first]: unknown[]): unknown {
  if (first instanceof URL) return first.href;
  return first && typeof first === 'object' && 'signal' in first ? undefined : first;
}

/** The same server, except that every handler registered through it is wrapped in `safely`. */
export function withSafeErrors(server: McpServer, where: string): McpServer {
  const register =
    (method: 'tool' | 'resource') =>
    (name: string, ...rest: unknown[]) => {
      const handler = rest.pop() as Handler;
      const add = server[method].bind(server) as (...args: unknown[]) => unknown;
      return add(name, ...rest, safely(where, name, handler, firstArg));
    };
  return Object.assign(Object.create(server) as McpServer, {
    tool: register('tool'),
    resource: register('resource'),
  });
}
