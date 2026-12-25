import type { SessionKind } from '@quire/shared';
import { currentFeature } from '@/lib/platform-server';
import { projectMeta } from '@/lib/projects';
import { requireProject } from '@/lib/require-project';
import { listSessions, listSessionsWithDocuments } from '@/lib/sessions';
import { SessionsList } from './sessions-list';

/** The lectures and recitations pages: the same list for one session kind. */
export async function SessionsListRoute({ slug, kind }: { slug: string; kind: SessionKind }) {
  const project = await requireProject(slug, 'course');
  const [sessions, allSessions, level] = await Promise.all([
    listSessionsWithDocuments(project.id, kind),
    listSessions(project.id),
    currentFeature('sessions'),
  ]);
  return (
    <SessionsList
      slug={slug}
      kind={kind}
      sessions={sessions}
      allSessions={allSessions}
      learnedThrough={projectMeta(project).learnedThrough}
      lite={level.level === 'lite'}
    />
  );
}
