// Quick tests through MCP: the chat assistant authors a test (create_test), reads a submission waiting for chat
// grading (get_test_submission) and posts feedback (post_test_feedback). The data functions live here so the
// tool registration (quick-test-tools.ts) stays light. Course resolution goes only through resolveCourse, so a
// research slug or id answers exactly like a missing course. Errors that carry user-facing text are
// QuickTestToolError (or SubmissionError); anything else is internal and is hidden by the registration helper.
import {
  CLASSIFY_CHOICES,
  type ClassifyFormat,
  classifyFormatOf,
  gradingModeOf,
  type LearnedThrough,
} from '@quire/shared';
import { and, desc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db/client';
import type { Project, Session, Test, TestAnswer, TestQuestion, TestSubmission } from '@/db/schema';
import { testQuestions, testSubmissions, tests } from '@/db/schema';
import { type QuickTestOutput, quickQuestionRows, quickQuestionSchema } from '@/lib/ai/quick-tests';
import { projectBase, projectMeta } from '@/lib/projects';
import { isLearned, listSessions } from '@/lib/sessions';
import { getSubmission } from '@/lib/test-submissions';
import { getTest } from '@/lib/tests';
import { resolveCourse } from './courses';

/** A failure whose message is written for the model. Anything else is an internal error: log it, show a generic text. */
export class QuickTestToolError extends Error {}

/** One question as the chat client sends it. `choices` is accepted and ignored (the server sets them). */
export interface QuestionIn {
  type: 'recall' | 'classify';
  prompt: string;
  choices?: string[];
  modelAnswer: string;
  concept?: string;
}

export interface SessionRef {
  kind: 'lecture' | 'recitation';
  number: number;
  title: string;
}

const sessionRef = (s: Session): SessionRef => ({ kind: s.kind, number: s.number, title: s.title });

/** The project of a course slug or id; a research project answers like a missing course. */
export async function courseOr(ref: string): Promise<Project> {
  const project = await resolveCourse(ref);
  if (!project)
    throw new QuickTestToolError(`No course found for "${ref}". Call list_courses for the valid slugs.`);
  return project;
}

const KIND_LABEL = { lecture: 'Lecture', recitation: 'Recitation' } as const;

/**
 * Sessions for the given lecture and recitation numbers. Every number must exist for its kind and be learned
 * under the marker; duplicates with the same kind and number are all included.
 */
export function sessionsFromNumbers(
  all: Session[],
  slug: string,
  marker: LearnedThrough,
  wanted: { lecture?: number[]; recitation?: number[] },
): Session[] {
  const picked: Session[] = [];
  for (const kind of ['lecture', 'recitation'] as const) {
    for (const number of new Set(wanted[kind] ?? [])) {
      const matches = all.filter((s) => s.kind === kind && s.number === number);
      if (matches.length === 0) throw new QuickTestToolError(`No ${kind} ${number} in course "${slug}".`);
      if (!isLearned(matches[0] as Session, marker)) {
        throw new QuickTestToolError(
          `${KIND_LABEL[kind]} ${number} is past the learned-through marker (${kind} ${marker[kind]}); only learned sessions can go into a quick test.`,
        );
      }
      picked.push(...matches);
    }
  }
  return picked;
}

const sameChoices = (sent: string[], stored: string[] | null): boolean =>
  sent.length === (stored?.length ?? 0) && sent.every((c, i) => c.trim() === stored?.[i]);

/**
 * Validates the questions through the same schema generation uses, with client choices dropped, and reports
 * whether any supplied choices differ from what the course's classify format will store.
 */
export function prepareQuestions(
  questions: QuestionIn[],
  format: ClassifyFormat,
): { out: QuickTestOutput; notice?: string } {
  const out: QuickTestOutput = {
    questions: questions.map((q) => quickQuestionSchema.parse({ ...q, choices: undefined })),
  };
  const stored = quickQuestionRows('', out, format);
  const differs = questions.some(
    (q, i) => q.choices && q.choices.length > 0 && !sameChoices(q.choices, stored[i]?.choices ?? null),
  );
  if (!differs) return { out };
  const set = CLASSIFY_CHOICES[format];
  return {
    out,
    notice: `choices you sent were replaced by the course's classify format (${format}: ${set ? set.join(' · ') : 'no choices'})`,
  };
}

export interface CreateTestArgs {
  course: string;
  title: string;
  sessionNumbers?: number[];
  recitationNumbers?: number[];
  questions: QuestionIn[];
}

export async function createQuickTest(args: CreateTestArgs) {
  const project = await courseOr(args.course);
  const meta = projectMeta(project);
  const format = classifyFormatOf(meta);
  const gradingMode = gradingModeOf(meta);
  const sessions = sessionsFromNumbers(await listSessions(project.id), project.slug, meta.learnedThrough, {
    lecture: args.sessionNumbers,
    recitation: args.recitationNumbers,
  });
  const { out, notice } = prepareQuestions(args.questions, format);
  const title = args.title.trim();
  if (!title) throw new QuickTestToolError('The test needs a title.');

  const { test, questions } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(tests)
      .values({
        projectId: project.id,
        kind: 'weekly',
        format: 'quick',
        gradingMode,
        status: 'ready',
        title,
        sessionIds: sessions.map((s) => s.id),
        model: null,
      })
      .returning();
    if (!row) throw new Error('Test insert returned no row');
    const rows = await tx
      .insert(testQuestions)
      .values(quickQuestionRows(row.id, out, format))
      .returning();
    return { test: row, questions: rows.sort((a, b) => a.n - b.n) };
  });
  try {
    revalidatePath(`${projectBase(project)}/tests`);
  } catch {
    // Outside a request scope (the in-memory harness): the page revalidates on next visit.
  }
  return {
    course: { slug: project.slug, name: project.name },
    testId: test.id,
    title: test.title,
    status: 'ready' as const,
    gradingMode,
    classifyFormat: format,
    sessions: sessions.map(sessionRef),
    questions: questions.map((q) => ({ n: q.n, type: q.type, choices: q.choices, concept: q.concept })),
    ...(notice ? { notice } : {}),
    next:
      'The student answers it in Quire (Tests tab). ' +
      (gradingMode === 'chat'
        ? 'After they submit, call get_test_submission {course, testId}, then post_test_feedback.'
        : 'Quire grades it after they submit.'),
  };
}

