import type { TypedIndex } from '@quire/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@/db/schema';

vi.mock('@/lib/graph-layout', async (orig) => {
  const actual = await orig<typeof import('./graph-layout')>();
  return { ...actual, layoutGraph: vi.fn(actual.layoutGraph) };
});
const getCourseIndex = vi.fn();
vi.mock('@/core/indexes/store', () => ({ getCourseIndex: (...a: unknown[]) => getCourseIndex(...a) }));
const docRows: Array<{ id: string }> = [];
const whereArg = vi.fn();
const selectDocs = vi.fn(() => ({
  from: () => ({
    where: (w: unknown) => {
      whereArg(w);
      return Promise.resolve(docRows);
    },
  }),
}));
vi.mock('@/db/client', () => ({ db: { select: () => selectDocs() } }));
// Spies around the real operators, so the test can see which columns the documents query filters on.
const ops = vi.hoisted(() => ({ eq: vi.fn(), inArray: vi.fn() }));
vi.mock('drizzle-orm', async (orig) => {
  const actual = await orig<typeof import('drizzle-orm')>();
  return {
    ...actual,
    eq: (...a: Parameters<typeof actual.eq>) => {
      ops.eq(...a);
      return actual.eq(...a);
    },
    inArray: (...a: Parameters<typeof actual.inArray>) => {
      ops.inArray(...a);
      return actual.inArray(...a);
    },
  };
});
const listSessions = vi.fn(async () => [] as Array<{ id: string; kind: string; number: number }>);
vi.mock('@/lib/sessions', () => ({ listSessions: () => listSessions() }));
const renderMarkdown = vi.fn(async (md: string) => `<p>${md}</p>`);
vi.mock('@/lib/markdown', () => ({ renderMarkdown: (md: string) => renderMarkdown(md) }));

import { documents } from '@/db/schema';
import * as graphLayout from './graph-layout';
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
  docRows.length = 0;
  whereArg.mockClear();
  selectDocs.mockClear();
  ops.eq.mockClear();
  ops.inArray.mockClear();
  listSessions.mockClear();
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
      ['draft', 'hidden', 'hrefs', 'html', 'index', 'key', 'marker', 'revision', 'title', 'units'].sort(),
    );
    expect(view?.revision).toBe(1);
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

describe('duplicate pair edges', () => {
  it('keeps the body of a hidden edge out of the model, even when a visible edge joins the same pair', async () => {
    getCourseIndex.mockImplementation(async () => ({
      ...row(),
      key: 'flow',
      kind: 'graph',
      data: {
        nodes: [
          { id: 'a', label: 'Alpha', unit: 1 },
          { id: 'b', label: 'Beta', unit: 1 },
        ],
        edges: [
          { from: 'a', to: 'b', unit: 3, label: 'late edge', body: 'hidden-edge-body' },
          { from: 'a', to: 'b', unit: 1, label: 'early edge', body: 'visible-edge-body' },
        ],
      },
    }));
    const view = await loadIndexView(project(2), 'flow');
    const text = JSON.stringify(view);
    expect(text).toContain('visible-edge-body');
    expect(text).not.toContain('hidden-edge-body');
    expect(text).not.toContain('late edge');
    expect(Object.values(view?.html ?? {})).toEqual(['<p>visible-edge-body</p>']);
  });
});

