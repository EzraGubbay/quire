import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('better-react-mathjax', () => ({
  MathJax: ({ children }: { children: ReactNode }) => <span data-testid="mathjax">{children}</span>,
}));

import { EntryHtml, IndexText, WhereLink } from './index-text';

describe('IndexText', () => {
  it('uses MathJax only when the text has math delimiters', () => {
    const { rerender } = render(<IndexText text="Plain title" />);
    expect(screen.queryByTestId('mathjax')).toBeNull();
    expect(screen.getByText('Plain title').getAttribute('dir')).toBe('auto');
    rerender(<IndexText text="Norm $|x|$" />);
    expect(screen.getByTestId('mathjax').textContent).toBe('Norm $|x|$');
  });
});

describe('EntryHtml', () => {
  it('wraps in MathJax only for math output', () => {
    const { rerender } = render(<EntryHtml html="<p>plain</p>" />);
    expect(screen.queryByTestId('mathjax')).toBeNull();
    rerender(<EntryHtml html={'<p><span class="math math-inline">x</span></p>'} />);
    expect(screen.getByTestId('mathjax')).toBeTruthy();
  });
});

describe('WhereLink', () => {
  it('renders a link with the numbers in LTR spans when the server gave an href', () => {
    const { container } = render(
      <WhereLink where={{ kind: 'lecture', number: 3, page: 12 }} href="/c/algo/lectures/abc" />,
    );
    const a = screen.getByRole('link');
    expect(a.getAttribute('href')).toBe('/c/algo/lectures/abc');
    expect(a.textContent).toBe('Lecture 3, p. 12');
    expect([...container.querySelectorAll('[dir="ltr"]')].map((e) => e.textContent)).toEqual(['3', '12']);
  });

  it('renders plain text without an href', () => {
    render(<WhereLink where={{ kind: 'recitation', number: 2 }} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/Recitation/).tagName).toBe('SPAN');
  });
});
