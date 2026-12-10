'use server';

import type { TestResult } from '@quire/shared';
import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { z } from 'zod';
import { db } from '@/db/client';
import { rereadItems, testQuestions, tests } from '@/db/schema';
import { retryGrading } from '@/lib/ai/grading';
import { estimateQuickTest, runQuickTestGeneration, startQuickTest } from '@/lib/ai/quick-tests';
import { estimateTest, runReread, runTestGeneration, startTest, type TestEstimate } from '@/lib/ai/tests';
import { removeStoredFile } from '@/lib/files';
import { getProjectBySlug, projectBase } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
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

async function projectOr404(slug: string) {
  const project = await getProjectBySlug(slug);
  if (!project) throw new Error('project not found');
  return project;
}

export async function estimateTestAction(
  slug: string,
  kind: 'weekly' | 'triweekly',
  sessionIds: string[],
): Promise<TestEstimate> {
  await requireSession();
  const project = await projectOr404(slug);
  return estimateTest(project.id, { kind, sessionIds });
}

export async function startTestAction(
  slug: string,
  kind: 'weekly' | 'triweekly',
  sessionIds: string[],
): Promise<ActionState & { testId?: string }> {
  await requireSession();
  const project = await projectOr404(slug);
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
  await requireSession();
  const project = await projectOr404(slug);
  return estimateQuickTest(project.id, sessionIds);
}

export async function startQuickTestAction(
  slug: string,
  sessionIds: string[],
): Promise<ActionState & { testId?: string }> {
  await requireSession();
  const project = await projectOr404(slug);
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
  await requireSession();
  const project = await projectOr404(slug);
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
  await requireSession();
  const project = await projectOr404(slug);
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
  await requireSession();
  const project = await projectOr404(slug);
  await db.update(rereadItems).set({ done }).where(eq(rereadItems.id, itemId));
  revalidatePath(`${projectBase(project)}/overview`);
  revalidatePath(`${projectBase(project)}/tests`, 'layout');
}

export async function deleteTestAction(slug: string, testId: string): Promise<void> {
  await requireSession();
  const project = await projectOr404(slug);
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
  const login = await requireSession();
  const parsed = answerInput.safeParse(answer);
  if (!parsed.success) return { error: 'Invalid answer.' };
  const project = await projectOr404(slug);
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
  const login = await requireSession();
  const parsed = z.array(answerInput).max(20).safeParse(answers);
  if (!parsed.success) return { error: 'Invalid answers.' };
  const project = await projectOr404(slug);
  try {
    await submitQuickTest({ projectId: project.id, testId, login, answers: parsed.data });
  } catch (err) {
    return { error: err instanceof SubmissionError ? err.message : 'Could not submit.' };
  }
  const base = projectBase(project);
  revalidatePath(`${base}/tests`);
  revalidatePath(`${base}/tests/${testId}`);
  return { ok: true };
}

/** Re-queue a failed grading; the submitted answers are untouched. */
export async function retryGradingAction(slug: string, testId: string): Promise<ActionState> {
  const login = await requireSession();
  const project = await projectOr404(slug);
  try {
    await retryGrading(project.id, testId, login);
  } catch (err) {
    return { error: err instanceof SubmissionError ? err.message : 'Could not retry.' };
  }
  const base = projectBase(project);
  revalidatePath(`${base}/tests`);
  revalidatePath(`${base}/tests/${testId}`);
  return { ok: true };
}
