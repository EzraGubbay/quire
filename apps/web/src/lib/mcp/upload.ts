// The Quire MCP write tools: upload_markdown (text the model writes), create_upload_link / get_upload_status
// (an existing local file is PUT by curl, never passed through a tool call) and the shared ingestion they and
// the PUT route use. Additive only (never edits or deletes) and idempotent: re-sending the same content
// returns the existing item. Built on the existing ingestion functions, unchanged. Errors are thrown with
// actionable text; the SDK turns them into isError results.
import type { FolderScope } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { findFolder, folderPaths } from '@/core/folders/tree';
import { type IngestEffects, IngestError, ingest } from '@/core/intake/ingest';
import { titleFromFileName } from '@/core/intake/title';
import { H1_RE, stripTitleHeading } from '@/core/markdown/document';
import type { Project } from '@/db/schema';
import { listFolders, type PdfUpload } from '@/lib/documents';
import type { ErrorContext } from '@/lib/error-log';
import { sha256 } from '@/lib/files';
import { intakeDeps } from '@/lib/intake';
import { PdfReadError } from '@/lib/pdf-read-error';
import { projectBase } from '@/lib/projects';
import { UserFacingError } from '@/lib/user-error';
import { resolveInScope } from './resolve';
import { InternalToolError, isClientMessage, reportInternal } from './safe-errors';
import { fetchPublicPdf, hasPdfMagic } from './safe-fetch';
import { allowsProject, COURSE_SCOPE, type McpScope, mcpWriteEnabled } from './scope';

// Re-exported for existing importers (drive/import.ts).
export { hasPdfMagic };

import { createLink, getStatus, type LinkBinding, linkConfig, type UploadStatus } from './upload-links';

const PUBLIC_BASE = () =>
  (process.env.QUIRE_PUBLIC_URL ?? 'https://quire.ezragubbay.com').replace(/\/+$/, '');
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

/** Caps, read at call time so a restart (or a test) picks up env changes. */
export const uploadLimits = () => ({
  maxMarkdownBytes: num(process.env.MCP_UPLOAD_MAX_MARKDOWN_BYTES, 512 * 1024),
  /** How long a tool call waits before answering "processing" (the client's request timeout is 60 s). */
  deadlineMs: num(process.env.MCP_UPLOAD_DEADLINE_MS, 40_000),
});

// Re-exported for existing importers; the flag now lives with the scopes (scope.ts).
export { mcpWriteEnabled };

export const kb = (n: number) => `${Math.round(n / 1024)} KB`;
export const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;
const MAX_TITLE = 200;

/** A failure whose message is written for the user/model. Anything else is an internal error: log it, show a generic text. */
export class UploadError extends UserFacingError {}

const GENERIC_UPLOAD_FAILURE = 'The upload failed on the server. Try again in a minute.';

/**
 * Runs an MCP upload tool body. Messages written for the user pass through; anything else (a database or filesystem
 * error, a refused internal connection) gets a generic message. safe-errors.ts logs the original.
 */
export async function userFacing<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof UserFacingError || err instanceof InternalToolError) throw err;
    throw new InternalToolError(GENERIC_UPLOAD_FAILURE, { cause: err });
  }
}

type Owner = { slug: string; name: string };
type UploadResultBase = {
  status: 'created' | 'duplicate' | 'processing';
  section: 'notes' | 'documents';
  fileId?: string;
  noteId?: string;
  title: string;
  folder: string | null;
  pageCount?: number | null;
  sizeBytes?: number;
  openUrl?: string;
  next: string;
};
/** The owning project is keyed `course` on the course server (unchanged) and `project` on the research server. */
// (Not a union, so Omit<UploadResult, …> in drive/import.ts keeps working: exactly one owner key is ever set.)
export type UploadResult = UploadResultBase & { course?: Owner; project?: Owner };

export async function resolveUploadProject(ref: string, scope: McpScope): Promise<Project> {
  const project = await resolveInScope(scope, ref);
  if (!project || project.kind !== scope.kind) {
    throw new UploadError(`No ${scope.noun} found for "${ref}". Call ${scope.listTool} for the valid slugs.`);
  }
  return project;
}

/** Course-scope alias kept for drive/import.ts. */
export const resolveUploadCourse = (course: string): Promise<Project> =>
  resolveUploadProject(course, COURSE_SCOPE);

export interface ResolvedFolder {
  id: string | null;
  /** The folder's path ("Ideas/Robots"), which is its name at the top level. */
  name: string | null;
}

