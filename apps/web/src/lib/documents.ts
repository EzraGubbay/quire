import { openAsBlob } from 'node:fs';
import type { BuiltinFolder, FolderScope } from '@quire/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { enqueueExtraction } from '@/core/extraction/enqueue';
import { dropUploadPages, lockDocumentPages } from '@/core/extraction/pages-store';
import { deleteExtractions } from '@/core/extraction/store';
import type { SpooledFile } from '@/core/intake/ingest';
import { documentTitle } from '@/core/intake/title';
import { db } from '@/db/client';
import { type Document, documentPages, documents, type Folder, folders, notes, projects } from '@/db/schema';
import { ConvertUnavailable, officeToPdf } from './convert';
import { DocumentNotFoundError } from './document-not-found-error';
import { filePath, removeStoredFile, sha256, storeFile, storeSpooledFile } from './files';
import { extractPdf } from './pdf';
import { pdfReadError } from './pdf-read-error';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listFolders(projectId: string, scope: FolderScope = 'documents'): Promise<Folder[]> {
  return db
    .select()
    .from(folders)
    .where(and(eq(folders.projectId, projectId), eq(folders.scope, scope)))
    .orderBy(asc(folders.position), asc(folders.name));
}

/** The course's builtin folder of that kind (Raw, Synthesized, Practice Exams), if it exists. */
export async function builtinFolder(projectId: string, builtin: BuiltinFolder): Promise<Folder | undefined> {
  const [row] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.projectId, projectId), eq(folders.builtin, builtin)))
    .limit(1);
  return row;
}

/** One of the project's folders, or undefined when the id is not one (another project's folder included). */
export async function getFolder(projectId: string, id: string): Promise<Folder | undefined> {
  if (!UUID_RE.test(id)) return undefined;
  const [row] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, id), eq(folders.projectId, projectId)))
    .limit(1);
  return row;
}

export async function listDocuments(projectId: string): Promise<Document[]> {
  return db
    .select()
    .from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(desc(documents.updatedAt));
}

export async function getDocument(projectId: string, id: string): Promise<Document | undefined> {
  // A malformed id would reach the uuid column and come back as a database error.
  if (!UUID_RE.test(id)) return undefined;
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.projectId, projectId)))
    .limit(1);
  return rows[0];
}

export async function getDocumentPages(documentId: string): Promise<{ pageNo: number; text: string }[]> {
  return db
    .select({ pageNo: documentPages.pageNo, text: documentPages.text })
    .from(documentPages)
    .where(eq(documentPages.documentId, documentId))
    .orderBy(asc(documentPages.pageNo));
}

export async function createFolder(
  projectId: string,
  name: string,
  parentId: string | null,
  scope: FolderScope = 'documents',
): Promise<Folder> {
  const [row] = await db.insert(folders).values({ projectId, name, parentId, scope }).returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/** Deletes a folder; its documents or notes and its subfolders move to its parent. Builtin folders stay. */
export async function deleteFolder(projectId: string, id: string): Promise<void> {
  const [folder] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, id), eq(folders.projectId, projectId)));
  if (!folder || folder.builtin) return;
  if (folder.scope === 'notes')
    await db.update(notes).set({ folderId: folder.parentId }).where(eq(notes.folderId, id));
  else await db.update(documents).set({ folderId: folder.parentId }).where(eq(documents.folderId, id));
  await db.update(folders).set({ parentId: folder.parentId }).where(eq(folders.parentId, id));
  await db.delete(folders).where(eq(folders.id, id));
}

export async function moveDocument(projectId: string, id: string, folderId: string | null): Promise<void> {
  await db
    .update(documents)
    .set({ folderId, updatedAt: new Date() })
    .where(and(eq(documents.id, id), eq(documents.projectId, projectId)));
}

export interface PdfUpload {
  fileName: string;
  data: Uint8Array;
  folderId?: string | null;
  sourceUrl?: string | null;
  arxivId?: string | null;
  doi?: string | null;
  /** Metadata known before extraction (arXiv/DOI lookups); overrides PDF-derived values. */
  meta?: { title?: string; authors?: string[]; year?: number | null; abstract?: string };
}

