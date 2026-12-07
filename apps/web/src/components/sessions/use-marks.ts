'use client';

import { type CompanionMark, type MarkOp, newMarkId } from '@quire/shared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { changeMarkAction } from '@/app/actions/session-companions';
import { applyMarkOp } from '@/core/companion/marks';

interface Entry {
  key: number;
  op: MarkOp;
  failed: boolean;
}

const idsOf = (op: MarkOp): string[] => (op.op === 'cleared' ? op.ids : [op.id]);

/**
 * The session's "?" marks with optimistic changes. `server` is the last list the server returned; every change that
 * has not been confirmed (in flight or failed) is folded over it, so a response that does not yet include a later
 * tap never makes that mark vanish. Next runs a client's Server Actions one at a time, so responses arrive in order.
 * A failed change stays visible as failed until `retry` re-sends it; ids make a re-sent add idempotent.
 */
export function useMarks(slug: string, sessionId: string, initial: CompanionMark[]) {
  const [server, setServer] = useState(initial);
  const [entries, setEntries] = useState<Entry[]>([]);
  const seq = useRef(0);

  const send = useCallback(
    async (entry: Entry) => {
      let failed = false;
      try {
        const res = await changeMarkAction(slug, sessionId, entry.op);
        if (res.marks) setServer(res.marks);
        else failed = true;
      } catch {
        failed = true;
      }
      setEntries((xs) =>
        failed
          ? xs.map((x) => (x.key === entry.key ? { ...x, failed: true } : x))
          : xs.filter((x) => x.key !== entry.key),
      );
    },
    [slug, sessionId],
  );

  const run = useCallback(
    (op: MarkOp) => {
      const entry = { key: ++seq.current, op, failed: false };
      setEntries((xs) => [...xs, entry]);
      void send(entry);
    },
    [send],
  );

  const marks = useMemo(
    () =>
      entries.reduce((list, e) => {
        try {
          return applyMarkOp(list, e.op);
        } catch {
          return list;
        }
      }, server),
    [server, entries],
  );
  const status = useMemo(() => {
    const out: Record<string, 'pending' | 'failed'> = {};
    for (const e of entries) {
      for (const id of idsOf(e.op)) {
        if (out[id] !== 'failed') out[id] = e.failed ? 'failed' : 'pending';
      }
    }
    return out;
  }, [entries]);

  return {
    marks,
    status,
    /** Adds a mark at `t` and returns its id. */
    add(t: number, note?: string): string {
      const id = newMarkId();
      run({ op: 'add', id, t, ...(note ? { note } : {}) });
      return id;
    },
    setNote: (id: string, note: string) => run({ op: 'note', id, note }),
    setCleared: (ids: string[], cleared: boolean) => ids.length > 0 && run({ op: 'cleared', ids, cleared }),
    remove: (id: string) => run({ op: 'delete', id }),
    /** Puts a deleted mark back with its id, time and note (Undo). */
    restore: (m: CompanionMark) => run({ op: 'add', id: m.id, t: m.t, ...(m.note ? { note: m.note } : {}) }),
    /** Re-sends the failed changes of one mark. */
    retry(id: string) {
      const again = entries.filter((e) => e.failed && idsOf(e.op).includes(id));
      if (again.length === 0) return;
      setEntries((xs) => xs.map((x) => (again.includes(x) ? { ...x, failed: false } : x)));
      for (const e of again) void send({ ...e, failed: false });
    },
  };
}
