import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { ExtractionDiffView, ExtractionTable } from '@/components/settings/extraction-diff';
import s from '@/components/settings/settings.module.css';
import { loadExtractionDiff, loadExtractionOverview } from '@/lib/extraction-preview';
import { currentFeature } from '@/lib/platform-server';
import { getProjectBySlug, projectBase } from '@/lib/projects';

export const dynamic = 'force-dynamic';

const docParam = z.uuid();

/** Read-only comparison of the current text (v1) with the new extraction (v2). Desktop and tablet only. */
export default async function ExtractionPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ doc?: string | string[]; only?: string | string[] }>;
}) {
  const { slug } = await params;
  const query = await searchParams;
  const project = await getProjectBySlug(slug);
  if (project?.kind !== 'course') notFound();
  const base = projectBase(project);
  const full = await currentFeature('settings.full');
  const back = (
    <NextLink href={`${base}/settings#extraction`} className={s.crumb}>
      ← {project.name} · settings
    </NextLink>
  );
  if (full.level === 'lite') {
    return (
      <div className={s.wrap}>
        {back}
        <p className={s.help}>The extraction preview is on an iPad or laptop.</p>
      </div>
    );
  }
  const docId = typeof query.doc === 'string' ? query.doc : undefined;
  if (docId !== undefined) {
    if (!docParam.safeParse(docId).success) notFound();
    const diff = await loadExtractionDiff(project.id, docId);
    if (!diff) notFound();
    return (
      <div className={s.wrap}>
        <NextLink href={`${base}/settings/extraction`} className={s.crumb}>
          ← All decks
        </NextLink>
        <h1 className={s.title}>Extraction preview</h1>
        <ExtractionDiffView diff={diff} base={base} onlyDiff={query.only === 'diff'} />
      </div>
    );
  }
  const { docs } = await loadExtractionOverview(project.id);
  return (
    <div className={s.wrap}>
      {back}
      <h1 className={s.title}>Extraction preview</h1>
      <p className={s.help}>
        New text extraction runs in the background. Claude reads it only when Text for Claude in Settings is
        set to New extraction. Open a deck to compare it, page by page, with the legacy text.
      </p>
      <ExtractionTable docs={docs} base={base} />
    </div>
  );
}
