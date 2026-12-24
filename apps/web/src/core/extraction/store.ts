// Versioned per-page extraction store (`page_extractions`), shadow storage for extraction v2. Nothing reads or
// writes it yet: the extraction job writes it and the MCP content loader reads it in later stories.
//
// Consumer contract:
// - Writers call `writeExtraction(db, docId, extractor, version, pages, { sourceHash })`. `pageNo` is the 1-based
//   PDF page, the same numbering as `document_pages`; PPTX writers map each slide to its PDF page and skip hidden
//   slides.
// - Readers call `latestExtraction(db, docId, ['pptx-v1', 'pdf-v2'])`, and should use the result only when its
//   `sourceHash` is null, the document's content hash is null, or the two are equal; otherwise fall back to the
//   legacy path.
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import {
  type NewPageExtractionRow,
  type PageExtractionFlags,
  type PageExtractor,
  pageExtractions,
} from '@/db/schema';
import type { SlideFlags } from './pptx';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** The database handle, or a transaction of it, so a caller can write inside its own transaction. */
export type ExtractionDb = Db | Tx;

export type Extractor = PageExtractor;
const KNOWN: Record<Extractor, true> = { 'pdf-v1': true, 'pdf-v2': true, 'pptx-v1': true, upload: true };
/** The set holding a document's `document_pages` rows as written at upload, while they hold the v2 text. */
export const UPLOAD_EXTRACTOR: Extractor = 'upload';
export const UPLOAD_VERSION = 1;
export const EXTRACTORS = Object.keys(KNOWN) as Extractor[];
export const isExtractor = (v: unknown): v is Extractor => typeof v === 'string' && Object.hasOwn(KNOWN, v);

export type PageFlags = SlideFlags;

/** One page: `pageNo` is the 1-based PDF page number. */
export interface ExtractedPage {
  pageNo: number;
  text: string;
  title?: string;
  flags: PageFlags;
}

export interface Extraction {
  documentId: string;
  extractor: Extractor;
  version: number;
  sourceHash: string | null;
  createdAt: Date;
  /** Ascending pageNo. Never empty (an empty set reads as undefined). */
  pages: ExtractedPage[];
}

const INT_MAX = 2 ** 31 - 1;
const isPosInt = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= INT_MAX;
// Postgres rejects NUL in text and jsonb.
const stripNul = (s: string) => s.replaceAll('\u0000', '');
const CHUNK = 500;

/**
 * Pure: validate and map pages to rows. RangeError on an unknown extractor, a version or pageNo that is not an
 * integer in [1, 2^31-1], a duplicate pageNo or non-string text. Strips NUL from text and title; drops an empty title.
 */
export function toRows(
  documentId: string,
  extractor: Extractor,
  version: number,
  pages: readonly ExtractedPage[],
  sourceHash?: string | null,
): NewPageExtractionRow[] {
  if (!isExtractor(extractor)) throw new RangeError(`unknown extractor: ${String(extractor)}`);
  if (!isPosInt(version)) throw new RangeError(`invalid extractor version: ${String(version)}`);
  const seen = new Set<number>();
  return pages.map((p) => {
    if (!isPosInt(p.pageNo)) throw new RangeError(`invalid pageNo: ${String(p.pageNo)}`);
    if (seen.has(p.pageNo)) throw new RangeError(`duplicate pageNo: ${p.pageNo}`);
    seen.add(p.pageNo);
    if (typeof p.text !== 'string') throw new RangeError(`text of page ${p.pageNo} is not a string`);
    const { math, picture, chart, smartArt, table } = p.flags;
    const flags: PageExtractionFlags = { math, picture, chart, smartArt, table };
    const title = typeof p.title === 'string' ? stripNul(p.title) : '';
    if (title !== '') flags.title = title;
    return {
      documentId,
      extractor,
      version,
      pageNo: p.pageNo,
      text: stripNul(p.text),
      flags,
      sourceHash: sourceHash ?? null,
    };
  });
}