export async function resolveFolder(
  project: Project,
  scope: FolderScope,
  folder: string | undefined,
): Promise<ResolvedFolder> {
  const wanted = folder?.trim();
  if (!wanted) return { id: null, name: null };
  const folders = await listFolders(project.id, scope);
  const r = findFolder(folders, wanted);
  if (r.status === 'found') return { id: r.folder.id, name: r.path };
  if (r.status === 'ambiguous') {
    throw new UploadError(
      `Several ${scope} folders in "${project.name}" are named "${wanted}": pass one of these ids instead: ` +
        r.matches.map((m) => `${m.id} (${m.path})`).join(', '),
    );
  }
  const names = [...folderPaths(folders).values()].map((path) => `"${path}"`).join(', ');
  throw new UploadError(
    `No ${scope} folder "${wanted}" in "${project.name}". ` +
      (names ? `Existing folders: ${names}. ` : 'It has no folders. ') +
      'Create it with create_folder, or leave it out for the top level.',
  );
}

function checkTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new UploadError('title is empty.');
  if (t.length > MAX_TITLE) throw new UploadError(`title is longer than ${MAX_TITLE} characters.`);
  return t;
}

export const normalizeMd = (s: string) => s.replace(/\r\n?/g, '\n').trimEnd();

/** Title and body: an explicit title wins; otherwise the leading `# H1`. A matching leading H1 is stripped
 *  from the body, because get_file prepends `# title` itself. */
export function splitTitle(markdown: string, title?: string): { title: string; body: string } {
  const text = normalizeMd(markdown);
  const m = H1_RE.exec(text);
  const h1 = m?.[1]?.trim();
  if (title?.trim()) {
    const t = checkTitle(title);
    return { title: t, body: stripTitleHeading(text, t) };
  }
  if (!m || !h1) {
    throw new UploadError('No title: pass `title`, or start the markdown with a "# Heading" line.');
  }
  return { title: checkTitle(h1), body: text.slice(m[0].length).replace(/^\n+/, '') };
}

/** Title for an uploaded .md file: the bound title, else its leading H1, else the filename without extension. */
export function markdownFromFile(
  text: string,
  boundTitle: string | undefined,
  filename: string,
): { title: string; body: string } {
  if (boundTitle?.trim() || H1_RE.test(normalizeMd(text))) return splitTitle(text, boundTitle);
  return { title: checkTitle(titleFromFileName(filename)), body: normalizeMd(text) };
}

const g = globalThis as unknown as { __quireMcpInFlight?: Map<string, Promise<UploadResult>> };
/** Concurrent identical calls (tool or PUT) join the first one instead of racing it to a second row. */
export function once(key: string, work: () => Promise<UploadResult>): Promise<UploadResult> {
  g.__quireMcpInFlight ??= new Map();
  const inFlight = g.__quireMcpInFlight;
  const running = inFlight.get(key);
  if (running) return running;
  const p = work().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/**
 * Resolves with the result, or null when `ms` pass first. The work then keeps running, and an internal failure is
 * logged with `ctx`: nobody is waiting for its error any more.
 */
export async function raceDeadline(
  work: Promise<UploadResult>,
  ms: number,
  ctx: ErrorContext,
): Promise<UploadResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const first = await Promise.race([work, late]);
    if (first === null)
      work.catch((err) => {
        if (!isClientMessage(err)) reportInternal(err, ctx);
      });
    return first;
  } finally {
    clearTimeout(timer);
  }
}

/** Index in the background and revalidate; neither may fail the upload. */
export const mcpEffects = (project: Project): IngestEffects => ({
  defer: (task) => void task().catch(() => {}),
  revalidate: (section) => {
    try {
      revalidatePath(`${projectBase(project)}/${section}`);
    } catch {
      // Outside a request scope (a background finish after the deadline): the page revalidates on next visit.
    }
  },
});

const ownerOf = (p: Project, scope: McpScope) => {
  const owner = { slug: p.slug, name: p.name };
  return scope.kind === 'course' ? { course: owner } : { project: owner };
};
export const docUrl = (p: Project, id: string) => `${PUBLIC_BASE()}${projectBase(p)}/documents/${id}`;
export const noteUrl = (p: Project, slug: string) => `${PUBLIC_BASE()}${projectBase(p)}/notes/${slug}`;
const readBack = (p: Project, id: string, scope: McpScope) =>
  `Read it back with get_file {${scope.arg}:"${p.slug}", fileId:"${id}"}.`;
