// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  createDeckDocument: vi.fn(),
  after: vi.fn(),
  indexOwner: vi.fn(async () => {}),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: h.indexOwner }));
vi.mock('@/lib/documents', () => ({ createDeckDocument: h.createDeckDocument }));
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'algo', kind: 'course' })),
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/assert-caller', () => ({ assertRouteCaller: async () => null }));
vi.mock('@/db/client', () => ({ db: {} }));

const { POST } = await import('./route');
const { revalidatePath } = await import('next/cache');

const FOLDER = '11111111-1111-4111-8111-111111111111';
const post = (fields: Record<string, string> = {}) => {
  const fd = new FormData();
  fd.append('file', new File([new Uint8Array([1, 2, 3])], 'deck.pptx'));
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return POST(new Request('http://x/upload', { method: 'POST', body: fd }), {
    params: Promise.resolve({ slug: 'algo' }),
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  h.createDeckDocument.mockResolvedValue({ id: 'd1', filePath: 'p1/d1.pdf' });
});

describe('POST /api/projects/:slug/documents/upload', () => {
  it('forwards the folder and title, defers indexing and revalidates', async () => {
    const res = await post({ folderId: FOLDER, title: ' My deck ' });
    expect(await res.json()).toEqual({ id: 'd1' });
    expect(h.createDeckDocument).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ fileName: 'deck.pptx', folderId: FOLDER, title: 'My deck' }),
    );
    expect(h.after).toHaveBeenCalledTimes(1);
    const task = h.after.mock.calls[0]?.[0] as () => Promise<unknown>;
    await task();
    expect(h.indexOwner).toHaveBeenCalledWith('p1', 'document', 'd1');
    expect(revalidatePath).toHaveBeenCalledWith('/c/algo/documents');
  });

  it('ignores a malformed folder id and does not index a deck without a rendering', async () => {
    h.createDeckDocument.mockResolvedValue({ id: 'd2', filePath: null });
    await post({ folderId: 'nope' });
    expect(h.createDeckDocument.mock.calls[0]?.[1]).toMatchObject({ folderId: null });
    expect(h.after).not.toHaveBeenCalled();
  });

  it('answers 422 with the unreadable-file text', async () => {
    h.createDeckDocument.mockRejectedValue(new Error('bad file'));
    const res = await post();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Could not read deck.pptx: bad file' });
  });
});
