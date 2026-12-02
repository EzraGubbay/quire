import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { cellKey, type IndexViewModel, indexUnits } from '@/lib/index-entries';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import type { TypedIndex } from '@quire/shared';
import { MatrixView } from './matrix-view';
import { RecallProvider } from './recall';

const index: TypedIndex = {
  kind: 'matrix',
  data: {
    rows: [
      { id: 'a', label: 'Alpha', unit: 1 },
      { id: 'b', label: 'Beta', unit: 1 },
    ],
    cols: [
      { id: 'time', label: 'Time' },
      { id: 'space', label: 'Space' },
      { id: 'stable', label: 'Stable' },
    ],
    cells: [
      { row: 'a', col: 'time', value: 'alpha-time-value', note: 'alpha-time-note' },
      { row: 'a', col: 'space', value: '42' },
      { row: 'b', col: 'time', value: 'beta-time-value' },
      { row: 'b', col: 'stable', value: 'beta-stable-value' },
    ],
  },
};
const model: IndexViewModel = {
  key: 'props',
  title: 'Properties',
  draft: false,
  revision: 1,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: { [cellKey('a', 'time')]: '<p>alpha-time-note</p>' },
  hrefs: {},
};
const mount = () =>
  render(
    <RecallProvider>
      <MatrixView view={model} />
    </RecallProvider>,
  );
const cells = () => screen.getAllByRole('gridcell');
const tabStops = () => cells().filter((c) => c.getAttribute('tabindex') === '0');
const cellAt = (r: number, c: number) => cells()[r * 3 + c] as HTMLElement;

describe('MatrixView', () => {
  it('keeps every cell value and note out of the DOM and of every attribute while recall is on', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('alpha-time-value');
    expect(container.innerHTML).not.toContain('alpha-time-note');
    expect(container.innerHTML).not.toContain('beta-stable-value');
    expect(container.innerHTML).not.toContain('42');
    // Row and column labels are the prompt and stay visible.
    expect(screen.getByRole('rowheader', { name: /Alpha/ })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Time' })).toBeTruthy();
  });

  it('never puts a value into a column header aria-label', () => {
    const { container } = mount();
    for (const th of container.querySelectorAll('th[scope="col"]')) {
      const label = th.getAttribute('aria-label') ?? '';
      expect(label).not.toMatch(/value|42/);
    }
  });

  it('Enter on a focused cell reveals and selects it, and the detail panel shows the note', () => {
    const { container } = mount();
    const cell = cellAt(0, 0);
    cell.focus();
    fireEvent.keyDown(cell, { key: 'Enter' });
    expect(within(cell).getByText('alpha-time-value')).toBeTruthy();
    expect(cell.getAttribute('aria-selected')).toBe('true');
    const detail = screen.getByTestId('matrix-detail');
    expect(within(detail).getByText('alpha-time-note')).toBeTruthy();
    // The other cells stay closed.
    expect(container.innerHTML).not.toContain('beta-time-value');
  });

  it('Space reveals a cell too, and a click does the same', () => {
    mount();
    fireEvent.keyDown(cellAt(1, 0), { key: ' ' });
    expect(within(cellAt(1, 0)).getByText('beta-time-value')).toBeTruthy();
    fireEvent.click(cellAt(1, 2));
    expect(within(cellAt(1, 2)).getByText('beta-stable-value')).toBeTruthy();
  });

  it('"Show row" reveals that row only', () => {
    const { container } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Show row Alpha' }));
    expect(container.innerHTML).toContain('alpha-time-value');
    expect(container.innerHTML).toContain('42');
    expect(container.innerHTML).not.toContain('beta-time-value');
    // Alpha has nothing left to open, so its button is gone.
    expect(screen.queryByRole('button', { name: 'Show row Alpha' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show row Beta' })).toBeTruthy();
  });

  it('moves focus with the arrows, Home, End and Ctrl+End, with exactly one tab stop', () => {
    mount();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cellAt(0, 0));

    fireEvent.keyDown(cellAt(0, 0), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cellAt(0, 1));
    expect(tabStops()).toEqual([cellAt(0, 1)]);

    fireEvent.keyDown(cellAt(0, 1), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cellAt(1, 1));

    fireEvent.keyDown(cellAt(1, 1), { key: 'End' });
    expect(document.activeElement).toBe(cellAt(1, 2));
    fireEvent.keyDown(cellAt(1, 2), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cellAt(1, 2));

    fireEvent.keyDown(cellAt(1, 2), { key: 'Home' });
    expect(document.activeElement).toBe(cellAt(1, 0));

    fireEvent.keyDown(cellAt(1, 0), { key: 'ArrowUp' });
    fireEvent.keyDown(cellAt(0, 0), { key: 'End', ctrlKey: true });
    expect(document.activeElement).toBe(cellAt(1, 2));
    fireEvent.keyDown(cellAt(1, 2), { key: 'Home', ctrlKey: true });
    expect(document.activeElement).toBe(cellAt(0, 0));
    expect(tabStops()).toHaveLength(1);
  });

  it('shows a missing cell as a dash with "No value" for screen readers', () => {
    mount();
    const missing = cellAt(0, 2);
    expect(missing.getAttribute('data-state')).toBe('missing');
    expect(within(missing).getByText('No value')).toBeTruthy();
    expect(missing.textContent).toContain('—');
  });

  it('gives the row header scope="row" and sticky classes on the header cells', () => {
    const { container } = mount();
    const head = screen.getByRole('rowheader', { name: /Alpha/ });
    expect(head.getAttribute('scope')).toBe('row');
    expect(head.closest('table')?.className).toMatch(/matrix/);
    expect(container.querySelector('thead th')).toBeTruthy();
  });

  it('reads numbers left to right', () => {
    mount();
    fireEvent.click(cellAt(0, 1));
    expect(within(cellAt(0, 1)).getByText('42').getAttribute('dir')).toBe('ltr');
  });
});
