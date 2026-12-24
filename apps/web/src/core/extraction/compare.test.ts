import { describe, expect, it } from 'vitest';
import { comparePages, extractionStatus, normalizeForCompare, pageStats, type StatusJob } from './compare';
import type { ExtractionPlan } from './plan';

const OK: ExtractionPlan = { extractor: 'pptx-v1', version: 2 };
const noFlags = { math: false, picture: false, chart: false, smartArt: false, table: false };
const job = (status: string, lastError: string | null = null, attempts = 1): StatusJob => ({
  status,
  attempts,
  maxAttempts: 3,
  lastError,
});

describe('pageStats', () => {
  it('counts characters, lines and [math] placeholders', () => {
    expect(pageStats('a [math] b\n[math]\n')).toMatchObject({ chars: 18, lines: 3, math: 2 });
    expect(pageStats('')).toMatchObject({ chars: 0, lines: 0, math: 0 });
  });
  it('counts code points, not UTF-16 units', () => {
    expect(pageStats('\u{1D465}').chars).toBe(1);
  });
});

describe('normalizeForCompare', () => {
  it('treats composed and decomposed forms as equal', () => {
    expect(normalizeForCompare('é')).toBe(normalizeForCompare('e\u0301'));
  });
  it('ignores whitespace-only differences', () => {
    expect(normalizeForCompare('  a \n\t b  ')).toBe('a b');
  });
});

describe('comparePages', () => {
  it('flags differing, missing and equal pages', () => {
    const rows = comparePages({
      pageCount: 3,
      v1: new Map([
        [1, { text: 'same  text' }],
        [2, { text: 'old' }],
      ]),
      v2: [
        { pageNo: 1, text: 'same text', flags: noFlags },
        { pageNo: 2, text: 'new', flags: noFlags, title: 'T' },
      ],
    });
    expect(rows.map((r) => r.differs)).toEqual([false, true, true]);
    expect(rows[1]?.v2?.title).toBe('T');
    expect(rows[2]?.v1).toBeUndefined();
    expect(rows[2]?.v2).toBeUndefined();
  });
});

describe('extractionStatus', () => {
  const ex = { version: 2, sourceHash: 'h1' };
  it.each([
    [
      'not eligible',
      { plan: { skip: 'no_v2_extractor', detail: 'PDF only' } as ExtractionPlan },
      'not_eligible',
    ],
    ['nothing yet', { plan: OK }, 'not_extracted'],
    ['queued', { plan: OK, job: job('queued') }, 'queued'],
    ['running', { plan: OK, job: job('running'), extraction: ex }, 'running'],
    ['retrying', { plan: OK, job: job('failed', 'Error: boom', 2) }, 'retrying'],
    ['done', { plan: OK, job: job('done'), extraction: ex }, 'done'],
    ['stale', { plan: OK, job: job('done'), extraction: { version: 1, sourceHash: 'h1' } }, 'stale'],
    ['skipped', { plan: OK, job: job('dead', 'ExtractionSkipped: pptx_unreadable: bad_zip') }, 'skipped'],
    ['failed', { plan: OK, job: job('dead', 'TypeError: x') }, 'failed'],
    ['cancelled', { plan: OK, job: job('dead', 'Cancelled: by someone') }, 'cancelled'],
    [
      'cancelled but rows current',
      { plan: OK, job: job('dead', 'Cancelled: by someone'), extraction: ex },
      'done',
    ],
  ] as const)('%s', (_name, input, state) => {
    expect(extractionStatus({ contentHash: 'h1', ...input }).state).toBe(state);
  });

  it('carries the skip reason and detail', () => {
    expect(
      extractionStatus({
        plan: OK,
        job: job('dead', 'ExtractionSkipped: slide_count_mismatch: 3 slides, 2 pages'),
        contentHash: null,
      }),
    ).toMatchObject({ state: 'skipped', reason: 'slide_count_mismatch', detail: '3 slides, 2 pages' });
  });
  describe('a deck read by the pdf-v2 fallback', () => {
    const dead = job('dead', 'ExtractionSkipped: slide_count_mismatch: visible 2, PDF pages 3');
    const at = (input: Partial<Parameters<typeof extractionStatus>[0]>) =>
      extractionStatus({ plan: OK, job: dead, contentHash: null, ...input });
    const rows = (version: number) => ({ extraction: { version, sourceHash: 'h' } });

    it('is done when the rows are current and stale when they are older, keeping the reason', () => {
      const from = { fallbackFrom: 'slide_count_mismatch' as const };
      expect(at({ ...from, ...rows(2) })).toMatchObject({
        state: 'done',
        reason: 'slide_count_mismatch',
        detail: 'read from the PDF rendering instead',
        version: 2,
      });
      expect(at({ ...from, ...rows(1) })).toMatchObject({ state: 'stale', reason: 'slide_count_mismatch' });
    });

    it('stays skipped without rows, or when the job skipped for another reason', () => {
      const skipped = { state: 'skipped', reason: 'slide_count_mismatch', detail: 'visible 2, PDF pages 3' };
      expect(at({ fallbackFrom: 'slide_count_mismatch' })).toMatchObject(skipped);
      expect(at({ fallbackFrom: 'pptx_unreadable', ...rows(2) })).toMatchObject(skipped);
      expect(at(rows(2))).toMatchObject(skipped);
    });
  });

  it('reports the attempt of a retrying job', () => {
    expect(
      extractionStatus({ plan: OK, job: job('failed', 'Error: boom', 2), contentHash: null }),
    ).toMatchObject({
      attempt: 2,
      maxAttempts: 3,
      detail: 'Error: boom',
    });
  });
  it('marks a source change only when both hashes are known and differ', () => {
    const at = (contentHash: string | null, sourceHash: string | null) =>
      extractionStatus({ plan: OK, extraction: { version: 2, sourceHash }, contentHash }).sourceChanged;
    expect(at('b', 'a')).toBe(true);
    expect(at('a', 'a')).toBe(false);
    expect(at(null, 'a')).toBe(false);
    expect(at('a', null)).toBe(false);
  });
});
