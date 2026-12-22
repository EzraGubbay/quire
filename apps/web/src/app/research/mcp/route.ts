// The Quire Research MCP endpoint (Streamable HTTP, stateless) at https://quire.ezragubbay.com/research/mcp.
// Its own connector: own URL, own credential (QUIRE_RESEARCH_API_KEY), own write flag. proxy.ts lets that key
// through on exactly this path; this route re-checks it and REJECTS the master QUIRE_API_KEY (one credential per
// connector). QUIRE_RESEARCH_LIMITED_KEY opens the same endpoint for the projects in
// QUIRE_RESEARCH_LIMITED_PROJECTS only. AUTH_MODE=none (local/e2e) stays open. An unset key means closed (401).
import { createMcpHandler } from 'mcp-handler';
import { isLimitedResearchKeyAuthorization } from '@/lib/api-key';
import { assertRouteCaller } from '@/lib/assert-caller';
import { LIMITED_RESEARCH_SCOPE, type McpScope, RESEARCH_SCOPE } from '@/lib/mcp/scope';
import { registerQuireResearchMcp } from '@/lib/mcp-research/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const handlerFor = (scope: McpScope) =>
  createMcpHandler(
    (server) => {
      registerQuireResearchMcp(server, scope);
    },
    { capabilities: { tools: {}, resources: {} } },
    // basePath '/research' means the Streamable-HTTP endpoint is '/research/mcp' (this route). Stateless.
    { basePath: '/research', verboseLogs: process.env.NODE_ENV !== 'production', maxDuration: 60 },
  );
const full = handlerFor(RESEARCH_SCOPE);
const limited = handlerFor(LIMITED_RESEARCH_SCOPE);

async function guarded(req: Request): Promise<Response> {
  // The shared caller rule: auth off or the research key; the master key and sessions are refused.
  const denied = await assertRouteCaller(req, 'research-mcp');
  if (denied) return denied;
  // The limited key is checked first, so it can never be served the full scope.
  return isLimitedResearchKeyAuthorization(req.headers.get('authorization')) ? limited(req) : full(req);
}

export { guarded as GET, guarded as POST, guarded as DELETE };
