import type { TypedIndex } from '@quire/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cardKey,
  cellKey,
  edgeKey,
  type IndexViewModel,
  indexUnits,
  relationKey,
  relNodeKey,
  treeItemKey,
  treeUnitKey,
} from '@/lib/index-entries';
import { IndexesView } from './indexes-view';

vi.mock('@/app/actions/indexes', () => ({
  acceptIndexDraftAction: vi.fn(),
  editIndexEntryAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
// The editor has its own tests; here it only reports which entry was asked for.
vi.mock('./entry-editor', async () => {
  const { useEdit } = await import('./edit-context');
  return {
    EntryEditorHost: () => {
      const { target } = useEdit();
      return target === null ? null : <div data-testid="open-editor">{target}</div>;
    },
  };
});

const model = (index: TypedIndex): IndexViewModel => ({
  key: 'idx',
  title: 'Things',
  draft: false,
  revision: 1,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: {},
  hrefs: {},
});
const mount = (index: TypedIndex) =>
  render(
    <IndexesView
      base="/c/algo"
      picker={[{ key: 'idx', title: 'Things', draft: false }]}
      view={model(index)}
      slug="algo"
      canEdit
    />,
  );
const editButtons = () => document.querySelectorAll('[data-edit]');
const editOn = () => fireEvent.click(screen.getByTestId('edit-toggle'));
const opened = () => screen.getByTestId('open-editor').textContent;
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

const tree: TypedIndex = {
  kind: 'tree',
  data: {
    units: [
      {
        unit: 1,
        title: 'Unit Alpha',
        sections: [{ title: 'S', items: [{ type: 'note', title: 'Alpha item', body: '' }] }],
      },
    ],
  },
};
const relations: TypedIndex = {
  kind: 'relations',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0 },
      { id: 'b', label: 'Beta', unit: 1, x: 300, y: 0 },
    ],
    relations: [
      { id: 'r1', type: 'proved', unit: 1, nodes: ['a', 'b'], title: 'Alpha implies Beta', why: 'w' },
    ],
  },
};
const graph: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0 },
      { id: 'b', label: 'Beta', unit: 1, x: 300, y: 0 },
    ],
    edges: [{ from: 'a', to: 'b', unit: 1, label: 'secret-edge-label' }],
  },
};
const cards: TypedIndex = {
  kind: 'cards',
  data: { cards: [{ unit: 1, title: 'Alpha card', cue: 'cue', body: 'body' }] },
};
const matrix: TypedIndex = {
  kind: 'matrix',
  data: {
    rows: [{ id: 'a', label: 'Alpha', unit: 1 }],
    cols: [
      { id: 'time', label: 'Time' },
      { id: 'space', label: 'Space' },
    ],
    cells: [{ row: 'a', col: 'time', value: 'v' }],
  },
};

describe('edit buttons', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: { getItem: () => null, setItem: () => {} },
    });
  });

  it('are absent in every view until edit mode is on', () => {
    for (const index of [tree, relations, graph, cards, matrix]) {
      const { unmount } = mount(index);
      expect(editButtons()).toHaveLength(0);
      unmount();
    }
  });

  it('are absent when editing is not available, even for a view in edit-ready shape', () => {
    render(
      <IndexesView
        base="/c/algo"
        picker={[{ key: 'idx', title: 'Things', draft: false }]}
        view={model(cards)}
        slug="algo"
        canEdit={false}
      />,
    );
    expect(screen.queryByTestId('edit-toggle')).toBeNull();
    expect(editButtons()).toHaveLength(0);
  });

  it('open the index title, a tree unit and a tree item', () => {
    mount(tree);
    editOn();
    press('Edit index title');
    expect(opened()).toBe('title');
    press('Edit unit Unit Alpha');
    expect(opened()).toBe(treeUnitKey(1));
    press('Edit Alpha item');
    expect(opened()).toBe(treeItemKey(1, 0, 0));
  });

  it('open a relation node and a relation from the detail panel', () => {
    mount(relations);
    editOn();
    fireEvent.click(screen.getByRole('button', { name: /^Alpha/ }));
    press('Edit Alpha');
    expect(opened()).toBe(relNodeKey('a'));
    fireEvent.click(
      within(screen.getByTestId('relation-detail')).getByRole('button', { name: /Alpha implies Beta/ }),
    );
    press('Edit Alpha implies Beta');
    expect(opened()).toBe(relationKey('r1'));
  });

  it('open a graph node from the detail panel and a connection from the edge list, without naming its label', () => {
    mount(graph);
    editOn();
    fireEvent.click(
      within(screen.getByRole('group', { name: /^Graph map/ })).getByRole('button', { name: 'Alpha' }),
    );
    press('Edit Alpha');
    expect(opened()).toBe('g:a');
    const edit = screen.getByRole('button', { name: 'Edit connection Alpha to Beta' });
    expect(edit.getAttribute('aria-label')).not.toContain('secret-edge-label');
    fireEvent.click(edit);
    expect(opened()).toBe(edgeKey('a', 'b', 1, 0));
  });

  it('open a card', () => {
    mount(cards);
    editOn();
    press('Edit Alpha card');
    expect(opened()).toBe(cardKey(1, 0));
  });

  it('open a matrix row, a column, a cell and an empty cell for creation', () => {
    mount(matrix);
    editOn();
    press('Edit row Alpha');
    expect(opened()).toBe('m:a');
    press('Edit column Time');
    expect(opened()).toBe('k:time');
    const cells = screen.getAllByRole('gridcell');
    fireEvent.click(cells[0] as HTMLElement);
    press('Edit cell Alpha × Time');
    expect(opened()).toBe(cellKey('a', 'time'));
    fireEvent.click(cells[1] as HTMLElement);
    press('Edit cell Alpha × Space');
    expect(opened()).toBe(cellKey('a', 'space'));
  });
});
