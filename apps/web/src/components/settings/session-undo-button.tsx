'use client';

import { Button } from '@ezragubbay/folio';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { undoSessionRepairAction } from '@/app/actions/session-repair';
import { describeRepairError, UNDO_BLOCKED_REASON } from '@/core/sessions/repair-describe';
import c from './session-check.module.css';

/** Undo for one repair. Only the newest repair can be undone; older ones are disabled and say why. */
export function SessionUndoButton({
  slug,
  repairId,
  canUndo,
}: {
  slug: string;
  repairId: string;
  canUndo: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function undo() {
    setBusy(true);
    setError(null);
    const r = await undoSessionRepairAction(slug, repairId);
    setBusy(false);
    if (r.ok) router.refresh();
    else setError(describeRepairError(r.code, r.error ?? 'Could not undo this repair.'));
  }
  return (
    <div className={c.actions}>
      <Button
        variant="secondary"
        size="sm"
        data-testid="repair-undo"
        disabled={!canUndo || busy}
        title={canUndo ? undefined : UNDO_BLOCKED_REASON}
        onClick={undo}
      >
        {busy ? 'Undoing…' : 'Undo'}
      </Button>
      {!canUndo && (
        <span className={c.muted} data-testid="repair-undo-blocked">
          {UNDO_BLOCKED_REASON}
        </span>
      )}
      {error && (
        <span className={c.error} role="alert" data-testid="repair-undo-error">
          {error}
        </span>
      )}
    </div>
  );
}
