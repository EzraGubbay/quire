// Logic behind put_session_companion and get_session_companion (registered in companion-tools.ts, which imports
// this module lazily so tests that partially mock the data layer keep working). A session's recording companion
// is its recording link, pre-questions and chapter map; the student's answers and "?" marks live in the same row.
//
// Rules this module enforces on top of lib/session-companions.ts:
// - the course goes through resolveCourse only, so a research slug or id answers exactly like an unknown course
//   and no session query runs;
// - a session is addressed by {kind, number}; none, or more than one, is refused (the tools never guess or create);
// - every chapter ref must be a document of this course;
// - errors are logged by name only, never with content (answers and links can be private).

import { type Chapter, formatTime, type SessionKind } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import type { Project, Session, SessionCompanion } from '@/db/schema';
import { projectBase } from '@/lib/projects';
import {
  CompanionInputError,
  documentTitles,
  getCompanion,
  type PutResult,
  putCompanion,
} from '@/lib/session-companions';
import { listSessions, SESSION_LABEL } from '@/lib/sessions';
import { UserFacingError } from '@/lib/user-error';
import { resolveCourse } from './courses';
import { InternalToolError } from './safe-errors';

/** A refusal with text meant for the assistant that called the tool. */
export class CompanionToolError extends UserFacingError {}

const GENERIC = 'The session companion tool failed on the server.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionRef {
  kind: SessionKind;
  number: number;
}
export interface PutArgs {
  course: string;
  session: SessionRef;
  recordingUrl?: string | null;
  preQuestions?: { q: string; prediction: boolean }[] | null;
  chapters?: Chapter[] | null;
}
export interface GetArgs {
  course: string;
  session: SessionRef;
}

async function courseOr(ref: string): Promise<Project> {
  const project = await resolveCourse(ref);
  if (project?.kind !== 'course') {
    throw new CompanionToolError(`No course found for "${ref}". Call list_courses for the valid slugs.`);
  }
  return project;
}

async function sessionOr(project: Project, ref: SessionRef): Promise<Session> {
  const found = (await listSessions(project.id, ref.kind)).filter((s) => s.number === ref.number);
  const label = SESSION_LABEL[ref.kind];
  if (found.length === 0) {
    throw new CompanionToolError(
      `No ${ref.kind} ${ref.number} in course "${project.slug}". Create it in Quire first; list_course_files shows the existing ones.`,
    );
  }
  if (found.length > 1) {
    throw new CompanionToolError(
      `Course "${project.slug}" has ${found.length} ${label.many.toLowerCase()} numbered ${ref.number}. Fix the duplicate with the session check in the course settings, then call again.`,
    );
  }
  return found[0] as Session;
}

/** Every well-formed ref must be a document of this course; malformed ids are left for the schema to refuse. */
async function checkRefs(project: Project, chapters: Chapter[] | null | undefined): Promise<void> {
  if (!chapters) return;
  const ids = [
    ...new Set(chapters.flatMap((c) => (c.refs ?? []).map((r) => r.fileId)).filter((i) => UUID.test(i))),
  ];
  if (ids.length === 0) return;
  const known = await documentTitles(project.id, ids);
  const ordered = chapters.map((c, i) => ({ c, i })).sort((a, b) => a.c.start - b.c.start || a.i - b.i);
  for (const { c } of ordered) {
    const bad = (c.refs ?? []).find((r) => UUID.test(r.fileId) && !known.has(r.fileId));
    if (bad) {
      throw new CompanionToolError(
        `chapter at ${formatTime(c.start)}: ${bad.fileId} is not a file of course "${project.slug}". Use fileIds from list_course_files.`,
      );
    }
  }
}

function body(project: Project, session: Session, row: SessionCompanion | undefined) {
  const pre = row?.preQuestions ?? [];
  const chapters = row?.chapters ?? [];
  const marks = row?.marks ?? [];
  const empty =
    !row || (!row.recordingUrl && pre.length === 0 && chapters.length === 0 && marks.length === 0);
  return {
    course: { slug: project.slug, name: project.name },
    session: { kind: session.kind, number: session.number, title: session.title },
    recordingUrl: row?.recordingUrl ?? null,
    preQuestions: pre.map((p, i) => ({
      n: i + 1,
      q: p.q,
      prediction: p.prediction,
      answer: p.answer || null,
    })),
    chapters: chapters.map((c) => ({
      start: c.start,
      end: c.end,
      label: c.label,
      action: c.action,
      summary: c.summary,
      ...(c.refs ? { refs: c.refs.map((r) => ({ fileId: r.fileId, page: r.page })) } : {}),
    })),
    // Explicit mapping: the internal mark id is not part of the wire shape.
    marks: marks.map((m) => ({ t: m.t, note: m.note ?? null, cleared: m.cleared })),
    updatedAt: row ? row.updatedAt.toISOString() : null,
    empty,
  };
}

const where = (s: Session): string => `the ${SESSION_LABEL[s.kind].one} ${s.number} page in Quire`;

/** Runs a tool body: refusals pass through, anything else gets this tool's generic text (safe-errors.ts logs it). */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CompanionToolError) throw err;
    if (err instanceof CompanionInputError) {
      // The shared schema's text already names the field; do not repeat it.
      throw new CompanionToolError(err.message.replace(/^recordingUrl: (?=recordingUrl must)/, ''));
    }
    throw new InternalToolError(GENERIC, { cause: err });
  }
}

export function getSessionCompanion(args: GetArgs) {
  return run(async () => {
    const project = await courseOr(args.course);
    const session = await sessionOr(project, args.session);
    const { empty, ...rest } = body(project, session, await getCompanion(session.id));
    return {
      ...rest,
      next: empty
        ? 'Nothing attached yet; draft one with put_session_companion.'
        : `It shows on ${where(session)}.`,
    };
  });
}

export function putSessionCompanion(args: PutArgs) {
  return run(async () => {
    const project = await courseOr(args.course);
    const session = await sessionOr(project, args.session);
    const patch = {
      ...(args.recordingUrl !== undefined ? { recordingUrl: args.recordingUrl } : {}),
      ...(args.preQuestions !== undefined ? { preQuestions: args.preQuestions } : {}),
      ...(args.chapters !== undefined ? { chapters: args.chapters } : {}),
    };
    if (Object.keys(patch).length === 0) {
      throw new CompanionToolError(
        'Nothing to change: pass recordingUrl, preQuestions or chapters (null removes one).',
      );
    }
    await checkRefs(project, args.chapters);
    const result: PutResult = await putCompanion(session.id, patch, null);
    try {
      revalidatePath(
        `${projectBase(project)}/${session.kind === 'lecture' ? 'lectures' : 'recitations'}/${session.id}`,
      );
    } catch {
      // Outside a request scope: the page is fresh on its next visit.
    }
    const { empty: _empty, ...rest } = body(project, session, result.row);
    return {
      ...rest,
      changed: result.changed,
      ...(result.answersDropped > 0
        ? {
            notice:
              result.answersDropped === 1
                ? '1 answer was dropped because its question changed.'
                : `${result.answersDropped} answers were dropped because their questions changed.`,
          }
        : {}),
      next: `It shows on ${where(session)}.`,
    };
  });
}
