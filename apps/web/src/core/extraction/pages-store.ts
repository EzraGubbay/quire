// Moves a course document's `document_pages` rows between the text written at upload and the v2 text.
// Invariant: an 'upload' extraction set exists exactly while the rows hold text other than the upload text.
// Every writer of the rows takes `lockDocumentPages`, so a flip and a new PDF never interleave.
import { and, asc, eq, sql } from 'drizzle-orm';
import { pickV2Source } from '@/core/content/page-text';
import type { Db } from '@/db/client';
import { documentPages, documents, pageExtractions, projects } from '@/db/schema';
import { desiredPages, type PageRow, samePages } from './pages';
import type { ExtractionPagesMode } from './settings';
import {
  type ExtractionDb,
  readExtraction,
  UPLOAD_EXTRACTOR,
  UPLOAD_VERSION,
  writeExtraction,
} from './store';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function lockDocumentPages(tx: Tx, documentId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`document_pages:${documentId}`}, 0))`);
}

/** Forgets the kept upload text: for a new PDF, whose rows are upload text again. */
export async function dropUploadPages(db: ExtractionDb, documentId: string): Promise<void> {
  await db
    .delete(pageExtractions)
    .where(and(eq(pageExtractions.documentId, documentId), eq(pageExtractions.extractor, UPLOAD_EXTRACTOR)));
}

/** The kept upload text of a document, when its rows have been flipped. */
export async function readUploadPages(db: ExtractionDb, documentId: string): Promise<PageRow[] | undefined> {
  const kept = await readExtraction(db, documentId, UPLOAD_EXTRACTOR, UPLOAD_VERSION);
  return kept?.pages.map(({ pageNo, text }) => ({ pageNo, text }));
}

export interface PagesPlan {
  documentId: string;
  projectId: string;
  title: string;
  authors: string[];
  abstract: string;
  /** The `document_pages` rows now. */
  current: PageRow[];
  /** The kept upload text, when the rows have been flipped. */
  upload?: PageRow[];
  /** The rows the document should hold in the asked mode. */
  desired: PageRow[];
  /** Whether `desired` comes from a v2 extraction. */
  v2: boolean;
}

/**
 * What the rows of a course PDF document are and should be in `mode`; undefined for any other document (research
 * projects always use the upload text). Reads only.
 */
export async function planPages(
  db: ExtractionDb,
  documentId: string,
  mode: ExtractionPagesMode,
): Promise<PagesPlan | undefined> {
  const [row] = await db
    .select({ doc: documents, projectKind: projects.kind })
    .from(documents)
    .innerJoin(projects, eq(projects.id, documents.projectId))
    .where(eq(documents.id, documentId))
    .limit(1);
  if (row?.doc.kind !== 'pdf' || row.projectKind !== 'course') return undefined;
  const doc = row.doc;
  const current = await db
    .select({ pageNo: documentPages.pageNo, text: documentPages.text })
    .from(documentPages)
    .where(eq(documentPages.documentId, documentId))
    .orderBy(asc(documentPages.pageNo));
  const upload = await readUploadPages(db, documentId);
  const ex =
    mode === 'v2'
      ? await pickV2Source(doc, {
          readExtraction: (id, extractor, version) => readExtraction(db, id, extractor, version),
          log: (message) => console.warn(message),
        })
      : undefined;
  return {
    documentId,
    projectId: doc.projectId,
    title: doc.title,
    authors: doc.authors,
    abstract: doc.abstract,
    current,
    ...(upload ? { upload } : {}),
    desired: desiredPages(doc.pageCount ?? 0, upload ?? current, ex),
    v2: Boolean(ex),
  };
}

/**
 * Makes a document's rows what `mode` wants, in one transaction: keeps the upload text before the first flip, and
 * drops it once the rows hold the upload text again. `changed` says whether any row was rewritten.
 */
export async function syncPages(
  db: Db,
  documentId: string,
  mode: ExtractionPagesMode,
): Promise<(PagesPlan & { changed: boolean }) | undefined> {
  return db.transaction(async (tx) => {
    await lockDocumentPages(tx, documentId);
    const plan = await planPages(tx, documentId, mode);
    if (!plan) return undefined;
    const changed = !samePages(plan.current, plan.desired);
    if (changed) {
      if (plan.v2 && !plan.upload) {
        // A document with no rows keeps empty ones, so that there is still an upload set to restore from.
        const old = new Map(plan.current.map((p) => [p.pageNo, p.text]));
        await writeExtraction(
          tx,
          documentId,
          UPLOAD_EXTRACTOR,
          UPLOAD_VERSION,
          (plan.current.length ? plan.current : plan.desired).map(({ pageNo }) => ({
            pageNo,
            text: old.get(pageNo) ?? '',
            flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
          })),
        );
      }
      await tx.delete(documentPages).where(eq(documentPages.documentId, documentId));
      if (plan.desired.length)
        await tx.insert(documentPages).values(plan.desired.map((p) => ({ documentId, ...p })));
    }
    if (!plan.v2) await dropUploadPages(tx, documentId);
    return { ...plan, changed };
  });
}
