import { describe, expect, it } from 'vitest';
import { DEFAULT_EXTRACTION_MCP_MODE, parseExtractionMcpMode, parseExtractionMcpState } from './settings';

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

describe('parseExtractionMcpState', () => {
  it('reads mode, actor and time', () => {
    const at = '2026-11-28T10:00:00.000Z';
    expect(
      parseExtractionMcpState({ extraction: { mcp: 'v2', mcpChangedBy: 'user-a', mcpChangedAt: at } }),
    ).toEqual({ mode: 'v2', changedBy: 'user-a', changedAt: at });
  });

  it('defaults to legacy with no audit fields for missing or malformed data', () => {
    for (const d of [
      undefined,
      {},
      { extraction: { mcp: 'v2', mcpChangedBy: 5, mcpChangedAt: 'not a date' } },
      { extraction: { mcpChangedBy: '', mcpChangedAt: 7 } },
    ]) {
      const st = parseExtractionMcpState(d);
      expect(st.changedBy).toBeUndefined();
      expect(st.changedAt).toBeUndefined();
    }
    expect(parseExtractionMcpState({}).mode).toBe('legacy');
    expect(parseExtractionMcpState({ extraction: { mcp: 'v2', mcpChangedBy: 5 } }).mode).toBe('v2');
  });
});
