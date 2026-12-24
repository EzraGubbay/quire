// Read-only loaders for the extraction preview (course Settings and `settings/extraction`). Nothing here writes.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { pickV2Source } from '@/core/content/page-text';
import {
  type ComparableSide,
  type ComparedPage,
  comparePages,
  type ExtractionState,
  type ExtractionStatus,
  extractionStatus,
} from '@/core/extraction/compare';
import { latestExtractJobs } from '@/core/extraction/enqueue';
import { readUploadPages } from '@/core/extraction/pages-store';
import { PDF_V2_EXTRACTOR, PDF_V2_VERSION } from '@/core/extraction/pdf-v2';
import {
  comparableContentHash,
  type ExtractionPlan,
  PDF_V1_VERSION,
  planExtraction,
  pptxFallback,
} from '@/core/extraction/plan';
import { PPTX_EXTRACTOR } from '@/core/extraction/pptx';
import { type Extractor, readExtraction } from '@/core/extraction/store';
import { db } from '@/db/client';
import { documentPages, documents, pageExtractions, sessions } from '@/db/schema';
import { listProjects } from '@/lib/projects';
import { sessionTitle } from '@/lib/sessions';

export interface ExtractionOverviewDoc {
  id: string;
  title: string;
  /** "Lecture 3 - Title" of the session the deck sits in, when it is in one. */
  sessionLabel?: string;
  pageCount: number;
  status: ExtractionStatus;
  /**
   * The extractor the document is read by (pptx-v1, or pdf-v2, also as the fallback for a deck pptx-v1 cannot
   * read); absent when it is not eligible.
   */
  extractor?: Extractor;
}

export interface ExtractionOverview {
  docs: ExtractionOverviewDoc[];
  counts: Record<ExtractionState, number>;
}

const emptyCounts = (): Record<ExtractionState, number> => ({
  not_eligible: 0,
  not_extracted: 0,
  queued: 0,
  running: 0,
  retrying: 0,
  done: 0,
  stale: 0,
  skipped: 0,
  failed: 0,
  cancelled: 0,
});

/** The course's PDF documents with their extraction status: four queries however many decks there are. */
export async function loadExtractionOverview(
  projectId: string,
  only?: { docId: string },
): Promise<ExtractionOverview> {
  const rows = await db
    .select({
      id: documents.id,
      title: documents.title,
      kind: documents.kind,
      filePath: documents.filePath,
      pageCount: documents.pageCount,
      originalPath: documents.originalPath,
      contentHash: documents.contentHash,
      sessionKind: sessions.kind,
      sessionNumber: sessions.number,
      sessionTitle: sessions.title,
    })
    .from(documents)
    .leftJoin(sessions, eq(documents.sessionId, sessions.id))
    .where(
      and(
        eq(documents.projectId, projectId),
        eq(documents.kind, 'pdf'),
        only ? eq(documents.id, only.docId) : undefined,
      ),
    )
    .orderBy(asc(documents.title), asc(documents.id));
  const ids = rows.map((r) => r.id);
  const jobs = await latestExtractJobs(db, ids);
  const stored =
    ids.length === 0
      ? []
      : await db
          .select({
            documentId: pageExtractions.documentId,
            extractor: pageExtractions.extractor,
            version: pageExtractions.version,
            hash: sql<string | null>`max(${pageExtractions.sourceHash})`,
          })
          .from(pageExtractions)
          .where(
            and(
              inArray(pageExtractions.documentId, ids),
              inArray(pageExtractions.extractor, [PPTX_EXTRACTOR, PDF_V2_EXTRACTOR]),
            ),
          )
          .groupBy(pageExtractions.documentId, pageExtractions.extractor, pageExtractions.version);
  // The newest version of each extractor a document has rows for; the plan picks which one counts.
  const top = new Map<string, { version: number; sourceHash: string | null }>();
  for (const r of stored) {
    const key = `${r.documentId}:${r.extractor}`;
    const cur = top.get(key);
    if (!cur || r.version > cur.version) top.set(key, { version: r.version, sourceHash: r.hash });
  }
  const counts = emptyCounts();
  const docs = rows.map((r): ExtractionOverviewDoc => {
    const job = jobs.get(r.id);
    const primary = planExtraction(r);
    // A deck pptx-v1 cannot read is shown by the pdf-v2 rows its last job wrote instead.
    const fallbackFrom = pptxFallback(r.id, primary, job);
    const plan: ExtractionPlan = fallbackFrom
      ? { extractor: PDF_V2_EXTRACTOR, version: PDF_V2_VERSION }
      : primary;
    const planned = 'extractor' in plan ? plan.extractor : undefined;
    const extraction = planned ? top.get(`${r.id}:${planned}`) : undefined;
    const status = extractionStatus({
      plan,
      ...(job
        ? {
            job: {
              status: job.status,
              attempts: job.attempts,
              maxAttempts: job.maxAttempts,
              lastError: job.lastError,
            },
          }
        : {}),
      ...(extraction ? { extraction } : {}),
      contentHash: planned ? comparableContentHash(r, planned) : r.contentHash,
      ...(fallbackFrom ? { fallbackFrom } : {}),
    });
    counts[status.state]++;
    const doc: ExtractionOverviewDoc = { id: r.id, title: r.title, pageCount: r.pageCount ?? 0, status };
    if (planned) doc.extractor = planned;
    if (r.sessionKind && r.sessionNumber !== null) {
      doc.sessionLabel = sessionTitle({
        kind: r.sessionKind,
        number: r.sessionNumber,
        title: r.sessionTitle ?? '',
      });
    }
    return doc;
  });
  return { docs, counts };
}

