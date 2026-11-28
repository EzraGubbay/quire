import { describeOpParts, type OpPart } from '@/core/sessions/repair-describe';
import type { RepairOp } from '@/core/sessions/repair-ops';

/** A repair step as text, with every title in a bidi isolate so a Hebrew title cannot reorder the English around it. */
export function RepairOpText({ op }: { op: RepairOp }) {
  return (
    <>
      {describeOpParts(op).map((p: OpPart, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed for a given op
          <bdi key={i}>{p.text}</bdi>
        ),
      )}
    </>
  );
}
