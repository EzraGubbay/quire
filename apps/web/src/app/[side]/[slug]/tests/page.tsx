import { TestsList } from '@/components/tests/tests-list';
import { currentFeature } from '@/lib/platform-server';
import { projectMeta } from '@/lib/projects';
import { requireProject } from '@/lib/require-project';
import { isLearned, listSessions } from '@/lib/sessions';
import { submissionSummaries } from '@/lib/test-submissions';
import { listTests, practiceExamCount, weeksSinceLastTriweekly } from '@/lib/tests';

export const dynamic = 'force-dynamic';

export default async function TestsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const project = await requireProject(slug, 'course');
  const [tests, sessions, exams, weeks, gen, grading] = await Promise.all([
    listTests(project.id),
    listSessions(project.id),
    practiceExamCount(project.id),
    weeksSinceLastTriweekly(project.id),
    currentFeature('tests.generate'),
    submissionSummaries(project.id),
  ]);
  const { learnedThrough } = projectMeta(project);
  return (
    <TestsList
      slug={slug}
      tests={tests}
      sessions={sessions}
      quickSessions={sessions.filter((x) => isLearned(x, learnedThrough))}
      learnedThrough={learnedThrough}
      practiceExams={exams}
      weeksSinceTriweekly={weeks}
      canGenerate={gen.level !== 'off'}
      grading={grading}
    />
  );
}
