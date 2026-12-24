// @vitest-environment node
// DiscoverResult.note is shown in the UI: raw fetch/provider/parse messages must be logged, not surfaced.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '@/lib/user-error';

const chat = vi.hoisted(() => vi.fn());
const assertBudget = vi.hoisted(() => vi.fn());
vi.mock('@/db/client', () => ({
  db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
}));
vi.mock('./ledger', () => ({ assertBudget, estimateTokens: () => 1, recordUsage: vi.fn() }));
vi.mock('./provider', () => ({ chat }));
vi.mock('./settings', () => ({
  costFor: () => 0,
  getAiSettings: async () => ({ models: { light: 'm' }, prices: {} }),
}));

import { discover } from './discover';

const ARXIV = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/2404.02258v1</id><title>T</title><summary>S.</summary><published>2024-04-02T00:00:00Z</published><author><name>A</name></author></entry></feed>`;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.AI_MOCK;
});

describe('discover notes', () => {
  it('logs fetch failures and shows generic notes', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = (async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.5:443');
    }) as typeof fetch;
    const out = await discover('p1', 'attention', fetchImpl);
    expect(out.note).toBeTruthy();
    expect(out.note).not.toContain('ECONNREFUSED');
    expect(out.note).toContain('arXiv');
    expect(out.note).toContain('Semantic Scholar');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('logs ranking failures and shows a generic note', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    chat.mockRejectedValue(new Error('401 invalid key sk-secret'));
    const fetchImpl = (async (url: string) =>
      String(url).includes('arxiv')
        ? new Response(ARXIV, { status: 200 })
        : Response.json({ data: [] })) as unknown as typeof fetch;
    const out = await discover('p1', 'attention', fetchImpl);
    expect(out.candidates).toHaveLength(1);
    expect(out.note).toMatch(/ranking skipped/);
    expect(out.note).not.toContain('sk-secret');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('keeps a deliberate user-facing ranking message (budget)', async () => {
    assertBudget.mockRejectedValue(new UserFacingError('Daily AI budget reached.'));
    const fetchImpl = (async (url: string) =>
      String(url).includes('arxiv')
        ? new Response(ARXIV, { status: 200 })
        : Response.json({ data: [] })) as unknown as typeof fetch;
    const out = await discover('p1', 'attention', fetchImpl);
    expect(out.note).toContain('Daily AI budget reached.');
  });
});
