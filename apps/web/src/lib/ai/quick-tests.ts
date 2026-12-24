// Quick tests: five short questions on learned sessions only (recall plus two classify), stored as format 'quick'.
import {
  CLASSIFY_CHOICES,
  type ClassifyFormat,
  classifyFormatOf,
  gradingModeOf,
  QUESTION_TYPES,
} from '@quire/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { type Session, type Test, testQuestions, tests } from '@/db/schema';
import { getProjectById, projectMeta } from '@/lib/projects';
import { learnedSessions } from '@/lib/sessions';
import { practiceExamCount } from '@/lib/tests';
import { UserFacingError } from '@/lib/user-error';
import { assertBudget, estimateTokens, recordUsage } from './ledger';
import { CLASSIFY_FORMAT_HINT, QUICK_SYSTEM, TYPE_HINT } from './prompts/tests';
import { chat, ProviderError } from './provider';
import { costFor, getAiSettings } from './settings';
import { notesForSessions, parseJsonObject, slideText, type TestEstimate } from './tests';

export const quickQuestionSchema = z.object({
  type: z.enum(QUESTION_TYPES),
  prompt: z.string().trim().min(1).max(4000),
  choices: z.array(z.string().trim().min(1).max(80)).max(6).optional(), // ignored: the server sets choices from the format
  modelAnswer: z.string().trim().min(1).max(8000),
  concept: z.string().trim().max(120).default(''),
});

/** The prompt asks for 3 recall + 2 classify; 2 + 2 is accepted so a slightly short answer does not burn a retry. */
export const quickTestOutputSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    questions: z.array(quickQuestionSchema).min(4).max(5),
  })
  .refine(
    (o) => {
      const classify = o.questions.filter((q) => q.type === 'classify').length;
      return classify === 2 && o.questions.length - classify >= 2;
    },
    { message: 'Expected 2-3 recall and exactly 2 classify questions.' },
  );
export type QuickTestOutput = z.infer<typeof quickTestOutputSchema>;

/** Rows for test_questions: renumbered 1..n, choices fixed by the course's classify format (never the model's). */
export function quickQuestionRows(testId: string, out: QuickTestOutput, format: ClassifyFormat) {
  return out.questions.map((q, i) => ({
    testId,
    n: i + 1,
    body: q.prompt,
    modelAnswer: q.modelAnswer,
    concept: q.concept,
    points: 1,
    type: q.type,
    choices: q.type === 'classify' && CLASSIFY_CHOICES[format] ? [...CLASSIFY_CHOICES[format]] : null,
  }));
}

const shortDate = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Throws unless every id is a learned session of this project; returns the learned sessions (for titles). */
async function assertLearned(
  projectId: string,
  sessionIds: string[],
): Promise<{ picked: Session[]; learned: Session[] }> {
  if (sessionIds.length === 0) throw new UserFacingError('Pick at least one learned lecture or recitation.');
  const learned = await learnedSessions(projectId);
  const picked = learned.filter((s) => sessionIds.includes(s.id));
  if (picked.length !== new Set(sessionIds).size)
    throw new UserFacingError('Only learned sessions can go into a quick test.');
  return { picked, learned };
}

const label = (s: Session) => `- ${s.kind} ${s.number}${s.title ? `: ${s.title}` : ''}`;

/** Builds the prompt from the picked, learned sessions only: no loose notes, no later sessions, no missed concepts. */
export async function buildQuickTestInput(
  projectId: string,
  sessionIds: string[],
): Promise<{ system: string; user: string; format: ClassifyFormat }> {
  const project = await getProjectById(projectId);
  if (!project) throw new Error('project not found');
  const meta = projectMeta(project);
  const { picked, learned } = await assertLearned(projectId, sessionIds);
  const format = classifyFormatOf(meta);
  const ids = picked.map((s) => s.id);
  const { chosen, coveredSessions } = await notesForSessions(projectId, ids);
  const slides = await slideText(
    projectId,
    ids.filter((id) => !coveredSessions.has(id)),
  );
  const parts = [
    `# Course\n${project.name}${project.description ? `\n${project.description}` : ''}\n${TYPE_HINT[meta.type]}`,
    `# Classify format\n${CLASSIFY_FORMAT_HINT[format]}`,
    `# Sessions covered\n${picked.map(label).join('\n')}`,
  ];
  const earlier = learned.filter(
    (s) =>
      !ids.includes(s.id) &&
      s.number <= Math.max(...picked.filter((p) => p.kind === s.kind).map((p) => p.number), 0),
  );
  if (earlier.length)
    parts.push(`# Earlier learned sessions (titles only, for contrast)\n${earlier.map(label).join('\n')}`);
  for (const n of chosen) if (n.sessionId !== null) parts.push(`# Note: ${n.title}\n\n${n.body}`);
  for (const d of slides) parts.push(`# Slides (no notes for this session): ${d.title}\n\n${d.text}`);
  parts.push('Return only the JSON object.');
  return { system: QUICK_SYSTEM, user: parts.join('\n\n---\n\n'), format };
}