const readNoteBack = (p: Project, id: string, scope: McpScope) =>
  `get_note {${scope.arg}:"${p.slug}", noteId:"${id}"}`;

/** Where an existing item really lives (the requested folder is ignored by the duplicate lookups). */
export async function placeOf(
  project: Project,
  scope: 'notes' | 'documents',
  folderId: string | null,
  requested: ResolvedFolder,
): Promise<{ folder: string | null; note: string }> {
  const name = folderId ? (folderPaths(await listFolders(project.id, scope)).get(folderId) ?? null) : null;
  const differs = (folderId ?? null) !== (requested.id ?? null);
  return {
    folder: name,
    note: differs
      ? ` It already exists in ${name ? `folder "${name}"` : 'the top level'}; nothing was moved.`
      : '',
  };
}

/** Create a note or Markdown document, deduped. `body` and `title` are already split and normalized. */
export function ingestMarkdown(
  project: Project,
  a: { section: 'notes' | 'documents'; title: string; body: string; folder: ResolvedFolder },
  scope: McpScope,
): Promise<UploadResult> {
  const { section, title, body, folder } = a;
  const base = { section, ...ownerOf(project, scope), title, folder: folder.name } as const;
  // Note titles are case-insensitive-unique; document titles are not.
  const keyTitle = section === 'notes' ? title.toLowerCase() : title;
  const key = `md:${project.id}:${section}:${keyTitle}:${sha256(new TextEncoder().encode(body))}`;
  return once(key, async () => {
    const r = await ingest(
      {
        projectId: project.id,
        folderId: folder.id,
        onDuplicate: 'return',
        file: { kind: section === 'notes' ? 'note' : 'markdown', title, body },
      },
      intakeDeps(mcpEffects(project)),
    );
    if (r.section === 'notes') {
      const existing = r.note;
      if (r.status === 'title_taken') {
        throw new UploadError(
          `A note titled "${existing.title}" already exists in "${project.name}" (noteId ${existing.id}) with ` +
            `different text. Note titles are unique per ${scope.noun} (wiki links resolve by title). ` +
            `Choose another title, or edit that note: ${readNoteBack(project, existing.id, scope)}, then replace_note.`,
        );
      }
      if (r.status === 'duplicate') {
        const place = await placeOf(project, 'notes', existing.folderId, folder);
        return {
          status: 'duplicate',
          ...base,
          title: existing.title,
          folder: place.folder,
          noteId: existing.id,
          openUrl: noteUrl(project, existing.slug),
          next: `This exact note already exists; nothing was written.${place.note}`,
        };
      }
      return {
        status: 'created',
        ...base,
        noteId: existing.id,
        openUrl: noteUrl(project, existing.slug),
        next: `Read it back with ${readNoteBack(project, existing.id, scope)}.`,
      };
    }
    const doc = r.document;
    if (r.status === 'duplicate') {
      const place = await placeOf(project, 'documents', doc.folderId, folder);
      return {
        status: 'duplicate',
        ...base,
        folder: place.folder,
        fileId: doc.id,
        openUrl: docUrl(project, doc.id),
        next: `This exact document already exists.${place.note} ${readBack(project, doc.id, scope)}`,
      };
    }
    return {
      status: 'created',
      ...base,
      fileId: doc.id,
      openUrl: docUrl(project, doc.id),
      next: readBack(project, doc.id, scope),
    };
  });
}

export async function uploadMarkdown(
  args: {
    /** The project reference: the `course` argument on the course server, `project` on the research server. */
    course: string;
    section?: 'notes' | 'documents';
    markdown: string;
    title?: string;
    folder?: string;
  },
  scope: McpScope,
): Promise<UploadResult> {
  const section = args.section ?? 'notes';
  const limits = uploadLimits();
  if (!args.markdown.trim()) throw new UploadError('markdown is empty.');
  if (Buffer.byteLength(args.markdown, 'utf8') > limits.maxMarkdownBytes) {
    throw new UploadError(
      `markdown is over the ${kb(limits.maxMarkdownBytes)} limit; split it, or use create_upload_link for a file.`,
    );
  }
  const { title, body } = splitTitle(args.markdown, args.title);
  if (!body.trim()) throw new UploadError('markdown has no text besides its title heading.');
  const project = await resolveUploadProject(args.course, scope);
  const folder = await resolveFolder(project, section, args.folder);
  return ingestMarkdown(project, { section, title, body, folder }, scope);
}

