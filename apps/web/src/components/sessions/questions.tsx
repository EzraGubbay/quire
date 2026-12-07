'use client';

import {
  CHAPTER_LABEL_TEXT,
  type Chapter,
  type CompanionMark,
  formatTime,
  MARK_LEAD_IN,
} from '@quire/shared';
import { useMemo, useState } from 'react';
import { Input } from '@/components/ui/field';
import { useToast } from '@/components/ui/toast';
import { clearQuestionsMessage } from '@/core/companion/clear-message';
import { groupMarks } from '@/core/companion/marks';
import { TimeLink } from './companion-timeline';
import s from './questions.module.css';
import type { useMarks } from './use-marks';

/** One mark: its time (a link into the recording, a little before the tap), a note, Cleared, and Delete. */
function Row({
  mark,
  url,
  status,
  marks,
}: {
  mark: CompanionMark;
  url: string | null;
  status: 'pending' | 'failed' | undefined;
  marks: ReturnType<typeof useMarks>;
}) {
  const { toast } = useToast();
  const [text, setText] = useState(mark.note ?? '');
  const time = formatTime(mark.t);
  const save = () => {
    if (text.trim() !== (mark.note ?? '')) marks.setNote(mark.id, text);
  };
  return (
    <li className={s.row} data-testid="question-row" data-cleared={mark.cleared}>
      <TimeLink
        url={url}
        seconds={Math.max(0, mark.t - MARK_LEAD_IN)}
        className={s.time}
        label={`Open at mark ${time}`}
      >
        <span dir="ltr">{time}</span>
      </TimeLink>
      <Input
        dir="auto"
        maxLength={200}
        aria-label={`Note for mark at ${time}`}
        placeholder="A few words (optional)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
        }}
      />
      <label className={s.cleared}>
        <input
          type="checkbox"
          checked={mark.cleared}
          onChange={(e) => marks.setCleared([mark.id], e.target.checked)}
        />{' '}
        Cleared
      </label>
      <button
        type="button"
        className={s.btn}
        aria-label={`Delete mark at ${time}`}
        onClick={() => {
          marks.remove(mark.id);
          toast({
            message: `Deleted ${time}`,
            action: { label: 'Undo', onClick: () => marks.restore(mark) },
          });
        }}
      >
        Delete
      </button>
      {status === 'failed' && (
        <button type="button" className={s.btn} onClick={() => marks.retry(mark.id)}>
          Retry
        </button>
      )}
    </li>
  );
}

/**
 * Clear questions: the session's "?" marks by chapter, to tick off, annotate or delete, and to hand to a chat.
 * "Ask in chat" opens a new chat with the open marks as a drafted question; it never sends by itself and the message
 * never holds the recording link. Notes and summaries are plain text, direction chosen per text.
 */
export function ClearQuestions({
  marks,
  chapters,
  url,
  deck,
  heading,
  courseName,
}: {
  marks: ReturnType<typeof useMarks>;
  chapters: readonly Chapter[];
  url: string | null;
  deck: { id: string; title: string } | null;
  heading: string;
  courseName: string;
}) {
  const { toast } = useToast();
  const [showCleared, setShowCleared] = useState(false);
  const open = marks.marks.filter((m) => !m.cleared);
  const cleared = marks.marks.length - open.length;
  const message = useMemo(
    () => clearQuestionsMessage({ heading, courseName, chapters, marks: marks.marks }),
    [heading, courseName, chapters, marks.marks],
  );
  const groups = groupMarks(chapters, showCleared ? marks.marks : open);

  const ask = () =>
    window.dispatchEvent(
      new CustomEvent('quire:ask', {
        detail: { documentId: deck?.id, documentTitle: deck?.title, draft: message },
      }),
    );
  const copy = () => {
    const write = navigator.clipboard?.writeText(message);
    if (!write) {
      toast({ message: "Copy isn't available here" });
      return;
    }
    write.then(
      () => toast({ message: 'Copied' }),
      () => toast({ message: "Copy isn't available here" }),
    );
  };

  return (
    <div className={s.view} id="companion-questions" data-testid="clear-questions">
      <div className={s.head}>
        <h2 className={s.title}>Clear questions</h2>
        <button type="button" className={s.btn} disabled={open.length === 0} onClick={ask}>
          Ask in chat ({open.length})
        </button>
        <button type="button" className={s.btn} disabled={open.length === 0} onClick={copy}>
          Copy
        </button>
        <button
          type="button"
          className={s.btn}
          disabled={open.length === 0}
          onClick={() =>
            marks.setCleared(
              open.map((m) => m.id),
              true,
            )
          }
        >
          Mark all cleared
        </button>
        {cleared > 0 && (
          <button
            type="button"
            className={s.btn}
            aria-pressed={showCleared}
            onClick={() => setShowCleared((v) => !v)}
          >
            Show cleared ({cleared})
          </button>
        )}
      </div>
      {groups.length === 0 && <p className={s.empty}>No open questions.</p>}
      {groups.map((g) => (
        <section
          key={g.index}
          className={s.group}
          aria-label={g.chapter ? undefined : 'Outside the chapter map'}
        >
          {chapters.length > 0 && (
            <h3 className={s.groupHead}>
              {g.chapter ? (
                <>
                  <span dir="ltr" className={s.times}>
                    {formatTime(g.chapter.start)}–{formatTime(g.chapter.end)}
                  </span>
                  <span className={s.chip} data-label={g.chapter.label}>
                    {CHAPTER_LABEL_TEXT[g.chapter.label]}
                  </span>
                  <span dir="auto" className={s.summary}>
                    {g.chapter.summary}
                  </span>
                </>
              ) : (
                <span className={s.summary}>Outside the chapter map</span>
              )}
            </h3>
          )}
          <ul className={s.rows}>
            {g.marks.map((m) => (
              <Row
                key={`${m.id}:${m.note ?? ''}`}
                mark={m}
                url={url}
                status={marks.status[m.id]}
                marks={marks}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