/**
 * Replace the whole (documentId, extractor, version) set atomically; other versions and extractors are untouched.
 * An empty `pages` clears the set. A per-key advisory lock serializes concurrent writers of the same key. Returns
 * the number of rows written.
 */
export async function writeExtraction(
  db: ExtractionDb,
  documentId: string,
  extractor: Extractor,
  version: number,
  pages: readonly ExtractedPage[],
  opts?: { sourceHash?: string | null },
): Promise<number> {
  const rows = toRows(documentId, extractor, version, pages, opts?.sourceHash);
  const key = `page_extractions:${documentId}:${extractor}:${version}`;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    await tx
      .delete(pageExtractions)
      .where(
        and(
          eq(pageExtractions.documentId, documentId),
          eq(pageExtractions.extractor, extractor),
          eq(pageExtractions.version, version),
        ),
      );
    for (let i = 0; i < rows.length; i += CHUNK)
      await tx.insert(pageExtractions).values(rows.slice(i, i + CHUNK));
  });
  return rows.length;
}

/**
 * Delete every version of the named extractors' rows for one document. Returns the number of rows deleted.
 * RangeError on an unknown extractor.
 */
export async function deleteExtractions(
  db: ExtractionDb,
  documentId: string,
  extractors: readonly Extractor[],
): Promise<number> {
  const unknown = extractors.find((e) => !isExtractor(e));
  if (unknown !== undefined) throw new RangeError(`unknown extractor: ${String(unknown)}`);
  if (extractors.length === 0) return 0;
  const gone = await db
    .delete(pageExtractions)
    .where(
      and(eq(pageExtractions.documentId, documentId), inArray(pageExtractions.extractor, [...extractors])),
    )
    .returning({ pageNo: pageExtractions.pageNo });
  return gone.length;
}

/** One extractor's pages at `version`, or at its highest stored version when omitted; undefined when none. */
export async function readExtraction(
  db: ExtractionDb,
  documentId: string,
  extractor: Extractor,
  version?: number,
): Promise<Extraction | undefined> {
  let v = version;
  if (v === undefined) {
    const [top] = await db
      .select({ v: max(pageExtractions.version) })
      .from(pageExtractions)
      .where(and(eq(pageExtractions.documentId, documentId), eq(pageExtractions.extractor, extractor)));
    if (top?.v == null) return undefined;
    v = top.v;
  }
  const rows = await db
    .select()
    .from(pageExtractions)
    .where(
      and(
        eq(pageExtractions.documentId, documentId),
        eq(pageExtractions.extractor, extractor),
        eq(pageExtractions.version, v),
      ),
    )
    .orderBy(asc(pageExtractions.pageNo));
  const first = rows[0];
  if (!first) return undefined;
  return {
    documentId,
    extractor,
    version: v,
    sourceHash: first.sourceHash,
    createdAt: first.createdAt,
    pages: rows.map((r) => {
      const f = r.flags as Partial<PageExtractionFlags> | null;
      const page: ExtractedPage = {
        pageNo: r.pageNo,
        text: r.text,
        flags: {
          math: f?.math === true,
          picture: f?.picture === true,
          chart: f?.chart === true,
          smartArt: f?.smartArt === true,
          table: f?.table === true,
        },
      };
      if (typeof f?.title === 'string' && f.title !== '') page.title = f.title;
      return page;
    }),
  };
}

/** The highest version of the first extractor in `prefer` that has rows; undefined when none do. */
export async function latestExtraction(
  db: ExtractionDb,
  documentId: string,
  prefer: Extractor | readonly Extractor[],
): Promise<Extraction | undefined> {
  for (const e of typeof prefer === 'string' ? [prefer] : prefer) {
    const got = await readExtraction(db, documentId, e);
    if (got) return got;
  }
  return undefined;
}
