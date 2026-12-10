// @vitest-environment node
// Course reference on the notes and threads routes: the {course} segment is a slug or a UUID of a COURSE.
// A research project (by slug or by UUID) answers exactly like an unknown reference.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', name: 'Algo', kind: 'course' };
const research = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'kairos',
  name: 'KAIROS',
  kind: 'research',
};
const THREAD_ID = '33333333-3333-4333-8333-333333333333';
const NOTE_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-01-01T00:00:00.000Z');
const thread = {
  id: THREAD_ID,
  projectId: course.id,
  title: 'T',
  documentId: null,
  createdAt: NOW,
  updatedAt: NOW,
};
const note = { id: NOTE_ID, slug: 'n', title: 'N', body: 'b', updatedAt: NOW };

const getProjectBySlug = vi.fn(async (s: string) => [research, course].find((p) => p.slug === s));
const getProjectById = vi.fn(async (id: string) =>
  [research, course].find((p) => p.id.toLowerCase() === id.toLowerCase()),
);
vi.mock('@/lib/projects', () => ({
  getProjectBySlug,
  getProjectById,
  listProjects: vi.fn(async () => []),
  projectMeta: vi.fn(() => ({})),
}));
vi.mock('@/lib/documents', () => ({
  getDocument: vi.fn(),
  getDocumentPages: vi.fn(async () => []),
  listDocuments: vi.fn(async () => []),
  countDocuments: vi.fn(async () => 0),
  listFolders: vi.fn(async () => []),
  listPracticeExams: vi.fn(async () => []),
}));
vi.mock('@/lib/sessions', () => ({ listSessions: vi.fn(async () => []), sessionTitle: vi.fn() }));
vi.mock('@/lib/homework', () => ({ listAssignments: vi.fn(async () => []) }));
vi.mock('@/lib/lemida/files', () => ({ lemidaFilesByProject: vi.fn(async () => []) }));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token'
      ? { tokenId: 'tok-1', deviceName: 'Test phone' }
      : null,
  ),
}));
const listNotes = vi.fn(async (_projectId: string) => [note]);
const getNote = vi.fn(async (_projectId: string, _id: string) => note);
const resolveTarget = vi.fn(async (_projectId: string, _name: string) => undefined);
vi.mock('@/lib/notes', () => ({
  listNotes,
  getNote,
  resolveTarget,
  splitWikiName: (n: string) => ({ name: n, anchor: null }),
}));
vi.mock('@/app/api/mobile/v1/courses/[course]/notes/context', () => ({
  noteContexts: vi.fn(async () => new Map()),
}));
const listThreads = vi.fn(async (_projectId: string, _doc: string | null) => [thread]);
const createThread = vi.fn(async (_projectId: string, _input: unknown) => thread);
const getThread = vi.fn(async (_projectId: string, _id: string) => thread);
const deleteThread = vi.fn(async (_projectId: string, _id: string) => undefined);
const listMessages = vi.fn(async (_threadId: string) => []);
vi.mock('@/lib/chat', () => ({ listThreads, createThread, getThread, deleteThread, listMessages }));
vi.mock('@/lib/ai/provider', () => ({ aiConfigured: vi.fn(() => false) }));
vi.mock('@/lib/chat-turn', () => ({ startChatTurn: vi.fn() }));
// Core takes (db, { projectId, documentId }); the spy records the project id as its first argument.
const fileThreadProject = vi.fn((_projectId: string) => undefined);
vi.mock('@/core/chat/document-thread', () => ({
  getOrCreateDocumentThread: async (_db: unknown, scope: { projectId: string }) => {
    fileThreadProject(scope.projectId);
    return { thread, created: false };
  },
}));

const notesList = await import('./notes/route');
const notesOne = await import('./notes/[noteId]/route');
const threadsRoute = await import('./threads/route');
const threadOne = await import('./threads/[threadId]/route');
const messages = await import('./threads/[threadId]/messages/route');
const fileThread = await import('./files/[fileId]/thread/route');

const AUTH = { authorization: 'Bearer dev-token' };

interface Case {
  name: string;
  /** Status when the course resolves. */
  okStatus: number;
  /** Message of the not_found body when the course does not resolve. */
  notFound: string;
  run: (ref: string, headers?: Record<string, string>) => Promise<Response | undefined>;
  /** The downstream call that must receive the course id. */
  downstream: () => { mock: { calls: unknown[][] } };
}

