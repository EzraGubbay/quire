import { SourcesView } from '@/components/sources/sources-view';
import { requireProject } from '@/lib/require-project';
import { listSources } from '@/lib/sources';

export const dynamic = 'force-dynamic';

export default async function SourcesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const project = await requireProject(slug, 'research');
  return <SourcesView slug={slug} sources={await listSources(project.id)} />;
}
