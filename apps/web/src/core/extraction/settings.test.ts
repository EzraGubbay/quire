import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXTRACTION_MCP_MODE,
  DEFAULT_EXTRACTION_PAGES_MODE,
  parseExtractionMcpMode,
  parseExtractionMcpState,
  parseExtractionPagesState,
} from './settings';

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

describe('parseExtractionPagesState', () => {
  it('defaults to legacy for anything but an exact v2', () => {
    for (const d of [undefined, {}, { extraction: { pages: 'V2' } }, { extraction: { mcp: 'v2' } }])
      expect(parseExtractionPagesState(d)).toEqual({ mode: 'legacy' });
    expect(DEFAULT_EXTRACTION_PAGES_MODE).toBe('legacy');
  });

  it('reads its own mode, actor and time, not those of the MCP switch', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const extraction = {
      mcp: 'legacy',
      mcpChangedBy: 'user-b',
      pages: 'v2',
      pagesChangedBy: 'user-a',
      pagesChangedAt: at,
    };
    expect(parseExtractionPagesState({ extraction })).toEqual({
      mode: 'v2',
      changedBy: 'user-a',
      changedAt: at,
    });
  });
});
