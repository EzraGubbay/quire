// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  attachDocumentToSession: vi.fn(),
  getDocument: vi.fn(),
  createDeckDocument: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock('@/lib/require-viewer', () => ({
  requireViewer: vi.fn(async () => ({ userId: 'u1', role: 'user', via: 'session' })),
}));
vi.mock('@/lib/projects', () => ({
  getOwnedProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'algo', kind: 'course' })),
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/documents', () => ({
  builtinFolder: vi.fn(),
  createDeckDocument: h.createDeckDocument,
  deleteDocument: vi.fn(),
  getDocument: h.getDocument,
}));
vi.mock('@/lib/notes', () => ({
  clearSessionNote: vi.fn(),
  createNote: vi.fn(),
  getNote: vi.fn(),
  listNotes: vi.fn(),
  sessionNote: vi.fn(),
  updateNote: vi.fn(),
}));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}), removeOwner: vi.fn(async () => {}) }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: h.redirect, notFound: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sessions')>()),
  createSession: h.createSession,
  getSession: h.getSession,
  attachDocumentToSession: h.attachDocumentToSession,
}));

const { createSessionAction, moveDeckToSessionAction } = await import('./sessions');

const lecture = (number: number) => ({ id: `s${number}`, kind: 'lecture', number, title: '' });

beforeEach(() => {
  vi.clearAllMocks();
  h.createDeckDocument.mockResolvedValue({ id: 'd1', filePath: null });
  h.createSession.mockImplementation(
    async (_p: string, i: { kind: string; number?: number; title: string }) => ({
      id: 'new1',
      kind: i.kind,
      number: i.number ?? 1,
      title: i.title,
    }),
  );
});

describe('moveDeckToSessionAction warnings', () => {
  it('warns but still attaches when the file name names another session', async () => {
    h.getDocument.mockResolvedValue({
      id: 'd1',
      sessionId: null,
      originalName: 'Lecture 3.pptx',
      title: 'x',
    });
    h.getSession.mockResolvedValue(lecture(5));
    const res = await moveDeckToSessionAction('algo', 'd1', 's5');
    expect(res.ok).toBe(true);
    expect(res.warning).toMatch(/looks like Lecture 3/);
    expect(h.attachDocumentToSession).toHaveBeenCalledWith('p1', 'd1', 's5');
  });

  it('has no warning key when the name matches', async () => {
    h.getDocument.mockResolvedValue({
      id: 'd1',
      sessionId: null,
      originalName: 'Lecture 5.pptx',
      title: 'x',
    });
    h.getSession.mockResolvedValue(lecture(5));
    expect(await moveDeckToSessionAction('algo', 'd1', 's5')).toEqual({ ok: true });
  });

  it('never warns when unassigning', async () => {
    h.getDocument.mockResolvedValue({
      id: 'd1',
      sessionId: 's5',
      originalName: 'Lecture 3.pptx',
      title: 'x',
    });
    h.getSession.mockResolvedValue(lecture(5));
    expect(await moveDeckToSessionAction('algo', 'd1', null)).toEqual({ ok: true });
  });

  it('falls back to the title for a PDF with no stored file name', async () => {
    h.getDocument.mockResolvedValue({
      id: 'd1',
      sessionId: 's1',
      originalName: null,
      title: 'Lecture 1 — sample',
    });
    h.getSession.mockResolvedValue(lecture(2));
    const res = await moveDeckToSessionAction('algo', 'd1', 's2');
    expect(res.warning).toMatch(/looks like Lecture 1/);
  });
});

describe('research projects have no sessions', () => {
  it('createSessionAction refuses them without creating anything', async () => {
    const { getOwnedProjectBySlug } = await import('@/lib/projects');
    vi.mocked(getOwnedProjectBySlug).mockResolvedValue({
      id: 'p2',
      slug: 'paper',
      kind: 'research',
    } as never);
    const fd = new FormData();
    fd.set('slug', 'paper');
    fd.set('kind', 'lecture');
    expect(await createSessionAction({}, fd)).toEqual({ error: 'Sessions belong to courses.' });
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.createDeckDocument).not.toHaveBeenCalled();
  });
});
