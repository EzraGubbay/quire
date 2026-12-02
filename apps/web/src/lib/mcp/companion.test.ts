// The put/get logic over a mocked data layer: lookups, the section's error texts, output shape and logging.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const project = { id: 'p1', slug: 'algo', name: 'Algorithms', kind: 'course' };
const SID = 's1';
const FILE = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';

const resolveCourse = vi.fn(async (ref: string) => (ref === 'algo' ? project : undefined));
vi.mock('./courses', () => ({ resolveCourse }));
const listSessions = vi.fn();
vi.mock('@/lib/sessions', () => ({
  listSessions,
  SESSION_LABEL: {
    lecture: { one: 'Lecture', many: 'Lectures' },
    recitation: { one: 'Recitation', many: 'Recitations' },
  },
}));
vi.mock('@/lib/projects', () => ({ projectBase: (p: { slug: string }) => `/c/${p.slug}` }));
const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath }));
const getCompanion = vi.fn();
const putCompanion = vi.fn();
const documentTitles = vi.fn(async () => new Map<string, string>([[FILE, 'Summary']]));
vi.mock('@/lib/session-companions', () => ({
  CompanionInputError: class CompanionInputError extends Error {},
  getCompanion,
  putCompanion,
  documentTitles,
}));

const { getSessionCompanion, putSessionCompanion, CompanionToolError } = await import('./companion');
const { CompanionInputError } = await import('@/lib/session-companions');

const lecture = { id: SID, kind: 'lecture', number: 1, title: 'Intro' };
const base = { course: 'algo', session: { kind: 'lecture', number: 1 } } as const;
const row = (over: Record<string, unknown> = {}) => ({
  sessionId: SID,
  recordingUrl: 'https://video.example.com/l1',
  preQuestions: [
    { q: 'Why?', prediction: true, answer: 'Because' },
    { q: 'How?', prediction: false },
  ],
  chapters: [
    {
      start: 0,
      end: 60,
      label: 'recap',
      action: 'skip',
      summary: 'Recap',
      refs: [{ fileId: FILE, page: 3 }],
    },
    { start: 60, end: 120, label: 'proof', action: '2x', summary: 'Proof' },
  ],
  marks: [
    { id: 'm1', t: 75, note: 'why', cleared: false },
    { id: 'm2', t: 80, cleared: true },
  ],
  actorLogin: null,
  updatedAt: new Date('2026-01-02T03:04:05Z'),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  listSessions.mockResolvedValue([lecture]);
  getCompanion.mockResolvedValue(undefined);
  putCompanion.mockResolvedValue({ row: row(), changed: ['chapters'], answersDropped: 0 });
});

describe('lookups', () => {
  it('refuses an unknown course, and never queries sessions', async () => {
    await expect(getSessionCompanion({ ...base, course: 'nope' })).rejects.toThrow(
      'No course found for "nope". Call list_courses for the valid slugs.',
    );
    expect(listSessions).not.toHaveBeenCalled();
  });
  it('refuses a research project exactly like an unknown course', async () => {
    resolveCourse.mockResolvedValueOnce({ ...project, kind: 'research' });
    await expect(putSessionCompanion({ ...base, course: 'kairos', recordingUrl: null })).rejects.toThrow(
      'No course found for "kairos". Call list_courses for the valid slugs.',
    );
    expect(listSessions).not.toHaveBeenCalled();
    expect(putCompanion).not.toHaveBeenCalled();
  });
  it('refuses a missing session', async () => {
    listSessions.mockResolvedValue([]);
    await expect(getSessionCompanion({ ...base, session: { kind: 'lecture', number: 9 } })).rejects.toThrow(
      'No lecture 9 in course "algo". Create it in Quire first; list_course_files shows the existing ones.',
    );
  });
  it('filters by number and refuses duplicates without writing', async () => {
    listSessions.mockResolvedValue([
      { ...lecture, id: 'a', kind: 'recitation', number: 1 },
      { ...lecture, id: 'b', kind: 'recitation', number: 1 },
      { ...lecture, id: 'c', kind: 'recitation', number: 2 },
    ]);
    const args = { course: 'algo', session: { kind: 'recitation', number: 1 } } as const;
    const msg =
      'Course "algo" has 2 recitations numbered 1. Fix the duplicate with the session check in the course settings, then call again.';
    await expect(getSessionCompanion(args)).rejects.toThrow(msg);
    await expect(putSessionCompanion({ ...args, recordingUrl: null })).rejects.toThrow(msg);
    expect(putCompanion).not.toHaveBeenCalled();
  });
  it('picks the one session with that number', async () => {
    listSessions.mockResolvedValue([{ ...lecture, id: 'x', number: 2 }, lecture]);
    await getSessionCompanion(base);
    expect(getCompanion).toHaveBeenCalledWith(SID);
  });
});

