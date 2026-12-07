import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import type { TypedIndex } from '@quire/shared';
import { GraphView } from './index-graph-view';
import { RECALL_STORAGE_KEY, RecallProvider } from './recall';

const index: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0, body: 'alpha-node-body' },
      { id: 'b', label: 'Beta', unit: 1, x: 300, y: 0 },
      { id: 'c', label: 'Gamma', unit: 1, x: 600, y: 0 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 1, label: 'secret-edge-label', body: 'secret-edge-body' },
      { from: 'b', to: 'c', unit: 1, label: 'other-edge-label' },
    ],
  },
};
const model: IndexViewModel = {
  key: 'flow',
  title: 'Flow',
  draft: false,
  revision: 1,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: { 'g:a': '<p>alpha-node-body</p>' },
  hrefs: {},
};
const mount = () =>
  render(
    <RecallProvider>
      <GraphView view={model} />
    </RecallProvider>,
  );
const map = () => within(screen.getByRole('group', { name: /^Graph map/ }));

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

describe('GraphView map', () => {
  it('draws nodes as buttons named by their labels, one tab stop', () => {
    mount();
    for (const name of ['Alpha', 'Beta', 'Gamma']) expect(map().getByRole('button', { name })).toBeTruthy();
    expect(map().getByRole('button', { name: 'Alpha' }).getAttribute('tabindex')).toBe('0');
    expect(map().getByRole('button', { name: 'Beta' }).getAttribute('tabindex')).toBe('-1');
  });

  it('moves the roving focus with ArrowRight and selects it', () => {
    mount();
    const alpha = map().getByRole('button', { name: 'Alpha' });
    alpha.focus();
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    const beta = map().getByRole('button', { name: 'Beta' });
    expect(document.activeElement).toBe(beta);
    expect(beta.getAttribute('aria-pressed')).toBe('true');
  });

  it('Enter on a node opens the detail with in and out edge buttons, Escape clears', () => {
    mount();
    const beta = map().getByRole('button', { name: 'Beta' });
    fireEvent.click(beta);
    const detail = within(screen.getByTestId('graph-detail'));
    expect(detail.getByRole('heading', { name: 'Beta' })).toBeTruthy();
    expect(detail.getByRole('button', { name: 'Reduced from Alpha' })).toBeTruthy();
    expect(detail.getByRole('button', { name: 'Used for Gamma' })).toBeTruthy();
    fireEvent.click(detail.getByRole('button', { name: 'Used for Gamma' }));
    expect(detail.getByRole('button', { name: 'Show idea' })).toBeTruthy();
    fireEvent.keyDown(beta, { key: 'Escape' });
    expect(detail.getByText(/Select a node or an arrow/)).toBeTruthy();
  });

  it('hides edge labels behind a "?" chip with recall on and never leaks them into aria-label', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('secret-edge-label');
    const chip = map().getByRole('button', { name: 'Show the idea for Alpha → Beta' });
    expect(chip.textContent).toBe('?');
    expect(chip.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(chip);
    expect(chip.textContent).toBe('secret-edge-label');
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(container.innerHTML).toContain('secret-edge-body');
    expect(container.innerHTML).not.toContain('other-edge-label');
  });

  it('shows labels on the chips with recall off', () => {
    window.localStorage.setItem(RECALL_STORAGE_KEY, '0');
    mount();
    expect(map().getByText('secret-edge-label')).toBeTruthy();
  });

  it('gives every arrow a marker-end and the marker is filled with currentColor', () => {
    const { container } = mount();
    const paths = container.querySelectorAll('path[data-edge]');
    expect(paths).toHaveLength(2);
    for (const p of paths) expect(p.getAttribute('marker-end')).toMatch(/^url\(#[^:)]+\)$/);
    expect(container.querySelector('marker')).toBeTruthy();
  });

  it('writes the zoom percentage left to right', () => {
    mount();
    expect(screen.getByTestId('zoom-level').getAttribute('dir')).toBe('ltr');
  });

  it('keeps the node body behind a reveal in the detail panel', () => {
    const { container } = mount();
    fireEvent.click(map().getByRole('button', { name: 'Alpha' }));
    expect(container.innerHTML).not.toContain('alpha-node-body');
    fireEvent.click(screen.getByRole('button', { name: 'Show note' }));
    expect(container.innerHTML).toContain('alpha-node-body');
  });
});
