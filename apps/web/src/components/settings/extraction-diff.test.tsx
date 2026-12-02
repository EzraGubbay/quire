import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { comparePages, type ExtractionStatus } from '@/core/extraction/compare';
import type { ExtractionDiff, ExtractionOverviewDoc } from '@/lib/extraction-preview';
import { ExtractionDiffView, ExtractionTable } from './extraction-diff';

const base = '/c/algo';
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };
const doc = (id: string, status: Partial<ExtractionStatus> & Pick<ExtractionStatus, 'state'>) =>
  ({
    id,
    title: `Deck ${id}`,
    pageCount: 3,
    status: { sourceChanged: false, ...status },
  }) satisfies ExtractionOverviewDoc;

describe('ExtractionTable', () => {
  it('shows each state, a skip reason, the stale marker and the changed-file marker', () => {
    render(
      <ExtractionTable
        base={base}
        docs={[
          doc('a', { state: 'done', version: 2 }),
          doc('b', { state: 'stale', version: 1, sourceChanged: true }),
          doc('c', { state: 'skipped', reason: 'slide_count_mismatch', detail: '3 slides, 2 pages' }),
        ]}
      />,
    );
    const rows = screen.getAllByTestId('extraction-row');
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['done', 'stale', 'skipped']);
    expect(within(rows[1] as HTMLElement).getByText('Out of date')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('file changed since')).toBeTruthy();
    expect(
      within(rows[2] as HTMLElement).getByText(/slide count differs from the PDF page count: 3 slides/),
    ).toBeTruthy();
    expect(
      within(rows[0] as HTMLElement)
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/c/algo/settings/extraction?doc=a');
  });

  it('says so when the course has no decks', () => {
    render(<ExtractionTable base={base} docs={[]} />);
    expect(screen.getByTestId('extraction-empty')).toBeTruthy();
  });
});

describe('ExtractionDiffView', () => {
  const hebrew = 'שלום world';
  const diff: ExtractionDiff = {
    doc: doc('a', { state: 'done', version: 1 }),
    v1Source: 'baseline',
    v2Version: 1,
    claudeSource: { extractor: 'pptx-v1', version: 1 },
    pages: comparePages({
      pageCount: 3,
      v1: new Map([
        [1, { text: 'old one' }],
        [2, { text: 'same' }],
        [3, { text: hebrew }],
      ]),
      v2: [
        { pageNo: 1, text: 'new one [math]', flags: { ...flags, math: true }, title: 'Intro' },
        { pageNo: 2, text: 'same', flags },
        { pageNo: 3, text: hebrew, flags },
      ],
    }),
  };

  it('shows both texts and the stats of every page', () => {
    render(<ExtractionDiffView diff={diff} base={base} onlyDiff={false} />);
    expect(screen.getAllByTestId('extraction-page')).toHaveLength(3);
    expect(screen.getAllByText('v1 (legacy text)', { selector: 'h4' })).toHaveLength(3);
    expect(screen.getAllByText('v1 (legacy text)', { selector: 'h4' })[0]).toBeTruthy();
    expect(screen.getByText('new one [math]')).toBeTruthy();
    expect(screen.getByText(/1 page differs of 3/)).toBeTruthy();
    expect(screen.getAllByText('1 [math]', { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByText('title: Intro')).toBeTruthy();
    expect(screen.getByTestId('extraction-only-diff').getAttribute('href')).toBe(
      '/c/algo/settings/extraction?doc=a&only=diff',
    );
  });

  it('labels the right-hand column with the extractor being compared', () => {
    const { unmount } = render(<ExtractionDiffView diff={diff} base={base} onlyDiff={false} />);
    expect(screen.getAllByText('v2 (pptx-v1 v1)', { selector: 'h4' })).toHaveLength(3);
    unmount();
    render(
      <ExtractionDiffView
        diff={{ ...diff, v2Extractor: 'pdf-v2', claudeSource: { extractor: 'pdf-v2', version: 1 } }}
        base={base}
        onlyDiff={false}
      />,
    );
    expect(screen.getAllByText('v2 (pdf-v2 v1)', { selector: 'h4' })).toHaveLength(3);
  });

  it('says what Claude would read in each mode', () => {
    const { unmount } = render(<ExtractionDiffView diff={diff} base={base} onlyDiff={false} />);
    expect(screen.getByTestId('extraction-claude-source').textContent).toBe(
      'Claude reads: with Legacy, the legacy text; with New extraction, the pptx-v1 v1 extraction.',
    );
    unmount();
    const pdf: ExtractionDiff = {
      ...diff,
      v2Extractor: 'pdf-v2',
      claudeSource: { extractor: 'pdf-v2', version: 1 },
    };
    const r = render(<ExtractionDiffView diff={pdf} base={base} onlyDiff={false} />);
    expect(screen.getByTestId('extraction-claude-source').textContent).toMatch(/the pdf-v2 v1 extraction/);
    r.unmount();
    const stale: ExtractionDiff = {
      ...diff,
      doc: doc('a', { state: 'stale', version: 1 }),
      claudeSource: null,
    };
    const r2 = render(<ExtractionDiffView diff={stale} base={base} onlyDiff={false} />);
    expect(screen.getByTestId('extraction-claude-source').textContent).toBe(
      'Claude reads: with Legacy, the legacy text; with New extraction, the legacy text (no current v2 extraction).',
    );
    r2.unmount();
    const none: ExtractionDiff = { ...diff, v2Version: undefined, claudeSource: null };
    render(<ExtractionDiffView diff={none} base={base} onlyDiff={false} />);
    expect(screen.getByTestId('extraction-claude-source').textContent).toMatch(
      /the legacy text \(no current/,
    );
  });

  it('does not count differing pages when there is no new extraction', () => {
    const none: ExtractionDiff = {
      ...diff,
      v2Version: undefined,
      pages: comparePages({ pageCount: 1, v1: new Map([[1, { text: 'old' }]]), v2: [] }),
    };
    render(<ExtractionDiffView diff={none} base={base} onlyDiff={false} />);
    expect(screen.getByTestId('extraction-differing').textContent).toBe('no new extraction for this file');
  });

  it('lists only the differing pages with the filter on', () => {
    render(<ExtractionDiffView diff={diff} base={base} onlyDiff />);
    const pages = screen.getAllByTestId('extraction-page');
    expect(pages).toHaveLength(1);
    expect(pages[0]?.getAttribute('data-page')).toBe('1');
    expect(screen.getByTestId('extraction-show-all')).toBeTruthy();
  });

  it('renders Hebrew with dir=auto and marks a missing side', () => {
    const withGap: ExtractionDiff = {
      ...diff,
      pages: comparePages({ pageCount: 1, v1: new Map([[1, { text: hebrew }]]), v2: [] }),
    };
    render(<ExtractionDiffView diff={withGap} base={base} onlyDiff={false} />);
    const v1 = screen.getByTestId('extraction-v1');
    expect(v1.getAttribute('dir')).toBe('auto');
    expect(v1.textContent).toBe(hebrew);
    expect(screen.getByTestId('extraction-v2').getAttribute('data-empty')).toBe('true');
  });
});
