// The put/get data functions over a mocked course resolver and index store: every error text, the research
// isolation, the draft / null-actor contract, the env-read transport cap and when a page is revalidated.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const COURSE = { id: 'p-course', slug: 'alpha', name: 'Alpha', kind: 'course' };
let marker: number | null = 2;
const resolveCourse = vi.fn(async (ref: string) => (ref === 'alpha' ? COURSE : undefined));
vi.mock('./courses', () => ({ resolveCourse }));
vi.mock('@/lib/projects', () => ({
  projectBase: (p: { slug: string }) => `/courses/${p.slug}`,
  projectMeta: () => ({ learnedThrough: { lecture: marker, recitation: null } }),
}));
vi.mock('@/db/client', () => ({ db: { tag: 'db' } }));
const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath }));
const putCourseIndex = vi.fn();
const getCourseIndex = vi.fn();
const listCourseIndexes = vi.fn();
vi.mock('@/core/indexes/store', () => ({ putCourseIndex, getCourseIndex, listCourseIndexes }));

const { putCourseIndexTool, getCourseIndexTool, IndexToolError } = await import('./course-indexes');

const stored = (over: Record<string, unknown> = {}) => ({
  key: 'map',
  kind: 'cards',
  title: 'Map',
  draft: true,
  revision: 1,
  updatedAt: new Date('2026-01-02T03:04:05.000Z'),
  data: {
    cards: [
      { unit: 1, title: 'A', cue: 'q', body: 'a' },
      { unit: 3, title: 'B', cue: 'q', body: 'a' },
    ],
  },
  ...over,
});
const args = { course: 'alpha', key: 'map', kind: 'cards' as const, title: 'Map', data: { cards: [] } };
const fails = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e) => {
      expect(e).toBeInstanceOf(IndexToolError);
      return (e as Error).message;
    },
  );

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.MCP_INDEX_MAX_BYTES;
  marker = 2;
});

