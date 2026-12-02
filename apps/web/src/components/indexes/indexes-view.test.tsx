import type { TypedIndex } from '@quire/shared';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';
import { IndexesView } from './indexes-view';

const index: TypedIndex = {
  kind: 'tree',
  data: {
    units: [
      {
        unit: 1,
        title: 'Unit Alpha',
        sections: [{ title: 'S', items: [{ type: 'note', title: 'Alpha item', body: 'secret-alpha-body' }] }],
      },
      { unit: 2, title: 'Unit Beta', sections: [] },
    ],
  },
};
const model = (over: Partial<IndexViewModel> = {}): IndexViewModel => ({
  key: 'lecture-tree',
  title: 'Lecture tree',
  draft: true,
  index,
  marker: 2,
  hidden: 1,
  units: indexUnits(index),
  html: { 't:1:0:0': '<p>secret-alpha-body</p>' },
  hrefs: {},
  ...over,
});
const picker = [
  { key: 'lecture-tree', title: 'Lecture tree', draft: true },
  { key: 'relations-map', title: 'Relations', draft: false },
];

describe('IndexesView', () => {
  it('shows the empty state when the course has no index', () => {
    render(<IndexesView base="/c/algo" picker={[]} view={null} />);
    expect(screen.getByRole('heading', { name: 'No indexes yet' })).toBeTruthy();
    expect(screen.getByText(/Indexes are drafted in chat/)).toBeTruthy();
  });

  it('links each picker chip to its index and marks the active one', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={model()} />);
    const nav = screen.getByRole('navigation', { name: 'Indexes' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/c/algo/indexes/lecture-tree',
      '/c/algo/indexes/relations-map',
    ]);
    expect(links[0]?.getAttribute('aria-current')).toBe('page');
    expect(links[1]?.getAttribute('aria-current')).toBeNull();
  });

  it('labels a draft with text', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={model()} />);
    expect(screen.getByTestId('draft-badge').textContent).toContain('Draft');
  });

  it('omits the draft badge once accepted', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={model({ draft: false })} />);
    expect(screen.queryByTestId('draft-badge')).toBeNull();
  });

  it('shows the hidden count in a left-to-right span, linking to the Lectures tab', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={model()} />);
    const note = screen.getByTestId('gate-note');
    expect(note.textContent).toContain('1 entry from lectures after 2 is hidden');
    expect(Array.from(note.querySelectorAll('span[dir="ltr"]')).map((e) => e.textContent)).toEqual([
      '1',
      '2',
    ]);
    expect(within(note).getByRole('link', { name: 'Lectures tab' }).getAttribute('href')).toBe(
      '/c/algo/lectures',
    );
  });

  it('shows a hint instead of a count when no marker is set', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={model({ marker: null, hidden: 0 })} />);
    expect(screen.getByTestId('gate-note').textContent).toContain('Set how far you have learned');
  });

  it('outlines only the titles it is given, with no body text, and titles carry dir=auto', () => {
    // Cards have no dedicated view yet, so they show the outline fallback.
    const cards: TypedIndex = {
      kind: 'cards',
      data: { cards: [{ unit: 1, title: 'Alpha card', cue: 'secret-cue', body: 'secret-alpha-body' }] },
    };
    const { container } = render(
      <IndexesView base="/c/algo" picker={picker} view={model({ index: cards, units: [1] })} />,
    );
    const outline = screen.getByTestId('index-outline');
    expect(within(outline).getByText('Alpha card').getAttribute('dir')).toBe('auto');
    expect(within(outline).queryByText('Unit Gamma')).toBeNull();
    expect(container.innerHTML).not.toContain('secret-alpha-body');
    expect(container.innerHTML).not.toContain('secret-cue');
  });

  it('says so when every entry is past the marker', () => {
    const empty: TypedIndex = { kind: 'tree', data: { units: [] } };
    render(
      <IndexesView
        base="/c/algo"
        picker={picker}
        view={model({ index: empty, units: [], hidden: 2, marker: 0 })}
      />,
    );
    expect(screen.getByText(/Nothing in this index is from lectures up to/)).toBeTruthy();
  });
});
