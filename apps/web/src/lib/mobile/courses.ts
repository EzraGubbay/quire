// Thin mobile mappers + loaders for /api/mobile/v1/courses. Data assembly and labelling come from the shared
// catalog (core/catalog/course-files.ts) via lib/mcp/courses (loadCatalog / courseSummary / resolveCourse)
// and lib/sessions; nothing is re-labelled here.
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

/** MCP file → mobile file: drops MCP-only `kind`/`resourceUri`, adds `updatedAt`. */
export function toCourseFile(f: McpCourseFile, updatedAt: Date): CourseFile {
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
  };
}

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
  summary: McpCourseSummary,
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

export const loadCourses = (): Promise<CourseSummary[]> => listCourses();

export async function loadCourseDetail(course: string): Promise<CourseDetail | null> {
  const p = await courseProject(course);
  // The old path went through listCourses(), which only lists active courses; archived stays a 404 here.
  if (!p) return null;
  if (p.status !== 'active') return null;
  const [sessions, files, notes] = await Promise.all([listSessions(p.id), loadCatalog(p), listNotes(p.id)]);
  return toCourseDetail(courseSummary(p, files.length), sessions, files, notes.length);
}

export async function loadCourseFiles(course: string): Promise<CourseFile[] | null> {
  const p = await courseProject(course);
  if (!p) return null;
  return (await loadCatalog(p)).map((f) => toCourseFile(f, f.updatedAt));
}

export async function loadCourseSessions(course: string): Promise<CourseSession[] | null> {
  const p = await courseProject(course);
  if (!p) return null;
  const [lectures, recitations, notes] = await Promise.all([
    listSessionsWithDocuments(p.id, 'lecture'),
    listSessionsWithDocuments(p.id, 'recitation'),
    listNotes(p.id),
  ]);
  // Earliest-created note per session, matching sessions.sessionNote().
  const noteBySession = new Map<string, string>();
  for (const n of [...notes].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    if (n.sessionId && !noteBySession.has(n.sessionId)) noteBySession.set(n.sessionId, n.id);
  }
  return [...lectures, ...recitations].map((s) => toCourseSession(s, noteBySession.get(s.id)));
}
