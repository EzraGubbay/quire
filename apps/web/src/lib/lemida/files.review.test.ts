// @vitest-environment node
// Re-filing a reviewed deck while something else creates the same session.
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  file: { id: 'lf-1', projectId: 'p-1', fileName: 'Lecture 2 - X.pdf', placement: { documentId: 'doc-1' } },
  set: vi.fn(),
}));

vi.mock('@/db/client', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [h.file] }) }) }),
    update: () => ({ set: (v: unknown) => ({ where: async () => h.set(v) }) }),
  },
}));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn() }));
vi.mock('@/lib/documents', () => ({
  builtinFolder: vi.fn(),
  createFolder: vi.fn(),
  listFolders: vi.fn(),
  moveDocument: vi.fn(),
}));
vi.mock('@/lib/homework', () => ({
  createAssignment: vi.fn(),
  nextAssignmentNumber: vi.fn(),
  updateAssignment: vi.fn(),
}));
vi.mock('@/lib/sessions', async (orig) => ({
  ...(await orig<typeof import('@/lib/sessions')>()),
  attachDocumentToSession: vi.fn(),
  createSession: vi.fn(),
  listSessions: vi.fn(),
}));

const { attachDocumentToSession, createSession, listSessions, SessionNumberTakenError } = await import(
  '@/lib/sessions'
);
const { resolveReview } = await import('./files');

describe('resolveReview', () => {
  it('attaches to the session created between the lookup and the insert', async () => {
    vi.mocked(listSessions)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 's-2', number: 2 }] as never);
    vi.mocked(createSession).mockRejectedValueOnce(new SessionNumberTakenError('lecture', 2));
    await resolveReview('lf-1', 'lecture');
    expect(attachDocumentToSession).toHaveBeenCalledWith('p-1', 'doc-1', 's-2');
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({ placement: { documentId: 'doc-1', sessionId: 's-2' } }),
    );
  });
});
