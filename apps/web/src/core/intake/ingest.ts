// The intake pipeline: validate -> hash -> dedupe -> store/extract -> attach -> index -> revalidate. Pure
// orchestration: every store and framework effect is injected, so transports (MCP, upload links, later the web and
// Lemida) share one flow and core stays free of `next/*`. Domain failures are thrown as `IngestError`; each transport
// maps them to its own envelope.
import type { Document, Note } from '@/db/schema';
import type { DeckUpload, PdfUpload } from '@/lib/documents';
import { sha256 } from '@/lib/files';
import { hasPdfMagic } from '@/lib/mcp/safe-fetch';

/** A request body already written to disk, with its size and sha256 computed while streaming. */
export interface SpooledFile {
  path: string;
  size: number;
  hash: string;
}

export type IngestFile =
  | {
      kind: 'pdf';
      fileName: string;
      data: Uint8Array;
      spool?: undefined;
      /** The sha256 of `data` when the caller already has it. */
      hash?: string;
      title?: string;
      sourceUrl?: string | null;
      arxivId?: string | null;
      doi?: string | null;
      meta?: PdfUpload['meta'];
    }
  // pdf/pptx/key/odp. A non-PDF deck may arrive as a spool file (renamed into storage, streamed to conversion).
  | {
      kind: 'deck';
      fileName: string;
      hash?: string;
      title?: string;
      data: Uint8Array;
      spool?: undefined;
    }
  | { kind: 'deck'; fileName: string; title?: string; data?: undefined; hash?: undefined; spool: SpooledFile }
  | { kind: 'markdown'; title: string; body: string } // a Markdown document
  | { kind: 'note'; title: string; body: string };

export interface IngestRequest {
  projectId: string;
  folderId: string | null;
  sessionId?: string | null;
  file: IngestFile;
  /** 'return': an identical item is returned, nothing written (MCP idempotency). 'create': always create. */
  onDuplicate: 'return' | 'create';
}

export interface IngestEffects {
  /** Start a background task (indexing); must not throw into the caller. */
  defer(task: () => Promise<unknown>): void;
  revalidate(section: 'documents' | 'notes'): void;
}

export interface IngestStores {
  findDuplicate(projectId: string, hash: string): Promise<Document | undefined>;
  findMarkdownDoc(projectId: string, title: string, body: string): Promise<Document | undefined>;
  findNoteByTitle(projectId: string, title: string): Promise<Note | undefined>;
  createPdf(projectId: string, upload: PdfUpload): Promise<Document>;
  createDeck(projectId: string, upload: DeckUpload): Promise<Document>;
  createMarkdown(projectId: string, title: string, body: string, folderId: string | null): Promise<Document>;
  createNote(
    projectId: string,
    title: string,
    body: string,
    opts: { folderId: string | null },
  ): Promise<Note>;
  index(projectId: string, kind: 'document' | 'note', id: string): Promise<unknown>;
}

export type IngestDeps = IngestStores & IngestEffects;

export type IngestResult =
  | { status: 'created' | 'duplicate'; section: 'documents'; document: Document }
  | { status: 'created' | 'duplicate'; section: 'notes'; note: Note }
  /** A note with this title exists with different text. */
  | { status: 'title_taken'; section: 'notes'; note: Note };

export class IngestError extends Error {
  constructor(
    readonly code: 'not_pdf' | 'unreadable',
    message: string,
    opts?: ErrorOptions,
  ) {
    super(message, opts);
    this.name = 'IngestError';
  }
}

const normalizeText = (s: string) => s.replace(/\r\n?/g, '\n').trimEnd();

async function createOrThrow<T>(make: () => Promise<T>): Promise<T> {
  try {
    return await make();
  } catch (err) {
    // The raw message is kept: transports (and Lemida's review queue) show it verbatim.
    throw new IngestError('unreadable', (err as Error)?.message ?? String(err), { cause: err });
  }
}

export async function ingest(req: IngestRequest, deps: IngestDeps): Promise<IngestResult> {
  const { projectId, folderId, file } = req;
  const dedupe = req.onDuplicate === 'return';

  if (file.kind === 'note') {
    if (dedupe) {
      const existing = await deps.findNoteByTitle(projectId, file.title);
      if (existing) {
        const same = normalizeText(existing.body) === normalizeText(file.body);
        return { status: same ? 'duplicate' : 'title_taken', section: 'notes', note: existing };
      }
    }
    const note = await deps.createNote(projectId, file.title, file.body, { folderId });
    deps.defer(() => deps.index(projectId, 'note', note.id));
    deps.revalidate('notes');
    return { status: 'created', section: 'notes', note };
  }

  if (file.kind === 'markdown') {
    if (dedupe) {
      const existing = await deps.findMarkdownDoc(projectId, file.title, file.body);
      if (existing) return { status: 'duplicate', section: 'documents', document: existing };
    }
    const document = await deps.createMarkdown(projectId, file.title, file.body, folderId);
    deps.defer(() => deps.index(projectId, 'document', document.id));
    deps.revalidate('documents');
    return { status: 'created', section: 'documents', document };
  }

  if (file.kind === 'pdf' && !hasPdfMagic(file.data)) {
    throw new IngestError('not_pdf', 'That is not a PDF (no %PDF header).');
  }
  const fileName =
    file.kind === 'pdf' && !/\.pdf$/i.test(file.fileName) ? `${file.fileName}.pdf` : file.fileName;
  if (dedupe) {
    const hash = file.spool ? file.spool.hash : (file.hash ?? sha256(file.data));
    const existing = await deps.findDuplicate(projectId, hash);
    if (existing) return { status: 'duplicate', section: 'documents', document: existing };
  }

  let document: Document;
  if (file.kind === 'pdf') {
    const title = file.title;
    document = await createOrThrow(() =>
      deps.createPdf(projectId, {
        fileName,
        data: file.data,
        folderId,
        sourceUrl: file.sourceUrl ?? null,
        ...(file.arxivId ? { arxivId: file.arxivId } : {}),
        ...(file.doi ? { doi: file.doi } : {}),
        meta: file.meta ? { ...file.meta, ...(title ? { title } : {}) } : title ? { title } : undefined,
      }),
    );
    deps.defer(() => deps.index(projectId, 'document', document.id));
  } else {
    document = await createOrThrow(() =>
      deps.createDeck(projectId, {
        fileName,
        ...(file.spool ? { spool: file.spool } : { data: file.data }),
        folderId,
        sessionId: req.sessionId ?? null,
        ...(file.title ? { title: file.title } : {}),
      }),
    );
    // A deck without a rendering has nothing to index yet.
    if (document.filePath) deps.defer(() => deps.index(projectId, 'document', document.id));
  }
  deps.revalidate('documents');
  return { status: 'created', section: 'documents', document };
}
