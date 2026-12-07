'use client';

import { type KeyboardEvent, useRef, useState } from 'react';
import { cellKey } from '@/lib/index-entries';
import { EditEntryButton } from './edit-button';
import { EntryHtml, IndexText, UnitBadge, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { useRecall } from './recall';

type MatrixIndex = Extract<ViewProps['view']['index'], { kind: 'matrix' }>;
type Cell = MatrixIndex['data']['cells'][number];

const NUMERIC = /^[-+]?[\d.,]+%?$/;

/** A cell value: plain numbers read left to right even inside right-to-left text, everything else follows its script. */
function CellValue({ value }: { value: string }) {
  return NUMERIC.test(value) ? <span dir="ltr">{value}</span> : <IndexText text={value} />;
}

/**
 * Property matrix: rows by columns in a sideways-scrolling table whose header row and first column stay in place.
 * With recall on, every cell is revealed on its own (its value and note share one key) and is absent from the DOM
 * until then. The table follows the ARIA grid pattern: one cell is the tab stop, arrows move, Home and End go to the
 * ends of the row, Ctrl+Home and Ctrl+End to the corners, and Enter or Space reveals and selects the cell.
 */
export function MatrixView({ view }: ViewProps) {
  const { index } = view;
  const { on, isShown, toggle } = useRecall();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState({ r: 0, c: 0 });
  const [selected, setSelected] = useState<{ row: string; col: string } | null>(null);
  if (index.kind !== 'matrix') return null;
  const { rows, cols, cells } = index.data;

  const byKey = new Map<string, Cell>();
  for (const c of cells) byKey.set(cellKey(c.row, c.col), c);
  const cellAt = (r: number, c: number) => {
    const row = rows[r];
    const col = cols[c];
    return row && col ? byKey.get(cellKey(row.id, col.id)) : undefined;
  };

  // The rows can shrink when the viewer narrows the lectures; keep the tab stop inside the table.
  const ar = Math.min(active.r, rows.length - 1);
  const ac = Math.min(active.c, cols.length - 1);

  const focusCell = (r: number, c: number) => {
    setActive({ r, c });
    wrapRef.current?.querySelector<HTMLElement>(`[data-r="${r}"][data-c="${c}"]`)?.focus();
  };
  const choose = (r: number, c: number) => {
    const row = rows[r];
    const col = cols[c];
    if (!row || !col) return;
    setActive({ r, c });
    setSelected({ row: row.id, col: col.id });
    const cell = cellAt(r, c);
    if (cell && on && !isShown(cellKey(row.id, col.id))) toggle(cellKey(row.id, col.id));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTableElement>) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('td[data-r]');
    if (!target) return;
    const r = Number(target.dataset.r);
    const c = Number(target.dataset.c);
    const last = { r: rows.length - 1, c: cols.length - 1 };
    // Arrow keys follow the reading direction, so Right means "toward the inline end" only in left-to-right text.
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const next = (() => {
      switch (e.key) {
        case 'ArrowRight':
          return { r, c: Math.min(last.c, Math.max(0, c + (rtl ? -1 : 1))) };
        case 'ArrowLeft':
          return { r, c: Math.min(last.c, Math.max(0, c + (rtl ? 1 : -1))) };
        case 'ArrowDown':
          return { r: Math.min(last.r, r + 1), c };
        case 'ArrowUp':
          return { r: Math.max(0, r - 1), c };
        case 'Home':
          return e.ctrlKey ? { r: 0, c: 0 } : { r, c: 0 };
        case 'End':
          return e.ctrlKey ? { r: last.r, c: last.c } : { r, c: last.c };
        default:
          return null;
      }
    })();
    if (next) {
      e.preventDefault();
      focusCell(next.r, next.c);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      choose(r, c);
    }
  };

  const selRow = selected ? rows.find((r) => r.id === selected.row) : undefined;
  const selCol = selected ? cols.find((c) => c.id === selected.col) : undefined;
  const selCell = selRow && selCol ? byKey.get(cellKey(selRow.id, selCol.id)) : undefined;
  const selKey = selRow && selCol ? cellKey(selRow.id, selCol.id) : '';
  const selOpen = selCell !== undefined && isShown(selKey);

  return (
    <div data-testid="index-matrix" className={s.matrixRoot}>
      <div ref={wrapRef} className={s.matrixWrap} role="region" aria-label={`${view.title}, matrix`}>
        {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the ARIA grid pattern gives cells keyboard navigation */}
        <table className={s.matrix} role="grid" onKeyDown={onKeyDown}>
          <thead>
            <tr>
              <th scope="col" className={s.matrixCorner}>
                <span className={s.srOnly}>Row</span>
              </th>
              {cols.map((col) => (
                <th key={col.id} scope="col" dir="auto">
                  <IndexText text={col.label} />
                  <EditEntryButton entryKey={`k:${col.id}`} label={`column ${col.label}`} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => {
              const closed = on
                ? cols.flatMap((col) => {
                    const key = cellKey(row.id, col.id);
                    return byKey.has(key) && !isShown(key) ? [key] : [];
                  })
                : [];
              return (
                <tr key={row.id} data-entry={`m:${row.id}`}>
                  <th scope="row" className={s.matrixRowHead}>
                    <span className={s.matrixRowLabel} dir="auto">
                      <IndexText text={row.label} />
                    </span>
                    <UnitBadge unit={row.unit} />
                    <EditEntryButton entryKey={`m:${row.id}`} label={`row ${row.label}`} />
                    {closed.length > 0 && (
                      <button
                        type="button"
                        className={s.control}
                        aria-label={`Show row ${row.label}`}
                        onClick={() => {
                          for (const key of closed) toggle(key);
                        }}
                      >
                        Show row
                      </button>
                    )}
                  </th>
                  {cols.map((col, c) => {
                    const cell = cellAt(r, c);
                    const key = cellKey(row.id, col.id);
                    const open = cell !== undefined && isShown(key);
                    const isSel = selected?.row === row.id && selected.col === col.id;
                    return (
                      <td
                        key={col.id}
                        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: grid cells are the interactive widgets of the ARIA grid pattern
                        role="gridcell"
                        className={s.matrixCell}
                        data-r={r}
                        data-c={c}
                        data-state={cell === undefined ? 'missing' : open ? 'open' : 'closed'}
                        tabIndex={r === ar && c === ac ? 0 : -1}
                        aria-selected={isSel}
                        onClick={() => choose(r, c)}
                        onFocus={() => setActive({ r, c })}
                      >
                        {cell === undefined ? (
                          <>
                            <span aria-hidden="true">{'—'}</span>
                            <span className={s.srOnly}>No value</span>
                          </>
                        ) : open ? (
                          <CellValue value={cell.value} />
                        ) : (
                          <>
                            <span aria-hidden="true">?</span>
                            <span className={s.srOnly}>Hidden, press Enter to show</span>
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={s.matrixDetail} aria-live="polite" data-testid="matrix-detail">
        {selRow && selCol ? (
          <>
            <p className={s.matrixDetailHead} dir="auto">
              <IndexText text={selRow.label} /> {'×'} <IndexText text={selCol.label} />
            </p>
            {selCell === undefined ? (
              <p>No value</p>
            ) : selOpen ? (
              <>
                <p>
                  <CellValue value={selCell.value} />
                </p>
                {selCell.note ? (
                  view.html[selKey] !== undefined ? (
                    <EntryHtml html={view.html[selKey]} />
                  ) : (
                    <p>{selCell.note}</p>
                  )
                ) : null}
              </>
            ) : (
              <p>Hidden. Press Enter on the cell to show it.</p>
            )}
            <EditEntryButton entryKey={selKey} label={`cell ${selRow.label} × ${selCol.label}`} />
            {selRow.where && <WhereLink where={selRow.where} href={view.hrefs[`m:${selRow.id}`]} />}
          </>
        ) : (
          <p className={s.hint}>Select a cell to see its note.</p>
        )}
      </div>
    </div>
  );
}
