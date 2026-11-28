import NextLink from 'next/link';
import type { ComparedPage, PageStats } from '@/core/extraction/compare';
import type { ExtractionDiff, ExtractionOverviewDoc } from '@/lib/extraction-preview';
import c from './extraction.module.css';
import { STATE_LABEL, statusNote } from './extraction-state';
import s from './settings.module.css';

const FLAG_LABEL = {
  math: 'math',
  picture: 'picture',
  chart: 'chart',
  smartArt: 'SmartArt',
  table: 'table',
} as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function StatusCell({ doc }: { doc: ExtractionOverviewDoc }) {
  const { status } = doc;
  const note = statusNote(status);
  return (
    <>
      <span className={c.badge} data-state={status.state}>
        {STATE_LABEL[status.state]}
      </span>
      {status.version !== undefined && <span className={c.tag}>v{status.version}</span>}
      {status.sourceChanged && <span className={c.tag}>file changed since</span>}
      {note && <span className={c.note}>{note}</span>}
    </>
  );
}

/** Every PDF document of the course with its extraction status; a row opens the per-page comparison. */
export function ExtractionTable({ docs, base }: { docs: ExtractionOverviewDoc[]; base: string }) {
  if (docs.length === 0) {
    return (
      <p className={s.help} data-testid="extraction-empty">
        This course has no decks yet.
      </p>
    );
  }
  return (
    <table className={s.table} data-testid="extraction-table">
      <thead>
        <tr>
          <th>Deck</th>
          <th>Session</th>
          <th>Pages</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {docs.map((d) => (
          <tr key={d.id} data-testid="extraction-row" data-doc={d.id} data-state={d.status.state}>
            <td>
              <NextLink href={`${base}/settings/extraction?doc=${d.id}`}>{d.title}</NextLink>
            </td>
            <td>{d.sessionLabel ?? ''}</td>
            <td>{d.pageCount}</td>
            <td>
              <StatusCell doc={d} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StatsLine({ stats, title }: { stats: PageStats; title?: string }) {
  const flags = (Object.keys(FLAG_LABEL) as (keyof typeof FLAG_LABEL)[]).filter((k) => stats.flags[k]);
  return (
    <p className={c.stats} data-testid="extraction-stats">
      {stats.chars} chars · {stats.lines} lines · {stats.math} [math]
      {flags.map((f) => (
        <span key={f} className={c.tag}>
          {FLAG_LABEL[f]}
        </span>
      ))}
      {title && <span className={c.tag}>title: {title}</span>}
    </p>
  );
}

function Column({
  label,
  side,
  testid,
}: {
  label: string;
  side: ComparedPage['v1'] | ComparedPage['v2'];
  testid: string;
}) {
  return (
    <div className={c.col}>
      <h4 className={c.colTitle}>{label}</h4>
      <pre className={c.text} dir="auto" data-testid={testid} data-empty={side ? undefined : 'true'}>
        {side ? side.text : '(no text for this page)'}
      </pre>
      {side && <StatsLine stats={side.stats} title={'title' in side ? side.title : undefined} />}
    </div>
  );
}

/** What Claude would read for this file in each Text for Claude mode (see the Settings switch). */
export function claudeSourceLine(diff: ExtractionDiff): string {
  const v2 =
    diff.v2Version !== undefined && diff.doc.status.state === 'done'
      ? `the ${diff.v2Extractor ?? 'pptx-v1'} v${diff.v2Version} extraction`
      : 'the legacy text (no current v2 extraction)';
  return `Claude reads: with Legacy, the legacy text; with New extraction, ${v2}.`;
}

/** Current (v1, the legacy text) next to new (v2) text for each page, optionally only differing pages. */
export function ExtractionDiffView({
  diff,
  base,
  onlyDiff,
}: {
  diff: ExtractionDiff;
  base: string;
  onlyDiff: boolean;
}) {
  const { doc } = diff;
  const differing = diff.pages.filter((p) => p.differs).length;
  const pages = onlyDiff ? diff.pages.filter((p) => p.differs) : diff.pages;
  const href = `${base}/settings/extraction?doc=${doc.id}`;
  const v1Label =
    diff.v1Source === 'baseline'
      ? 'v1 (legacy text)'
      : diff.v1Source === 'stored'
        ? 'v1 (stored page text \u2014 may differ from what Claude gets)'
        : 'v1 (none)';
  return (
    <>
      <div className={c.head}>
        <h2 className={s.h2}>{doc.title}</h2>
        <p className={s.help} data-testid="extraction-doc-status" data-state={doc.status.state}>
          <StatusCell doc={doc} />
        </p>
        <p className={s.help} data-testid="extraction-claude-source">
          {claudeSourceLine(diff)}
        </p>
        <div className={c.toolbar}>
          <span data-testid="extraction-differing">
            {diff.v2Version === undefined
              ? 'no new extraction for this file'
              : `${plural(differing, 'page differs', 'pages differ')} of ${diff.pages.length}`}
          </span>
          {onlyDiff ? (
            <NextLink href={href} data-testid="extraction-show-all">
              Show all pages
            </NextLink>
          ) : (
            <NextLink href={`${href}&only=diff`} data-testid="extraction-only-diff">
              Only differing pages
            </NextLink>
          )}
        </div>
      </div>
      {diff.v2Version === undefined && <p className={s.help}>There is no new text for this document yet.</p>}
      {pages.map((p) => (
        <section
          key={p.pageNo}
          id={`p${p.pageNo}`}
          className={c.page}
          data-testid="extraction-page"
          data-page={p.pageNo}
          data-differs={p.differs ? 'true' : 'false'}
        >
          <h3 className={c.pageNo}>Page {p.pageNo}</h3>
          <div className={c.cols}>
            <Column label={v1Label} side={p.v1} testid="extraction-v1" />
            <Column
              label={`v2 (${diff.v2Extractor ?? 'pptx-v1'} v${diff.v2Version ?? '?'})`}
              side={p.v2}
              testid="extraction-v2"
            />
          </div>
        </section>
      ))}
      {pages.length === 0 && <p className={s.help}>No pages differ.</p>}
    </>
  );
}
