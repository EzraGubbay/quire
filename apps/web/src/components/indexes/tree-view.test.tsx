import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import type { TypedIndex } from '@quire/shared';
import { RECALL_STORAGE_KEY, RecallProvider } from './recall';
import { TreeView } from './tree-view';

const index: TypedIndex = {
  kind: 'tree',
  data: {
    units: [
      {
        unit: 1,
        title: 'Unit Alpha',
        sections: [
          {
            title: 'Basics',
            items: [
              {
                type: 'theorem',
                title: 'Alpha theorem',
                body: 'alpha-answer',
                where: { kind: 'lecture', number: 1 },
              },
              { type: 'definition', title: 'Alpha definition', body: 'alpha-def-answer' },
            ],
          },
        ],
      },
      {
        // Hebrew letters only, no direction controls.
        unit: 2,
        title: 'יחידה בית',
        sections: [{ title: 'Basics', items: [{ type: 'lemma', title: 'Beta lemma', body: 'beta-answer' }] }],
      },
    ],
  },
};
const model: IndexViewModel = {
  key: 'lecture-tree',
  title: 'Lecture tree',
  draft: false,
  revision: 1,
  index,
  marker: null,
  hidden: 0,
  units: indexUnits(index),
  html: {
    't:1:0:0': '<p>alpha-answer</p>',
    't:1:0:1': '<p>alpha-def-answer</p>',
    't:2:0:0': '<p>beta-answer</p>',
  },
  hrefs: { 't:1:0:0': '/c/algo/lectures/abc' },
};
const mount = () =>
  render(
    <RecallProvider>
      <TreeView view={model} />
    </RecallProvider>,
  );

const stubStorage = (data: Map<string, string>) =>
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => data.get(k) ?? null, setItem: () => {} },
  });

describe('TreeView', () => {
  beforeEach(() => stubStorage(new Map()));

  it('keeps every answer out of the DOM with recall on, and a click on the item header opens it', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('alpha-answer');
    expect(container.innerHTML).not.toContain('beta-answer');
    const head = screen.getByRole('button', { name: /Alpha theorem/ });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(head);
    expect(screen.getByText('alpha-answer')).toBeTruthy();
    expect(container.innerHTML).not.toContain('alpha-def-answer');
    expect(head.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows every answer with recall off', () => {
    stubStorage(new Map([[RECALL_STORAGE_KEY, '0']]));
    const { container } = mount();
    expect(container.innerHTML).toContain('alpha-answer');
    expect(container.innerHTML).toContain('beta-answer');
    expect(screen.queryByRole('button', { name: /Alpha theorem/ })).toBeNull();
  });

  it('shows the item type as text and links the where label outside the disclosure button', () => {
    mount();
    expect(screen.getByText('Theorem')).toBeTruthy();
    const link = screen.getByRole('link', { name: /Lecture 1/ });
    expect(link.getAttribute('href')).toBe('/c/algo/lectures/abc');
    expect(link.closest('button')).toBeNull();
  });

  it('opens only the latest unit at first, and expand all and collapse all work', () => {
    const { container } = mount();
    const details = () => [...container.querySelectorAll('details')].map((d) => d.open);
    expect(details()).toEqual([false, true]);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(details()).toEqual([true, true]);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(details()).toEqual([false, false]);
  });

  it('moves focus with ArrowDown, ArrowUp, Home and End', () => {
    const { container } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    const nav = [...container.querySelectorAll<HTMLElement>('[data-nav]')];
    // two summaries and three item buttons
    expect(nav).toHaveLength(5);
    nav[0]?.focus();
    fireEvent.keyDown(nav[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nav[1]);
    fireEvent.keyDown(nav[1] as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nav[0]);
    fireEvent.keyDown(nav[0] as HTMLElement, { key: 'End' });
    expect(document.activeElement).toBe(nav[4]);
    fireEvent.keyDown(nav[4] as HTMLElement, { key: 'Home' });
    expect(document.activeElement).toBe(nav[0]);
  });

  it('skips items inside a collapsed unit when moving focus', () => {
    const { container } = mount();
    const summaries = container.querySelectorAll<HTMLElement>('summary');
    (summaries[0] as HTMLElement).focus();
    // unit 1 is collapsed, so ArrowDown goes straight to unit 2's summary
    fireEvent.keyDown(summaries[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(summaries[1]);
  });

  it('gives a Hebrew unit title dir=auto and puts the unit number in an LTR span', () => {
    const { container } = mount();
    expect(screen.getByText('יחידה בית').getAttribute('dir')).toBe('auto');
    const summary = container.querySelectorAll('summary')[1] as HTMLElement;
    expect(summary.querySelector('[dir="ltr"]')?.textContent).toBe('2');
  });
});
