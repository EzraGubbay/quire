// The Quire MCP endpoint (Streamable HTTP, stateless). Reachable at https://quire.ezragubbay.com/mcp,
// behind proxy.ts and re-checked in the handler. A machine client authenticates with
// `Authorization: Bearer $QUIRE_API_KEY` (AUTH_MODE=github) or nothing (AUTH_MODE=none). Tools/resources live in registerQuireMcp so auth can be
// swapped later without touching them.
import { createMcpHandler } from 'mcp-handler';
import { assertRouteCaller } from '@/lib/assert-caller';
import { registerQuireMcp } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const handler = createMcpHandler(
  (server) => {
    registerQuireMcp(server);
  },
  { capabilities: { tools: {}, resources: {} } },
  // basePath '/' means the Streamable-HTTP endpoint is '/mcp' (this route). No redisUrl → stateless.
  { basePath: '/', verboseLogs: process.env.NODE_ENV !== 'production', maxDuration: 60 },
);

// Defense in depth behind proxy.ts: the same caller rule (auth off, the master key, or the allowed session).
async function guarded(req: Request): Promise<Response> {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  return handler(req);
}

export { guarded as GET, guarded as POST, guarded as DELETE };
