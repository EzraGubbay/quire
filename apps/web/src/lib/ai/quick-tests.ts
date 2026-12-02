// Quick tests: five short questions on learned sessions only (recall plus two classify), stored as format 'quick'.
import { CLASSIFY_CHOICES, type ClassifyFormat, QUESTION_TYPES } from '@quire/shared';
import { z } from 'zod';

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
