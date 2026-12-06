// list_courses carries each course's learned-through marker (MCP only); the mobile loader must not forward it.
import { describe, expect, it, vi } from 'vitest';

const course = (slug: string, learned: unknown) => ({
  id: `id-${slug}`,
  slug,
  name: slug,
  kind: 'course',
  status: 'active',
  meta: { learnedThrough: learned },
});
const projects = [
  course('a', { lecture: 3, recitation: null }),
  course('b', { lecture: null, recitation: null }),
];

vi.mock('@/lib/projects', () => ({
  listProjects: async () => projects,
  getProjectById: async () => undefined,
  getProjectBySlug: async () => undefined,
  projectMeta: (p: { meta: { learnedThrough: unknown } }) => ({
    code: 'C',
    semester: 'S',
    type: 'mixed',
    learnedThrough: p.meta.learnedThrough,
  }),
}));
vi.mock('@/lib/documents', () => ({ countDocuments: async () => 2 }));

describe('learnedThrough in course listings', () => {
  it('list_courses data includes the marker per course, nulls when unset', async () => {
    const { listCourses } = await import('./courses');
    const list = await listCourses();
    expect(list.map((c) => c.learnedThrough)).toEqual([
      { lecture: 3, recitation: null },
      { lecture: null, recitation: null },
    ]);
    expect(Object.keys(list[0] ?? {})).toEqual([
      'slug',
      'id',
      'name',
      'code',
      'semester',
      'type',
      'fileCount',
      'learnedThrough',
      'quickTests',
    ]);
  });

  it('list_courses data carries the effective quick-test settings (the defaults for a mixed course)', async () => {
    const { listCourses } = await import('./courses');
    const list = await listCourses();
    expect(list[0]?.quickTests).toEqual({ classifyFormat: 'true-false-reason', gradingMode: 'in-app' });
  });

  it('the mobile loader omits it, keeping the mobile contract unchanged', async () => {
    const { loadCourses } = await import('@/lib/mobile/courses');
    const list = await loadCourses();
    expect(list).toHaveLength(2);
    for (const c of list) {
      expect(c).not.toHaveProperty('learnedThrough');
      expect(c).not.toHaveProperty('quickTests');
    }
  });
});
