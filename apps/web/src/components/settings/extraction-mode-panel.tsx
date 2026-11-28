'use client';

import { useState, useTransition } from 'react';
import { setExtractionMcpModeAction } from '@/app/actions/extraction-mode';
import type { ExtractionMcpMode, ExtractionMcpState } from '@/core/extraction/settings';
import s from './settings.module.css';

const OPTIONS: { value: ExtractionMcpMode; label: string; hint: string }[] = [
  { value: 'legacy', label: 'Legacy', hint: 'PDF text, as before' },
  {
    value: 'v2',
    label: 'New extraction (v2)',
    hint: 'Slide text where a current extraction exists; other files keep the legacy text',
  },
];

const MODE_LABEL: Record<ExtractionMcpMode, string> = { legacy: 'Legacy', v2: 'New extraction (v2)' };

/** Deterministic (UTC) so server and client render the same text. */
function formatWhen(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Global Settings: which extraction text Claude reads. SYSTEM-WIDE, not per-user. Shown on every device class,
 * so switching back works from a phone.
 */
export function ExtractionModePanel({ state }: { state: ExtractionMcpState }) {
  const [mode, setMode] = useState(state.mode);
  const [changed, setChanged] = useState({ by: state.changedBy, at: state.changedAt });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function choose(next: ExtractionMcpMode) {
    if (next === mode) return;
    const prev = mode;
    setMode(next);
    setError(null);
    start(async () => {
      let res: Awaited<ReturnType<typeof setExtractionMcpModeAction>>;
      try {
        res = await setExtractionMcpModeAction(next);
      } catch {
        res = { error: 'Could not save the setting.' };
      }
      if ('error' in res) {
        setMode(prev);
        setError(res.error);
      } else {
        setChanged({ by: 'you', at: new Date().toISOString() });
      }
    });
  }

  return (
    <section className={s.section} data-testid="extraction-mode" data-mode={mode}>
      <h2 className={s.h2}>Text for Claude</h2>
      <p className={s.help}>
        System-wide: applies to every Claude connection to every course, for all users. Research projects
        always use the legacy text. Takes effect on Claude's next file read; switch back any time.
      </p>
      <div className={s.radios} role="radiogroup" aria-label="Text for Claude">
        {OPTIONS.map((o) => (
          <label key={o.value} className={s.radio} data-active={mode === o.value}>
            <input
              type="radio"
              name="extraction-mcp-mode"
              value={o.value}
              checked={mode === o.value}
              disabled={pending}
              onChange={() => choose(o.value)}
            />
            <span>
              <strong>{o.label}</strong>
              <span className={s.help}>{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className={s.help} data-testid="extraction-mode-current">
        Claude reads: {MODE_LABEL[mode]}
        {changed.by && changed.at ? ` · changed by ${changed.by} at ${formatWhen(changed.at)}` : ''}
      </p>
      {error && (
        <p className={s.help} role="alert" data-testid="extraction-mode-error">
          {error}
        </p>
      )}
    </section>
  );
}