/** Stores the PDF, extracts page text, and creates the document row. */
export async function createPdfDocument(projectId: string, upload: PdfUpload): Promise<Document> {
  let extracted: Awaited<ReturnType<typeof extractPdf>>;
  try {
    extracted = await extractPdf(upload.data);
  } catch (err) {
    throw pdfReadError(err, { projectId, fileName: upload.fileName });
  }
  const title = documentTitle({
    explicit: upload.meta?.title,
    fileName: upload.fileName,
    pdfTitle: extracted.title,
    firstPage: extracted.pages[0] ?? '',
  });
  const authors = upload.meta?.authors ?? (extracted.author ? [extracted.author] : []);
  const [row] = await db
    .insert(documents)
    .values({
      projectId,
      folderId: upload.folderId ?? null,
      kind: 'pdf',
      title,
      authors,
      year: upload.meta?.year ?? null,
      abstract: upload.meta?.abstract ?? '',
      sourceUrl: upload.sourceUrl ?? null,
      arxivId: upload.arxivId ?? null,
      doi: upload.doi ?? null,
      fileSize: upload.data.byteLength,
      pageCount: extracted.pageCount,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  const rel = await storeFile(projectId, row.id, 'pdf', upload.data);
  await db
    .update(documents)
    .set({ filePath: rel, contentHash: sha256(upload.data) })
    .where(eq(documents.id, row.id));
  if (extracted.pages.length > 0) {
    await db
      .insert(documentPages)
      .values(extracted.pages.map((text, i) => ({ documentId: row.id, pageNo: i + 1, text })));
  }
  const stored = { ...row, filePath: rel };
  // Shadow extraction for a course PDF (a PDF-only deck, homework, an upload): every course PDF path ends here.
  // Research PDFs (papers) are never extracted. Never lets a failure break the upload.
  try {
    const [project] = await db
      .select({ kind: projects.kind, ownerUserId: projects.ownerUserId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    // The job runs for the project's owner. Never capped: the upload is done, so the deck must not be dropped.
    if (project?.kind === 'course') {
      await enqueueExtraction(db, stored, {
        userId: project.ownerUserId ?? undefined,
        maxQueued: Number.POSITIVE_INFINITY,
      });
    }
  } catch (err) {
    console.warn('[extract] enqueue failed', (err as Error)?.name ?? 'Error');
  }
  return stored;
}

export type DeckUpload = {
  fileName: string;
  sessionId?: string | null;
  folderId?: string | null;
  title?: string;
} & (
  | { data: Uint8Array; spool?: undefined }
  /** A non-PDF body already on disk (renamed into storage, streamed to conversion): never held in memory. */
  | { data?: undefined; spool: SpooledFile }
);

const isPdfName = (name: string) => /\.pdf$/i.test(name);

/**
 * A lecture deck: PDFs are stored as-is; .pptx/.key/.odp files keep the original and get a PDF rendering through
 * the conversion service. Without it (or on failure) the document is created without a file, with the reason in
 * conversion_error, and the viewer offers "Add rendering" (a PDF exported from PowerPoint).
 */
export async function createDeckDocument(projectId: string, upload: DeckUpload): Promise<Document> {
  if (isPdfName(upload.fileName)) {
    if (!upload.data) throw new Error('A PDF deck needs its bytes in memory');
    const doc = await createPdfDocument(projectId, {
      fileName: upload.fileName,
      data: upload.data,
      folderId: upload.folderId ?? null,
      meta: upload.title ? { title: upload.title } : undefined,
    });
    if (upload.sessionId) {
      await db.update(documents).set({ sessionId: upload.sessionId }).where(eq(documents.id, doc.id));
    }
    return { ...doc, sessionId: upload.sessionId ?? null };
  }
  const [row] = await db
    .insert(documents)
    .values({
      projectId,
      folderId: upload.folderId ?? null,
      sessionId: upload.sessionId ?? null,
      kind: 'pdf',
      title: documentTitle({ explicit: upload.title, fileName: upload.fileName }),
      originalName: upload.fileName,
      fileSize: upload.data ? upload.data.byteLength : upload.spool.size,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  const ext = upload.fileName.split('.').pop()?.toLowerCase() || 'pptx';
  const originalPath = upload.data
    ? await storeFile(projectId, `${row.id}.original`, ext, upload.data)
    : await storeSpooledFile(projectId, `${row.id}.original`, ext, upload.spool.path);
  await db
    .update(documents)
    .set({ originalPath, contentHash: upload.data ? sha256(upload.data) : upload.spool.hash })
    .where(eq(documents.id, row.id));
  try {
    // From disk when spooled: Gotenberg gets a file-backed Blob rather than the whole deck as a Buffer (streamed,
    // so memory stays well below the deck size).
    const pdf = await officeToPdf(upload.data ?? (await openAsBlob(filePath(originalPath))), upload.fileName);
    await attachPdf(projectId, row.id, pdf);
    return { ...row, originalPath, filePath: `${projectId}/${row.id}.pdf` };
  } catch (err) {
    // The stored text is shown to the user: only the deliberate not-configured message is specific, the cause is
    // always logged (unreachable, timeout and redirect all surface as ConvertUnavailable).
    console.error('[documents] deck conversion failed:', err);
    const message =
      err instanceof ConvertUnavailable
        ? 'No conversion service: export the deck to PDF from PowerPoint and add it as the rendering.'
        : 'Conversion failed. Export the deck to PDF from PowerPoint and add it as the rendering, or try again.';
    await db.update(documents).set({ conversionError: message }).where(eq(documents.id, row.id));
    return { ...row, originalPath, conversionError: message };
  }
}

/** A paper we know about (metadata from arXiv/Crossref) whose PDF is not available yet. */
export async function createPaperStub(
  projectId: string,
  input: Pick<PdfUpload, 'folderId' | 'sourceUrl' | 'arxivId' | 'doi' | 'meta'>,
): Promise<Document> {
  const [row] = await db
    .insert(documents)
    .values({
      projectId,
      folderId: input.folderId ?? null,
      kind: 'pdf',
      title: input.meta?.title ?? input.doi ?? input.arxivId ?? 'Untitled paper',
      authors: input.meta?.authors ?? [],
      year: input.meta?.year ?? null,
      abstract: input.meta?.abstract ?? '',
      sourceUrl: input.sourceUrl ?? null,
      arxivId: input.arxivId ?? null,
      doi: input.doi ?? null,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/** Stores a PDF for an existing stub and extracts its text. Keeps the metadata already on the row. */
export async function attachPdf(projectId: string, id: string, data: Uint8Array): Promise<void> {
  const doc = await getDocument(projectId, id);
  if (!doc || doc.kind !== 'pdf') throw new DocumentNotFoundError();
  let extracted: Awaited<ReturnType<typeof extractPdf>>;
  try {
    extracted = await extractPdf(data);
  } catch (err) {
    throw pdfReadError(err, { projectId, documentId: id });
  }
  const rel = await storeFile(projectId, id, 'pdf', data);
  // New rows are upload text again, so the kept upload text of the old PDF goes with the old rows. The document
  // row changes in the same transaction: a flip of the rows must never see the new rows with the old PDF's facts.
  await db.transaction(async (tx) => {
    await lockDocumentPages(tx, id);
    // pdf-v2 and the pdf-v1 baseline were read from the PDF being replaced. For a deck whose original is not a
    // PPTX the freshness check has no hash to compare (comparableContentHash is null), so drop them now; the job
    // queued below writes them again. pptx-v1 rows read the original and stay.
    if (doc.filePath) await deleteExtractions(tx, id, ['pdf-v2', 'pdf-v1']);
    await tx.delete(documentPages).where(eq(documentPages.documentId, id));
    await dropUploadPages(tx, id);
    if (extracted.pages.length > 0) {
      await tx
        .insert(documentPages)
        .values(extracted.pages.map((text, i) => ({ documentId: id, pageNo: i + 1, text })));
    }
    await tx
      .update(documents)
      .set({
        filePath: rel,
        fileSize: data.byteLength,
        pageCount: extracted.pageCount,
        // A paper stub's source bytes are this PDF; a deck keeps the hash of its original.
        ...(doc.originalPath ? {} : { contentHash: sha256(data) }),
        conversionError: null,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, id));
  });
  // Shadow extraction for a course PDF (a replaced rendering, a PDF attached to a document without one) and for any
  // deck with its original. Research papers are never extracted. Never lets a failure break the upload.
  try {
    const project = await projectKindAndOwner(projectId);
    if (doc.originalPath || project?.kind === 'course') {
      await enqueueExtraction(
        db,
        { ...doc, filePath: rel, pageCount: extracted.pageCount },
        { userId: project?.ownerUserId ?? undefined, maxQueued: Number.POSITIVE_INFINITY },
      );
    }
  } catch (err) {
    console.warn('[extract] enqueue failed', (err as Error)?.name ?? 'Error');
  }
}

async function projectKindAndOwner(projectId: string) {
  const [project] = await db
    .select({ kind: projects.kind, ownerUserId: projects.ownerUserId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return project;
}

export async function createMarkdownDocument(
  projectId: string,
  title: string,
  body: string,
  folderId: string | null,
): Promise<Document> {
  const [row] = await db
    .insert(documents)
    .values({ projectId, folderId, kind: 'markdown', title, markdownBody: body })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

export async function updateDocument(
  projectId: string,
  id: string,
  patch: Partial<
    Pick<
      Document,
      | 'title'
      | 'authors'
      | 'year'
      | 'abstract'
      | 'tags'
      | 'readingStatus'
      | 'lastPage'
      | 'progress'
      | 'markdownBody'
      | 'folderId'
      | 'sessionId'
      | 'examMeta'
    >
  >,
): Promise<void> {
  await db
    .update(documents)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(documents.id, id), eq(documents.projectId, projectId)));
}

export async function deleteDocument(projectId: string, id: string): Promise<void> {
  const doc = await getDocument(projectId, id);
  if (!doc) return;
  await db.delete(documents).where(eq(documents.id, id));
  await removeStoredFile(doc.filePath);
  await removeStoredFile(doc.originalPath);
}

/** Documents in the course's Practice Exams folder, with those used as solutions marked. */
export async function listPracticeExams(
  projectId: string,
): Promise<{ exams: Document[]; folderId: string | null }> {
  const folder = await builtinFolder(projectId, 'practice_exams');
  if (!folder) return { exams: [], folderId: null };
  const exams = await db
    .select()
    .from(documents)
    .where(and(eq(documents.projectId, projectId), eq(documents.folderId, folder.id)))
    .orderBy(asc(documents.title));
  return { exams, folderId: folder.id };
}

export async function countDocuments(projectId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(documents)
    .where(eq(documents.projectId, projectId));
  return row?.n ?? 0;
}
