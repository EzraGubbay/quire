import NextLink from 'next/link';
import type { ExtractionOverview } from '@/lib/extraction-preview';
import { ExtractionActions } from './extraction-actions';
import { STATE_LABEL, STATE_ORDER } from './extraction-state';
import s from './settings.module.css';

/** Course Settings: how many decks are in each extraction state, the two buttons, and the link to the comparison. */
export function ExtractionPanel({
  slug,
  base,
  overview,
}: {
  slug: string;
  base: string;
  overview: ExtractionOverview;
}) {
  const shown = STATE_ORDER.filter((state) => overview.counts[state] > 0);
  return (
    <section id="extraction" className={s.section} data-testid="extraction-panel">
      <h2 className={s.h2}>Extraction (preview)</h2>
      <p className={s.help}>
        New text extraction runs in the background. Claude reads it only when Text for Claude in Settings is
        set to New extraction. Compare it here.
      </p>
      {shown.length === 0 ? (
        <p className={s.help} data-testid="extraction-empty">
          This course has no decks yet.
        </p>
      ) : (
        <p className={s.help} data-testid="extraction-counts">
          {shown.map((state, i) => (
            <span key={state} data-state={state}>
              {i > 0 && ' · '}
              {overview.counts[state]} {STATE_LABEL[state].toLowerCase()}
            </span>
          ))}
        </p>
      )}
      <ExtractionActions slug={slug} />
      <p className={s.help}>
        <NextLink href={`${base}/settings/extraction`} data-testid="extraction-open">
          Open extraction preview
        </NextLink>
      </p>
    </section>
  );
}
