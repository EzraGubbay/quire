'use client';

import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { treeItemKey, treeUnitKey } from '@/lib/index-entries';
import { EditEntryButton } from './edit-button';
import { EntryHtml, IndexText, WhereLink } from './index-text';
import s from './indexes.module.css';
import type { ViewProps } from './indexes-view';
import { useRecall, useReveal } from './recall';

type TreeIndex = Extract<ViewProps['view']['index'], { kind: 'tree' }>;
type Item = TreeIndex['data']['units'][number]['sections'][number]['items'][number];

const typeLabel = (type: string) => type.charAt(0).toUpperCase() + type.slice(1);

function TreeItem({
  entryKey,
  item,
  html,
  href,
}: {
  entryKey: string;
  item: Item;
  html: string | undefined;
  href: string | undefined;
}) {
  const contentId = `${useId()}-body`;
  const { on } = useRecall();
  const { shown, buttonProps } = useReveal(entryKey, contentId);
  const hasBody = item.body !== '';
  const head = (
    <>
      <span className={s.typeChip}>{typeLabel(item.type)}</span>
      <IndexText text={item.title} className={s.itemTitle} />
    </>
  );
  return (
    <li className={s.treeItem} data-entry={entryKey}>
      <div className={s.itemRow}>
        {on && hasBody ? (
          <button {...buttonProps} data-nav="" className={s.itemHead}>
            {head}
          </button>
        ) : (
          <div className={s.itemHead}>{head}</div>
        )}
        {item.where && <WhereLink where={item.where} href={href} />}
        <EditEntryButton entryKey={entryKey} label={item.title} />
      </div>
      <div id={contentId} className={s.itemBody}>
        {shown && hasBody ? html !== undefined ? <EntryHtml html={html} /> : <p>{item.body}</p> : null}
      </div>
    </li>
  );
}

/** The elements Up, Down, Home and End move between: unit summaries and item buttons that are on screen. */
function navTargets(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('[data-nav]')].filter(
    (el) => el.tagName === 'SUMMARY' || el.closest('details')?.open !== false,
  );
}

/** The lecture tree: units as disclosure sections, items as titles whose answers recall mode keeps hidden. */
export function TreeView({ view }: ViewProps) {
  const { index } = view;
  const units = index.kind === 'tree' ? index.data.units : [];
  const latest = units.reduce((m, u) => Math.max(m, u.unit), Number.NEGATIVE_INFINITY);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set(units.length ? [latest] : []));
  const root = useRef<HTMLDivElement>(null);
  if (index.kind !== 'tree') return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const current = (e.target as HTMLElement).closest<HTMLElement>('[data-nav]');
    if (!current || !root.current) return;
    const all = navTargets(root.current);
    const at = all.indexOf(current);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? all.length - 1
          : Math.min(all.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
    e.preventDefault();
    all[next]?.focus();
  };

  return (
    <div ref={root} onKeyDown={onKeyDown} data-testid="index-tree">
      <div className={s.treeControls}>
        <button
          type="button"
          className={s.control}
          onClick={() => setOpen(new Set(units.map((u) => u.unit)))}
        >
          Expand all
        </button>
        <button type="button" className={s.control} onClick={() => setOpen(new Set())}>
          Collapse all
        </button>
      </div>
      {units.map((u) => (
        <details
          key={u.unit}
          className={s.unit}
          open={open.has(u.unit)}
          onToggle={(e) => {
            const isOpen = e.currentTarget.open;
            setOpen((prev) => {
              if (prev.has(u.unit) === isOpen) return prev;
              const next = new Set(prev);
              if (isOpen) next.add(u.unit);
              else next.delete(u.unit);
              return next;
            });
          }}
        >
          <summary className={s.unitSummary} data-nav="">
            <span className={s.badge}>
              Lecture <span dir="ltr">{u.unit}</span>
            </span>
            <IndexText text={u.title} className={s.unitTitle} />
            {u.sub && <IndexText text={u.sub} className={s.unitSub} />}
            <EditEntryButton entryKey={treeUnitKey(u.unit)} label={`unit ${u.title}`} />
          </summary>
          {u.sections.map((sec, si) => (
            // Sections have no id, and a unit's sections never reorder within one render of the gated model.
            // biome-ignore lint/suspicious/noArrayIndexKey: position is the section's identity (entry keys use it too)
            <section key={si} className={s.section}>
              <h4 className={s.sectionTitle} dir="auto">
                {sec.title}
              </h4>
              <ul className={s.items}>
                {sec.items.map((it, ii) => {
                  const key = treeItemKey(u.unit, si, ii);
                  return (
                    <TreeItem
                      key={key}
                      entryKey={key}
                      item={it}
                      html={view.html[key]}
                      href={view.hrefs[key]}
                    />
                  );
                })}
              </ul>
            </section>
          ))}
        </details>
      ))}
    </div>
  );
}
