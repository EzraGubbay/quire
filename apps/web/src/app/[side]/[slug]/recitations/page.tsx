import { SessionsListRoute } from '@/components/sessions/sessions-list-route';

export const dynamic = 'force-dynamic';

export default async function RecitationsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <SessionsListRoute slug={slug} kind="recitation" />;
}
