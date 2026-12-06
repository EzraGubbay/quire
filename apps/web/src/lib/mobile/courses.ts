// Thin mobile mappers + loaders for /api/mobile/v1/courses. Data assembly and labelling come from the shared
// catalog (core/catalog/course-files.ts) via lib/mcp/courses (loadCatalog / courseSummary / resolveCourse)
// and lib/sessions; nothing is re-labelled here.
import { parseSemester } from '@/core/catalog/semester';
import { sessionNoteIds } from '@/core/notes/context';
import type { Session } from '@/db/schema';
import {
  courseSummary,
  listCourses,
  loadCatalog,
  type CourseFile as McpCourseFile,
  type CourseSummary as McpCourseSummary,
  resolveCourse,
} from '@/lib/mcp/courses';
import { listNotes } from '@/lib/notes';
import {
  listSessions,
  listSessionsWithDocuments,
  type SessionWithDocuments,
  sessionTitle,
} from '@/lib/sessions';
import type { CourseDetail, CourseFile, CourseSession, CourseSummary } from './schema';

/** MCP file → mobile file: drops MCP-only `kind`/`resourceUri`, adds `updatedAt` and `order`. */
export function toCourseFile(f: McpCourseFile, updatedAt: Date, order: number): CourseFile {
  return {
    fileId: f.fileId,
    title: f.title,
    type: f.type,
    ...(f.session ? { session: f.session } : {}),
    ...(f.folder ? { folder: f.folder } : {}),
    pageCount: f.pageCount,
    sizeBytes: f.sizeBytes,
    hasPdf: f.hasPdf,
    hasOriginal: f.hasOriginal,
    hasMarkdown: f.hasMarkdown,
    updatedAt: updatedAt.toISOString(),
    order,
  };
}

/** MCP summary → mobile summary: adds the parsed `semesterKey` (MCP output stays unchanged). */
export const toCourseSummary = (s: McpCourseSummary): CourseSummary => ({
  ...s,
  semesterKey: parseSemester(s.semester),
});

export function toCourseSession(s: SessionWithDocuments, noteId: string | undefined): CourseSession {
  return {
    kind: s.kind,
    number: s.number,
    title: sessionTitle(s),
    date: s.date ?? null,
    fileIds: s.documents.map((d) => d.id),
    noteId: noteId ?? null,
  };
}

const tally = (keys: string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  return out;
};

export function toCourseDetail(
  summary: CourseSummary,
  sessions: Pick<Session, 'kind'>[],
  files: Pick<McpCourseFile, 'type'>[],
  noteCount: number,
): CourseDetail {
  return {
    ...summary,
    counts: {
      sessions: tally(sessions.map((s) => s.kind)),
      files: tally(files.map((f) => f.type)),
      notes: noteCount,
    },
  };
}

/** Resolve a slug/UUID to a `kind = course` project, or null (→ 404). */
async function courseProject(course: string) {
  const p = await resolveCourse(course);
  return p && p.kind === 'course' ? p : null;
}

// The mobile contract has no learnedThrough or quickTests field (additive changes need a version bump), so drop the MCP-only ones.
export const loadCourses = async (): Promise<CourseSummary[]> =>
  (await listCourses()).map(({ learnedThrough: _learnedThrough, quickTests: _quickTests, ...summary }) =>
    toCourseSummary(summary),
  );

export async function loadCourseDetail(course: string): Promise<CourseDetail | null> {
  const p = await courseProject(course);
  // The old path went through listCourses(), which only lists active courses; archived stays a 404 here.
  if (!p) return null;
  if (p.status !== 'active') return null;
  const [sessions, files, notes] = await Promise.all([listSessions(p.id), loadCatalog(p), listNotes(p.id)]);
  return toCourseDetail(toCourseSummary(courseSummary(p, files.length)), sessions, files, notes.length);
}

export async function loadCourseFiles(course: string): Promise<CourseFile[] | null> {
  const p = await courseProject(course);
  if (!p) return null;
  return (await loadCatalog(p)).map((f) => toCourseFile(f, f.updatedAt, f.order));
}

export async function loadCourseSessions(course: string): Promise<CourseSession[] | null> {
  const p = await courseProject(course);
  if (!p) return null;
  const [lectures, recitations, noteBySession] = await Promise.all([
    listSessionsWithDocuments(p.id, 'lecture'),
    listSessionsWithDocuments(p.id, 'recitation'),
    sessionNoteIds(p.id),
  ]);
  return [...lectures, ...recitations].map((s) => toCourseSession(s, noteBySession.get(s.id)));
}