type LoadedTest = Test & { questions: TestQuestion[] };
type LoadedSubmission = { submission: TestSubmission; answers: TestAnswer[] };

/** A quick test of this course with its submission, or a refusal naming what is wrong. */
async function loadSubmitted(
  project: Project,
  testId: string,
): Promise<LoadedTest & { sub: LoadedSubmission }> {
  const test = await getTest(project.id, testId);
  if (!test) throw new QuickTestToolError(`No test ${testId} in course "${project.slug}".`);
  if (test.format !== 'quick') {
    throw new QuickTestToolError(
      `Test ${testId} is a paper test; only quick tests are graded through these tools.`,
    );
  }
  const sub = await getSubmission(testId);
  if (!sub?.submission.submittedAt) {
    throw new QuickTestToolError(`Test ${testId} has not been submitted yet.`);
  }
  return { ...test, sub };
}

/** Throws unless the submission waits for chat grading; in-app submissions are never taken over. */
function assertWaitingForChat(testId: string, status: TestSubmission['gradingStatus']): void {
  if (status === 'chat') return;
  if (status === 'done') {
    throw new QuickTestToolError(`Test ${testId} is already graded; feedback can be posted once.`);
  }
  if (status === 'failed') {
    throw new QuickTestToolError(`Test ${testId}: grading in Quire failed; use Retry on the test page.`);
  }
  if (status === 'draft') throw new QuickTestToolError(`Test ${testId} has not been submitted yet.`);
  throw new QuickTestToolError(
    `This test is graded in Quire (status: ${status}); its feedback appears there.`,
  );
}

const sessionRefs = (all: Session[], ids: string[]): SessionRef[] =>
  all.filter((s) => ids.includes(s.id)).map(sessionRef);

export async function getTestSubmission(args: { course: string; testId?: string }) {
  const project = await courseOr(args.course);
  let testId = args.testId;
  let othersWaiting: { testId: string; title: string; submittedAt: Date | null }[] = [];
  if (!testId) {
    const waiting = await db
      .select({ testId: tests.id, title: tests.title, submittedAt: testSubmissions.submittedAt })
      .from(testSubmissions)
      .innerJoin(tests, eq(tests.id, testSubmissions.testId))
      .where(
        and(
          eq(tests.projectId, project.id),
          eq(tests.format, 'quick'),
          eq(testSubmissions.gradingStatus, 'chat'),
        ),
      )
      .orderBy(desc(testSubmissions.submittedAt), desc(testSubmissions.id))
      .limit(11);
    const [latest, ...rest] = waiting;
    if (!latest) {
      throw new QuickTestToolError(
        `Nothing to grade: course "${project.slug}" has no submitted quick test waiting for chat grading. Courses set to "Grading: in Quire" are graded automatically.`,
      );
    }
    testId = latest.testId;
    othersWaiting = rest;
  }
  const test = await loadSubmitted(project, testId);
  assertWaitingForChat(test.id, test.sub.submission.gradingStatus);
  const byQuestion = new Map(test.sub.answers.map((a) => [a.questionId, a]));
  return {
    course: { slug: project.slug, name: project.name },
    testId: test.id,
    title: test.title,
    submittedAt: test.sub.submission.submittedAt,
    gradingStatus: 'chat' as const,
    sessions: sessionRefs(await listSessions(project.id), test.sessionIds),
    questions: test.questions.map((q) => ({
      n: q.n,
      type: q.type,
      prompt: q.body,
      choices: q.choices,
      modelAnswer: q.modelAnswer,
      concept: q.concept,
      answer: byQuestion.get(q.id)?.answer ?? '',
      choice: byQuestion.get(q.id)?.choice ?? null,
    })),
    othersWaiting,
    next: `Grade every question, then call post_test_feedback with exactly one entry per n (1-${test.questions.length}).`,
  };
}
