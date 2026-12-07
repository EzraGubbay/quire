import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import type { TypedIndex } from '@quire/shared';
import { EdgeList } from './edge-list';
import { GraphView } from './index-graph-view';
import { RECALL_STORAGE_KEY, RecallProvider } from './recall';

const index: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0, body: 'alpha-node-body' },
      { id: 'b', label: 'Beta', unit: 1, x: 300, y: 0 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 1, label: 'secret-edge-label', body: 'secret-edge-body' },
      { from: 'a', to: 'b', unit: 1, label: 'second-edge-label' },
    ],
  },
};
const model: IndexViewModel = {
  key: 'flow',
  title: 'Flow',
  draft: false,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: {
    [`e:${JSON.stringify(['a', 'b', 1, 0])}`]: '<p>secret-edge-body</p>',
    'g:a': '<p>alpha-node-body</p>',
  },
  hrefs: {},
};
const mount = (ui = <EdgeList view={model} />) => render(<RecallProvider>{ui}</RecallProvider>);

// A plain in-memory Storage: the jsdom build under test does not always provide one.
beforeEach(() => {
  const data = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    },
  });
});

describe('EdgeList', () => {
  it('keeps edge labels and bodies out of the DOM and attributes until "Show idea"', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('secret-edge-label');
    expect(container.innerHTML).not.toContain('secret-edge-body');
    expect(container.innerHTML).not.toContain('second-edge-label');
    const buttons = screen.getAllByRole('button', { name: 'Show idea' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(container.innerHTML).toContain('secret-edge-label');
    expect(container.innerHTML).toContain('secret-edge-body');
    expect(container.innerHTML).not.toContain('second-edge-label');
  });

  it('writes the arrow as text and names each edge "A to B"', () => {
    mount();
    const rows = screen.getAllByLabelText('Alpha to Beta');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('→')).toBeTruthy();
  });

  it('shows labels straight away with recall off', () => {
    window.localStorage.setItem(RECALL_STORAGE_KEY, '0');
    mount();
    expect(screen.queryByRole('button', { name: 'Show idea' })).toBeNull();
    expect(screen.getByText('secret-edge-label')).toBeTruthy();
    expect(screen.getByText('second-edge-label')).toBeTruthy();
  });
});

describe('GraphView', () => {
  it('lists every node label and hides node bodies behind a reveal', () => {
    const { container } = mount(<GraphView view={model} />);
    const concepts = within(screen.getByRole('list', { name: 'Concepts' }));
    expect(concepts.getByText('Alpha')).toBeTruthy();
    expect(concepts.getByText('Beta')).toBeTruthy();
    expect(container.innerHTML).not.toContain('alpha-node-body');
    fireEvent.click(screen.getByRole('button', { name: 'Show note' }));
    expect(container.innerHTML).toContain('alpha-node-body');
  });
});
