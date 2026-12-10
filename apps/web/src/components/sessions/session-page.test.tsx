import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, Session } from '@/db/schema';
import type { SessionWithDocuments } from '@/lib/sessions';

const refresh = vi.fn();
const move = vi.fn();
vi.mock('@/components/project-context', () => ({ useProject: () => ({ base: '/c/demo' }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/uploads/upload-provider', () => ({ useUploads: () => ({ enqueue: vi.fn() }) }));
vi.mock('@/components/documents/document-view', () => ({ DocumentView: () => <div>document view</div> }));
vi.mock('./companion-panel', () => ({ SessionCompanionPanel: () => null }));
vi.mock('./session-note-pane', () => ({ SessionNotePane: () => null }));
vi.mock('@/app/actions/sessions', () => ({
  moveDeckToSessionAction: (...a: unknown[]) => move(...a),
  deleteDeckAction: vi.fn(),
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

import { SessionPage } from './session-page';

const doc = (id: string, title: string): Document => ({ id, title, lastPage: 1 }) as unknown as Document;
const DECK = doc('d1', 'Week one slides');
const OTHER = doc('d2', 'Week two slides');
const session = (documents: Document[]): SessionWithDocuments =>
  ({ id: 's1', kind: 'lecture', number: 1, title: null, documents }) as unknown as SessionWithDocuments;
const target = { id: 's2', kind: 'lecture', number: 2, title: null } as unknown as Session;
const sessions = [session([]) as Session, target];

const page = (documents: Document[], current: Document | null) => (
  <SessionPage
    slug="demo"
    session={session(documents)}
    sessions={sessions}
    doc={current}
    annotations={[]}
    note={null}
    linkTargets={[]}
    macros={[]}
    split={false}
    canAnnotate={false}
    lite={false}
    platform="desktop"
    canSynthesize={false}
    companion={null}
  />
);

// Opens the move dialog for DECK and moves it to the second lecture.
const moveDeck = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Move deck Week one slides' }));
  fireEvent.click(screen.getByLabelText('Lecture 2'));
  fireEvent.click(screen.getByTestId('move-deck-go'));
  await waitFor(() => expect(move).toHaveBeenCalledWith('demo', 'd1', 's2'));
};

beforeEach(() => {
  refresh.mockReset();
  move.mockReset();
  // jsdom has no modal dialogs; this is enough for the content to be reachable.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
});
afterEach(cleanup);

describe('SessionPage move-deck warning', () => {
  it('keeps the warning visible when the last deck moves away and the page re-renders without a deck', async () => {
    move.mockResolvedValue({ ok: true, warning: 'This deck looks like Lecture 1' });
    const { rerender } = render(page([DECK], DECK));
    await moveDeck();
    await screen.findByTestId('move-deck-warning');

    rerender(page([], null)); // what revalidation delivers
    expect(screen.getByTestId('move-deck-warning').textContent).toContain('looks like Lecture 1');
    expect(screen.getByText('No deck yet')).toBeTruthy();

    fireEvent.click(screen.getByTestId('move-deck-done'));
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId('move-deck-warning')).toBeNull();
  });

  it('keeps the warning when other decks remain', async () => {
    move.mockResolvedValue({ ok: true, warning: 'This deck looks like Lecture 1' });
    const { rerender } = render(page([DECK, OTHER], DECK));
    await moveDeck();
    await screen.findByTestId('move-deck-warning');

    rerender(page([OTHER], OTHER));
    expect(screen.getByTestId('move-deck-warning').textContent).toContain('looks like Lecture 1');
  });

  it('closes the dialog and refreshes after a move without a warning', async () => {
    move.mockResolvedValue({ ok: true });
    render(page([DECK], DECK));
    await moveDeck();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByTestId('move-deck-go')).toBeNull();
  });
});
