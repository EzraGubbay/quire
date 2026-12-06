import type { Verdict } from '@quire/shared';
import { and, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { TestView } from '@/components/tests/test-view';
import { db } from '@/db/client';
import { rereadItems } from '@/db/schema';
import { renderMarkdown } from '@/lib/markdown';
import { getProjectBySlug, requireKind } from '@/lib/projects';
import { getSubmission } from '@/lib/test-submissions';
import { getTest } from '@/lib/tests';

export const dynamic = 'force-dynamic';

export default async function TestPage({ params }: { params: Promise<{ slug: string; testId: string }> }) {
  const { slug, testId } = await params;
  const project = await getProjectBySlug(slug);
  if (!project) notFound();
  requireKind(project, 'course');
  const test = await getTest(project.id, testId);
  if (!test) notFound();
  const quick = test.format === 'quick' ? await getSubmission(test.id) : null;
  const submitted = quick?.submission.submittedAt ? quick.answers : [];
  const graded = quick?.submission.gradingStatus === 'done';
  const gradedAnswers = graded ? quick.answers.filter((a) => a.verdict && a.score !== null) : [];
  const [bodies, answers, reread, submittedBodies, feedbackRows, overallHtml] = await Promise.all([
    Promise.all(test.questions.map(async (q) => [q.id, await renderMarkdown(q.body)] as const)),
    Promise.all(test.questions.map(async (q) => [q.id, await renderMarkdown(q.modelAnswer)] as const)),
    db
      .select()
      .from(rereadItems)
      .where(and(eq(rereadItems.testId, testId))),
    Promise.all(submitted.map(async (a) => [a.questionId, await renderMarkdown(a.answer)] as const)),
    Promise.all(
      gradedAnswers.map(
        async (a) =>
          [
            a.questionId,
            {
              verdict: a.verdict as Verdict,
              score: a.score as number,
              commentHtml: await renderMarkdown(a.comment ?? ''),
              fixHtml: a.fix?.trim() ? await renderMarkdown(a.fix) : '',
            },
          ] as const,
      ),
    ),
    graded && quick?.submission.overall ? renderMarkdown(quick.submission.overall) : '',
  ]);
  const failed = test.questions.some((q) => q.result === 'fail' || q.result === 'partial');
  // The re-read list is produced after marking; while it is empty for a marked test with failures, keep polling.
  const rereadPending =
    test.status === 'marked' &&
    failed &&
    reread.length === 0 &&
    Boolean(test.markedAt) &&
    Date.now() - (test.markedAt?.getTime() ?? 0) < 10 * 60_000;
  return (
    <TestView
      slug={slug}
      test={test}
      questions={test.questions}
      html={Object.fromEntries(bodies)}
      answerHtml={Object.fromEntries(answers)}
      reread={reread}
      rereadPending={rereadPending}
      submission={
        quick
          ? {
              status: quick.submission.gradingStatus,
              error: quick.submission.error,
              overall: quick.submission.overall,
            }
          : null
      }
      initialAnswers={Object.fromEntries(
        (quick?.answers ?? []).map((a) => [a.questionId, { answer: a.answer, choice: a.choice }]),
      )}
      submittedHtml={Object.fromEntries(submittedBodies)}
      feedback={Object.fromEntries(feedbackRows)}
      overallHtml={overallHtml}
    />
  );
}