/** Validate, dedupe, create, hash and index a PDF. The shared tail of every PDF source. */
export function ingestPdf(
  project: Project,
  a: {
    data: Uint8Array;
    fileName: string;
    title?: string;
    folder: ResolvedFolder;
    sourceUrl?: string | null;
    /** Paper identity and metadata (add_paper); passed through to createPdfDocument. */
    arxivId?: string | null;
    doi?: string | null;
    meta?: PdfUpload['meta'];
  },
  scope: McpScope,
): Promise<UploadResult> {
  if (!hasPdfMagic(a.data)) return Promise.reject(new UploadError('That is not a PDF (no %PDF header).'));
  const title = a.title?.trim() ? checkTitle(a.title) : undefined;
  const hash = sha256(a.data);
  return once(`pdf:${project.id}:${hash}`, async () => {
    let r: Awaited<ReturnType<typeof ingest>>;
    try {
      r = await ingest(
        {
          projectId: project.id,
          folderId: a.folder.id,
          onDuplicate: 'return',
          file: {
            kind: 'pdf',
            fileName: a.fileName,
            data: a.data,
            hash,
            ...(title ? { title } : {}),
            sourceUrl: a.sourceUrl ?? null,
            arxivId: a.arxivId,
            doi: a.doi,
            meta: a.meta,
          },
        },
        intakeDeps(mcpEffects(project)),
      );
    } catch (err) {
      if (err instanceof IngestError) {
        if (err.code === 'not_pdf') throw new UploadError(err.message);
        // Only a PDF-parser failure is safe to show; a database or filesystem error is an internal one.
        if (err.cause instanceof PdfReadError)
          throw new UploadError(`Could not read that PDF: ${err.message}`);
        throw err.cause ?? err;
      }
      throw err;
    }
    if (r.section !== 'documents') throw new Error('unexpected ingest result');
    const doc = r.document;
    if (r.status === 'duplicate') {
      const place = await placeOf(project, 'documents', doc.folderId, a.folder);
      return {
        status: 'duplicate',
        section: 'documents',
        ...ownerOf(project, scope),
        fileId: doc.id,
        title: doc.title,
        folder: place.folder,
        pageCount: doc.pageCount,
        sizeBytes: doc.fileSize ?? a.data.byteLength,
        openUrl: docUrl(project, doc.id),
        next: `This PDF is already in the ${scope.noun}; nothing was written.${place.note} ${readBack(project, doc.id, scope)}`,
      };
    }
    return {
      status: 'created',
      section: 'documents',
      ...ownerOf(project, scope),
      fileId: doc.id,
      title: doc.title,
      folder: a.folder.name,
      pageCount: doc.pageCount,
      sizeBytes: a.data.byteLength,
      openUrl: docUrl(project, doc.id),
      next: readBack(project, doc.id, scope),
    };
  });
}

/** The "still working" answer shared by the tools. */
export const processingResult = (
  project: Project,
  section: 'notes' | 'documents',
  title: string,
  folder: ResolvedFolder,
  sizeBytes: number | undefined,
  scope: McpScope,
): UploadResult => ({
  status: 'processing',
  section,
  ...ownerOf(project, scope),
  title,
  folder: folder.name,
  sizeBytes,
  next:
    `Still extracting; it will appear in ${scope.filesTool} shortly. Calling this tool again with the same ` +
    'input is safe and will not duplicate it.',
});

