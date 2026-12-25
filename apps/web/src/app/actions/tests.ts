'use server';

import type { TestResult } from '@quire/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { z } from 'zod';
import { JobQueueFullError } from '@/core/jobs/queue';
import { db } from '@/db/client';
import { rereadItems, testQuestions, tests } from '@/db/schema';
import { ownedProjectOr404 } from '@/lib/action-helpers';
import { retryGrading } from '@/lib/ai/grading';
import { estimateQuickTest, runQuickTestGeneration, startQuickTest } from '@/lib/ai/quick-tests';
import { estimateTest, runReread, runTestGeneration, startTest, type TestEstimate } from '@/lib/ai/tests';
import { removeStoredFile } from '@/lib/files';
import { projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import { requireViewer } from '@/lib/require-viewer';
import {
  type AnswerInput,
  answerInput,
  SubmissionError,
  saveDraftAnswer,
  submitQuickTest,
} from '@/lib/test-submissions';
import { getTest } from '@/lib/tests';
import { actionErrorText } from '@/lib/user-error';

export interface ActionState {
  error?: string;
  ok?: boolean;
}

/** The message of an error meant for the user (a refused submission, a full job queue), else undefined. */
function userRefusal(err: unknown): string | undefined {
  return err instanceof SubmissionError || err instanceof JobQueueFullError ? err.message : undefined;
}

export async function estimateTestAction(
  slug: string,
  kind: 'weekly' | 'triweekly',
  sessionIds: string[],
): Promise<TestEstimate> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  return estimateTest(project.id, { kind, sessionIds });
}

export async function startTestAction(
  slug: string,
  kind: 'weekly' | 'triweekly',
  sessionIds: string[],
): Promise<ActionState & { testId?: string }> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  try {
    const row = await startTest(project.id, { kind, sessionIds });
    after(() => runTestGeneration(project.id, row.id));
    revalidatePath(`${projectBase(project)}/tests`);
    return { ok: true, testId: row.id };
  } catch (err) {
    return { error: actionErrorText(err, 'tests', 'Could not start that test. Try again.') };
  }
}

export async function estimateQuickTestAction(slug: string, sessionIds: string[]): Promise<TestEstimate> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  return estimateQuickTest(project.id, sessionIds);
}

export async function startQuickTestAction(
  slug: string,
  sessionIds: string[],
): Promise<ActionState & { testId?: string }> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  try {
    const row = await startQuickTest(project.id, sessionIds);
    after(() => runQuickTestGeneration(project.id, row.id));
    revalidatePath(`${projectBase(project)}/tests`);
    return { ok: true, testId: row.id };
  } catch (err) {
    return { error: actionErrorText(err, 'tests', 'Could not start that test. Try again.') };
  }
}

export async function markQuestionAction(
  slug: string,
  testId: string,
  questionId: string,
  result: TestResult | null,
) {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  const t = await getTest(project.id, testId);
  if (!t) return;
  await db
    .update(testQuestions)
    .set({ result })
    .where(and(eq(testQuestions.testId, testId), eq(testQuestions.id, questionId)));
  revalidatePath(`${projectBase(project)}/tests/${testId}`);
}

/** Every question marked: close the test and pick what to re-read in the background. */
export async function finishMarkingAction(slug: string, testId: string): Promise<ActionState> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  const t = await getTest(project.id, testId);
  if (!t) return { error: 'Not found' };
  if (t.questions.some((q) => !q.result)) return { error: 'Mark every question first.' };
  await db
    .update(tests)
    .set({ status: 'marked', markedAt: new Date(), updatedAt: new Date() })
    .where(eq(tests.id, testId));
  after(() => runReread(project.id, testId));
  revalidatePath(`${projectBase(project)}/tests/${testId}`);
  revalidatePath(`${projectBase(project)}/tests`);
  revalidatePath(`${projectBase(project)}/overview`);
  return { ok: true };
}

export async function toggleRereadAction(slug: string, itemId: string, done: boolean): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  // Only an item of one of this project's tests.
  const projectTests = db.select({ id: tests.id }).from(tests).where(eq(tests.projectId, project.id));
  await db
    .update(rereadItems)
    .set({ done })
    .where(and(eq(rereadItems.id, itemId), inArray(rereadItems.testId, projectTests)));
  revalidatePath(`${projectBase(project)}/overview`);
  revalidatePath(`${projectBase(project)}/tests`, 'layout');
}

export async function deleteTestAction(slug: string, testId: string): Promise<void> {
  const viewer = await requireViewer();
  const project = await ownedProjectOr404(viewer, slug);
  const t = await getTest(project.id, testId);
  if (!t) return;
  await db.delete(tests).where(eq(tests.id, testId));
  await removeStoredFile(t.pdfPath);
  revalidatePath(`${projectBase(project)}/tests`);
  redirect(`${projectBase(project)}/tests`);
}

/** Autosave one answer of a quick test. Deliberately no revalidatePath: it would refresh the page under the cursor. */
export async function saveQuickAnswerAction(
  slug: string,
  testId: string,
  answer: AnswerInput,
): Promise<ActionState> {
  const viewer = await requireViewer();
  // The login the submission row records; a viewer carries none.
  const login = await requireSession();
  const parsed = answerInput.safeParse(answer);
  if (!parsed.success) return { error: 'Invalid answer.' };
  const project = await ownedProjectOr404(viewer, slug);
  try {
    await saveDraftAnswer({ projectId: project.id, testId, login, answer: parsed.data });
    return { ok: true };
  } catch (err) {
    return { error: err instanceof SubmissionError ? err.message : 'Could not save.' };
  }
}

/** Submit a quick test once: freezes the answers and queues grading (in-app) or hands over to chat. */
export async function submitQuickTestAction(
  slug: string,
  testId: string,
  answers: AnswerInput[],
): Promise<ActionState> {
  const viewer = await requireViewer();
  // The login the submission row and the grading job record; a viewer carries none.
  const login = await requireSession();
  const parsed = z.array(answerInput).max(20).safeParse(answers);
  if (!parsed.success) return { error: 'Invalid answers.' };
  const project = await ownedProjectOr404(viewer, slug);
  try {
    await submitQuickTest({
      projectId: project.id,
      testId,
      login,
      userId: viewer.userId,
      answers: parsed.data,
    });
  } catch (err) {
    return { error: userRefusal(err) ?? 'Could not submit.' };
  }
  const base = projectBase(project);
  revalidatePath(`${base}/tests`);
  revalidatePath(`${base}/tests/${testId}`);
  return { ok: true };
}

/** Re-queue a failed grading; the submitted answers are untouched. */
export async function retryGradingAction(slug: string, testId: string): Promise<ActionState> {
  const viewer = await requireViewer();
  // The login the grading job records; a viewer carries none.
  const login = await requireSession();
  const project = await ownedProjectOr404(viewer, slug);
  try {
    await retryGrading(project.id, testId, login, viewer.userId);
  } catch (err) {
    return { error: userRefusal(err) ?? 'Could not retry.' };
  }
  const base = projectBase(project);
  revalidatePath(`${base}/tests`);
  revalidatePath(`${base}/tests/${testId}`);
  return { ok: true };
}
