'use client';

import { useId, useState } from 'react';
import { Segmented } from '@/components/ui/segmented';
import { cardKey } from '@/lib/index-entries';
import { EditEntryButton } from './edit-button';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { useRecall, useReveal } from './recall';

type CardsIndex = Extract<ViewProps['view']['index'], { kind: 'cards' }>;
type Card = CardsIndex['data']['cards'][number];
type Prompt = 'title' | 'cue';

/** Stored Markdown comes from the server as HTML; the plain text is only a fallback when the server sent none. */
function Md({ html, text }: { html: string | undefined; text: string }) {
  if (text === '') return null;
  return html !== undefined ? <EntryHtml html={html} /> : <p>{text}</p>;
}

function TechniqueCard({
  entryKey,
  position,
  card,
  html,
  href,
  prompt,
}: {
  entryKey: string;
  /** 1-based position in the shown list, used for the heading while the title is hidden. */
  position: number;
  card: Card;
  html: Record<string, string>;
  href: string | undefined;
  prompt: Prompt;
}) {
  const contentId = `${useId()}-move`;
  const { on } = useRecall();
  const { shown, buttonProps } = useReveal(entryKey, contentId);
  const fields = card.fields ?? [];
  const hasMove = card.body !== '' || fields.length > 0;
  const titleHidden = on && prompt === 'cue' && !shown;
  return (
    <article className={s.card} data-entry={entryKey}>
      <header className={s.cardHead}>
        <h3 className={s.cardTitle} dir="auto">
          {titleHidden ? (
            <>
              Card <span dir="ltr">{position}</span>
            </>
          ) : (
            <IndexText text={card.title} />
          )}
        </h3>
        <UnitBadge unit={card.unit} />
        {card.where && <WhereLink where={card.where} href={href} />}
        <EditEntryButton entryKey={entryKey} label={titleHidden ? `card ${position}` : card.title} />
      </header>
      <div className={s.cardCue}>
        <Md html={html[`${entryKey}#cue`]} text={card.cue} />
      </div>
      {on && (hasMove || prompt === 'cue') && (
        <button {...buttonProps} className={s.control}>
          Show the move
        </button>
      )}
      <div id={contentId} className={s.cardMove}>
        {shown && hasMove ? (
          <>
            <Md html={html[`${entryKey}#body`]} text={card.body} />
            {fields.length > 0 && (
              <dl className={s.cardFields}>
                {fields.map((f, i) => (
                  // Fields are an ordered list with no id; the stored position is their identity.
                  // biome-ignore lint/suspicious/noArrayIndexKey: position is the field's identity (the walker keys it the same way)
                  <div key={i} className={s.cardField}>
                    <dt dir="auto">{f.name}</dt>
                    <dd>
                      <Md html={html[`${entryKey}#f${i}`]} text={f.value} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        ) : null}
      </div>
    </article>
  );
}

/**
 * Technique cards: the title and cue are the prompt; the move (body, then the fields in stored order) sits behind
 * "Show the move" while recall is on. "Cue only" also hides the title, so the student recalls from the cue alone.
 * The prompt mode is component state and is not stored.
 */
export function CardsView({ view }: ViewProps) {
  const { index } = view;
  const { on } = useRecall();
  const [prompt, setPrompt] = useState<Prompt>('title');
  if (index.kind !== 'cards') return null;
  const seen = new Map<number, number>();
  return (
    <div data-testid="index-cards">
      {on && (
        <div className={s.treeControls}>
          <span className={s.hint}>Prompt with</span>
          <Segmented<Prompt>
            aria-label="Prompt with"
            size="sm"
            value={prompt}
            onChange={setPrompt}
            options={[
              { value: 'title', label: 'Title and cue' },
              { value: 'cue', label: 'Cue only' },
            ]}
          />
        </div>
      )}
      <div className={s.cardGrid}>
        {index.data.cards.map((c, i) => {
          const nth = seen.get(c.unit) ?? 0;
          seen.set(c.unit, nth + 1);
          const key = cardKey(c.unit, nth);
          return (
            <TechniqueCard
              key={key}
              entryKey={key}
              position={i + 1}
              card={c}
              html={view.html}
              href={view.hrefs[key]}
              prompt={prompt}
            />
          );
        })}
      </div>
    </div>
  );
}
