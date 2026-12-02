'use client';

import { Check, Pencil } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { acceptIndexDraftAction } from '@/app/actions/indexes';
import { useEdit } from './edit-context';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';

/** The header controls for in-place corrections: the Edit toggle, Accept draft (drafts only) and the status line. */
export function IndexEditBar({ view, slug }: ViewProps & { slug: string }) {
  const { editing, setEditing, status, setStatus } = useEdit();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [stale, setStale] = useState(false);

  const accept = () => {
    setStale(false);
    start(async () => {
      const r = await acceptIndexDraftAction(slug, view.key, view.revision);
      if (r.ok) setStatus('Accepted.');
      else {
        setStatus(r.error);
        setStale(r.conflict === 'stale');
      }
    });
  };

  return (
    <div className={s.editBar}>
      <button
        type="button"
        className={s.control}
        aria-pressed={editing}
        data-testid="edit-toggle"
        onClick={() => setEditing(!editing)}
      >
        <Pencil size={13} aria-hidden="true" /> Edit: {editing ? 'on' : 'off'}
      </button>
      {view.draft && (
        <button
          type="button"
          className={s.control}
          disabled={pending}
          data-testid="accept-draft"
          onClick={accept}
        >
          <Check size={13} aria-hidden="true" /> Accept draft
        </button>
      )}
      {stale && (
        <button type="button" className={s.control} onClick={() => router.refresh()}>
          Reload
        </button>
      )}
      <p className={s.editStatus} aria-live="polite" role="status" data-testid="edit-status">
        {status}
      </p>
    </div>
  );
}
