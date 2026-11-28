import { respondWithFile } from '@/core/http/file-response';
import { safeFileName } from '@/core/text/names';
import { assertRouteCaller } from '@/lib/assert-caller';
import { getProjectBySlug } from '@/lib/projects';
import { getSource } from '@/lib/sources';

export const dynamic = 'force-dynamic';

/** A source has no file of its own; the download is a Markdown record: title, type, link, tags, description, snapshot. Supports Range, ETag/If-None-Match and HEAD. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string; sourceId: string }> }) {
  const denied = await assertRouteCaller(req, 'owner');
  if (denied) return denied;
  const { slug, sourceId } = await ctx.params;
  const project = await getProjectBySlug(slug);
  if (!project) return new Response('Not found', { status: 404 });
  const src = await getSource(project.id, sourceId);
  if (!src) return new Response('Not found', { status: 404 });
  const lines = [
    `# ${src.title}`,
    '',
    `- Type: ${src.type}`,
    ...(src.url ? [`- Link: ${src.url}`] : []),
    ...(src.tags.length ? [`- Tags: ${src.tags.map((t) => `#${t}`).join(' ')}`] : []),
    ...(src.description ? ['', src.description] : []),
    ...(src.snapshotText ? ['', '---', '', '## Captured text', '', src.snapshotText] : []),
    '',
  ];
  return respondWithFile({
    req,
    body: { bytes: Buffer.from(lines.join('\n'), 'utf8') },
    contentType: 'text/markdown; charset=utf-8',
    fileName: `${safeFileName(src.title, 'source')}.md`,
    disposition: 'attachment',
    cacheControl: 'private, no-store',
  });
}

export const HEAD = GET;
