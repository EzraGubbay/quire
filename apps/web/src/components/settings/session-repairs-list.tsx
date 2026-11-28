import { summarizeOps } from '@/core/sessions/repair-describe';
import type { SessionRepairEntry } from '@/lib/session-repair';
import { RepairOpText } from './repair-op-text';
import c from './session-check.module.css';
import { SessionUndoButton } from './session-undo-button';
import s from './settings.module.css';

const SHOWN_STEPS = 3;

/** The course's recent repairs, newest first, each with what it changed and an Undo (newest only). */
export function SessionRepairsList({ slug, repairs }: { slug: string; repairs: SessionRepairEntry[] }) {
  if (repairs.length === 0) return null;
  return (
    <div className={c.repairs} data-testid="session-repairs">
      <h3 className={s.h3}>Recent repairs</h3>
      {repairs.map((r) => (
        <div
          key={r.id}
          className={c.repairItem}
          data-testid="session-repair"
          data-repair-id={r.id}
          data-undone={r.undoneAt !== null}
        >
          <div>
            <strong>{summarizeOps(r.ops)}</strong>
            {r.undoneAt !== null && (
              <span className={c.badge} data-testid="repair-undone-badge">
                Undone
              </span>
            )}
            <span className={c.muted}> · {r.appliedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC</span>
          </div>
          <ul className={c.sub}>
            {r.ops.slice(0, SHOWN_STEPS).map((op, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: ops are stored in order and never reordered
              <li key={i}>
                <RepairOpText op={op} />
              </li>
            ))}
            {r.ops.length > SHOWN_STEPS && <li className={c.muted}>+{r.ops.length - SHOWN_STEPS} more</li>}
          </ul>
          {r.undoneAt === null && <SessionUndoButton slug={slug} repairId={r.id} canUndo={r.canUndo} />}
        </div>
      ))}
    </div>
  );
}
