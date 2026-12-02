import type { TypedIndex } from '@quire/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@/db/schema';

const getCourseIndex = vi.fn();
vi.mock('@/core/indexes/store', () => ({ getCourseIndex: (...a: unknown[]) => getCourseIndex(...a) }));
vi.mock('@/db/client', () => ({ db: {} }));
const renderMarkdown = vi.fn(async (md: string) => `<p>${md}</p>`);
vi.mock('@/lib/markdown', () => ({ renderMarkdown: (md: string) => renderMarkdown(md) }));

import { loadIndexView, renderAll } from './index-view';

const data = {
  units: [
    {
      unit: 1,
      title: 'Unit Alpha',
      sections: [{ title: 'S', items: [{ type: 'theorem', title: 'Alpha item', body: 'alpha-body' }] }],
    },
    {
      unit: 2,
      title: 'Unit Beta',
      sections: [{ title: 'S', items: [{ type: 'lemma', title: 'Beta item', body: 'beta-body' }] }],
    },
    {
      unit: 3,
      title: 'Unit Gamma',
      sections: [
        {
          title: 'S',
          items: [
            { type: 'note', title: 'Gamma item', body: 'gamma-hidden-body' },
            { type: 'note', title: 'Empty item', body: '' },
          ],
        },
      ],
    },
  ],
};
let revision = 1;
let rowId = 0; // the render cache is module-level, so each test gets its own index id
const row = () => ({
  id: `row-id-${rowId}`,
  projectId: 'proj-1',
  key: 'lecture-tree',
  kind: 'tree',
  title: 'Lecture tree',
  data,
  draft: true,
  revision,
  actorLogin: 'someone',
  createdAt: new Date(),
  updatedAt: new Date(),
});
const project = (lecture: number | null) =>
  ({
    id: 'proj-1',
    kind: 'course',
    slug: 'c',
    meta: { learnedThrough: { lecture, recitation: null } },
  }) as unknown as Project;

beforeEach(() => {
  revision = 1;
  rowId++;
  getCourseIndex.mockReset();
  getCourseIndex.mockImplementation(async () => row());
  renderMarkdown.mockClear();
});

describe('loadIndexView', () => {
  it('keeps everything past the marker out of the model', async () => {
    const view = await loadIndexView(project(2), 'lecture-tree');
    expect(view).not.toBeNull();
    expect(view?.hidden).toBe(1);
    expect(view?.units).toEqual([1, 2]);
    const text = JSON.stringify(view);
    expect(text).toContain('beta-body');
    expect(text).not.toContain('gamma-hidden-body');
    expect(text).not.toContain('Unit Gamma');
    expect(Object.keys(view?.html ?? {})).toEqual(['t:1:0:0', 't:2:0:0']);
  });

  it('shows everything when the marker is unset', async () => {
    const view = await loadIndexView(project(null), 'lecture-tree');
    expect(view?.hidden).toBe(0);
    expect(view?.units).toEqual([1, 2, 3]);
    expect(JSON.stringify(view)).toContain('gamma-hidden-body');
  });

  it('exposes no row fields', async () => {
    const view = await loadIndexView(project(2), 'lecture-tree');
    expect(Object.keys(view ?? {}).sort()).toEqual(
      ['draft', 'hidden', 'hrefs', 'html', 'index', 'key', 'marker', 'title', 'units'].sort(),
    );
    const text = JSON.stringify(view);
    for (const leak of ['actorLogin', 'projectId', 'row-id-', 'proj-1', 'someone', 'createdAt'])
      expect(text).not.toContain(leak);
  });

  it('renders once per id and revision across markers, again after a bump, and skips empty fields', async () => {
    await loadIndexView(project(2), 'lecture-tree');
    // three non-empty bodies (the hidden one included), the empty one skipped
    expect(renderMarkdown).toHaveBeenCalledTimes(3);
    await loadIndexView(project(1), 'lecture-tree');
    expect(renderMarkdown).toHaveBeenCalledTimes(3);
    revision = 2;
    await loadIndexView(project(1), 'lecture-tree');
    expect(renderMarkdown).toHaveBeenCalledTimes(6);
  });

  it('returns null for an unknown key', async () => {
    getCourseIndex.mockResolvedValueOnce(undefined);
    expect(await loadIndexView(project(null), 'nope')).toBeNull();
  });

  it('documents what the renderer does with a javascript: link (shared behaviour, not changed here)', async () => {
    const { renderMarkdown: real } = await vi.importActual<typeof import('@/lib/markdown')>('@/lib/markdown');
    // Notes and documents share this renderer, so L7 leaves it alone. If it starts stripping the scheme, flip this.
    expect(await real('[x](javascript:alert(1))')).toBe(
      '<p dir="auto"><a href="javascript:alert(1)">x</a></p>',
    );
  });
});

describe('renderAll', () => {
  it('evicts the oldest entry beyond the cap', async () => {
    const cache = new Map<string, Record<string, string>>();
    const idx = { kind: 'tree', data } as TypedIndex;
    const render = async (m: string) => m;
    for (let i = 0; i < 34; i++) await renderAll(`id${i}`, 1, idx, render, cache);
    expect(cache.size).toBe(32);
    expect(cache.has('id0:1')).toBe(false);
    expect(cache.has('id33:1')).toBe(true);
  });
});
