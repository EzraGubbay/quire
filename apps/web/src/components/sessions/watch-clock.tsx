'use client';

import { CHAPTER_ACTION_TEXT, CHAPTER_LABEL_TEXT, type Chapter, formatTime, parseTime } from '@quire/shared';
import { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/field';
import { useToast } from '@/components/ui/toast';
import { chapterIndexAt } from '@/core/companion/marks';
import type { useMarks } from './use-marks';
import { useRecordingClock } from './use-recording-clock';
import s from './watch-clock.module.css';

/**
 * The watch strip: a stopwatch the student starts when the recording starts, and a "?" button that stores a mark at
 * the clock's time in one tap. The tap never blocks and never moves focus, so the phone keyboard stays down; a note
 * is optional and added afterwards. The time can be corrected by typing it (or pasting a link with a time).
 */
export function WatchClock({
  sessionId,
  marks,
  chapters,
  onOpenQuestions,
  questionsOpen = false,
}: {
  sessionId: string;
  marks: ReturnType<typeof useMarks>;
  chapters: readonly Chapter[];
  /** Makes the open count a button that shows or hides Clear questions. */
  onOpenQuestions?: () => void;
  questionsOpen?: boolean;
}) {
  const { toast } = useToast();
  const clock = useRecordingClock(sessionId);
  const [setting, setSetting] = useState(false);
  const [typed, setTyped] = useState('');
  const [badTime, setBadTime] = useState(false);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const last = useRef<{ t: number; at: number } | null>(null);
  const setForm = useRef<HTMLFormElement>(null);
  const chapter = clock.running ? chapters[chapterIndexAt(chapters, clock.seconds)] : undefined;
  const open = marks.marks.filter((m) => !m.cleared).length;

  useEffect(() => {
    if (setting) setForm.current?.querySelector('input')?.focus();
  }, [setting]);

  const commitNote = () => {
    if (note?.text.trim()) marks.setNote(note.id, note.text);
    setNote(null);
  };

  const mark = () => {
    const t = clock.seconds;
    const now = Date.now();
    // A double tap lands in the same clock second: keep one mark.
    if (last.current?.t === t && now - last.current.at < 1000) return;
    last.current = { t, at: now };
    commitNote();
    const id = marks.add(t);
    setNote({ id, text: '' });
    toast({
      message: `Marked ${formatTime(t)}`,
      action: {
        label: 'Undo',
        onClick: () => {
          marks.remove(id);
          setNote((n) => (n?.id === id ? null : n));
        },
      },
    });
  };

  const applyTime = () => {
    const t = parseTime(typed);
    if (t === null) {
      setBadTime(true);
      return;
    }
    clock.setTime(t);
    setSetting(false);
    setBadTime(false);
  };

  return (
    <div className={s.strip} data-testid="watch-clock">
      <button type="button" className={s.ctl} onClick={clock.toggle} aria-pressed={clock.running}>
        {clock.running ? 'Pause' : 'Start'}
      </button>
      <div role="timer" aria-live="off" aria-label="Recording time" className={s.time}>
        <button
          type="button"
          className={s.timeBtn}
          aria-label="Set time"
          aria-expanded={setting}
          onClick={() => {
            setTyped(formatTime(clock.seconds));
            setBadTime(false);
            setSetting((v) => !v);
          }}
        >
          <span dir="ltr" data-testid="clock-time">
            {formatTime(clock.seconds)}
          </span>
        </button>
      </div>
      <button type="button" className={s.ctl} onClick={clock.cycleSpeed} aria-label={`Speed ${clock.speed}x`}>
        <span dir="ltr">{clock.speed}×</span>
      </button>
      <button
        type="button"
        className={s.ask}
        onClick={mark}
        aria-label="Mark a question"
        data-testid="mark-btn"
      >
        ?
      </button>
      {onOpenQuestions ? (
        <button
          type="button"
          className={s.ctl}
          data-testid="open-count"
          aria-expanded={questionsOpen}
          aria-controls="companion-questions"
          onClick={onOpenQuestions}
        >
          Questions ({open} open)
        </button>
      ) : (
        <span className={s.count} data-testid="open-count">
          Questions ({open} open)
        </span>
      )}
      {chapter && (
        <p className={s.hint} data-testid="chapter-hint">
          <span>
            {CHAPTER_LABEL_TEXT[chapter.label]}: {CHAPTER_ACTION_TEXT[chapter.action]}
          </span>
          {chapter.action === 'skip' && (
            <button type="button" className={s.ctl} onClick={() => clock.setTime(chapter.end)}>
              Skip to <span dir="ltr">{formatTime(chapter.end)}</span>
            </button>
          )}
          {(chapter.action === '2x' || chapter.action === '1.5x') &&
            clock.speed !== Number.parseFloat(chapter.action) && (
              <button
                type="button"
                className={s.ctl}
                onClick={() => clock.setSpeed(Number.parseFloat(chapter.action))}
              >
                Set <span dir="ltr">{Number.parseFloat(chapter.action)}×</span>
              </button>
            )}
        </p>
      )}
      {setting && (
        <form
          ref={setForm}
          className={s.setForm}
          onSubmit={(e) => {
            e.preventDefault();
            applyTime();
          }}
        >
          <Input
            dir="ltr"
            inputMode="decimal"
            aria-label="Time in the recording"
            placeholder="14:05"
            className={s.field}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setBadTime(false);
            }}
          />
          <button type="submit" className={s.ctl}>
            Set
          </button>
          <button type="button" className={s.ctl} onClick={() => setSetting(false)}>
            Cancel
          </button>
          {badTime && (
            <p role="alert" className={s.bad}>
              Enter a time like 14:05, 1:02:03 or 754s.
            </p>
          )}
        </form>
      )}
      {note && (
        <Input
          dir="auto"
          maxLength={200}
          aria-label="A few words (optional)"
          placeholder="A few words (optional)"
          className={`${s.field} ${s.note}`}
          value={note.text}
          onChange={(e) => setNote({ id: note.id, text: e.target.value })}
          onBlur={commitNote}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitNote();
          }}
        />
      )}
      {clock.running && (
        <button
          type="button"
          className={s.fab}
          onClick={mark}
          aria-label="Mark a question"
          data-testid="mark-fab"
        >
          ?
        </button>
      )}
    </div>
  );
}
