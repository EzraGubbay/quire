import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskContext } from '@/app/actions/chat';

const ctx: AskContext = {
  summary: { state: 'ok' } as AskContext['summary'],
  configured: true,
  titles: [],
  threads: [],
  messages: [],
  note: null,
};
const askContextAction = vi.fn(async (..._a: unknown[]) => ctx);
vi.mock('@/app/actions/chat', () => ({ askContextAction: (...a: unknown[]) => askContextAction(...a) }));
vi.mock('@ezragubbay/folio', () => ({ Icon: () => null }));
vi.mock('./ask-slideover', () => ({
  AskSlideover: ({ documentId, draft }: { documentId?: string | null; draft?: string }) => (
    <div>
      <span data-testid="doc">{documentId ?? 'none'}</span>
      <span data-testid="draft">{draft ?? 'none'}</span>
    </div>
  ),
}));

const { AskLauncher } = await import('./ask-launcher');

beforeEach(() => askContextAction.mockClear());

describe('AskLauncher quire:ask', () => {
  it('passes the document and the draft through to the panel', async () => {
    render(<AskLauncher slug="c1" />);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('quire:ask', { detail: { documentId: 'd1', draft: 'At 0:05: a question' } }),
      );
    });
    expect(askContextAction).toHaveBeenCalledWith('c1', 'd1', { mode: 'default', questionId: null });
    expect(screen.getByTestId('doc')).toHaveTextContent('d1');
    expect(screen.getByTestId('draft')).toHaveTextContent('At 0:05: a question');
  });

  it('has no draft when the event carries none', async () => {
    render(<AskLauncher slug="c1" />);
    await act(async () => {
      window.dispatchEvent(new CustomEvent('quire:ask', { detail: { documentId: 'd1' } }));
    });
    expect(screen.getByTestId('draft')).toHaveTextContent('none');
  });
});
