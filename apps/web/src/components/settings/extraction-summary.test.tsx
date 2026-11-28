import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ExtractionState } from '@/core/extraction/compare';
import { ExtractionSummary } from './extraction-summary';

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
  reextractAllCoursesAction: vi.fn(),
  cancelQueuedExtractionsAction: vi.fn(),
}));

const counts = (over: Partial<Record<ExtractionState, number>>): Record<ExtractionState, number> => ({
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
  ...over,
});

describe('ExtractionSummary', () => {
  it('totals the non-empty states and offers the three buttons', () => {
    render(<ExtractionSummary counts={counts({ done: 4, skipped: 1 })} />);
    expect(screen.getByTestId('extraction-summary-counts').textContent).toBe('1 skipped · 4 done');
    expect(screen.getByTestId('extraction-reextract')).toBeTruthy();
    expect(screen.getByTestId('extraction-cancel')).toBeTruthy();
    expect(screen.queryByTestId('extraction-reextract-all')).toBeNull();
  });
  it('omits the counts line when there are no decks', () => {
    render(<ExtractionSummary counts={counts({})} />);
    expect(screen.queryByTestId('extraction-summary-counts')).toBeNull();
  });
});
