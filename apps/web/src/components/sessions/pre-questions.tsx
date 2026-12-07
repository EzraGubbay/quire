'use client';

import type { PreQuestion } from '@quire/shared';
import { useEffect, useRef, useState } from 'react';
import { savePreQuestionAnswerAction } from '@/app/actions/session-companions';
import { Textarea } from '@/components/ui/field';
import s from './companion.module.css';

type Status = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

/**
 * The questions to think about before watching, each with a plain-text answer box that autosaves (1.5 s after the
 * last keystroke, and straight away on blur). Questions and answers are plain text, direction chosen per text.
 */
export function PreQuestions({
  slug,
  sessionId,
  questions,
}: {
  slug: string;
  sessionId: string;
  questions: PreQuestion[];
}) {
  return (
    <ol className={s.pre} data-testid="pre-questions">
      {questions.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed per render and two questions may share text
        <li key={`${i}-${p.q}`} className={s.preItem}>
          <div className={s.preQ}>
            <span dir="auto">{p.q}</span>
            {p.prediction && <span className={s.chip}>Prediction</span>}
          </div>
          <AnswerBox slug={slug} sessionId={sessionId} index={i} q={p.q} initial={p.answer ?? ''} />
        </li>
      ))}
    </ol>
  );
}

function AnswerBox({
  slug,
  sessionId,
  index,
  q,
  initial,
}: {
  slug: string;
  sessionId: string;
  index: number;
  q: string;
  initial: string;
}) {
  const [text, setText] = useState(initial);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(text);
  const dirty = useRef(false);

  const save = async (answer: string) => {
    if (timer.current) clearTimeout(timer.current);
    dirty.current = false;
    setStatus('saving');
    try {
      const res = await savePreQuestionAnswerAction(slug, sessionId, { index, q, answer });
      if (res.error) {
        setError(res.error);
        setStatus('error');
      } else {
        setError('');
        // A keystroke during the save keeps the box dirty; the next flush saves it.
        setStatus(dirty.current ? 'dirty' : 'saved');
      }
    } catch {
      setError('Could not save the answer.');
      setStatus('error');
    }
  };

  const onChange = (value: string) => {
    setText(value);
    latest.current = value;
    dirty.current = true;
    setStatus('dirty');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(value), 1500);
  };
  const flush = () => {
    if (dirty.current) void save(latest.current);
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const onUnload = () => flushRef.current();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  return (
    <div className={s.answer}>
      <Textarea
        dir="auto"
        rows={3}
        maxLength={4000}
        aria-label={`Your answer to: ${q}`}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onBlur={flush}
      />
      <span className={s.answerStatus} data-testid="answer-status" data-status={status}>
        {status === 'saving' ? 'Saving' : status === 'saved' ? 'Saved' : status === 'dirty' ? 'Unsaved' : ''}
      </span>
      {error && (
        <p role="alert" className={s.linkError}>
          {error}
        </p>
      )}
    </div>
  );
}