describe('put_course_index', () => {
  it('passes draft: true and a null actor, and reports entries past the marker', async () => {
    putCourseIndex.mockResolvedValue({ status: 'created', index: stored() });
    const r = await putCourseIndexTool({ ...args, revision: undefined });
    expect(putCourseIndex).toHaveBeenCalledWith(
      { tag: 'db' },
      'p-course',
      expect.objectContaining({ draft: true, key: 'map', kind: 'cards' }),
      { login: null },
    );
    expect(r).toMatchObject({
      status: 'created',
      revision: 1,
      draft: true,
      beyondMarker: { lecture: 2, entries: 1 },
    });
    expect(r.next).toContain('get_course_index {course:"alpha", key:"map"}');
    expect(revalidatePath).toHaveBeenCalledWith('/courses/alpha/indexes');
  });

  it('has no beyondMarker when the marker is unset', async () => {
    marker = null;
    putCourseIndex.mockResolvedValue({ status: 'replaced', index: stored({ revision: 2 }) });
    expect((await putCourseIndexTool(args)).beyondMarker).toBeNull();
  });

  it('does not revalidate an unchanged put', async () => {
    putCourseIndex.mockResolvedValue({ status: 'unchanged', index: stored() });
    expect((await putCourseIndexTool(args)).status).toBe('unchanged');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('survives a revalidate outside a request scope', async () => {
    revalidatePath.mockImplementationOnce(() => {
      throw new Error('no store');
    });
    putCourseIndex.mockResolvedValue({ status: 'created', index: stored() });
    await expect(putCourseIndexTool(args)).resolves.toMatchObject({ status: 'created' });
  });

  it('answers an unknown course, and a research ref, with the missing-course text and no store call', async () => {
    const text = 'No course found for "kairos". Call list_courses for the valid slugs.';
    expect(await fails(putCourseIndexTool({ ...args, course: 'kairos' }))).toBe(text);
    expect(await fails(getCourseIndexTool({ course: 'kairos' }))).toBe(text);
    expect(await fails(getCourseIndexTool({ course: 'kairos', key: 'map' }))).toBe(text);
    for (const m of [putCourseIndex, getCourseIndex, listCourseIndexes]) expect(m).not.toHaveBeenCalled();
  });

  it('rejects data over the transport cap, read at call time, before any lookup', async () => {
    process.env.MCP_INDEX_MAX_BYTES = '100';
    const big = { cards: [{ pad: 'x'.repeat(200) }] };
    expect(await fails(putCourseIndexTool({ ...args, data: big }))).toMatch(
      /^data is \d+ KB, over the 0 KB limit for one call \(an MCP transport limit\)\. Split it into several indexes/,
    );
    expect(resolveCourse).not.toHaveBeenCalled();
    process.env.MCP_INDEX_MAX_BYTES = String(600 * 1024);
    putCourseIndex.mockResolvedValue({ status: 'created', index: stored() });
    await expect(putCourseIndexTool({ ...args, data: big })).resolves.toMatchObject({ status: 'created' });
  });

  it('states the 512 KB default cap in KB', async () => {
    const big = { pad: 'x'.repeat(600 * 1024) };
    expect(await fails(putCourseIndexTool({ ...args, data: big }))).toMatch(
      /^data is 600 KB, over the 512 KB limit for one call/,
    );
  });

  it('lists every problem, singular or plural, with the overflow count', async () => {
    putCourseIndex.mockResolvedValueOnce({
      status: 'invalid',
      issues: [{ path: 'relations[2].nodes[0]', message: 'unknown node id "q"' }],
      more: 0,
    });
    expect(await fails(putCourseIndexTool({ ...args, kind: 'relations' }))).toBe(
      'Invalid data for a relations index (1 problem):\n- relations[2].nodes[0]: unknown node id "q"',
    );
    putCourseIndex.mockResolvedValueOnce({
      status: 'invalid',
      issues: [
        { path: 'a', message: 'm1' },
        { path: 'b', message: 'm2' },
      ],
      more: 3,
    });
    expect(await fails(putCourseIndexTool(args))).toBe(
      'Invalid data for a cards index (5 problems):\n- a: m1\n- b: m2\n…and 3 more.',
    );
  });

  it.each([
    ['not-found', 'No index "map" in course "alpha" to replace; omit revision to create it.'],
    [
      'stale',
      'Index "map" changed since you read it. Call get_course_index {course:"alpha", key:"map"} again, keep the student\'s changes, and pass the new revision.',
    ],
    [
      'corrected',
      'Index "map" has the student\'s corrections, so it is not replaced blindly. Call get_course_index {course:"alpha", key:"map"}, keep their changes, and pass its revision.',
    ],
    ['raced', 'Index "map" was created by another call at the same moment; call put_course_index again.'],
  ])('maps the %s conflict to its text', async (reason, message) => {
    putCourseIndex.mockResolvedValue({ status: 'conflict', reason });
    expect(await fails(putCourseIndexTool(args))).toBe(message);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('get_course_index', () => {
  it('returns the full data with the beyond-marker count and no row id', async () => {
    getCourseIndex.mockResolvedValue({ id: 'row-uuid', projectId: 'p-course', ...stored() });
    const r = await getCourseIndexTool({ course: 'alpha', key: 'map' });
    expect(getCourseIndex).toHaveBeenCalledWith({ tag: 'db' }, 'p-course', 'map');
    expect(Object.keys(r)).toEqual([
      'course',
      'key',
      'kind',
      'title',
      'draft',
      'revision',
      'updatedAt',
      'beyondMarker',
      'data',
    ]);
    expect(r).toMatchObject({
      updatedAt: '2026-01-02T03:04:05.000Z',
      beyondMarker: { lecture: 2, entries: 1 },
    });
    expect((r as { data: { cards: unknown[] } }).data.cards).toHaveLength(2);
  });

  it('lists the course indexes without a key', async () => {
    listCourseIndexes.mockResolvedValue([stored()]);
    const r = await getCourseIndexTool({ course: 'alpha' });
    expect(r).toEqual({
      course: { slug: 'alpha', name: 'Alpha' },
      indexes: [
        {
          key: 'map',
          kind: 'cards',
          title: 'Map',
          draft: true,
          revision: 1,
          updatedAt: '2026-01-02T03:04:05.000Z',
        },
      ],
      next: 'Pass key to read one.',
    });
  });

  it('names the existing keys when a key is missing, or says there are none', async () => {
    getCourseIndex.mockResolvedValue(undefined);
    listCourseIndexes.mockResolvedValueOnce([stored({ key: 'a' }), stored({ key: 'b' })]);
    expect(await fails(getCourseIndexTool({ course: 'alpha', key: 'zz' }))).toBe(
      'No index "zz" in course "alpha". Its indexes: "a", "b".',
    );
    listCourseIndexes.mockResolvedValueOnce([]);
    expect(await fails(getCourseIndexTool({ course: 'alpha', key: 'zz' }))).toBe(
      'No index "zz" in course "alpha". It has no indexes yet; create one with put_course_index.',
    );
  });
});