const params = (ref: string, extra: Record<string, string> = {}) => ({
  params: Promise.resolve({ course: ref, noteId: NOTE_ID, threadId: THREAD_ID, fileId: NOTE_ID, ...extra }),
});
const req = (method: string, headers: Record<string, string>, body?: unknown) =>
  new Request('http://localhost/x', {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const cases: Case[] = [
  {
    name: 'notes GET',
    okStatus: 200,
    notFound: 'No such course',
    run: (ref, h = AUTH) => notesList.GET(req('GET', h), params(ref)),
    downstream: () => listNotes,
  },
  {
    name: 'notes/[noteId] GET',
    okStatus: 200,
    notFound: 'No such course',
    run: (ref, h = AUTH) => notesOne.GET(req('GET', h), params(ref, { noteId: NOTE_ID })),
    downstream: () => getNote,
  },
  {
    name: 'threads GET',
    okStatus: 200,
    notFound: 'Course not found',
    run: (ref, h = AUTH) => threadsRoute.GET(req('GET', h), params(ref)),
    downstream: () => listThreads,
  },
  {
    name: 'threads POST',
    okStatus: 201,
    notFound: 'Course not found',
    run: (ref, h = AUTH) => threadsRoute.POST(req('POST', h, {}), params(ref)),
    downstream: () => createThread,
  },
  {
    name: 'threads/[threadId] DELETE',
    okStatus: 204,
    notFound: 'Course not found',
    run: (ref, h = AUTH) => threadOne.DELETE(req('DELETE', h), params(ref, { threadId: THREAD_ID })),
    downstream: () => deleteThread,
  },
  {
    name: 'messages GET',
    okStatus: 200,
    notFound: 'Course not found',
    run: (ref, h = AUTH) => messages.GET(req('GET', h), params(ref, { threadId: THREAD_ID })),
    downstream: () => getThread,
  },
  {
    // aiConfigured is false, so a resolved course stops at ai_unavailable (503) before any stream starts.
    name: 'messages POST',
    okStatus: 503,
    notFound: 'Course not found',
    run: (ref, h = AUTH) =>
      messages.POST(req('POST', h, { question: 'hi' }), params(ref, { threadId: THREAD_ID })),
    downstream: () => getThread,
  },
  {
    name: 'files/[fileId]/thread POST',
    okStatus: 200,
    notFound: 'Course not found',
    run: (ref, h = AUTH) => fileThread.POST(req('POST', h), params(ref)),
    downstream: () => fileThreadProject,
  },
];

beforeEach(() => vi.clearAllMocks());

async function go(c: Case, ref: string, headers?: Record<string, string>): Promise<Response> {
  const res = await c.run(ref, headers);
  if (!res) throw new Error(`${c.name}: handler returned no response`);
  return res;
}

it('threads answer with the course slug when called by UUID', async () => {
  const res = await threadsRoute.GET(req('GET', AUTH), params(course.id));
  const body = await res.json();
  expect(body[0].courseSlug).toBe(course.slug);
});

describe.each(cases)('$name', (c) => {
  it('course slug resolves and reaches the data layer with the course id', async () => {
    const res = await go(c, course.slug);
    expect(res.status).toBe(c.okStatus);
    expect(c.downstream().mock.calls[0]?.[0]).toBe(course.id);
  });

  it('unknown slug is 404 not_found', async () => {
    const res = await go(c, 'no-such-course');
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe('not_found');
    expect(body.error.message).toBe(c.notFound);
  });

  it('research slug answers exactly like an unknown slug', async () => {
    const unknown = await (await go(c, 'no-such-course')).text();
    const res = await go(c, research.slug);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(unknown);
    expect(c.downstream()).not.toHaveBeenCalled();
  });

  it('research UUID answers exactly like an unknown slug', async () => {
    const unknown = await (await go(c, 'no-such-course')).text();
    vi.clearAllMocks();
    const res = await go(c, research.id);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(unknown);
    expect(c.downstream()).not.toHaveBeenCalled();
  });

  it('course UUID resolves like the slug', async () => {
    const res = await go(c, course.id);
    expect(res.status).toBe(c.okStatus);
    expect(c.downstream().mock.calls[0]?.[0]).toBe(course.id);
  });

  it('upper-case course UUID resolves like the slug', async () => {
    const res = await go(c, course.id.toUpperCase());
    expect(res.status).toBe(c.okStatus);
    expect(c.downstream().mock.calls[0]?.[0]).toBe(course.id);
  });

  it('without a device token: 401 and no project lookup', async () => {
    const res = await go(c, course.slug, {});
    expect(res.status).toBe(401);
    expect(getProjectBySlug).not.toHaveBeenCalled();
    expect(getProjectById).not.toHaveBeenCalled();
  });
});