export async function estimateQuickTest(projectId: string, sessionIds: string[]): Promise<TestEstimate> {
  const s = await getAiSettings();
  const model = s.models.testWeekly;
  const prompt = await buildQuickTestInput(projectId, sessionIds);
  const inputTokens = estimateTokens(prompt.system) + estimateTokens(prompt.user);
  const outputTokens = 2000;
  return {
    inputTokens,
    outputTokens,
    costUsd: costFor(s.prices, model, { input: inputTokens, cached: 0, output: outputTokens }),
    model,
    practiceExams: await practiceExamCount(projectId),
  };
}

/** Creates the quick test row (generating) after the learned gate and the budget check; the caller schedules the run. */
export async function startQuickTest(projectId: string, sessionIds: string[]): Promise<Test> {
  const project = await getProjectById(projectId);
  if (!project) throw new Error('project not found');
  const est = await estimateQuickTest(projectId, sessionIds);
  await assertBudget(est.costUsd);
  const [row] = await db
    .insert(tests)
    .values({
      projectId,
      // Stored as a weekly test (no new test_kind value); format tells them apart.
      kind: 'weekly',
      format: 'quick',
      gradingMode: gradingModeOf(projectMeta(project)),
      title: `Quick test · ${shortDate()}`,
      sessionIds: [...new Set(sessionIds)],
      model: est.model,
      status: 'generating',
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

export async function runQuickTestGeneration(projectId: string, testId: string): Promise<void> {
  const s = await getAiSettings();
  const [row] = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
  if (!row) return;
  const model = s.models.testWeekly;
  try {
    // Re-checks the gate: the marker may have moved back since the test was started.
    const prompt = await buildQuickTestInput(projectId, row.sessionIds);
    let out: QuickTestOutput | null = null;
    let lastErr = '';
    for (let attempt = 0; attempt < 2 && !out; attempt++) {
      const res = await chat(
        [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        { model, json: true, maxTokens: 5000, settings: s, timeoutMs: 300_000 },
      );
      await recordUsage({ projectId, task: 'test-quick', model: res.model, usage: res.usage, settings: s });
      const parsed = quickTestOutputSchema.safeParse(parseJsonObject(res.text));
      if (parsed.success) out = parsed.data;
      else lastErr = parsed.error.issues[0]?.message ?? 'bad shape';
    }
    if (!out) throw new Error(`The model's answer was not a valid quick test (${lastErr}).`);
    const title = out.title?.trim() ? `${out.title.trim()} · ${shortDate()}` : row.title;
    // No PDF: quick tests are answered in the app.
    await db.transaction(async (tx) => {
      await tx.insert(testQuestions).values(quickQuestionRows(testId, out, prompt.format));
      await tx
        .update(tests)
        .set({ status: 'ready', title, model, updatedAt: new Date() })
        .where(eq(tests.id, testId));
    });
  } catch (err) {
    const message = err instanceof ProviderError ? `${err.kind}: ${err.message}` : (err as Error).message;
    await recordUsage({
      projectId,
      task: 'test-quick',
      model,
      usage: { input: 0, cached: 0, output: 0 },
      ok: false,
      error: message,
    }).catch(() => {});
    await db
      .update(tests)
      .set({ status: 'failed', error: message.slice(0, 2000), updatedAt: new Date() })
      .where(eq(tests.id, testId));
  }
}
