import type { ExtractionState } from '@/core/extraction/compare';
import { ExtractionActions } from './extraction-actions';
import { STATE_LABEL, STATE_ORDER } from './extraction-state';
import s from './settings.module.css';

/** Global Settings: deck counts per extraction state across every course, and the buttons for all of them. */
export function ExtractionSummary({ counts }: { counts: Record<ExtractionState, number> }) {
  const shown = STATE_ORDER.filter((state) => counts[state] > 0);
  return (
    <section className={s.section} data-testid="extraction-summary">
      <h2 className={s.h2}>Extraction (preview)</h2>
      <p className={s.help}>
        Background text extraction across all courses. Claude reads it only when Text for Claude (above) is
        set to New extraction; open a course's settings to compare it. The buttons here act on every course
        (cancelling also covers research decks).
      </p>
      {shown.length > 0 && (
        <p className={s.help} data-testid="extraction-summary-counts">
          {shown.map((state) => `${counts[state]} ${STATE_LABEL[state].toLowerCase()}`).join(' · ')}
        </p>
      )}
      <ExtractionActions allowForce={false} />
    </section>
  );
}
