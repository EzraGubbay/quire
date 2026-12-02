import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { RECALL_STORAGE_KEY, RecallProvider, Reveal, useRecall } from './recall';

function Harness() {
  const { on, setOn, hideAll, anyOpen } = useRecall();
  return (
    <>
      <Reveal entryKey="k1" contentId="c1" label="Show">
        {() => <p>secret answer</p>}
      </Reveal>
      <button type="button" onClick={hideAll}>
        hide all
      </button>
      <button type="button" onClick={() => setOn(!on)}>
        toggle recall
      </button>
      <span data-testid="state">{`${on ? 'on' : 'off'}/${anyOpen ? 'open' : 'closed'}`}</span>
    </>
  );
}
const mount = () =>
  render(
    <RecallProvider>
      <Harness />
    </RecallProvider>,
  );

// A plain in-memory Storage: the jsdom build under test does not always provide one.
beforeEach(() => {
  const data = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    },
  });
});

describe('recall mode', () => {
  it('keeps the answer out of the DOM until it is opened', () => {
    const { container } = mount();
    expect(container.innerHTML).not.toContain('secret answer');
    expect(screen.getByRole('button', { name: 'Show' }).getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('#c1')?.childElementCount).toBe(0);
  });

  it('shows the answer on click and removes it again with hide all', () => {
    const { container } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(container.innerHTML).toContain('secret answer');
    expect(screen.getByRole('button', { name: 'Show' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('state').textContent).toBe('on/open');
    fireEvent.click(screen.getByRole('button', { name: 'hide all' }));
    expect(container.innerHTML).not.toContain('secret answer');
    expect(screen.getByTestId('state').textContent).toBe('on/closed');
  });

  it('reads an "off" preference after mount and then renders every answer without a button', () => {
    window.localStorage.setItem(RECALL_STORAGE_KEY, '0');
    const { container } = mount();
    expect(container.innerHTML).toContain('secret answer');
    expect(screen.queryByRole('button', { name: 'Show' })).toBeNull();
    expect(screen.getByTestId('state').textContent).toBe('off/closed');
  });

  it('stores the choice when it is toggled and hides open answers again when turned back on', () => {
    const { container } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'toggle recall' }));
    expect(window.localStorage.getItem(RECALL_STORAGE_KEY)).toBe('0');
    expect(container.innerHTML).toContain('secret answer');
    fireEvent.click(screen.getByRole('button', { name: 'toggle recall' }));
    expect(window.localStorage.getItem(RECALL_STORAGE_KEY)).toBe('1');
    expect(container.innerHTML).not.toContain('secret answer');
  });
});
