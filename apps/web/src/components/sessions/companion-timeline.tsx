'use client';

import {
  CHAPTER_ACTION_TEXT,
  CHAPTER_LABEL_TEXT,
  type Chapter,
  formatTime,
  recordingUrlAt,
} from '@quire/shared';
import type { CSSProperties, ReactNode } from 'react';
import { useToast } from '@/components/ui/toast';
import s from './companion.module.css';

/**
 * A moment of the recording. With a recording link on a host whose deep-link form is known (YouTube, Vimeo,
 * Panopto) it is an anchor that opens the recording at `seconds`; otherwise it is a button that copies the time,
 * so the student can seek by hand. The recording is never embedded or fetched.
 */
export function TimeLink({
  url,
  seconds,
  children,
  className,
  style,
  label,
  data,
}: {
  url: string | null;
  seconds: number;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** The accessible name; when omitted the children name it. */
  label?: string;
  /** `data-*` attributes (without the prefix) for tests and styling. */
  data?: Record<string, string>;
}) {
  const { toast } = useToast();
  const attrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  const href = url ? recordingUrlAt(url, seconds) : null;
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
        style={style}
        aria-label={label}
        {...attrs}
      >
        {children}
      </a>
    );
  }
  const t = formatTime(seconds);
  return (
    <button
      type="button"
      className={className}
      style={style}
      aria-label={label}
      {...attrs}
      onClick={() => {
        void navigator.clipboard?.writeText(t)?.catch(() => {});
        toast({ message: `Copied ${t}` });
      }}
    >
      {children}
    </button>
  );
}

/** The accessible name of a chapter segment, e.g. "12:30 to 18:00, proof, try first: <summary>". */
function chapterName(c: Chapter): string {
  return `${formatTime(c.start)} to ${formatTime(c.end)}, ${CHAPTER_LABEL_TEXT[c.label]}, ${CHAPTER_ACTION_TEXT[c.action]}: ${c.summary}`;
}

/** One bar for the whole recording: a segment per chapter (width = its length), spacers for the gaps. */
export function CompanionTimeline({ chapters, url }: { chapters: Chapter[]; url: string | null }) {
  if (chapters.length === 0) return null;
  const items: ReactNode[] = [];
  let cursor = 0;
  for (const c of chapters) {
    if (c.start > cursor) {
      items.push(
        <span key={`gap-${cursor}`} className={s.gap} style={{ flexGrow: c.start - cursor }} aria-hidden />,
      );
    }
    items.push(
      <TimeLink
        key={`ch-${c.start}`}
        url={url}
        seconds={c.start}
        className={s.segment}
        style={{ flexGrow: Math.max(1, c.end - c.start) }}
        label={chapterName(c)}
        data={{ testid: 'chapter-segment', label: c.label, start: String(c.start) }}
      >
        <span className={s.segmentMark} data-label={c.label} aria-hidden />
      </TimeLink>,
    );
    cursor = c.end;
  }
  return (
    <div className={s.timeline} data-testid="companion-timeline" role="group" aria-label="Chapter timeline">
      {items}
    </div>
  );
}
