import { INDEX_KEY_RE } from '@quire/shared';
import { notFound } from 'next/navigation';
import { listCourseIndexes } from '@/core/indexes/store';
import { db } from '@/db/client';
import { loadIndexView } from '@/lib/index-view';
import { currentFeature } from '@/lib/platform-server';
import { getProjectBySlug, projectBase, requireKind } from '@/lib/projects';
import { Unavailable } from '../ui/unavailable';
import { IndexesView } from './indexes-view';

/**
 * Shared by `/indexes` (the first index by key) and `/indexes/[key]`. The learned-through gate runs in
 * `loadIndexView`, so the client component only ever receives the gated view model.
 */
export async function IndexesRoute({ slug, indexKey }: { slug: string; indexKey?: string }) {
  if (indexKey !== undefined && !INDEX_KEY_RE.test(indexKey)) notFound();
  const project = await getProjectBySlug(slug);
  if (!project) notFound();
  requireKind(project, 'course');
  const base = projectBase(project);
  const { platform, level } = await currentFeature('indexes');
  if (level === 'off')
    return (
      <Unavailable
        feature="Indexes"
        platform={platform}
        backHref={`${base}/overview`}
        backLabel="Back to overview"
      />
    );
  const { level: editLevel } = await currentFeature('indexes.edit');
  const canEdit = editLevel !== 'off';
  const summaries = await listCourseIndexes(db, project.id);
  // Explicit picks: no row fields (revision, updatedAt) cross into the client component. The view model carries only
  // `revision`, a plain counter; id, projectId and actorLogin never leave the server.
  const picker = summaries.map((i) => ({ key: i.key, title: i.title, draft: i.draft }));
  if (picker.length === 0)
    return <IndexesView base={base} picker={picker} view={null} slug={slug} canEdit={canEdit} />;
  const key = indexKey ?? picker[0]?.key;
  if (key === undefined || !picker.some((i) => i.key === key)) notFound();
  const view = await loadIndexView(project, key);
  if (!view) notFound();
  return <IndexesView base={base} picker={picker} view={view} slug={slug} canEdit={canEdit} />;
}
