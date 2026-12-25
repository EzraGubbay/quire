'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { z } from 'zod';
import { documentMarkdown } from '@/core/markdown/document';
import type { Document } from '@/db/schema';
import { folderSchema, optionalUuid, ownedProjectOr404 } from '@/lib/action-helpers';
import { indexOwner, removeOwner } from '@/lib/ai/index';
import {
  attachPdf,
  createFolder,
  createMarkdownDocument,
  createPaperStub,
  createPdfDocument,
  deleteDocument,
  deleteFolder,
  getDocument,
  getFolder,
  moveDocument,
  updateDocument,
} from '@/lib/documents';
import { downloadPdf, type PaperMeta, parseReference, resolveReference } from '@/lib/ingest';
import { attachPdfErrorText, referenceErrorText } from '@/lib/intake-effects';
import { syncLinks } from '@/lib/notes';
import { projectBase } from '@/lib/projects';
import { requireViewer } from '@/lib/require-viewer';
import { getSession } from '@/lib/sessions';

export interface ActionState {
  error?: string;
  ok?: boolean;
}

const MAX_PDF_BYTES = 80 * 1024 * 1024;

const FOLDER_NOT_FOUND = 'That folder no longer exists.';

/** Whether a folder id the client sent (null for none) is one of the project's own folders. */
async function folderOk(projectId: string, folderId: string | null): Promise<boolean> {
  return folderId === null || (await getFolder(projectId, folderId)) !== undefined;
}

const markdownSchema = z.object({
  slug: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  folderId: optionalUuid,
});

