// @vitest-environment node
// The session actions when a number is already taken: a message for the user, never a redirect or a crash.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  createSession: vi.fn(),
  updateSession: vi.fn(),
  getSession: vi.fn(),
  createDeckDocument: vi.fn(),
  redirect: vi.fn(),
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
  getDocument: vi.fn(),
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
  updateSession: h.updateSession,
  getSession: h.getSession,
}));

const { createSessionAction, updateSessionAction } = await import('./sessions');
const { SessionNumberTakenError } = await import('@/lib/sessions');

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ slug: 'algo', kind: 'lecture', ...fields })) fd.set(k, v);
  return fd;
};

beforeEach(() => {
  vi.clearAllMocks();
  h.createSession.mockRejectedValue(new SessionNumberTakenError('lecture', 2));
  h.updateSession.mockRejectedValue(new SessionNumberTakenError('lecture', 2));
  h.getSession.mockResolvedValue({ id: 's3', kind: 'lecture', number: 3, title: '' });
});

describe('a taken session number', () => {
  it('createSessionAction returns the message and does not redirect', async () => {
    const res = await createSessionAction({}, form({ number: '2' }));
    expect(res).toEqual({ error: 'Lecture 2 already exists.' });
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('updateSessionAction returns the message', async () => {
    expect(await updateSessionAction('algo', 's3', { number: 2 })).toEqual({
      error: 'Lecture 2 already exists.',
    });
  });

  it('lets any other error throw', async () => {
    const boom = new Error('boom');
    h.createSession.mockRejectedValue(boom);
    await expect(createSessionAction({}, form({}))).rejects.toBe(boom);
  });
});
