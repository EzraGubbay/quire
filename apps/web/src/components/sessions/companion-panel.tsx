'use client';

import {
  CHAPTER_ACTION_TEXT,
  CHAPTER_LABEL_TEXT,
  CHAPTER_LABELS,
  formatTime,
  isHttpsUrl,
} from '@quire/shared';
import NextLink from 'next/link';
import { useState, useTransition } from 'react';
import { setRecordingUrlAction } from '@/app/actions/session-companions';
import { useProject } from '@/components/project-context';
import { Input } from '@/components/ui/field';
import type { CompanionView } from '@/lib/session-companions';
import s from './companion.module.css';
import { CompanionTimeline } from './companion-timeline';
import { PreQuestions } from './pre-questions';
import { ClearQuestions } from './questions';
import { useMarks } from './use-marks';
import { WatchClock } from './watch-clock';

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** The inline editor for the recording link: Save, Remove (when there is one) and Cancel. */
function LinkForm({
  slug,
  sessionId,
  current,
  onDone,
}: {
  slug: string;
  sessionId: string;
  current: string | null;
  onDone: () => void;
}) {
  const [value, setValue] = useState(current ?? '');
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const submit = (url: string) =>
    start(async () => {
      try {
        const res = await setRecordingUrlAction(slug, sessionId, url);
        if (res.error) setError(res.error);
        else onDone();
      } catch {
        setError('Could not save the link.');
      }
    });
  return (
    <form
      className={s.linkForm}
      onSubmit={(e) => {
        e.preventDefault();
        submit(value);
      }}
    >
      <Input
        type="url"
        dir="ltr"
        aria-label="Recording link"
        placeholder="https://"
        value={value}
        maxLength={2048}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" className={s.toggle} disabled={pending}>
        Save
      </button>
      {current && (
        <button type="button" className={s.toggle} disabled={pending} onClick={() => submit('')}>
          Remove
        </button>
      )}
      <button type="button" className={s.toggle} disabled={pending} onClick={onDone}>
        Cancel
      </button>
      {error && (
        <p role="alert" className={s.linkError} data-testid="recording-link-error">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * The recording companion on the session page: the recording link (editable here), the chapter timeline and
 * chapter list, and the pre-questions. Every string here was written by an assistant or the student, so it is
 * rendered as plain text only.
 */
export function SessionCompanionPanel({
  slug,
  sessionId,
  companion,
  deck = null,
  heading = 'this session',
}: {
  slug: string;
  sessionId: string;
  companion: CompanionView | null;
  /** The deck a chat about the marks is scoped to. */
  deck?: { id: string; title: string } | null;
  /** The session's name, for the message handed to a chat. */
  heading?: string;
}) {
  const { base, name: courseName } = useProject();
  const [open, setOpen] = useState(false);
  const [preOpen, setPreOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [qOpen, setQOpen] = useState(false);
  const marks = useMarks(slug, sessionId, companion?.marks ?? []);
  const chapters = companion?.chapters ?? [];
  const refTitles = companion?.refTitles ?? {};
  const questions = companion?.preQuestions ?? [];
  // The stored value was validated on write; check again here because it becomes a clickable href.
  const url = companion?.recordingUrl && isHttpsUrl(companion.recordingUrl) ? companion.recordingUrl : null;
  const host = url ? hostOf(url) : '';
  const answered = questions.filter((p) => p.answer).length;
  return (
    <section className={s.panel} data-testid="companion-panel" aria-label="Recording companion">
      <WatchClock
        sessionId={sessionId}
        marks={marks}
        chapters={chapters}
        onOpenQuestions={() => setQOpen((o) => !o)}
        questionsOpen={qOpen}
      />
      <div className={s.bar}>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={s.recording}
            data-testid="recording-link"
          >
            Recording <span dir="ltr">{host}</span>
          </a>
        )}
        {!editing && (
          <button type="button" className={s.toggle} onClick={() => setEditing(true)}>
            {url ? 'Edit link' : 'Add recording link'}
          </button>
        )}
        <CompanionTimeline chapters={chapters} url={url} />
        {questions.length > 0 && (
          <button
            type="button"
            className={s.toggle}
            aria-expanded={preOpen}
            aria-controls="companion-pre"
            onClick={() => setPreOpen((o) => !o)}
          >
            Before you watch ({answered}/{questions.length})
          </button>
        )}
        {chapters.length > 0 && (
          <button
            type="button"
            className={s.toggle}
            aria-expanded={open}
            aria-controls="companion-chapters"
            onClick={() => setOpen((o) => !o)}
          >
            Chapters ({chapters.length})
          </button>
        )}
      </div>
      {qOpen && (
        <ClearQuestions
          marks={marks}
          chapters={chapters}
          url={url}
          deck={deck}
          heading={heading}
          courseName={courseName}
        />
      )}
      {editing && (
        <LinkForm slug={slug} sessionId={sessionId} current={url} onDone={() => setEditing(false)} />
      )}
      {preOpen && questions.length > 0 && (
        <div id="companion-pre">
          <PreQuestions slug={slug} sessionId={sessionId} questions={questions} />
        </div>
      )}
      {chapters.length > 0 && (
        <ul className={s.legend} aria-label="Chapter colours">
          {CHAPTER_LABELS.map((l) => (
            <li key={l} className={s.legendItem}>
              <span className={s.swatch} data-label={l} aria-hidden /> {CHAPTER_LABEL_TEXT[l]}
            </li>
          ))}
        </ul>
      )}
      {open && chapters.length > 0 && (
        <ol id="companion-chapters" className={s.chapters} data-testid="companion-chapters">
          {chapters.map((c) => (
            <li key={c.start} className={s.chapter}>
              <span dir="ltr" className={s.times}>
                {formatTime(c.start)}–{formatTime(c.end)}
              </span>
              <span className={s.chip} data-label={c.label}>
                {CHAPTER_LABEL_TEXT[c.label]}
              </span>
              <span className={s.chip}>{CHAPTER_ACTION_TEXT[c.action]}</span>
              <span dir="auto" className={s.summary}>
                {c.summary}
              </span>
              {(c.refs ?? []).map((r) => {
                const title = refTitles[r.fileId];
                return (
                  <NextLink
                    key={`${r.fileId}-${r.page}`}
                    href={`${base}/documents/${r.fileId}?page=${r.page}`}
                    className={s.ref}
                    dir="auto"
                  >
                    {title ? `${title}, p. ${r.page}` : `p. ${r.page}`}
                  </NextLink>
                );
              })}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
