import { IndexesRoute } from '@/components/indexes/indexes-route';

export const dynamic = 'force-dynamic';

export default async function IndexesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <IndexesRoute slug={slug} />;
}
