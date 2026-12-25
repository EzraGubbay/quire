// @vitest-environment node
// Characterization of the Ask panel's scope rules (askContextAction), so the document-scope predicate can move to
// core without a behaviour change. The whole project's threads are listed (non-empty only) and filtered here.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listThreads: vi.fn(),
  listMessages: vi.fn(),
  getProjectBySlug: vi.fn(),
}));

vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => ({
    userId: '00000000-0000-4000-8000-00000000000a',
    role: 'user',
    via: 'session',
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock('@/lib/projects', () => ({
  getOwnedProjectBySlug: (_viewer: unknown, slug: string) => h.getProjectBySlug(slug),
  baseFromSlug: vi.fn(),
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/chat', () => ({
  createThread: vi.fn(),
  deleteThread: vi.fn(),
  getThread: vi.fn(),
  listMessages: h.listMessages,
  listThreads: h.listThreads,
  setThreadMode: vi.fn(),
}));
vi.mock('@/lib/documents', () => ({ listDocuments: async () => [{ title: 'Doc' }] }));
vi.mock('@/lib/notes', () => ({ deckNote: async () => undefined }));
vi.mock('@/lib/ai/ledger', () => ({ spendSummary: async () => ({}), clearProviderBlock: vi.fn() }));
vi.mock('@/lib/ai/provider', () => ({ aiConfigured: () => true }));
vi.mock('@/lib/ai/index', () => ({ reindexProject: vi.fn() }));

const DOC = 'doc-1';
const mk = (id: string, over: Record<string, unknown>) => ({
  id,
  title: id,
  mode: 'default',
  documentId: null,
  assignmentQuestionId: null,
  updatedAt: new Date(),
  ...over,
});
// Newest first, as listThreads returns them.
const THREADS = [
  mk('q', { documentId: DOC, assignmentQuestionId: 'question-1', mode: 'tutor-hint' }),
  mk('hint', { documentId: DOC, mode: 'tutor-hint' }),
  mk('other-doc', { documentId: 'doc-2' }),
  mk('project', {}),
  mk('doc-default', { documentId: DOC }),
];

describe('askContextAction scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getProjectBySlug.mockResolvedValue({ id: 'p1', slug: 'algo', kind: 'course' });
    h.listThreads.mockResolvedValue(THREADS);
    h.listMessages.mockResolvedValue([]);
  });

  it('a document keeps its threads of any mode, without question-scoped or other threads', async () => {
    const { askContextAction } = await import('./chat');
    const ctx = await askContextAction('algo', DOC);
    expect(ctx.threads.map((t) => t.id)).toEqual(['hint', 'doc-default']);
    expect(h.listMessages).toHaveBeenCalledWith('hint');
    expect(h.listThreads).toHaveBeenCalledWith('p1');
  });

  it('no document returns only the unscoped project threads', async () => {
    const { askContextAction } = await import('./chat');
    const ctx = await askContextAction('algo');
    expect(ctx.threads.map((t) => t.id)).toEqual(['project']);
  });

  it('a question returns only that question threads', async () => {
    const { askContextAction } = await import('./chat');
    const ctx = await askContextAction('algo', DOC, { questionId: 'question-1' });
    expect(ctx.threads.map((t) => t.id)).toEqual(['q']);
  });
});
