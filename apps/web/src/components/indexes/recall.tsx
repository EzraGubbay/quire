'use client';

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/** Device-wide preference. '0' means recall mode is off; anything else (or nothing) means on. */
export const RECALL_STORAGE_KEY = 'quire.indexes.recall';

interface RecallValue {
  on: boolean;
  setOn: (on: boolean) => void;
  toggle: (key: string) => void;
  hideAll: () => void;
  isShown: (key: string) => boolean;
  anyOpen: boolean;
}

const RecallContext = createContext<RecallValue | null>(null);

/**
 * Recall mode: answer fields stay out of the DOM until the student opens them. The server and the first client
 * render both use the default (on); a stored "off" is applied after mount, so a mismatch can only reveal late and
 * never flash hidden content. Key this provider by the index key so switching index forgets what was opened.
 */
export function RecallProvider({ children }: { children: ReactNode }) {
  const [on, setOnState] = useState(true);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    try {
      if (window.localStorage.getItem(RECALL_STORAGE_KEY) === '0') setOnState(false);
    } catch {
      // storage can be unavailable (private window); stay on the default
    }
  }, []);

  const setOn = useCallback((next: boolean) => {
    setOnState(next);
    setOpen(new Set());
    try {
      window.localStorage.setItem(RECALL_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // the choice still holds for this page view
    }
  }, []);
  const toggle = useCallback((key: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  const hideAll = useCallback(() => setOpen(new Set()), []);

  const value = useMemo<RecallValue>(
    () => ({ on, setOn, toggle, hideAll, isShown: (key) => !on || open.has(key), anyOpen: open.size > 0 }),
    [on, open, setOn, toggle, hideAll],
  );
  return <RecallContext.Provider value={value}>{children}</RecallContext.Provider>;
}

export function useRecall(): RecallValue {
  const ctx = useContext(RecallContext);
  if (!ctx) throw new Error('useRecall must be used inside RecallProvider');
  return ctx;
}

/** Disclosure state for one entry. `buttonProps` goes on the button that opens it. */
export function useReveal(key: string, contentId: string) {
  const { isShown, toggle } = useRecall();
  const shown = isShown(key);
  return {
    shown,
    buttonProps: {
      type: 'button' as const,
      'aria-expanded': shown,
      'aria-controls': contentId,
      onClick: () => toggle(key),
    },
  };
}

/**
 * A button and its content container. The container is always present and empty while hidden; `children` is a
 * render function, so the hidden subtree is never created (no CSS hiding). With recall off there is no button.
 */
export function Reveal({
  entryKey,
  contentId,
  label,
  buttonClassName,
  children,
}: {
  entryKey: string;
  contentId: string;
  /** Button text, such as "Show why". It does not change when open: aria-expanded carries the state. */
  label: string;
  buttonClassName?: string;
  children: () => ReactNode;
}) {
  const { on } = useRecall();
  const { shown, buttonProps } = useReveal(entryKey, contentId);
  return (
    <>
      {on && (
        <button {...buttonProps} className={buttonClassName}>
          {label}
        </button>
      )}
      <div id={contentId}>{shown ? children() : null}</div>
    </>
  );
}
