'use client';

import { Button } from '@ezragubbay/folio';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  applySessionRepairAction,
  type PreviewResult,
  previewSessionRepairAction,
} from '@/app/actions/session-repair';
import { describeRepairError, summarizeOps } from '@/core/sessions/repair-describe';
import type { RepairChoice } from '@/core/sessions/repair-ops';
import { RepairOpText } from './repair-op-text';
import c from './session-check.module.css';
import s from './settings.module.css';

type Plan = NonNullable<PreviewResult['plan']>;
type Phase = 'preview' | 'confirm' | 'applying';
export interface RepairSessionChoice {
  id: string;
  kind: string;
  label: string;
}

/**
 * The only interactive part of an anomaly row: Preview shows exactly what a fix would change, Apply asks for an
 * explicit second click, and the server re-plans from fresh data and refuses if anything moved since the preview.
 * `sessions` feeds the attach picker (decks without a session); `members` are the sessions of a duplicate number.
 */
export function SessionRepairControl({
  slug,
  anomalyId,
  anomalyKind,
  sessions = [],
  members = [],
}: {
  slug: string;
  anomalyId: string;
  anomalyKind?: string;
  sessions?: RepairSessionChoice[];
  members?: RepairSessionChoice[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState<Phase>('preview');
  const [preview, setPreview] = useState<{ plan: Plan; effect: PreviewResult['effect'] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The choice being previewed. "Preview again" re-sends it, so a picked session or number is not lost. */
  const [choice, setChoice] = useState<RepairChoice | undefined>(undefined);
  const [numText, setNumText] = useState('');

  async function load(next?: RepairChoice) {
    setOpen(true);
    setLoading(true);
    setError(null);
    setChoice(next);
    const r = await previewSessionRepairAction(slug, anomalyId, next);
    setLoading(false);
    setPhase('preview');
    if (r.plan) {
      setPreview({ plan: r.plan, effect: r.effect });
      setChoice(r.plan.choice);
      if (r.plan.choice.kind === 'renumber') setNumText(String(r.plan.choice.number ?? ''));
    } else {
      // Keep the picked choice and the inputs: the owner fixes the number or session and previews again.
      setPreview(null);
      setError(describeRepairError(r.code, r.error ?? 'Could not preview this repair.'));
    }
  }

  async function apply(plan: Plan) {
    setPhase('applying');
    const r = await applySessionRepairAction(slug, anomalyId, plan.choice, plan.digest);
    if (r.ok) {
      setOpen(false);
      setPreview(null);
      setChoice(undefined);
      setPhase('preview');
      router.refresh();
    } else {
      setError(describeRepairError(r.code, r.error ?? 'Could not apply this repair.'));
      setPhase('preview');
    }
  }

  const busy = loading || phase === 'applying';
  const plan = preview?.plan;
  const kind = choice?.kind;
  const picked = choice && 'sessionId' in choice ? choice.sessionId : undefined;
  const keepId = choice?.kind === 'merge' ? choice.keepId : undefined;
  const typedNumber = numText.trim() === '' ? undefined : Number(numText);
  const number = typedNumber !== undefined && Number.isInteger(typedNumber) ? typedNumber : undefined;
  const renumber = (sessionId: string | undefined, n: number | undefined): RepairChoice => ({
    kind: 'renumber',
    sessionId,
    number: n,
  });

  const commitNumber = () => {
    const current = plan?.choice.kind === 'renumber' ? plan.choice.number : undefined;
    if (number !== undefined && number !== current) load(renumber(picked, number));
  };

  if (!open) {
    return (
      <div className={c.repair} data-testid="repair" data-phase="idle">
        <Button variant="secondary" size="sm" data-testid="repair-open" onClick={() => load()}>
          Preview fix
        </Button>
      </div>
    );
  }
  return (
    <div className={c.repair} data-testid="repair" data-phase={loading ? 'loading' : phase}>
      <div className={c.preview} data-testid="repair-preview">
        {plan && plan.options.length > 1 && (
          <fieldset className={c.options} disabled={busy}>
            <legend className={c.muted}>Fix by</legend>
            {plan.options.map((o) => (
              <label key={o.choice.kind} className={c.option}>
                <input
                  type="radio"
                  name={`repair-${anomalyId}`}
                  data-testid="repair-option"
                  data-choice={o.choice.kind}
                  checked={o.choice.kind === kind}
                  onChange={() => load(o.choice)}
                />{' '}
                <bdi>{o.label}</bdi>
              </label>
            ))}
          </fieldset>
        )}
        {anomalyKind === 'unnumbered_deck' && (
          <label className={c.option}>
            Attach to{' '}
            <select
              className={s.select}
              data-testid="repair-attach"
              disabled={busy}
              value={picked ?? ''}
              onChange={(e) => e.target.value && load({ kind: 'attach', sessionId: e.target.value })}
            >
              <option value="">Choose a session…</option>
              {sessions.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {anomalyKind === 'duplicate_number' &&
          members.length > 1 &&
          (kind === 'merge' || kind === 'renumber') && (
            <div className={c.actions}>
              <label className={c.option}>
                {kind === 'merge' ? 'Keep ' : 'Renumber '}
                <select
                  className={s.select}
                  data-testid="repair-member"
                  disabled={busy}
                  value={(kind === 'merge' ? keepId : picked) ?? ''}
                  onChange={(e) =>
                    load(
                      kind === 'merge'
                        ? { kind: 'merge', keepId: e.target.value }
                        : renumber(e.target.value, number),
                    )
                  }
                >
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              {kind === 'renumber' && (
                <label className={c.option}>
                  to number{' '}
                  <input
                    className={s.select}
                    style={{ width: 80 }}
                    type="number"
                    min={0}
                    max={999}
                    data-testid="repair-number"
                    disabled={busy}
                    value={numText}
                    onChange={(e) => setNumText(e.target.value)}
                    onBlur={commitNumber}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitNumber();
                    }}
                  />
                </label>
              )}
            </div>
          )}
        {loading && (
          <span className={c.muted} role="status">
            Loading preview…
          </span>
        )}
        {plan && !loading && (
          <>
            <p className={c.summary} data-testid="repair-summary">
              <bdi>{plan.options.find((o) => o.choice.kind === plan.choice.kind)?.label ?? 'Repair'}</bdi>:{' '}
              {summarizeOps(plan.ops)}.
            </p>
            <ol className={c.steps} data-testid="repair-steps">
              {plan.ops.map((op, i) => (
                // The ops are fixed for a given preview and never reordered, so the index is a stable key.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                <li key={i}>
                  <RepairOpText op={op} />
                </li>
              ))}
            </ol>
            {plan.warnings.map((w) => (
              <p key={w} className={c.warning} data-testid="repair-warning">
                <bdi>{w}</bdi>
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
          </>
        )}
        {phase === 'confirm' && plan && (
          <p className={c.warning} data-testid="repair-confirm-text">
            This changes your data. It can be undone from Recent repairs, newest first.
          </p>
        )}
        {error && (
          <p className={c.error} role="alert" data-testid="repair-error">
            {error}
          </p>
        )}
        <div className={c.actions}>
          {plan &&
            (phase === 'preview' ? (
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
            ))}
          <Button
            variant="ghost"
            size="sm"
            data-testid="repair-cancel"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setPreview(null);
              setError(null);
              setChoice(undefined);
              setPhase('preview');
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
              onClick={() => load(choice)}
            >
              Preview again
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
