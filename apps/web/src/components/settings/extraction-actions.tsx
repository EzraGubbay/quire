'use client';

import { Button } from '@ezragubbay/folio';
import { useState, useTransition } from 'react';
import {
  cancelQueuedExtractionsAction,
  reextractAllCoursesAction,
  reextractCourseAction,
} from '@/app/actions/extraction';
import s from './settings.module.css';

/**
 * The only controls of the extraction preview: queue a re-extraction, or cancel what is queued. For one course, or
 * (without a slug) for every course.
 */
export function ExtractionActions({ slug, allowForce = true }: { slug?: string; allowForce?: boolean }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const reextract = (force: boolean) =>
    start(async () => {
      const r = await (slug === undefined
        ? reextractAllCoursesAction(force)
        : reextractCourseAction(slug, force));
      setResult(
        'error' in r
          ? r.error
          : `Queued ${r.queued}, already queued ${r.alreadyQueued}, up to date ${r.upToDate}, not eligible ${r.ineligible}.`,
      );
    });
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <Button
        variant="secondary"
        size="sm"
        disabled={pending}
        data-testid="extraction-reextract"
        onClick={() => reextract(false)}
      >
        {pending ? 'Working…' : 'Re-extract changed'}
      </Button>
      {allowForce && (
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          data-testid="extraction-reextract-all"
          onClick={() => reextract(true)}
        >
          Re-extract everything
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={pending}
        data-testid="extraction-cancel"
        onClick={() =>
          start(async () => {
            const r = await cancelQueuedExtractionsAction(slug);
            setResult('error' in r ? r.error : `Cancelled ${r.cancelled} queued.`);
          })
        }
      >
        Cancel queued
      </Button>
      {result && (
        <span className={s.help} data-testid="extraction-result" role="status">
          {result}
        </span>
      )}
    </div>
  );
}
