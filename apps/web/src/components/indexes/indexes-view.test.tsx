import type { TypedIndex } from '@quire/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IndexViewModel, indexUnits } from '@/lib/index-entries';
import { EntryOutline, IndexesView } from './indexes-view';
import { RECALL_STORAGE_KEY } from './recall';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); plain stand-ins suffice.
  Button: ({
    variant: _v,
    size: _s,
    icon: _i,
    ...props
  }: { variant?: string; size?: string; icon?: unknown } & Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
  Icon: () => null,
}));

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
  revision: 1,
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
    // The outline is the fallback for a kind with no view, so it is rendered directly here.
    const cards: TypedIndex = {
      kind: 'graph',
      data: {
        nodes: [{ id: 'r', label: 'Alpha card', unit: 1, body: 'secret-alpha-body' }],
        edges: [{ from: 'r', to: 'r', unit: 1, label: 'Link', body: 'secret-cue' }],
      },
    };
    const { container } = render(<EntryOutline view={model({ index: cards, units: [1] })} />);
    const outline = screen.getByTestId('index-outline');
    expect(within(outline).getByText('Alpha card').getAttribute('dir')).toBe('auto');
    expect(within(outline).queryByText('Unit Gamma')).toBeNull();
    expect(container.innerHTML).not.toContain('secret-alpha-body');
    expect(container.innerHTML).not.toContain('secret-cue');
  });

  it('does not crash on a kind with no registered view (it falls back to the outline)', () => {
    const unknown = { kind: 'unknown', data: {} } as unknown as TypedIndex;
    render(<IndexesView base="/c/algo" picker={picker} view={model({ index: unknown, units: [] })} />);
    expect(screen.getByText('Nothing to show yet')).toBeTruthy();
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

describe('show-through selector and recall toggle', () => {
  const three: TypedIndex = {
    kind: 'tree',
    data: {
      units: [1, 2, 3].map((unit) => ({
        unit,
        title: `Unit ${unit}`,
        sections: [
          { title: 'S', items: [{ type: 'note' as const, title: `Item ${unit}`, body: `answer ${unit}` }] },
        ],
      })),
    },
  };
  const threeModel = (marker: number | null) =>
    model({ index: three, marker, hidden: 0, units: indexUnits(three), html: {} });
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
    });
  });

  it('offers exactly the units of the gated index plus "Everything learned"', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={threeModel(3)} />);
    const options = within(screen.getByLabelText('Show through lecture')).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([
      'Everything learned',
      'Lecture 1',
      'Lecture 2',
      'Lecture 3',
    ]);
    expect(screen.queryByRole('option', { name: 'Lecture 4' })).toBeNull();
  });

  it('never offers a lecture past the marker', () => {
    // The server already dropped unit 3, so the model only has units 1-2.
    const gated: TypedIndex = {
      kind: 'tree',
      data: { units: three.kind === 'tree' ? three.data.units.slice(0, 2) : [] },
    };
    render(
      <IndexesView
        base="/c/algo"
        picker={picker}
        view={model({ index: gated, marker: 2, hidden: 1, units: indexUnits(gated), html: {} })}
      />,
    );
    const values = within(screen.getByLabelText('Show through lecture'))
      .getAllByRole('option')
      .map((o) => (o as HTMLOptionElement).value);
    expect(values).toEqual(['', '1', '2']);
  });

  it('narrows to the chosen lecture and says so', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={threeModel(3)} />);
    expect(screen.getByText('Unit 2')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Show through lecture'), { target: { value: '1' } });
    expect(screen.queryByText('Unit 2')).toBeNull();
    expect(screen.getByText('Unit 1')).toBeTruthy();
    expect(screen.getByTestId('narrow-note').textContent).toBe('Showing lectures up to 1');
    fireEvent.change(screen.getByLabelText('Show through lecture'), { target: { value: '' } });
    expect(screen.getByText('Unit 2')).toBeTruthy();
  });

  it('writes the preference and shows the recall state as text', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={threeModel(null)} />);
    const toggle = screen.getByRole('button', { name: /Recall mode: on/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(store.get(RECALL_STORAGE_KEY)).toBe('0');
    expect(screen.getByRole('button', { name: /Recall mode: off/ }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('shows "Hide all again" only while something is open', () => {
    render(<IndexesView base="/c/algo" picker={picker} view={threeModel(null)} />);
    expect(screen.queryByRole('button', { name: 'Hide all again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Item 3/ }));
    expect(screen.getByText('answer 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide all again' }));
    expect(screen.queryByText('answer 3')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hide all again' })).toBeNull();
  });
});