describe('get output', () => {
  it('has a stable key order and drops mark ids', async () => {
    getCompanion.mockResolvedValue(row());
    const out = await getSessionCompanion(base);
    expect(Object.keys(out)).toEqual([
      'course',
      'session',
      'recordingUrl',
      'preQuestions',
      'chapters',
      'marks',
      'updatedAt',
      'next',
    ]);
    expect(out.marks).toEqual([
      { t: 75, note: 'why', cleared: false },
      { t: 80, note: null, cleared: true },
    ]);
    expect(out.preQuestions).toEqual([
      { n: 1, q: 'Why?', prediction: true, answer: 'Because' },
      { n: 2, q: 'How?', prediction: false, answer: null },
    ]);
    expect(out.chapters[0]?.refs).toEqual([{ fileId: FILE, page: 3 }]);
    expect(out.chapters[1]).not.toHaveProperty('refs');
    expect(out.updatedAt).toBe('2026-01-02T03:04:05.000Z');
    expect(out.next).toBe('It shows on the Lecture 1 page in Quire.');
  });
  it('reports empty state when there is no row', async () => {
    const out = await getSessionCompanion(base);
    expect(out).toMatchObject({
      recordingUrl: null,
      preQuestions: [],
      chapters: [],
      marks: [],
      updatedAt: null,
    });
    expect(out.next).toBe('Nothing attached yet; draft one with put_session_companion.');
  });
});

describe('put', () => {
  it('refuses an empty call before touching the data layer', async () => {
    await expect(putSessionCompanion(base)).rejects.toThrow(
      'Nothing to change: pass recordingUrl, preQuestions or chapters (null removes one).',
    );
    expect(putCompanion).not.toHaveBeenCalled();
  });
  it('passes only the given fields, with a null actor, and adds changed and next', async () => {
    const out = await putSessionCompanion({ ...base, recordingUrl: null });
    expect(putCompanion).toHaveBeenCalledWith(SID, { recordingUrl: null }, null);
    expect(Object.keys(out).slice(-2)).toEqual(['changed', 'next']);
    expect(out).not.toHaveProperty('notice');
    expect(revalidatePath).toHaveBeenCalledWith(`/c/algo/lectures/${SID}`);
  });
  it('adds a notice only when answers were dropped', async () => {
    putCompanion.mockResolvedValue({ row: row(), changed: ['preQuestions'], answersDropped: 2 });
    const out = await putSessionCompanion({ ...base, preQuestions: [] });
    expect(out.notice).toBe('2 answers were dropped because their questions changed.');
    expect(Object.keys(out).slice(-3)).toEqual(['changed', 'notice', 'next']);
  });
  it('refuses a ref that is not a file of this course, with no write', async () => {
    const chapter = { start: 750, end: 900, label: 'proof', action: 'skip', summary: 's' } as const;
    await expect(
      putSessionCompanion({ ...base, chapters: [{ ...chapter, refs: [{ fileId: OTHER, page: 1 }] }] }),
    ).rejects.toThrow(
      `chapter at 12:30: ${OTHER} is not a file of course "algo". Use fileIds from list_course_files.`,
    );
    expect(putCompanion).not.toHaveBeenCalled();
  });
  it('leaves a malformed fileId for the schema to refuse', async () => {
    const chapter = { start: 0, end: 9, label: 'recap', action: 'skip', summary: 's' } as const;
    putCompanion.mockRejectedValue(
      new CompanionInputError(
        'chapters[0].refs[0].fileId: refs fileId must be a fileId from list_course_files',
      ),
    );
    await expect(
      putSessionCompanion({ ...base, chapters: [{ ...chapter, refs: [{ fileId: 'nope', page: 1 }] }] }),
    ).rejects.toThrow('chapters[0].refs[0].fileId: refs fileId must be a fileId from list_course_files');
    expect(documentTitles).not.toHaveBeenCalled();
  });
  it('passes validation text through, without a doubled recordingUrl prefix', async () => {
    putCompanion.mockRejectedValue(
      new CompanionInputError(
        'recordingUrl: recordingUrl must be an https:// link, without a user name or password',
      ),
    );
    await expect(
      putSessionCompanion({ ...base, recordingUrl: 'http://x.example/a?token=secret' }),
    ).rejects.toThrow(/^recordingUrl must be an https:\/\/ link, without a user name or password$/);
  });
});

describe('internal errors', () => {
  it('log only the error name and answer with the generic text', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    class DbBoom extends Error {
      override name = 'DbBoom';
    }
    putCompanion.mockRejectedValue(new DbBoom('secret answer text https://private.example/x'));
    const err = await putSessionCompanion({ ...base, recordingUrl: null }).catch((e) => e);
    expect(err).toBeInstanceOf(CompanionToolError);
    expect(err.message).toBe('The session companion tool failed on the server.');
    expect(spy).toHaveBeenCalledWith('[mcp companion]', 'DbBoom');
    spy.mockRestore();
  });
});