const MD_TYPES = ['text/markdown', 'text/plain'];
const mediaType = (ct: string) => ct.split(';')[0]?.trim().toLowerCase() ?? '';
/** Single-quote a string for a POSIX shell. */
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export async function createUploadLinkTool(
  args: {
    course: string;
    section: 'documents' | 'notes';
    filename: string;
    contentType?: string;
    title?: string;
    folder?: string;
  },
  scope: McpScope,
) {
  const filename = args.filename.trim();
  if (/[\\/\0]/.test(filename)) throw new UploadError('filename must be a bare file name, without / or \\.');
  if (filename.replace(/\.[^.]*$/, '').length > 200)
    throw new UploadError('filename is too long (max 200 characters before the extension).');
  const ext = /\.(pdf|md|markdown)$/i.exec(filename)?.[1]?.toLowerCase();
  if (!ext)
    throw new UploadError(
      'filename must end in .pdf, .md or .markdown (other file types are not supported).',
    );
  const kind = ext === 'pdf' ? 'pdf' : 'markdown';
  if (kind === 'pdf' && args.section === 'notes') {
    throw new UploadError('Notes hold Markdown only; use section "documents" for PDFs.');
  }
  let contentType = kind === 'pdf' ? 'application/pdf' : 'text/markdown';
  if (args.contentType?.trim()) {
    const given = mediaType(args.contentType);
    const ok = kind === 'pdf' ? given === 'application/pdf' : MD_TYPES.includes(given);
    if (!ok) {
      throw new UploadError(
        `contentType "${given}" does not match a .${ext} file; use ${kind === 'pdf' ? 'application/pdf' : 'text/markdown'}.`,
      );
    }
    contentType = given;
  }
  const title = args.title?.trim() ? checkTitle(args.title) : undefined;
  const project = await resolveUploadProject(args.course, scope);
  const folder = await resolveFolder(project, args.section, args.folder);
  const cfg = linkConfig();
  const binding: LinkBinding = {
    projectId: project.id,
    scope: scope.kind,
    section: args.section,
    kind,
    filename: filename.slice(0, 255),
    title,
    folderId: folder.id,
    folderName: folder.name,
    contentType,
    maxBytes: kind === 'pdf' ? cfg.maxPdfBytes : cfg.maxMarkdownBytes,
  };
  let link: ReturnType<typeof createLink>;
  try {
    link = createLink(binding);
  } catch (err) {
    // createLink is in-memory; its only failure is the open-links cap, whose text is written for the user.
    throw new UploadError((err as Error).message);
  }
  const { token, uploadId, expiresAt } = link;
  const uploadUrl = `${PUBLIC_BASE()}/api/upload-links/${token}`;
  return {
    uploadId,
    uploadUrl,
    method: 'PUT',
    expiresAt: expiresAt.toISOString(),
    maxBytes: binding.maxBytes,
    contentType,
    ...ownerOf(project, scope),
    section: args.section,
    folder: folder.name,
    curl: `curl --fail-with-body -sS -T ${shq(`./${filename}`)} -H ${shq(`content-type: ${contentType}`)} ${shq(uploadUrl)}`,
    instructions:
      'Run the curl on the machine that has the file (Claude Code: run it with Bash, replacing the path; ' +
      'Claude Desktop / claude.ai: ask the user to run it in a terminal). The link works once and expires at ' +
      `${expiresAt.toISOString()}. The PUT prints the result; you can also call get_upload_status {uploadId}.`,
  };
}

export function uploadStatusTool(
  args: { uploadId: string },
  scope: McpScope,
): Omit<UploadStatus, 'scope' | 'projectId'> | string {
  const s = getStatus(args.uploadId.trim(), scope.kind);
  if (!s || !allowsProject(scope, s.projectId)) {
    return 'Unknown uploadId: the link may be older than 24 h or the server restarted; create a new link with create_upload_link.';
  }
  const iso = (t?: number) => (t === undefined ? undefined : new Date(t).toISOString());
  // `scope` and `projectId` are internal bookkeeping (they bind the status to its server); never part of the output.
  const { scope: _scope, projectId: _projectId, ...rest } = s;
  return { ...rest, expiresAt: iso(s.expiresAt) as never, updatedAt: iso(s.updatedAt) as never };
}

/** upload_pdf{url}: the server fetches a public https PDF (SSRF-guarded) and ingests it. */
export async function uploadPdfFromUrl(
  args: {
    course: string;
    url?: string;
    title?: string;
    folder?: string;
  },
  scope: McpScope,
): Promise<UploadResult> {
  if (!args.url?.trim())
    throw new UploadError(
      'Pass `url`: a public https link to a PDF. For a local file use create_upload_link.',
    );
  const title = args.title?.trim() ? checkTitle(args.title) : undefined;
  const project = await resolveUploadProject(args.course, scope);
  const folder = await resolveFolder(project, 'documents', args.folder);
  const started = Date.now();
  const { data, fileName } = await fetchPublicPdf(args.url.trim());
  const work = ingestPdf(project, { data, fileName, title, folder, sourceUrl: args.url.trim() }, scope);
  // Fetch + ingest must answer inside the client's 60 s: give ingest what is left of ~50 s (at least 5 s).
  const budget = Math.min(uploadLimits().deadlineMs, Math.max(5_000, 50_000 - (Date.now() - started)));
  const result = await raceDeadline(work, budget, {
    where: `mcp ${scope.kind}`,
    tool: 'upload_pdf (after its deadline)',
    args,
  });
  return result ?? processingResult(project, 'documents', title ?? fileName, folder, data.byteLength, scope);
}
