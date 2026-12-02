import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { QuestionFeedback } from './question-feedback';

vi.mock('@/components/documents/markdown-view', () => ({
  MarkdownView: ({ html }: { html: string }) => <div data-testid="md">{html}</div>,
}));

describe('QuestionFeedback', () => {
  it.each([
    ['correct', 'Correct', 5],
    ['partial', 'Partly right', 3],
    ['incorrect', 'Incorrect', 0],
  ] as const)('renders the %s verdict with its label and score', (verdict, label, score) => {
    render(<QuestionFeedback verdict={verdict} score={score} commentHtml="<p>why</p>" fixHtml="" />);
    const box = screen.getByTestId('question-feedback');
    expect(box).toHaveAttribute('data-verdict', verdict);
    expect(box).toHaveTextContent(`${label} · ${score}/5`);
    expect(screen.getByText('<p>why</p>')).toBeInTheDocument();
  });

  it('shows the fix only when there is one', () => {
    const { rerender } = render(
      <QuestionFeedback
        verdict="partial"
        score={3}
        commentHtml="c"
        fixHtml="<p>add the missing condition</p>"
      />,
    );
    expect(screen.getByText('Fix:')).toBeInTheDocument();
    expect(screen.getByText('<p>add the missing condition</p>')).toBeInTheDocument();
    rerender(<QuestionFeedback verdict="partial" score={3} commentHtml="c" fixHtml="" />);
    expect(screen.queryByText('Fix:')).toBeNull();
  });
});
