// Read-only data assembly for the Quire MCP server: list courses, list a course's files labeled by type
// (lecture / recitation / homework / exam / book / paper / other), and resolve a file's bytes. Labelling and the
// file DTO live in core/catalog/course-files.ts (shared with mobile); this module injects the lib-backed sources
// and maps the catalog to the MCP wire shape.
import { stat } from 'node:fs/promises';
import { type ClassifyFormat, classifyFormatOf, type GradingMode, gradingModeOf } from '@quire/shared';
import { type CatalogFile, type CatalogSources, loadCourseCatalog } from '@/core/catalog/course-files';
import { documentMarkdown } from '@/core/markdown/document';
import { safeFileName } from '@/core/text/names';
import type { Project } from '@/db/schema';
import { countDocuments, getDocument, listDocuments, listFolders, listPracticeExams } from '@/lib/documents';
import { filePath, readStoredFile } from '@/lib/files';
import { listAssignments } from '@/lib/homework';
import { lemidaFilesByProject } from '@/lib/lemida/files';
import { listProjects, projectMeta } from '@/lib/projects';
import { listSessions } from '@/lib/sessions';
import { UserFacingError } from '@/lib/user-error';
import { InternalToolError } from './safe-errors';
import { COURSE_SCOPE, type McpScope, resolveProjectIn } from './scope';

export type FileFormat = 'pdf' | 'original' | 'markdown';

export interface CourseSummary {
  slug: string;
  id: string;
  name: string;
  code: string;
  semester: string;
  type: string;
  fileCount: number;
}

/**
 * A `list_courses` entry: the summary, how far the student has learned (null = marker unset) and the course's
 * effective quick-test settings (per course, shared by everyone with access to it).
 */
export interface CourseListItem extends CourseSummary {
  learnedThrough: { lecture: number | null; recitation: number | null };
  quickTests: { classifyFormat: ClassifyFormat; gradingMode: GradingMode };
}

/** The MCP wire shape: the catalog file without its mobile-only `updatedAt` and `order`. */
export type CourseFile = Omit<CatalogFile, 'updatedAt' | 'order'>;

export { type FileType, type LabelContext, labelDocument } from '@/core/catalog/course-files';

/**
 * Resolve a course by slug or UUID. Only `kind='course'` projects resolve: a research project answers exactly
 * like a missing slug, so the course server neither serves nor confirms the existence of research projects.
 */
export const resolveCourse = (course: string) => resolveProjectIn(COURSE_SCOPE, course);

export function courseSummary(p: Project, fileCount: number): CourseSummary {
  const meta = projectMeta(p);
  return {
    slug: p.slug,
    id: p.id,
    name: p.name,
    code: meta.code,
    semester: meta.semester,
    type: meta.type,
    fileCount,
  };
}

/** All courses with cheap per-course file counts. */
export async function listCourses(): Promise<CourseListItem[]> {
  const courses = await listProjects({ kind: 'course' });
  return Promise.all(
    courses.map(async (p) => {
      const meta = projectMeta(p);
      return {
        ...courseSummary(p, await countDocuments(p.id)),
        learnedThrough: meta.learnedThrough,
        quickTests: { classifyFormat: classifyFormatOf(meta), gradingMode: gradingModeOf(meta) },
      };
    }),
  );
}

export const courseResourceUri = (slug: string, docId: string): string =>
  `quire://course/${slug}/file/${docId}`;

// Lazy wrappers on purpose: nothing is read off the lib modules until a call, so tests that mock them partially
// still import this module.
const catalogSources: CatalogSources = {
  listDocuments: (id) => listDocuments(id),
  listSessions: (id) => listSessions(id),
  listFolders: (id) => listFolders(id, 'documents'),
  practiceExamFolderId: async (id) => (await listPracticeExams(id)).folderId,
  listAssignments: (id) => listAssignments(id),
  lemidaFiles: (id) => lemidaFilesByProject(id),
};

/** One course's catalog: each backing source is queried once. */
export const loadCatalog = (p: Pick<Project, 'id' | 'slug'>): Promise<CatalogFile[]> =>
  loadCourseCatalog(p.id, catalogSources, (docId) => courseResourceUri(p.slug, docId));

// Explicit key order: the MCP JSON (and its goldens) must not gain or reorder fields.
const toMcpCourseFile = (f: CatalogFile): CourseFile => ({
  fileId: f.fileId,
  title: f.title,
  type: f.type,
  session: f.session,
  folder: f.folder,
  pageCount: f.pageCount,
  sizeBytes: f.sizeBytes,
  kind: f.kind,
  hasPdf: f.hasPdf,
  hasOriginal: f.hasOriginal,
  hasMarkdown: f.hasMarkdown,
  resourceUri: f.resourceUri,
});

