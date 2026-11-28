'use client';

import { Button } from '@ezragubbay/folio';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  applySessionRepairAction,
  type PreviewResult,
  previewSessionRepairAction,
} from '@/app/actions/session-repair';
import { describeOp, describeRepairError, summarizeOps } from '@/core/sessions/repair-describe';
import type { RepairChoice } from '@/core/sessions/repair-ops';
import c from './session-check.module.css';

type Plan = NonNullable<PreviewResult['plan']>;
type Phase = 'idle' | 'loading' | 'preview' | 'confirm' | 'applying';

/**
 * The only interactive part of an anomaly row: Preview shows exactly what a fix would change, Apply asks for an
 * explicit second click, and the server re-plans from fresh data and refuses if anything moved since the preview.
 */
export function SessionRepairControl({ slug, anomalyId }: { slug: string; anomalyId: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('idle');
  const [preview, setPreview] = useState<{ plan: Plan; effect: PreviewResult['effect'] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(choice?: RepairChoice) {
    setPhase('loading');
    setError(null);
    const r = await previewSessionRepairAction(slug, anomalyId, choice);
    if (r.plan) {
      setPreview({ plan: r.plan, effect: r.effect });
      setPhase('preview');
    } else {
      setPreview(null);
      setError(describeRepairError(r.code, r.error ?? 'Could not preview this repair.'));
      setPhase('idle');
    }
  }

  async function apply(plan: Plan) {
    setPhase('applying');
    const r = await applySessionRepairAction(slug, anomalyId, plan.choice, plan.digest);
    if (r.ok) {
      setPreview(null);
      setPhase('idle');
      router.refresh();
    } else {
      setError(describeRepairError(r.code, r.error ?? 'Could not apply this repair.'));
      setPhase('preview');
    }
  }

  const busy = phase === 'loading' || phase === 'applying';
  const plan = preview?.plan;
  return (
    <div className={c.repair} data-testid="repair" data-phase={phase}>
      {phase === 'idle' && (
        <Button variant="secondary" size="sm" data-testid="repair-open" onClick={() => load()}>
          Preview fix
        </Button>
      )}
      {phase === 'loading' && (
        <span className={c.muted} role="status">
          Loading preview…
        </span>
      )}
      {plan && phase !== 'idle' && phase !== 'loading' && (
        <div className={c.preview} data-testid="repair-preview">
          {plan.options.length > 1 && (
            <fieldset className={c.options} disabled={busy}>
              <legend className={c.muted}>Fix by</legend>
              {plan.options.map((o) => (
                <label key={o.choice.kind} className={c.option}>
                  <input
                    type="radio"
                    name={`repair-${anomalyId}`}
                    data-testid="repair-option"
                    data-choice={o.choice.kind}
                    checked={o.choice.kind === plan.choice.kind}
                    onChange={() => load(o.choice)}
                  />{' '}
                  {o.label}
                </label>
              ))}
            </fieldset>
          )}
          <p className={c.summary} data-testid="repair-summary">
            {plan.options.find((o) => o.choice.kind === plan.choice.kind)?.label ?? 'Repair'}:{' '}
            {summarizeOps(plan.ops)}.
          </p>
          <ol className={c.steps} data-testid="repair-steps">
            {plan.ops.map((op, i) => (
              // The ops are fixed for a given preview and never reordered, so the index is a stable key.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <li key={i}>{describeOp(op)}</li>
            ))}
          </ol>
          {plan.warnings.map((w) => (
            <p key={w} className={c.warning} data-testid="repair-warning">
              {w}
            </p>
          ))}
          {preview.effect && (
            <p className={c.muted} data-testid="repair-effect">
              {preview.effect.resolved ? 'This fixes the issue.' : 'The issue stays listed after this fix.'}
              {preview.effect.introduced.length > 0 &&
                ` It would also raise ${preview.effect.introduced.length} new ${preview.effect.introduced.length === 1 ? 'item' : 'items'} in this check.`}
            </p>
          )}
          <p className={c.muted} data-testid="repair-digest">
            Preview {plan.digest.slice(0, 8)}
          </p>
          {phase === 'confirm' && (
            <p className={c.warning} data-testid="repair-confirm-text">
              This changes your data. It can be undone from Recent repairs, newest first.
            </p>
          )}
          <div className={c.actions}>
            {phase === 'preview' ? (
              <Button
                size="sm"
                data-testid="repair-apply"
                disabled={busy}
                onClick={() => setPhase('confirm')}
              >
                Apply…
              </Button>
            ) : (
              <Button size="sm" data-testid="repair-confirm" disabled={busy} onClick={() => apply(plan)}>
                {phase === 'applying' ? 'Applying…' : 'Confirm apply'}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              data-testid="repair-cancel"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setError(null);
                setPhase('idle');
              }}
            >
              Cancel
            </Button>
            {error && (
              <Button
                variant="ghost"
                size="sm"
                data-testid="repair-repreview"
                disabled={busy}
                onClick={() => load()}
              >
                Preview again
              </Button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className={c.error} role="alert" data-testid="repair-error">
          {error}
        </p>
      )}
    </div>
  );
}
