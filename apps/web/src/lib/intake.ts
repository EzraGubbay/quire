// Wires core/intake/ingest to the real stores and the search index. Every entry is a lazy arrow, never a bare
// reference: a test that mocks one of these modules with only some exports must not trip on the rest.
import type { IngestDeps, IngestEffects } from '@/core/intake/ingest';
import { indexOwner } from '@/lib/ai/index';
import { createDeckDocument, createMarkdownDocument, createPdfDocument } from '@/lib/documents';
import { findDuplicatePdf, findMarkdownDoc, findNoteByTitle } from '@/lib/mcp/upload-store';
import { createNote } from '@/lib/notes';

export function intakeDeps(effects: IngestEffects): IngestDeps {
  return {
    ...effects,
    findDuplicate: (projectId, hash, size) => findDuplicatePdf(projectId, hash, size),
    findMarkdownDoc: (projectId, title, body) => findMarkdownDoc(projectId, title, body),
    findNoteByTitle: (projectId, title) => findNoteByTitle(projectId, title),
    createPdf: (projectId, upload) => createPdfDocument(projectId, upload),
    createDeck: (projectId, upload) => createDeckDocument(projectId, upload),
    createMarkdown: (projectId, title, body, folderId) =>
      createMarkdownDocument(projectId, title, body, folderId),
    createNote: (projectId, title, body, opts) => createNote(projectId, title, body, opts),
    index: (projectId, kind, id) => indexOwner(projectId, kind, id),
  };
}
