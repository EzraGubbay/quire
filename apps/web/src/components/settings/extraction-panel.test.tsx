import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ExtractionState } from '@/core/extraction/compare';
import type { ExtractionOverview } from '@/lib/extraction-preview';
import { ExtractionPanel } from './extraction-panel';

vi.mock('@ezragubbay/folio', () => ({
  // folio pulls in better-react-mathjax (CJS named exports break under vitest on Linux); a plain button suffices.
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: { variant?: string; size?: string } & Record<string, unknown>) => <button type="button" {...props} />,
}));
vi.mock('@/app/actions/extraction', () => ({
  reextractCourseAction: vi.fn(),
  cancelQueuedExtractionsAction: vi.fn(),
}));

const overview = (counts: Partial<Record<ExtractionState, number>>): ExtractionOverview => ({
  docs: [],
  counts: {
    not_eligible: 0,
    not_extracted: 0,
    queued: 0,
    running: 0,
    retrying: 0,
    done: 0,
    stale: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
    ...counts,
  },
});

describe('ExtractionPanel', () => {
  it('says what the feature is and links to the preview', () => {
    render(<ExtractionPanel slug="algo" base="/c/algo" overview={overview({ done: 2 })} />);
    expect(screen.getByRole('heading', { name: 'Extraction (preview)' })).toBeTruthy();
    expect(
      screen.getByText(/Claude reads it only when Text for Claude in Settings is set to New extraction/),
    ).toBeTruthy();
    expect(screen.getByTestId('extraction-open').getAttribute('href')).toBe('/c/algo/settings/extraction');
  });

  it('lists only the states that have decks, needing-attention first', () => {
    render(
      <ExtractionPanel slug="algo" base="/c/algo" overview={overview({ done: 3, failed: 1, queued: 2 })} />,
    );
    expect(screen.getByTestId('extraction-counts').textContent).toBe('1 failed · 2 queued · 3 done');
  });

  it('shows an empty line for a course without decks and keeps the three buttons', () => {
    render(<ExtractionPanel slug="algo" base="/c/algo" overview={overview({})} />);
    expect(screen.getByTestId('extraction-empty')).toBeTruthy();
    for (const id of ['extraction-reextract', 'extraction-reextract-all', 'extraction-cancel']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });
});