export async function listCourseFiles(
  course: string,
): Promise<{ course: { slug: string; name: string }; files: CourseFile[] }> {
  const project = await resolveCourse(course);
  if (!project) throw new UserFacingError(`No course found for "${course}"`);
  const files = (await loadCatalog(project)).map(toMcpCourseFile);
  return { course: { slug: project.slug, name: project.name }, files };
}

/** Flattened file list across all courses, for MCP resources/list. */
export async function listAllFileResources(): Promise<
  { uri: string; name: string; mimeType: string; description: string }[]
> {
  const courses = await listProjects({ kind: 'course' });
  const perCourse = await Promise.all(courses.map((c) => listCourseFiles(c.slug)));
  return perCourse.flatMap(({ course, files }) =>
    files.map((f) => ({
      uri: f.resourceUri,
      name: `${course.name} — ${f.title}`,
      mimeType: f.hasPdf ? 'application/pdf' : f.hasMarkdown ? 'text/markdown' : 'application/octet-stream',
      description: f.type,
    })),
  );
}

const OFFICE_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  key: 'application/vnd.apple.keynote',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

const extOf = (p: string): string => /\.([a-z0-9]+)$/i.exec(p)?.[1]?.toLowerCase() ?? '';

/** Size of a stored file, or a clean error that never leaks the absolute server path to the client. */
async function sizeOnDisk(rel: string): Promise<number> {
  const info = await stat(filePath(rel)).catch(() => null);
  if (!info) throw new UserFacingError('File is missing on disk.');
  return info.size;
}

export interface ResolvedFile {
  kind: 'binary' | 'markdown';
  /** The representation actually resolved — drives which download route the fallback URL points at. */
  format: FileFormat;
  mimeType: string;
  filename: string;
  slug: string;
  docId: string;
  sizeBytes: number;
  /** Markdown body (kind === 'markdown'). */
  text?: string;
  /** Relative path under FILES_DIR to stream the bytes (kind === 'binary'). */
  rel?: string;
}

/** Resolve the chosen representation's metadata (and size) without reading large files into memory. */
export async function resolveFile(
  course: string,
  fileId: string,
  format: FileFormat | undefined,
  scope: McpScope,
): Promise<ResolvedFile> {
  const project = await resolveProjectIn(scope, course);
  if (!project) throw new UserFacingError(`No ${scope.noun} found for "${course}"`);
  const doc = await getDocument(project.id, fileId);
  if (!doc) throw new UserFacingError(`No file "${fileId}" in ${scope.noun} "${project.slug}"`);
  const chosen: FileFormat =
    format ?? (doc.filePath ? 'pdf' : doc.kind === 'markdown' ? 'markdown' : 'original');
  const base = { slug: project.slug, docId: doc.id, format: chosen };

  if (chosen === 'markdown') {
    if (doc.kind !== 'markdown') throw new UserFacingError('This file has no markdown body.');
    const text = documentMarkdown(doc.title, doc.markdownBody);
    return {
      ...base,
      kind: 'markdown',
      mimeType: 'text/markdown',
      filename: `${safeFileName(doc.title)}.md`,
      sizeBytes: Buffer.byteLength(text),
      text,
    };
  }
  if (chosen === 'original') {
    if (!doc.originalPath) throw new UserFacingError('This file has no original (pptx/key/odp) upload.');
    const ext = extOf(doc.originalName ?? doc.originalPath);
    return {
      ...base,
      kind: 'binary',
      mimeType: OFFICE_MIME[ext] ?? 'application/octet-stream',
      filename: doc.originalName ?? `${safeFileName(doc.title)}.${ext || 'bin'}`,
      sizeBytes: await sizeOnDisk(doc.originalPath),
      rel: doc.originalPath,
    };
  }
  if (!doc.filePath) throw new UserFacingError('This file has no PDF.');
  return {
    ...base,
    kind: 'binary',
    mimeType: 'application/pdf',
    filename: `${safeFileName(doc.title)}.pdf`,
    sizeBytes: await sizeOnDisk(doc.filePath),
    rel: doc.filePath,
  };
}

export const readFileBytes = (rel: string): Promise<Buffer> =>
  readStoredFile(rel).catch((err) => {
    throw new InternalToolError('Quire could not open this file.', { cause: err });
  });
