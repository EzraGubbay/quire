import { gradingModeOf } from '@quire/shared';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { CoursePanel } from '@/components/settings/course-panel';
import { ExtractionPanel } from '@/components/settings/extraction-panel';
import { MacrosPanel } from '@/components/settings/macros-panel';
import { QuickTestsPanel } from '@/components/settings/quick-tests-panel';
import { ReindexPanel } from '@/components/settings/reindex-panel';
import { SessionCheckPanel } from '@/components/settings/session-check-panel';
import s from '@/components/settings/settings.module.css';
import { loadExtractionOverview } from '@/lib/extraction-preview';
import { listMacros } from '@/lib/macros';
import { currentFeature } from '@/lib/platform-server';
import { getProjectBySlug, projectBase, projectMeta } from '@/lib/projects';
import { loadSessionIntegrity } from '@/lib/session-integrity';
import { listSessionRepairs } from '@/lib/session-repair';
import { listSessions, sessionTitle } from '@/lib/sessions';

export const dynamic = 'force-dynamic';

export default async function ProjectSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const project = await getProjectBySlug(slug);
  if (!project) notFound();
  const base = projectBase(project);
  const [own, global, full] = await Promise.all([
    listMacros(project.id),
    listMacros(null),
    currentFeature('settings.full'),
  ]);
  const lite = full.level === 'lite';
  const integrity = project.kind === 'course' && !lite ? await loadSessionIntegrity(project.id) : null;
  const [repairs, courseSessions] = integrity
    ? await Promise.all([listSessionRepairs(project.id), listSessions(project.id)])
    : [[], []];
  const extraction = project.kind === 'course' && !lite ? await loadExtractionOverview(project.id) : null;
  const meta = projectMeta(project);
  return (
    <div className={s.wrap}>
      <NextLink href={`${base}/overview`} className={s.crumb}>
        ← {project.name}
      </NextLink>
      <h1 className={s.title}>{project.name} · settings</h1>
      {project.kind === 'course' && !lite && (
        <CoursePanel
          project={{ id: project.id, name: project.name, description: project.description }}
          meta={meta}
        />
      )}
      {project.kind === 'course' && !lite && (
        <QuickTestsPanel
          key={meta.type}
          slug={slug}
          courseType={meta.type}
          classifyFormat={meta.classifyFormat}
          gradingMode={gradingModeOf(meta)}
        />
      )}
      {integrity && (
        <SessionCheckPanel
          report={integrity}
          base={base}
          slug={slug}
          repairs={repairs}
          sessions={courseSessions.map((x) => ({ id: x.id, kind: x.kind, label: sessionTitle(x) }))}
        />
      )}
      {extraction && <ExtractionPanel slug={slug} base={base} overview={extraction} />}
      {!lite && (
        <MacrosPanel
          scope="project"
          slug={slug}
          macros={own}
          inherited={global.filter((g) => !own.some((o) => o.name === g.name))}
        />
      )}
      <ReindexPanel slug={slug} />
      {lite && (
        <p className={s.help}>
          {project.kind === 'course' ? 'Course details and macros' : 'Project macros'} are edited on an iPad
          or laptop.
        </p>
      )}
    </div>
  );
}
