import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import type { TypedIndex } from '@quire/shared';
import { RecallProvider } from './recall';
import { RelationsView } from './relations-view';

const index: TypedIndex = {
  kind: 'relations',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', sub: 'first', unit: 1, x: 0, y: 0, body: 'alpha-node-body' },
      { id: 'b', label: 'Beta', unit: 1, x: 300, y: 0 },
      { id: 'c', label: 'Gamma', unit: 2, x: 150, y: 300 },
    ],
    relations: [
      { id: 'r1', type: 'proved', unit: 1, nodes: ['a', 'b'], title: 'Alpha implies Beta', why: 'why-one' },
      { id: 'r2', type: 'open', unit: 2, nodes: ['b', 'c'], title: 'Beta versus Gamma', why: 'why-two' },
      {
        id: 'r3',
        type: 'conditional',
        unit: 2,
        nodes: ['a', 'b', 'c'],
        title: 'All three',
        why: 'why-three',
      },
    ],
  },
};
const model: IndexViewModel = {
  key: 'map',
  title: 'Map',
  draft: false,
  revision: 1,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: { 'r:r1': '<p>why-one</p>', 'n:a': '<p>alpha-node-body</p>' },
  hrefs: {},
};
const mount = () =>
  render(
    <RecallProvider>
      <RelationsView view={model} />
    </RecallProvider>,
  );
const stubStorage = (data: Map<string, string>) =>
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => data.get(k) ?? null, setItem: () => {} },
  });
const list = () => within(screen.getByTestId('relation-list'));
const lines = (container: HTMLElement, type?: string) =>
  container.querySelectorAll(type ? `path[data-type="${type}"]` : 'path[data-type]').length;
const filterTo = (name: RegExp) => fireEvent.click(list().getByRole('radio', { name }));

describe('RelationList', () => {
  beforeEach(() => stubStorage(new Map()));

  it('lists every relation with its type chip and title, and counts each type in an LTR span', () => {
    mount();
    expect(list().getAllByRole('listitem')).toHaveLength(3);
    expect(list().getByText('Alpha implies Beta')).toBeTruthy();
    const counts = Object.fromEntries(
      ['all', 'proved', 'open', 'conditional'].map((k) => {
        const el = screen.getByTestId(`count-${k}`);
        expect(el.getAttribute('dir')).toBe('ltr');
        return [k, el.textContent];
      }),
    );
    expect(counts).toEqual({ all: '3', proved: '1', open: '1', conditional: '1' });
  });

  it('narrows the list, the map lines and the badges together', () => {
    const { container } = mount();
    expect(lines(container)).toBe(5);
    filterTo(/^Open/);
    expect(list().getAllByRole('listitem')).toHaveLength(1);
    expect(list().getByText('Beta versus Gamma')).toBeTruthy();
    expect(lines(container)).toBe(1);
    expect(lines(container, 'open')).toBe(1);
    expect(container.querySelectorAll('[data-relation-badge]')).toHaveLength(1);
    // The counts do not change with the filter.
    expect(screen.getByTestId('count-proved').textContent).toBe('1');
    filterTo(/^All/);
    expect(lines(container)).toBe(5);
    expect(container.querySelectorAll('[data-relation-badge]')).toHaveLength(3);
  });

  it('keeps why out of the DOM with recall on, and shows it after Show why', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('why-one');
    fireEvent.click(list().getAllByRole('button', { name: 'Show why' })[0] as HTMLElement);
    expect(list().getByText('why-one')).toBeTruthy();
    expect(container.innerHTML).not.toContain('why-two');
  });

  it('selects the relation on the map when its item is clicked', () => {
    const { container } = mount();
    fireEvent.click(list().getByRole('button', { name: /Beta versus Gamma/ }));
    const panel = within(screen.getByTestId('relation-detail'));
    expect(panel.getByRole('heading', { name: 'Beta versus Gamma' })).toBeTruthy();
    expect(container.querySelector('[data-relation-badge="r2"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('drops a selection that the filter hides', () => {
    mount();
    fireEvent.click(list().getByRole('button', { name: /Beta versus Gamma/ }));
    filterTo(/^Proved/);
    expect(screen.getByText(/Select a node or a relation/)).toBeTruthy();
  });
});
