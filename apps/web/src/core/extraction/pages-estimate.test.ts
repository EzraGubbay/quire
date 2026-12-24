import { describe, expect, it } from 'vitest';
import { summarizePagesSwitch } from './pages-estimate';
import type { PagesPlan } from './pages-store';

const rows = (...texts: string[]) => texts.map((text, i) => ({ pageNo: i + 1, text }));
const plan = (current: string[], desired: string[], title = 'T'): PagesPlan => ({
  documentId: 'd',
  projectId: 'p',
  title,
  authors: [],
  abstract: '',
  current: rows(...current),
  desired: rows(...desired),
  v2: true,
});

describe('summarizePagesSwitch', () => {
  it('counts every document and only embeds those whose chunks are stale', () => {
    const got = summarizePagesSwitch([
      // 'T' + 'abc' + 'x'.repeat(10) = 14 characters in 3 chunks; one of its two pages changes.
      { plan: plan(['abc', 'old'], ['abc', 'x'.repeat(10)]), needsSync: true, stale: true },
      // Unchanged: counted, costs nothing.
      { plan: plan(['same'], ['same']), needsSync: false, stale: false },
      // Rows change but the chunks already match: written, not embedded.
      { plan: plan(['a'], ['b']), needsSync: true, stale: false },
    ]);
    expect(got).toEqual({
      docs: 3,
      changedDocs: 2,
      pages: 4,
      changedPages: 2,
      chunks: 3,
      chars: 14,
      tokensTypical: 4,
      tokensCeiling: 10,
    });
  });

  it('counts the characters that are sent: at most 8,000 a chunk', () => {
    const got = summarizePagesSwitch([
      { plan: plan([], [], 'y'.repeat(9000)), needsSync: true, stale: true },
    ]);
    expect(got.chars).toBe(8000);
  });
});
