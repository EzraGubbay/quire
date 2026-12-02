import type { APIRequestContext } from '@playwright/test';

/** What a tool call returned: the JSON in its first text block (or the raw text when it is not JSON). */
export interface McpResult {
  isError: boolean;
  text: string;
  json: unknown;
}

function parseBody(body: string): { result?: { isError?: boolean; content?: { text?: string }[] } } {
  const trimmed = body.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  // Streamable HTTP may answer as an event stream: take the first data line.
  const line = trimmed.split('\n').find((l) => l.startsWith('data:'));
  if (!line) throw new Error(`unreadable MCP response: ${trimmed.slice(0, 200)}`);
  return JSON.parse(line.slice('data:'.length).trim());
}

/**
 * Calls one tool on the course MCP endpoint with a bare, stateless JSON-RPC `tools/call` (the endpoint keeps no
 * session, so no `initialize` is needed). Throws when the call is rejected or the tool reports an error.
 */
export async function mcpCall(
  request: APIRequestContext,
  name: string,
  args: Record<string, unknown>,
): Promise<McpResult> {
  const res = await request.post('/mcp', {
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  const body = await res.text();
  if (!res.ok()) throw new Error(`MCP ${name} failed with HTTP ${res.status()}: ${body.slice(0, 300)}`);
  const result = parseBody(body).result;
  if (!result) throw new Error(`MCP ${name} returned no result: ${body.slice(0, 300)}`);
  const text = result.content?.[0]?.text ?? '';
  if (result.isError) throw new Error(`MCP ${name} reported an error: ${text.slice(0, 300)}`);
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    // plain text answer
  }
  return { isError: false, text, json };
}
