// The wrapper around the core loader: which scopes read the system-wide `extraction.mcp` setting, and what a
// failed read means.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageTextDeps } from '@/core/content/page-text';
import type { Document } from '@/db/schema';

const getExtractionMcpMode = vi.fn();
vi.mock('@/core/extraction/settings', () => ({ getExtractionMcpMode }));
const corePageContent = vi.fn(async () => ({ source: 'legacy' }));
vi.mock('@/core/content/page-text', async (orig) => ({
  ...(await orig<typeof import('@/core/content/page-text')>()),
  loadPageContent: corePageContent,
}));
vi.mock('@/db/client', () => ({ db: {} }));
const getDocumentPages = vi.fn();
vi.mock('@/lib/documents', () => ({ getDocument: vi.fn(), getDocumentPages }));
const readUploadPages = vi.fn();
vi.mock('@/core/extraction/pages-store', () => ({ readUploadPages }));
vi.mock('@/lib/slides', () => ({ renderPages: vi.fn() }));

const { loadPageContent } = await import('./content');
const { COURSE_SCOPE } = await import('./scope');
const { RESEARCH_SCOPE } = await import('./scope');

const doc = { id: 'd1', projectId: 'p1' } as Document;
const modeUsed = () => (corePageContent.mock.calls.at(-1) as unknown as [unknown, { mode: string }])[1].mode;

beforeEach(() => {
  getExtractionMcpMode.mockReset();
  corePageContent.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('loadPageContent mode', () => {
  it('the course scope reads the setting on every call', async () => {
    getExtractionMcpMode.mockResolvedValueOnce('v2').mockResolvedValueOnce('legacy');
    await loadPageContent(doc, undefined, undefined, { scope: COURSE_SCOPE });
    expect(modeUsed()).toBe('v2');
    await loadPageContent(doc, undefined, undefined, { scope: COURSE_SCOPE });
    expect(modeUsed()).toBe('legacy');
    expect(getExtractionMcpMode).toHaveBeenCalledTimes(2);
  });

  it('the research scope never reads the setting', async () => {
    getExtractionMcpMode.mockResolvedValue('v2');
    await loadPageContent(doc, undefined, undefined, { scope: RESEARCH_SCOPE });
    expect(modeUsed()).toBe('legacy');
    expect(getExtractionMcpMode).not.toHaveBeenCalled();
  });

  it('no scope means legacy without reading the setting', async () => {
    getExtractionMcpMode.mockResolvedValue('v2');
    await loadPageContent(doc);
    expect(modeUsed()).toBe('legacy');
    expect(getExtractionMcpMode).not.toHaveBeenCalled();
  });

  it('a failed read means legacy', async () => {
    getExtractionMcpMode.mockRejectedValue(new Error('db down'));
    await loadPageContent(doc, undefined, undefined, { scope: COURSE_SCOPE });
    expect(modeUsed()).toBe('legacy');
  });
});

describe('the stored text behind the legacy path', () => {
  it('is the kept upload text while the rows are flipped, else the rows', async () => {
    await loadPageContent(doc);
    const deps = (corePageContent.mock.calls.at(-1) as unknown as [unknown, unknown, PageTextDeps])[2];
    readUploadPages.mockResolvedValueOnce([{ pageNo: 1, text: 'upload' }]).mockResolvedValueOnce(undefined);
    getDocumentPages.mockResolvedValue([{ pageNo: 1, text: 'rows' }]);
    expect(await deps.storedPages('d1')).toEqual([{ pageNo: 1, text: 'upload' }]);
    expect(await deps.storedPages('d1')).toEqual([{ pageNo: 1, text: 'rows' }]);
  });
});
