// The one course-file catalog shared by the MCP server and the mobile API. Both transports map from
// CatalogFile; neither labels documents or assembles the label context itself. Core stays framework-free:
// the I/O is injected as CatalogSources, so everything here except loadCourseCatalog is pure.
import type { LemidaKind } from '@quire/shared';
import type { Assignment, Document, Folder, LemidaFile, Session } from '@/db/schema';
import { sessionTitle } from '@/lib/sessions';

export type FileType = 'lecture' | 'recitation' | 'homework' | 'exam' | 'book' | 'paper' | 'other';

/** Canonical internal course-file DTO. Key order is part of the MCP wire format; do not reorder. */
export interface CatalogFile {
  /** documents.id — stable, feeds get_file and the resource URI. */
  fileId: string;
  title: string;
  type: FileType;
  /** When the file is a deck attached to a lecture/recitation. */
  session?: { number: number; title: string };
  /** Folder name otherwise. */
  folder?: string;
  pageCount: number | null;
  sizeBytes: number | null;
  kind: 'pdf' | 'markdown';
  hasPdf: boolean;
  hasOriginal: boolean;
  hasMarkdown: boolean;
  resourceUri: string;
  updatedAt: Date;
  /** Position in the web file list (listDocuments: most recently updated first), 0-based. */
  order: number;
}

export interface LabelContext {
  sessionsById: Map<string, Session>;
  practiceExamFolderId: string | null;
  homeworkDocIds: Set<string>;
  folderNameById: Map<string, string>;
  lemidaByDocId: Map<string, LemidaKind>;
}

/**
 * Label one document by its placement. First match wins. Pure — unit-tested against hand-built fixtures.
 * Current structural placement (a session, the practice-exam folder, a homework link) wins over the stored
 * Lemida label; a confident Lemida label only fills in when placement is ambiguous.
 */
export function labelDocument(
  doc: Document,
  ctx: LabelContext,
): { type: FileType; session?: { number: number; title: string }; folder?: string } {
  const folderName = doc.folderId ? ctx.folderNameById.get(doc.folderId) : undefined;
  // 1. Deck on a lecture/recitation session.
  if (doc.sessionId) {
    const s = ctx.sessionsById.get(doc.sessionId);
    if (s) return { type: s.kind, session: { number: s.number, title: sessionTitle(s) } };
  }
  // 2. Practice-exam folder.
  if (doc.folderId && doc.folderId === ctx.practiceExamFolderId) return { type: 'exam', folder: folderName };
  // 3. Homework: an assignment's sheet/returned doc, or the "Homework" folder.
  if (ctx.homeworkDocIds.has(doc.id) || folderName === 'Homework') {
    return { type: 'homework', folder: folderName };
  }
  // 4. Course material → book.
  if (folderName === 'Course material') return { type: 'book', folder: folderName };
  // 5. A confident Lemida label (the human/learned decision) fills the gap when placement is ambiguous.
  const lemida = ctx.lemidaByDocId.get(doc.id);
  if (lemida && lemida !== 'unknown' && lemida !== 'other') {
    return { type: lemida as FileType, folder: folderName };
  }
  // 6. Research paper vs. plain other.
  if (doc.arxivId || doc.doi || doc.sourceUrl) return { type: 'paper', folder: folderName };
  return { type: 'other', folder: folderName };
}

/** Raw rows the label context is built from. */
export interface LabelSources {
  sessions: Session[];
  folders: Pick<Folder, 'id' | 'name'>[];
  practiceExamFolderId: string | null;
  assignments: Pick<Assignment, 'sheetDocumentId' | 'returnedDocumentId'>[];
  lemida: Pick<LemidaFile, 'placement' | 'correctedKind' | 'detectedKind'>[];
}

export function buildLabelContext(src: LabelSources): LabelContext {
  return {
    sessionsById: new Map(src.sessions.map((s) => [s.id, s])),
    practiceExamFolderId: src.practiceExamFolderId,
    folderNameById: new Map(src.folders.map((f) => [f.id, f.name])),
    homeworkDocIds: new Set(
      src.assignments
        .flatMap((a) => [a.sheetDocumentId, a.returnedDocumentId])
        .filter((id): id is string => Boolean(id)),
    ),
    lemidaByDocId: new Map(
      src.lemida
        .map((f) => [f.placement?.documentId, f.correctedKind ?? f.detectedKind] as const)
        .filter((e): e is readonly [string, LemidaKind] => Boolean(e[0])),
    ),
  };
}

/** Documents (in the order given) to catalog files. */
export function buildCourseFiles(i: {
  docs: Document[];
  ctx: LabelContext;
  resourceUri: (docId: string) => string;
}): CatalogFile[] {
  return i.docs.map((d, index): CatalogFile => {
    const label = labelDocument(d, i.ctx);
    return {
      fileId: d.id,
      title: d.title,
      type: label.type,
      session: label.session,
      folder: label.folder,
      pageCount: d.pageCount,
      sizeBytes: d.fileSize,
      kind: d.kind,
      hasPdf: Boolean(d.filePath),
      hasOriginal: Boolean(d.originalPath),
      hasMarkdown: d.kind === 'markdown',
      resourceUri: i.resourceUri(d.id),
      updatedAt: d.updatedAt,
      order: index,
    };
  });
}

/** Injected I/O: core cannot import the Next-coupled document/homework/lemida libs. */
export interface CatalogSources {
  listDocuments(projectId: string): Promise<Document[]>;
  listSessions(projectId: string): Promise<Session[]>;
  listFolders(projectId: string): Promise<LabelSources['folders']>;
  practiceExamFolderId(projectId: string): Promise<string | null>;
  listAssignments(projectId: string): Promise<LabelSources['assignments']>;
  lemidaFiles(projectId: string): Promise<LabelSources['lemida']>;
}

/** Every source is read exactly once per call. Order follows listDocuments (most recently updated first). */
export async function loadCourseCatalog(
  projectId: string,
  src: CatalogSources,
  resourceUri: (docId: string) => string,
): Promise<CatalogFile[]> {
  const [docs, sessions, folders, practiceExamFolderId, assignments, lemida] = await Promise.all([
    src.listDocuments(projectId),
    src.listSessions(projectId),
    src.listFolders(projectId),
    src.practiceExamFolderId(projectId),
    src.listAssignments(projectId),
    src.lemidaFiles(projectId),
  ]);
  const ctx = buildLabelContext({ sessions, folders, practiceExamFolderId, assignments, lemida });
  return buildCourseFiles({ docs, ctx, resourceUri });
}