describe('graph positions', () => {
  const graphData = () => ({
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1 },
      { id: 'b', label: 'Beta', unit: 2, x: 400, y: 80 },
      { id: 'c', label: 'Gamma', unit: 3 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 2, label: 'ab' },
      { from: 'b', to: 'c', unit: 3, label: 'bc' },
    ],
  });
  const useGraph = (data: unknown) =>
    getCourseIndex.mockImplementation(async () => ({ ...row(), key: 'flow', kind: 'graph', data }));
  const nodesOf = (v: Awaited<ReturnType<typeof loadIndexView>>) =>
    v?.index.kind === 'graph' ? v.index.data.nodes : [];

  beforeEach(() => {
    vi.mocked(graphLayout.layoutGraph).mockClear();
  });

  it('positions every visible node, pins stored coordinates and omits hidden nodes', async () => {
    useGraph(graphData());
    const nodes = nodesOf(await loadIndexView(project(2), 'flow'));
    expect(nodes.map((n) => n.id)).toEqual(['a', 'b']);
    for (const n of nodes) {
      expect(Number.isInteger(n.x)).toBe(true);
      expect(Number.isInteger(n.y)).toBe(true);
    }
    expect(nodes[1]).toMatchObject({ x: 400, y: 80 });
  });

  it('gives the same positions whatever the marker', async () => {
    useGraph(graphData());
    const narrow = nodesOf(await loadIndexView(project(2), 'flow'));
    const wide = nodesOf(await loadIndexView(project(null), 'flow'));
    expect(wide.slice(0, 2)).toEqual(narrow);
  });

  it('runs the layout once per id and revision', async () => {
    useGraph(graphData());
    await loadIndexView(project(2), 'flow');
    await loadIndexView(project(null), 'flow');
    expect(graphLayout.layoutGraph).toHaveBeenCalledTimes(1);
    revision = 2;
    await loadIndexView(project(2), 'flow');
    expect(graphLayout.layoutGraph).toHaveBeenCalledTimes(2);
  });

  it('does not mutate the stored row', async () => {
    const data = graphData();
    const snapshot = structuredClone(data);
    useGraph(data);
    await loadIndexView(project(null), 'flow');
    expect(data).toEqual(snapshot);
  });

  it('does not lay out other kinds', async () => {
    await loadIndexView(project(2), 'lecture-tree');
    expect(graphLayout.layoutGraph).not.toHaveBeenCalled();
  });
});

describe('where-taught links', () => {
  const docId = '11111111-1111-4111-8111-111111111111';
  const withWhere = (where: unknown) => ({
    ...row(),
    data: {
      units: [
        {
          unit: 1,
          title: 'Unit Alpha',
          sections: [{ title: 'S', items: [{ type: 'theorem', title: 'A', body: 'a', where }] }],
        },
        {
          unit: 3,
          title: 'Unit Gamma',
          sections: [
            {
              title: 'S',
              items: [{ type: 'note', title: 'G', body: 'g', where: { kind: 'lecture', number: 3 } }],
            },
          ],
        },
      ],
    },
  });

  it('resolves hrefs for visible entries only and scopes the documents lookup to the project', async () => {
    getCourseIndex.mockImplementation(async () =>
      withWhere({ kind: 'lecture', number: 1, fileId: docId, page: 5 }),
    );
    docRows.push({ id: docId });
    listSessions.mockResolvedValue([
      { id: 'lec-1', kind: 'lecture', number: 1 },
      { id: 'lec-3', kind: 'lecture', number: 3 },
    ]);
    const view = await loadIndexView(project(2), 'lecture-tree');
    expect(view?.hrefs).toEqual({ 't:1:0:0': `/c/c/documents/${docId}?page=5` });
    expect(JSON.stringify(view)).not.toContain('lec-3');
    expect(ops.eq).toHaveBeenCalledWith(documents.projectId, 'proj-1');
    expect(ops.inArray).toHaveBeenCalledWith(documents.id, [docId]);
  });

  it('falls back to the session link when the file is not in this project', async () => {
    getCourseIndex.mockImplementation(async () => withWhere({ kind: 'lecture', number: 1, fileId: docId }));
    listSessions.mockResolvedValue([{ id: 'lec-1', kind: 'lecture', number: 1 }]);
    const view = await loadIndexView(project(2), 'lecture-tree');
    expect(view?.hrefs).toEqual({ 't:1:0:0': '/c/c/lectures/lec-1' });
  });

  it('skips the documents query when no entry names a file', async () => {
    getCourseIndex.mockImplementation(async () => withWhere({ kind: 'lecture', number: 1 }));
    await loadIndexView(project(2), 'lecture-tree');
    expect(selectDocs).not.toHaveBeenCalled();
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
