import { DiscoverView } from '@/components/discover/discover-view';
import { spendSummary } from '@/lib/ai/ledger';
import { aiConfigured } from '@/lib/ai/provider';
import { requireProject } from '@/lib/require-project';

export const dynamic = 'force-dynamic';

export default async function DiscoverPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { slug } = await params;
  const { q } = await searchParams;
  await requireProject(slug, 'research');
  return (
    <DiscoverView
      slug={slug}
      summary={await spendSummary()}
      configured={aiConfigured()}
      initialQuery={q ?? ''}
    />
  );
}
