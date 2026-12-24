'use client';

import { Button } from '@ezragubbay/folio';
import { useState, useTransition } from 'react';
import { estimatePagesFlipAction, setExtractionPagesModeAction } from '@/app/actions/extraction-pages';
import type { PagesSwitchEstimate } from '@/core/extraction/pages-estimate';
import type { ExtractionPagesMode, ExtractionPagesState } from '@/core/extraction/settings';
import s from './settings.module.css';

const MODE_LABEL: Record<ExtractionPagesMode, string> = { legacy: 'Legacy', v2: 'New extraction (v2)' };

/** Deterministic (UTC) so server and client render the same text. */
const formatWhen = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const usd = (v: number) => `$${v.toFixed(v < 1 ? 4 : 2)}`;
const n = (v: number) => v.toLocaleString('en-US');

function EstimateTable({ e }: { e: PagesSwitchEstimate }) {
  const rows: [string, string][] = [
    ['Documents to change', `${n(e.changedDocs)} of ${n(e.docs)}`],
    ['Pages with new text', `${n(e.changedPages)} of ${n(e.pages)}`],
    ['Chunks to embed', n(e.chunks)],
    ['Tokens', `${n(e.tokensTypical)} (at most ${n(e.tokensCeiling)})`],
    ['Cost', `${usd(e.usdTypical)} (at most ${usd(e.usdCeiling)})`],
    ['Model', e.model],
    ['AI spend this month (system-wide)', `${usd(e.mtdUsd)} of ${usd(e.capUsd)}`],
  ];
  return (
    <table className={s.table} data-testid="extraction-pages-estimate">
      <caption className={s.help}>Estimate for switching to {MODE_LABEL[e.mode]}</caption>
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Global Settings: which extraction text search, AI chat and note synthesis read. SYSTEM-WIDE, not per-user.
 * The switch to v2 costs money (it embeds again), so it opens only after its estimate; going back needs none.
 * Already on legacy, going back re-queues a restore only when its estimate still finds documents to restore
 * (restore jobs that died, for example on the AI budget), so a retry never needs a paid trip through v2.
 */
export function ExtractionPagesPanel({ state }: { state: ExtractionPagesState }) {
  const [mode, setMode] = useState(state.mode);
  const [changed, setChanged] = useState({ by: state.changedBy, at: state.changedAt });
  const [estimate, setEstimate] = useState<PagesSwitchEstimate | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  /** Run an action; a thrown error reads as `failure`. */
  function run<T extends object>(
    action: () => Promise<T | { error: string }>,
    failure: string,
    ok: (value: T) => void,
  ) {
    setError(null);
    setResult(null);
    start(async () => {
      let res: T | { error: string };
      try {
        res = await action();
      } catch {
        res = { error: failure };
      }
      if ('error' in res) setError(res.error);
      else ok(res);
    });
  }

  const quote = (target: ExtractionPagesMode) => {
    setEstimate(null);
    run(() => estimatePagesFlipAction(target), 'Could not estimate the cost.', setEstimate);
  };

  const choose = (next: ExtractionPagesMode) =>
    run(
      () => setExtractionPagesModeAction(next),
      'Could not save the setting.',
      ({ counts }) => {
        setMode(next);
        setChanged({ by: 'you', at: new Date().toISOString() });
        setEstimate(null);
        setResult(
          `Queued ${counts.queued}, already queued ${counts.alreadyQueued}, up to date ${counts.upToDate}.`,
        );
      },
    );

  return (
    <section className={s.section} data-testid="extraction-pages" data-mode={mode}>
      <h2 className={s.h2}>Text for search and AI chat</h2>
      <p className={s.help}>
        System-wide: applies to search, AI chat and note synthesis in every course, for all users. Research
        projects always use the legacy text. Switching rewrites the stored page text and embeds it again in
        the background; the text written at upload is kept, so you can switch back.
      </p>
      <p className={s.help} data-testid="extraction-pages-current">
        Search and AI chat read: {MODE_LABEL[mode]}
        {changed.by && changed.at ? ` · changed by ${changed.by} at ${formatWhen(changed.at)}` : ''}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => quote('v2')}>
          Estimate switching to v2
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => quote('legacy')}>
          Estimate going back
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || estimate?.mode !== 'v2'}
          onClick={() => choose('v2')}
        >
          Switch to v2
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={
            pending || (mode === 'legacy' && !(estimate?.mode === 'legacy' && estimate.changedDocs > 0))
          }
          onClick={() => choose('legacy')}
        >
          Back to legacy
        </Button>
      </div>
      {pending && <p className={s.help}>Working…</p>}
      {estimate && <EstimateTable e={estimate} />}
      {result && (
        <p className={s.help} role="status">
          {result}
        </p>
      )}
      {error && (
        <p className={s.help} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
