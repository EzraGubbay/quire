import { HomeworkList } from '@/components/homework/homework-list';
import { listAssignmentsWithProgress } from '@/lib/homework';
import { requireProject } from '@/lib/require-project';

export const dynamic = 'force-dynamic';

export default async function HomeworkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const project = await requireProject(slug, 'course');
  const assignments = await listAssignmentsWithProgress(project.id);
  return <HomeworkList slug={slug} assignments={assignments} />;
}
