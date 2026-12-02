import { IndexesRoute } from '@/components/indexes/indexes-route';

export const dynamic = 'force-dynamic';

export default async function IndexPage({ params }: { params: Promise<{ slug: string; key: string }> }) {
  const { slug, key } = await params;
  return <IndexesRoute slug={slug} indexKey={key} />;
}