/** Deck counts per state across every course, archived ones included (a few queries per course). */
export async function loadExtractionCounts(): Promise<Record<ExtractionState, number>> {
  const total = emptyCounts();
  for (const course of await listProjects({ kind: 'course', status: 'all' })) {
    const { counts } = await loadExtractionOverview(course.id);
    for (const state of Object.keys(total) as ExtractionState[]) total[state] += counts[state];
  }
  return total;
}

export interface ExtractionDiff {
  doc: ExtractionOverviewDoc;
  /** Where the v1 text came from: the `pdf-v1` baseline (what MCP serves today) or the stored page text. */
  v1Source: 'baseline' | 'stored' | 'none';
  /** The extractor being compared (pptx-v1 or pdf-v2) and its version, when there are rows. */
  v2Extractor?: Extractor;
  v2Version?: number;
  /**
   * The extraction Claude is served when "Text for Claude" is set to the new extraction, chosen by the same
   * function the reader uses (current version, fresh source, matching page count); null means the legacy text.
   */
  claudeSource: { extractor: Extractor; version: number } | null;
  pages: ComparedPage[];
}

/** One document's per-page v1-versus-v2 comparison, or undefined when it is not a document of the project. */
export async function loadExtractionDiff(
  projectId: string,
  docId: string,
): Promise<ExtractionDiff | undefined> {
  const { docs } = await loadExtractionOverview(projectId, { docId });
  const doc = docs[0];
  if (!doc) return undefined;
  const baseline = await readExtraction(db, docId, 'pdf-v1', PDF_V1_VERSION);
  const v1 = new Map<number, ComparableSide>();
  let v1Source: ExtractionDiff['v1Source'] = 'none';
  if (baseline) {
    v1Source = 'baseline';
    for (const p of baseline.pages) v1.set(p.pageNo, { text: p.text, flags: p.flags });
  } else {
    // The kept upload text first: flipped rows hold the v2 text, which is the other side of the comparison.
    const stored =
      (await readUploadPages(db, docId)) ??
      (await db
        .select({ pageNo: documentPages.pageNo, text: documentPages.text })
        .from(documentPages)
        .where(eq(documentPages.documentId, docId)));
    if (stored.length > 0) v1Source = 'stored';
    for (const p of stored) v1.set(p.pageNo, { text: p.text });
  }
  const v2Extractor = doc.extractor ?? PPTX_EXTRACTOR;
  const v2 = await readExtraction(db, docId, v2Extractor);
  const [row] = await db.select().from(documents).where(eq(documents.id, docId));
  const picked = row
    ? await pickV2Source(row, {
        readExtraction: (id, extractor, version) => readExtraction(db, id, extractor, version),
        log: (message) => console.warn(message),
      })
    : undefined;
  const diff: ExtractionDiff = {
    doc,
    v1Source,
    claudeSource: picked ? { extractor: picked.extractor, version: picked.version } : null,
    pages: comparePages({ pageCount: doc.pageCount, v1, v2: v2?.pages ?? [] }),
  };
  if (v2) {
    diff.v2Extractor = v2Extractor;
    diff.v2Version = v2.version;
  }
  return diff;
}
