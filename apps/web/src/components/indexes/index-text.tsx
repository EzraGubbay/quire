'use client';

import { MathJax } from 'better-react-mathjax';
import NextLink from 'next/link';
import type { IndexWhere } from '@/lib/index-entries';
import s from './indexes.module.css';

const hasMath = (text: string) => text.includes('$') || text.includes('\\(');

/** Plain-text index field (title, label, sub). Typeset with MathJax only when it contains math delimiters. */
export function IndexText({ text, className }: { text: string; className?: string }) {
  return (
    <span dir="auto" className={className}>
      {hasMath(text) ? (
        <MathJax inline key={text}>
          {text}
        </MathJax>
      ) : (
        text
      )}
    </span>
  );
}

/** Server-rendered Markdown (already sanitised by the renderer). MathJax wraps it only when it holds math. */
export function EntryHtml({ html }: { html: string }) {
  const body = <div className={s.prose} dangerouslySetInnerHTML={{ __html: html }} />;
  if (!html.includes('class="math')) return body;
  return (
    <MathJax key={html} hideUntilTypeset="first">
      {body}
    </MathJax>
  );
}

/** `Lecture <n>` with the number in an LTR span, so it reads correctly beside Hebrew text. */
export function UnitBadge({ unit }: { unit: number }) {
  return (
    <span className={s.badge}>
      Lecture <span dir="ltr">{unit}</span>
    </span>
  );
}

/**
 * Where an entry was taught. `href` comes from the server (`IndexViewModel.hrefs`), which checked that the target
 * exists in this course; it is never built from index text. Without one the label is plain text.
 */
export function WhereLink({ where, href }: { where: IndexWhere; href?: string }) {
  const kind = where.kind === 'lecture' ? 'Lecture' : 'Recitation';
  const label = (
    <>
      {kind} <span dir="ltr">{where.number}</span>
      {where.page !== undefined && (
        <>
          , p. <span dir="ltr">{where.page}</span>
        </>
      )}
    </>
  );
  if (!href) return <span className={s.where}>{label}</span>;
  return (
    <NextLink className={s.where} href={href}>
      {label}
    </NextLink>
  );
}
