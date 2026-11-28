import { describe, expect, it } from 'vitest';
import { DEFAULT_EXTRACTION_MCP_MODE, parseExtractionMcpMode } from './settings';

describe('parseExtractionMcpMode', () => {
  it('defaults to legacy for anything but an exact v2', () => {
    for (const d of [
      undefined,
      null,
      {},
      { extraction: {} },
      { extraction: { mcp: 'V2' } },
      { extraction: { mcp: 'v3' } },
      { extraction: 'v2' },
    ])
      expect(parseExtractionMcpMode(d)).toBe('legacy');
    expect(DEFAULT_EXTRACTION_MCP_MODE).toBe('legacy');
  });

  it('reads v2', () => {
    expect(parseExtractionMcpMode({ extraction: { mcp: 'v2' } })).toBe('v2');
  });
});
