import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import type { TypedIndex } from '@quire/shared';
import { RECALL_STORAGE_KEY, RecallProvider } from './recall';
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
const node = (name: RegExp) => screen.getByRole('button', { name });

describe('RelationsView', () => {
  beforeEach(() => stubStorage(new Map()));

  it('names the map and renders nodes as buttons named by their label, with a roving tab stop', () => {
    mount();
    expect(screen.getByRole('group', { name: 'Relation map, 3 nodes, 3 relations' })).toBeTruthy();
    expect(node(/^Alpha/).getAttribute('tabindex')).toBe('0');
    expect(node(/^Beta/).getAttribute('tabindex')).toBe('-1');
    expect(node(/^Gamma/).getAttribute('tabindex')).toBe('-1');
  });

  it('moves focus and selection with ArrowRight and opens the detail panel on Enter-style activation', () => {
    mount();
    const alpha = node(/^Alpha/);
    alpha.focus();
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    const beta = node(/^Beta/);
    expect(document.activeElement).toBe(beta);
    expect(beta.getAttribute('aria-pressed')).toBe('true');
    expect(beta.getAttribute('tabindex')).toBe('0');
    expect(alpha.getAttribute('tabindex')).toBe('-1');
    const panel = screen.getByTestId('relation-detail');
    expect(within(panel).getByRole('heading', { name: 'Beta' })).toBeTruthy();
    // The node's relations are buttons; one opens the relation.
    fireEvent.click(within(panel).getByRole('button', { name: /Alpha implies Beta/ }));
    expect(within(panel).getByRole('heading', { name: 'Alpha implies Beta' })).toBeTruthy();
    expect(within(panel).getByText('Proved')).toBeTruthy();
  });

  it('keeps node body and relation why out of the DOM with recall on, until shown', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('why-one');
    expect(container.innerHTML).not.toContain('alpha-node-body');
    fireEvent.click(node(/^Alpha/));
    expect(container.innerHTML).not.toContain('alpha-node-body');
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByText('alpha-node-body')).toBeTruthy();
    fireEvent.click(
      within(screen.getByTestId('relation-detail')).getByRole('button', { name: /Alpha implies Beta/ }),
    );
    expect(container.innerHTML).not.toContain('why-one');
    // The list item for the relation shares the reveal state, so open it from the detail panel.
    fireEvent.click(within(screen.getByTestId('relation-detail')).getByRole('button', { name: 'Show why' }));
    expect(within(screen.getByTestId('relation-detail')).getByText('why-one')).toBeTruthy();
  });

  it('shows answers directly with recall off', () => {
    stubStorage(new Map([[RECALL_STORAGE_KEY, '0']]));
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Proved relation: Alpha implies Beta' }));
    expect(within(screen.getByTestId('relation-detail')).getByText('why-one')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show why' })).toBeNull();
  });

  it('labels each badge with the type text and the title, never the why', () => {
    const { container } = mount();
    const badges = [...container.querySelectorAll<HTMLElement>('[data-relation-badge]')];
    expect(badges.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Proved relation: Alpha implies Beta',
      'Open relation: Beta versus Gamma',
      'If … then relation: All three',
    ]);
    for (const b of badges) {
      expect(b.getAttribute('tabindex')).toBe('-1');
      expect(b.getAttribute('aria-label')).not.toMatch(/why-/);
    }
    for (const el of container.querySelectorAll('[aria-label]'))
      expect(el.getAttribute('aria-label')).not.toMatch(/why-/);
  });

  it('draws each line with a data-type and a class that differs per type', () => {
    const { container } = mount();
    const classOf = (type: string) =>
      container.querySelector(`path[data-type="${type}"]`)?.getAttribute('class') ?? '';
    const classes = new Set(['proved', 'open', 'conditional'].map(classOf));
    expect(classes.size).toBe(3);
    expect(container.querySelectorAll('path[data-type]').length).toBe(1 + 1 + 3);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('clears the selection with Escape', () => {
    mount();
    const alpha = node(/^Alpha/);
    fireEvent.click(alpha);
    expect(alpha.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(alpha, { key: 'Escape' });
    expect(alpha.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText(/Select a node or a relation/)).toBeTruthy();
  });

  it('zooms with the buttons and shows the percentage', () => {
    mount();
    const level = () => Number.parseInt(screen.getByTestId('zoom-level').textContent ?? '', 10);
    const before = level();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(level()).toBeGreaterThan(before);
    fireEvent.keyDown(node(/^Alpha/), { key: '0' });
  });
});
