// @vitest-environment node
// Two-user isolation of the test and homework Server Actions, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run tests-homework.isolation
// User A calls every action with user B's ids (and with A's own project holding B's child ids): the outcome must
// equal the one for ids that exist nowhere, and nothing of either user may change. Rows belong to run-unique
// users and are deleted afterwards.
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { db, getSql } from '@/db/client';
import * as s from '@/db/schema';
import { filePath } from '@/lib/files';
import { expectIsolated, form, type IsolationRow, uncovered } from '@/lib/testing/isolation';
import { tinyPdf } from '@/lib/testing/tiny-pdf';
import { seedTwoUsers, type TwoUsers, type UserFixture } from '@/lib/testing/two-users';
import * as homework from './homework';
import * as tests from './tests';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const ownFilesDir = vi.hoisted(() => {
  if (process.env.FILES_DIR) return undefined;
  const dir = `${process.env.TMPDIR ?? '/tmp'}/quire-iso-mu13-${process.pid}`;
  process.env.FILES_DIR = dir;
  return dir;
});

// The caller is always user A; set once the users are seeded.
const caller = vi.hoisted(() => ({ viewer: null as Viewer | null, login: '' }));
vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => {
    if (!caller.viewer) throw new Error('no caller');
    return caller.viewer;
  },
}));
vi.mock('@/lib/require-session', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/require-session')>()),
  requireSession: async () => caller.login,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// Background work (test generation, indexing) never runs here.
vi.mock('next/server', () => ({ after: vi.fn() }));

const PAST = new Date('2020-01-01T00:00:00Z');

/**
 * Fresh course rows for A (an assignment with a question and a stored submission, a quick test with a question, a
 * re-read item and a graded submission), so every row's control acts on rows no earlier control used up.
 */
async function refill(u: UserFixture): Promise<void> {
  const c = u.course;
  const one = <T>(rows: T[]): T => {
    if (!rows[0]) throw new Error('insert returned no row');
    return rows[0];
  };
  const assignment = one(
    await db
      .insert(s.assignments)
      .values({ projectId: c.id, title: `Homework ${u.marker}`, dueAt: PAST })
      .returning(),
  );
  const question = one(
    await db
      .insert(s.assignmentQuestions)
      .values({ assignmentId: assignment.id, label: `Q ${u.marker}` })
      .returning(),
  );
  const fileId = randomUUID();
  const rel = path.join(c.id, 'assignments', assignment.id, `${fileId}.txt`);
  await mkdir(path.dirname(filePath(rel)), { recursive: true });
  await writeFile(filePath(rel), u.marker);
  await db.insert(s.assignmentFiles).values({
    id: fileId,
    assignmentId: assignment.id,
    name: `answer-${u.marker}.txt`,
    filePath: rel,
    size: u.marker.length,
  });
  const test = one(
    await db
      .insert(s.tests)
      .values({
        projectId: c.id,
        kind: 'weekly',
        status: 'ready',
        title: `Test ${u.marker}`,
        sessionIds: [c.sessionId],
        format: 'quick',
      })
      .returning(),
  );
  const testQuestion = one(
    await db
      .insert(s.testQuestions)
      .values({ testId: test.id, n: 1, body: u.marker, modelAnswer: u.marker })
      .returning(),
  );
  const reread = one(
    await db
      .insert(s.rereadItems)
      .values({
        testId: test.id,
        testQuestionId: testQuestion.id,
        targetKind: 'note',
        targetId: c.noteId,
        title: u.marker,
      })
      .returning(),
  );
  await db.insert(s.testSubmissions).values({
    testId: test.id,
    submittedAt: PAST,
    actorLogin: u.account.login,
    gradingStatus: 'done',
    overall: u.marker,
  });
  Object.assign(c, {
    assignmentId: assignment.id,
    questionId: question.id,
    submissionFileId: fileId,
    testId: test.id,
    testQuestionId: testQuestion.id,
    rereadItemId: reread.id,
  });
}

const answer = (questionId: string) => ({ questionId, answer: 'an answer', choice: null });
const submission = (marker: string) => new File([marker], `answer-${marker}.txt`, { type: 'text/plain' });
const pdf = () => {
  const bytes = new Uint8Array(
    tinyPdf([{ runs: [{ font: 'body', size: 10, x: 50, y: 780, glyphs: 'sheet' }] }]),
  );
  return new File([bytes], 'sheet.pdf', { type: 'application/pdf' });
};

const testRows: IsolationRow[] = [
  {
    surface: 'tests.estimateTestAction',
    call: ({ target }) => tests.estimateTestAction(target.course.slug, 'weekly', [target.course.sessionId]),
  },
  {
    surface: 'tests.startTestAction',
    call: ({ target }) => tests.startTestAction(target.course.slug, 'weekly', [target.course.sessionId]),
  },
  {
    surface: 'tests.estimateQuickTestAction',
    call: ({ target }) => tests.estimateQuickTestAction(target.course.slug, [target.course.sessionId]),
  },
  {
    surface: 'tests.startQuickTestAction',
    call: ({ target }) => tests.startQuickTestAction(target.course.slug, [target.course.sessionId]),
  },
  {
    surface: 'tests.markQuestionAction',
    call: ({ target }) =>
      tests.markQuestionAction(
        target.course.slug,
        target.course.testId,
        target.course.testQuestionId,
        'pass',
      ),
  },
  {
    surface: 'tests.markQuestionAction (own project, their test)',
    call: ({ own, target }) =>
      tests.markQuestionAction(own.course.slug, target.course.testId, target.course.testQuestionId, 'pass'),
  },
  {
    surface: 'tests.markQuestionAction (own test, their question)',
    call: ({ own, target }) =>
      tests.markQuestionAction(own.course.slug, own.course.testId, target.course.testQuestionId, 'pass'),
  },
  {
    surface: 'tests.finishMarkingAction',
    call: ({ target }) => tests.finishMarkingAction(target.course.slug, target.course.testId),
  },
  {
    surface: 'tests.finishMarkingAction (own project, their test)',
    call: ({ own, target }) => tests.finishMarkingAction(own.course.slug, target.course.testId),
  },
  {
    surface: 'tests.toggleRereadAction',
    call: ({ target }) => tests.toggleRereadAction(target.course.slug, target.course.rereadItemId, true),
  },
  {
    surface: 'tests.toggleRereadAction (own project, their item)',
    call: ({ own, target }) => tests.toggleRereadAction(own.course.slug, target.course.rereadItemId, true),
  },
  {
    surface: 'tests.saveQuickAnswerAction',
    call: ({ target }) =>
      tests.saveQuickAnswerAction(
        target.course.slug,
        target.course.testId,
        answer(target.course.testQuestionId),
      ),
  },
  {
    surface: 'tests.saveQuickAnswerAction (own project, their test)',
    call: ({ own, target }) =>
      tests.saveQuickAnswerAction(
        own.course.slug,
        target.course.testId,
        answer(target.course.testQuestionId),
      ),
  },
  {
    surface: 'tests.submitQuickTestAction',
    call: ({ target }) =>
      tests.submitQuickTestAction(target.course.slug, target.course.testId, [
        answer(target.course.testQuestionId),
      ]),
  },
  {
    surface: 'tests.submitQuickTestAction (own project, their test)',
    call: ({ own, target }) =>
      tests.submitQuickTestAction(own.course.slug, target.course.testId, [
        answer(target.course.testQuestionId),
      ]),
  },
  {
    surface: 'tests.retryGradingAction',
    call: ({ target }) => tests.retryGradingAction(target.course.slug, target.course.testId),
  },
  {
    surface: 'tests.retryGradingAction (own project, their test)',
    call: ({ own, target }) => tests.retryGradingAction(own.course.slug, target.course.testId),
  },
  {
    surface: 'tests.deleteTestAction',
    call: ({ target }) => tests.deleteTestAction(target.course.slug, target.course.testId),
  },
  {
    surface: 'tests.deleteTestAction (own project, their test)',
    call: ({ own, target }) => tests.deleteTestAction(own.course.slug, target.course.testId),
  },
];

const homeworkRows: IsolationRow[] = [
  {
    surface: 'homework.createAssignmentAction',
    call: ({ target }) =>
      homework.createAssignmentAction({}, form({ slug: target.course.slug, title: 'New', questions: 'Q1' })),
  },
  {
    surface: 'homework.updateAssignmentAction',
    call: ({ target }) =>
      homework.updateAssignmentAction(target.course.slug, target.course.assignmentId, { title: 'Renamed' }),
  },
  {
    surface: 'homework.updateAssignmentAction (own project, their assignment)',
    call: ({ own, target }) =>
      homework.updateAssignmentAction(own.course.slug, target.course.assignmentId, {
        title: 'Renamed',
        repoUrl: 'https://example.org/repo',
      }),
  },
  {
    surface: 'homework.addQuestionAction',
    call: ({ target }) => homework.addQuestionAction(target.course.slug, target.course.assignmentId, 'Q9'),
  },
  {
    surface: 'homework.addQuestionAction (own project, their assignment)',
    call: ({ own, target }) => homework.addQuestionAction(own.course.slug, target.course.assignmentId, 'Q9'),
  },
  {
    surface: 'homework.updateQuestionAction',
    call: ({ target }) =>
      homework.updateQuestionAction(
        target.course.slug,
        target.course.assignmentId,
        target.course.questionId,
        {
          status: 'done',
        },
      ),
  },
  {
    surface: 'homework.updateQuestionAction (own project, their assignment)',
    call: ({ own, target }) =>
      homework.updateQuestionAction(own.course.slug, target.course.assignmentId, target.course.questionId, {
        status: 'done',
      }),
  },
  {
    surface: 'homework.updateQuestionAction (own assignment, their question)',
    call: ({ own, target }) =>
      homework.updateQuestionAction(own.course.slug, own.course.assignmentId, target.course.questionId, {
        status: 'done',
      }),
  },
  {
    surface: 'homework.uploadSubmissionAction',
    call: ({ target }) =>
      homework.uploadSubmissionAction(
        {},
        form({
          slug: target.course.slug,
          assignmentId: target.course.assignmentId,
          files: submission(target.marker),
        }),
      ),
  },
  {
    surface: 'homework.uploadSubmissionAction (own project, their assignment)',
    call: ({ own, target }) =>
      homework.uploadSubmissionAction(
        {},
        form({
          slug: own.course.slug,
          assignmentId: target.course.assignmentId,
          files: submission(own.marker),
        }),
      ),
  },
  // Research project: its PDFs are never queued for extraction, so the control leaves no pending job.
  {
    surface: 'homework.attachAssignmentPdfAction',
    call: ({ target }) =>
      homework.attachAssignmentPdfAction(
        {},
        form({ slug: target.research.slug, assignmentId: target.research.assignmentId, file: pdf() }),
      ),
  },
  {
    surface: 'homework.attachAssignmentPdfAction (own project, their assignment)',
    call: ({ own, target }) =>
      homework.attachAssignmentPdfAction(
        {},
        form({ slug: own.research.slug, assignmentId: target.research.assignmentId, file: pdf() }),
      ),
  },
  {
    surface: 'homework.deleteQuestionAction',
    call: ({ target }) =>
      homework.deleteQuestionAction(target.course.slug, target.course.assignmentId, target.course.questionId),
  },
  {
    surface: 'homework.deleteQuestionAction (own project, their assignment)',
    call: ({ own, target }) =>
      homework.deleteQuestionAction(own.course.slug, target.course.assignmentId, target.course.questionId),
  },
  {
    surface: 'homework.deleteQuestionAction (own assignment, their question)',
    call: ({ own, target }) =>
      homework.deleteQuestionAction(own.course.slug, own.course.assignmentId, target.course.questionId),
  },
  {
    surface: 'homework.removeSubmissionAction',
    call: ({ target }) =>
      homework.removeSubmissionAction(
        target.course.slug,
        target.course.assignmentId,
        target.course.submissionFileId,
      ),
  },
  {
    surface: 'homework.removeSubmissionAction (own project, their assignment)',
    call: ({ own, target }) =>
      homework.removeSubmissionAction(
        own.course.slug,
        target.course.assignmentId,
        target.course.submissionFileId,
      ),
  },
  {
    surface: 'homework.removeSubmissionAction (own assignment, their file)',
    call: ({ own, target }) =>
      homework.removeSubmissionAction(
        own.course.slug,
        own.course.assignmentId,
        target.course.submissionFileId,
      ),
  },
  {
    surface: 'homework.deleteAssignmentAction',
    call: ({ target }) => homework.deleteAssignmentAction(target.course.slug, target.course.assignmentId),
  },
  {
    surface: 'homework.deleteAssignmentAction (own project, their assignment)',
    call: ({ own, target }) => homework.deleteAssignmentAction(own.course.slug, target.course.assignmentId),
  },
];

/** Every exported action of both modules, so a new action without a row fails. */
const surfaces = [
  ...Object.keys(tests).map((n) => `tests.${n}`),
  ...Object.keys(homework).map((n) => `homework.${n}`),
];

describe.skipIf(!run)('test and homework actions: two-user isolation (integration)', () => {
  let users: TwoUsers;
  const SEED_TIMEOUT = 30_000;
  const ROW_TIMEOUT = 30_000;

  beforeAll(async () => {
    users = await seedTwoUsers();
    caller.viewer = users.a.viewer;
    caller.login = users.a.account.login;
  }, SEED_TIMEOUT);

  beforeEach(async () => {
    if (users) await refill(users.a);
  });

  afterAll(async () => {
    await users?.cleanup();
    if (ownFilesDir) rmSync(ownFilesDir, { recursive: true, force: true });
    await getSql().end();
  });

  it('every exported action has a row', () => {
    expect(surfaces.length).toBeGreaterThanOrEqual(20);
    expect(uncovered(surfaces, [...testRows, ...homeworkRows])).toEqual([]);
  });

  it.each(testRows)('$surface', (row) => expectIsolated(users, row), ROW_TIMEOUT);
  it.each(homeworkRows)('$surface', (row) => expectIsolated(users, row), ROW_TIMEOUT);

  it("removeSubmissionAction as A on B's file id leaves B's row and the file on disk intact", async () => {
    const { a, b } = users;
    const [row] = await db
      .select()
      .from(s.assignmentFiles)
      .where(eq(s.assignmentFiles.id, b.course.submissionFileId));
    if (!row) throw new Error("B's submission is missing");
    const onDisk = filePath(row.filePath);
    expect(existsSync(onDisk)).toBe(true);

    await homework.removeSubmissionAction(a.course.slug, a.course.assignmentId, b.course.submissionFileId);
    await homework.removeSubmissionAction(a.course.slug, b.course.assignmentId, b.course.submissionFileId);
    await expect(
      homework.removeSubmissionAction(b.course.slug, b.course.assignmentId, b.course.submissionFileId),
    ).rejects.toThrow('project not found');

    const after = await db
      .select()
      .from(s.assignmentFiles)
      .where(eq(s.assignmentFiles.id, b.course.submissionFileId));
    expect(after).toEqual([row]);
    expect(existsSync(onDisk)).toBe(true);
  });

  it("deleteAssignmentAction on A's project with B's assignment id leaves B's submission on disk", async () => {
    const { a, b } = users;
    const [row] = await db
      .select()
      .from(s.assignmentFiles)
      .where(eq(s.assignmentFiles.id, b.course.submissionFileId));
    if (!row) throw new Error("B's submission is missing");
    // Redirects to A's homework list, as for any id that is not in A's project.
    await expect(homework.deleteAssignmentAction(a.course.slug, b.course.assignmentId)).rejects.toMatchObject(
      {
        digest: expect.stringContaining('NEXT_REDIRECT'),
      },
    );
    expect(existsSync(filePath(row.filePath))).toBe(true);
    const [still] = await db.select().from(s.assignments).where(eq(s.assignments.id, b.course.assignmentId));
    expect(still?.id).toBe(b.course.assignmentId);
  });

  it("A's own submission is removed, row and file", async () => {
    const { a } = users;
    const [row] = await db
      .select()
      .from(s.assignmentFiles)
      .where(eq(s.assignmentFiles.id, a.course.submissionFileId));
    if (!row) throw new Error("A's submission is missing");
    await homework.removeSubmissionAction(a.course.slug, a.course.assignmentId, a.course.submissionFileId);
    expect(
      await db.select().from(s.assignmentFiles).where(eq(s.assignmentFiles.id, a.course.submissionFileId)),
    ).toEqual([]);
    expect(existsSync(filePath(row.filePath))).toBe(false);
  });
});