export async function createMarkdownAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const viewer = await requireViewer();
  const parsed = markdownSchema.safeParse({
    slug: formData.get('slug'),
    title: formData.get('title'),
    folderId: formData.get('folderId') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await ownedProjectOr404(viewer, parsed.data.slug);
  if (!(await folderOk(project.id, parsed.data.folderId))) return { error: FOLDER_NOT_FOUND };
  const doc = await createMarkdownDocument(
    project.id,
    parsed.data.title,
    documentMarkdown(parsed.data.title),
    parsed.data.folderId,
  );
  after(() => indexOwner(project.id, 'document', doc.id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/documents`);
  redirect(`${projectBase(project)}/documents/${doc.id}`);
}

export async function createFolderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const viewer = await requireViewer();
  const parsed = folderSchema.safeParse({
    slug: formData.get('slug'),
    name: formData.get('name'),
    parentId: formData.get('parentId') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await ownedProjectOr404(viewer, parsed.data.slug);
  if (!(await folderOk(project.id, parsed.data.parentId))) return { error: FOLDER_NOT_FOUND };
  await createFolder(project.id, parsed.data.name, parsed.data.parentId);
  revalidatePath(`${projectBase(project)}/documents`);
  return { ok: true };
}

export async function deleteFolderAction(slug: string, folderId: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  await deleteFolder(project.id, folderId);
  revalidatePath(`${projectBase(project)}/documents`);
}

export async function moveDocumentAction(
  slug: string,
  documentId: string,
  folderId: string | null,
): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  // Never into another project's folder: that folder's owner could then move or unfile this document.
  if (!(await folderOk(project.id, folderId))) return;
  await moveDocument(project.id, documentId, folderId);
  revalidatePath(`${projectBase(project)}/documents`);
}

export async function deleteDocumentAction(slug: string, documentId: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  await deleteDocument(project.id, documentId);
  await removeOwner(project.id, 'document', documentId);
  revalidatePath(`${projectBase(project)}/documents`);
  redirect(`${projectBase(project)}/documents`);
}

const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  authors: z.array(z.string().trim().min(1)).optional(),
  year: z.number().int().min(1000).max(2100).nullable().optional(),
  abstract: z.string().max(10000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).optional(),
  readingStatus: z.enum(['unread', 'reading', 'done']).optional(),
  lastPage: z.number().int().min(1).optional(),
  progress: z.number().min(0).max(1).optional(),
  markdownBody: z.string().max(2_000_000).optional(),
  sessionId: z.string().uuid().nullable().optional(),
  examMeta: z
    .object({
      term: z.string().trim().max(60).optional(),
      solutionDocumentId: z.string().uuid().nullable().optional(),
    })
    .nullable()
    .optional(),
});

export async function updateDocumentAction(
  slug: string,
  documentId: string,
  patch: z.input<typeof patchSchema>,
): Promise<ActionState> {
  const viewer = await requireViewer();
  const parsed = patchSchema.safeParse(patch);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const project = await ownedProjectOr404(viewer, slug);
  // The document, and any session or solution it is pointed at, must be the project's own: the link sync below
  // would otherwise write rows for a document of another project.
  const doc = await getDocument(project.id, documentId);
  if (!doc) return { error: 'Document not found' };
  const { sessionId } = parsed.data;
  if (sessionId && !(await getSession(project.id, sessionId))) return { error: 'Session not found' };
  // Checked only when it changes, so a solution deleted since does not block saving the term.
  const solutionId = parsed.data.examMeta?.solutionDocumentId;
  if (
    solutionId &&
    solutionId !== doc.examMeta?.solutionDocumentId &&
    !(await getDocument(project.id, solutionId))
  )
    return { error: 'Document not found' };
  await updateDocument(project.id, documentId, parsed.data);
  if (parsed.data.markdownBody !== undefined) {
    await syncLinks(project.id, 'document', documentId, parsed.data.markdownBody);
    after(() => indexOwner(project.id, 'document', documentId).catch(() => {}));
  }
  revalidatePath(`${projectBase(project)}/documents/${documentId}`);
  return { ok: true };
}

const importSchema = z.object({
  slug: z.string().min(1),
  reference: z.string().trim().min(1).max(2000),
  folderId: optionalUuid,
});

/** Paste an arXiv id/URL, a DOI, or a direct PDF link: resolves metadata, downloads the PDF when one is known. */
export async function importReferenceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const viewer = await requireViewer();
  const parsed = importSchema.safeParse({
    slug: formData.get('slug'),
    reference: formData.get('reference'),
    folderId: formData.get('folderId') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const { slug, reference, folderId } = parsed.data;
  const ref = parseReference(reference);
  if (!ref) return { error: 'That does not look like an arXiv id, a DOI, or a link.' };
  const project = await ownedProjectOr404(viewer, slug);
  if (!(await folderOk(project.id, folderId))) return { error: FOLDER_NOT_FOUND };
  let meta: PaperMeta;
  try {
    meta = await resolveReference(ref);
  } catch (err) {
    return { error: referenceErrorText(err) };
  }
  const base = {
    folderId,
    sourceUrl: meta.sourceUrl ?? null,
    arxivId: meta.arxivId ?? null,
    doi: meta.doi ?? null,
    meta: { title: meta.title, authors: meta.authors, year: meta.year, abstract: meta.abstract },
  };
  let doc: Document;
  if (meta.pdfUrl) {
    try {
      const { data, fileName } = await downloadPdf(meta.pdfUrl);
      doc = await createPdfDocument(project.id, { ...base, fileName, data });
    } catch (err) {
      if (ref.kind === 'url') return { error: referenceErrorText(err) };
      // Metadata is still worth keeping; the PDF can be attached by hand.
      doc = await createPaperStub(project.id, base);
    }
  } else {
    doc = await createPaperStub(project.id, base);
  }
  after(() => indexOwner(project.id, 'document', doc.id).catch(() => {}));
  revalidatePath(`${projectBase(project)}/documents`);
  redirect(`${projectBase(project)}/documents/${doc.id}`);
}

/** Upload a PDF into a paper record that has metadata but no file yet. */
export async function attachPdfAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const viewer = await requireViewer();
  const slug = String(formData.get('slug') ?? '');
  const documentId = String(formData.get('documentId') ?? '');
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: 'Choose a PDF file.' };
  if (file.size > MAX_PDF_BYTES) return { error: 'PDF is larger than 80 MB.' };
  const project = await ownedProjectOr404(viewer, slug);
  try {
    await attachPdf(project.id, documentId, new Uint8Array(await file.arrayBuffer()));
    after(() => indexOwner(project.id, 'document', documentId).catch(() => {}));
  } catch (err) {
    return { error: attachPdfErrorText(err) };
  }
  revalidatePath(`${projectBase(project)}/documents/${documentId}`);
  return { ok: true };
}
