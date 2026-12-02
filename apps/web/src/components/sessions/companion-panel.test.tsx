import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionView } from '@/lib/session-companions';

const toast = vi.fn();
vi.mock('@/components/project-context', () => ({ useProject: () => ({ base: '/c/demo' }) }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast }) }));
const setUrl = vi.fn();
vi.mock('@/app/actions/session-companions', () => ({
  setRecordingUrlAction: (...a: unknown[]) => setUrl(...a),
  savePreQuestionAnswerAction: vi.fn(),
  changeMarkAction: vi.fn(),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { SessionCompanionPanel } from './companion-panel';

const DOC = '123e4567-e89b-42d3-a456-426614174000';
const ids = { slug: 'demo', sessionId: 'sess-1' };
const view = (over: Partial<CompanionView> = {}): CompanionView => ({
  recordingUrl: 'https://video.example.com/l1',
  preQuestions: [],
  marks: [],
  refTitles: { [DOC]: 'Week one slides' },
  chapters: [
    { start: 0, end: 300, label: 'recap', action: 'skip', summary: 'Last week in brief' },
    {
      start: 330,
      end: 1000,
      label: 'proof',
      action: 'try-first',
      summary: 'Proof of the main lemma',
      refs: [{ fileId: DOC, page: 3 }],
    },
    { start: 1000, end: 4000, label: 'new-idea', action: '2x', summary: 'שאלה על הלמה' },
  ],
  ...over,
});

beforeEach(() => {
  toast.mockClear();
  setUrl.mockReset();
});

describe('SessionCompanionPanel', () => {
  it('offers to add a recording link when there is no companion', () => {
    render(<SessionCompanionPanel {...ids} companion={null} />);
    expect(screen.getByRole('button', { name: 'Add recording link' })).toBeTruthy();
    expect(screen.queryByTestId('recording-link')).toBeNull();
  });

  it('links the recording safely and shows the host in a ltr span', () => {
    render(<SessionCompanionPanel {...ids} companion={view()} />);
    const a = screen.getByTestId('recording-link');
    expect(a.getAttribute('href')).toBe('https://video.example.com/l1');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.querySelector('span[dir="ltr"]')?.textContent).toBe('video.example.com');
  });

  it('renders no anchor for a stored value that is not https', () => {
    render(
      <SessionCompanionPanel
        {...ids}
        companion={view({ recordingUrl: 'javascript:alert(1)', chapters: [] })}
      />,
    );
    expect(screen.queryByTestId('recording-link')).toBeNull();
    cleanup();
    render(
      <SessionCompanionPanel {...ids} companion={view({ recordingUrl: 'http://video.example.com/l1' })} />,
    );
    expect(screen.queryByTestId('recording-link')).toBeNull();
    for (const seg of screen.getAllByTestId('chapter-segment')) expect(seg.tagName).toBe('BUTTON');
  });

  it('draws one segment per chapter with its label, and names it for assistive tech', () => {
    render(<SessionCompanionPanel {...ids} companion={view()} />);
    const segs = screen.getAllByTestId('chapter-segment');
    expect(segs.map((s) => s.getAttribute('data-label'))).toEqual(['recap', 'proof', 'new-idea']);
    expect(segs[1]?.getAttribute('aria-label')).toBe(
      '5:30 to 16:40, proof, try first: Proof of the main lemma',
    );
    expect(screen.getByLabelText('Chapter colours').textContent).toContain('recitation problem');
  });

  it('turns segments into timed anchors on a YouTube link', () => {
    render(
      <SessionCompanionPanel
        {...ids}
        companion={view({ recordingUrl: 'https://www.youtube.com/watch?v=abc' })}
      />,
    );
    const segs = screen.getAllByTestId('chapter-segment');
    expect(segs[1]?.tagName).toBe('A');
    expect(segs[1]?.getAttribute('href')).toBe('https://www.youtube.com/watch?v=abc&t=330');
    expect(segs[1]?.getAttribute('target')).toBe('_blank');
    expect(segs[1]?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('copies the time and toasts when the host has no deep link', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<SessionCompanionPanel {...ids} companion={view()} />);
    const seg = screen.getAllByTestId('chapter-segment')[1];
    expect(seg?.tagName).toBe('BUTTON');
    if (seg) fireEvent.click(seg);
    expect(writeText).toHaveBeenCalledWith('5:30');
    expect(toast).toHaveBeenCalledWith({ message: 'Copied 5:30' });
  });

  it('lists chapters on demand: plain text, dir attributes, and a ref link to the page', () => {
    render(<SessionCompanionPanel {...ids} companion={view()} />);
    expect(screen.queryByTestId('companion-chapters')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chapters (3)' }));
    const list = screen.getByTestId('companion-chapters');
    const summary = [...list.querySelectorAll('[dir="auto"]')].find((e) => e.textContent === 'שאלה על הלמה');
    expect(summary).toBeTruthy();
    expect(list.querySelector('span[dir="ltr"]')?.textContent).toBe('0:00–5:00');
    const ref = screen.getByText('Week one slides, p. 3');
    expect(ref.getAttribute('href')).toBe(`/c/demo/documents/${DOC}?page=3`);
    expect(ref.getAttribute('dir')).toBe('auto');
  });

  it('shows a bare page for a ref whose document is gone, and never interprets markup', () => {
    const c = view({
      refTitles: {},
      chapters: [
        {
          start: 0,
          end: 60,
          label: 'proof',
          action: 'skip',
          summary: '<b>bold</b> **x**',
          refs: [{ fileId: DOC, page: 2 }],
        },
      ],
    });
    render(<SessionCompanionPanel {...ids} companion={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chapters (1)' }));
    expect(screen.getByText('p. 2')).toBeTruthy();
    expect(screen.getByText('<b>bold</b> **x**')).toBeTruthy();
    expect(screen.getByTestId('companion-chapters').querySelector('b')).toBeNull();
  });

  it('adds a link: the form calls the action with the typed value and closes on success', async () => {
    setUrl.mockResolvedValue({ ok: true });
    render(<SessionCompanionPanel {...ids} companion={view({ recordingUrl: null })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add recording link' }));
    fireEvent.change(screen.getByLabelText('Recording link'), {
      target: { value: 'https://video.example.com/new' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(setUrl).toHaveBeenCalledWith('demo', 'sess-1', 'https://video.example.com/new'),
    );
    await waitFor(() => expect(screen.queryByLabelText('Recording link')).toBeNull());
  });

  it('shows the refusal as an alert and keeps the form open', async () => {
    setUrl.mockResolvedValue({ error: 'recordingUrl: must be an https link' });
    render(<SessionCompanionPanel {...ids} companion={view({ recordingUrl: null })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add recording link' }));
    fireEvent.change(screen.getByLabelText('Recording link'), { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('https');
    expect(screen.getByLabelText('Recording link')).toBeTruthy();
  });

  it('removes the link with an empty value', async () => {
    setUrl.mockResolvedValue({ ok: true });
    render(<SessionCompanionPanel {...ids} companion={view()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(setUrl).toHaveBeenCalledWith('demo', 'sess-1', ''));
  });

  it('counts answered pre-questions on a toggle that opens the boxes', () => {
    const c = view({
      preQuestions: [
        { q: 'One?', prediction: true, answer: 'yes' },
        { q: 'Two?', prediction: false },
        { q: 'Three?', prediction: false },
      ],
    });
    render(<SessionCompanionPanel {...ids} companion={c} />);
    expect(screen.queryByTestId('pre-questions')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Before you watch (1/3)' }));
    expect(screen.getAllByRole('textbox', { name: /Your answer to/ })).toHaveLength(3);
  });

  it('opens Clear questions from the open-questions count', () => {
    const c = view({ marks: [{ id: '123e4567-e89b-42d3-a456-426614174009', t: 5, cleared: false }] });
    render(<SessionCompanionPanel {...ids} companion={c} />);
    expect(screen.queryByTestId('clear-questions')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Questions (1 open)' }));
    expect(screen.getByTestId('clear-questions')).toBeTruthy();
    expect(screen.getAllByTestId('question-row')).toHaveLength(1);
  });
});
