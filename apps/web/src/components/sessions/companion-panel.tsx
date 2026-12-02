'use client';

import {
  CHAPTER_ACTION_TEXT,
  CHAPTER_LABEL_TEXT,
  CHAPTER_LABELS,
  formatTime,
  isHttpsUrl,
} from '@quire/shared';
import NextLink from 'next/link';
import { useState } from 'react';
import { useProject } from '@/components/project-context';
import type { CompanionView } from '@/lib/session-companions';
import s from './companion.module.css';
import { CompanionTimeline } from './companion-timeline';

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * The recording companion on the session page: the recording link, the chapter timeline and the chapter list.
 * Every string here was written by an assistant or the student, so it is rendered as plain text only.
 */
export function SessionCompanionPanel({ companion }: { companion: CompanionView | null }) {
  const { base } = useProject();
  const [open, setOpen] = useState(false);
  if (!companion) return null;
  const { chapters, refTitles } = companion;
  // The stored value was validated on write; check again here because it becomes a clickable href.
  const url = companion.recordingUrl && isHttpsUrl(companion.recordingUrl) ? companion.recordingUrl : null;
  if (!url && chapters.length === 0) return null;
  const host = url ? hostOf(url) : '';
  return (
    <section className={s.panel} data-testid="companion-panel" aria-label="Recording companion">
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
        <CompanionTimeline chapters={chapters} url={url} />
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
