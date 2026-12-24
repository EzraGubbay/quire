// Data functions behind list_folders and create_folder: resolve the project in the server's scope, call the core folder
// rules, and shape the answer for a model. Errors are thrown as UploadError, like the uploads that use the folders.
import { FOLDER_SCOPES, type FolderScope } from '@quire/shared';
import { count, eq } from 'drizzle-orm';
import { createFolderOnce, MAX_FOLDER_NAME } from '@/core/folders/create';
import { folderPaths, folderTree } from '@/core/folders/tree';
import { db } from '@/db/client';
import { documents, notes, type Project } from '@/db/schema';
import { listFolders } from '@/lib/documents';
import type { McpScope } from './scope';
import { mcpEffects, resolveFolder, resolveUploadProject, UploadError } from './upload';

/** How many items sit directly in each folder; the null key is the top level. */
async function itemCounts(projectId: string, section: FolderScope): Promise<Map<string | null, number>> {
  const table = section === 'notes' ? notes : documents;
  const rows = await db
    .select({ folderId: table.folderId, n: count() })
    .from(table)
    .where(eq(table.projectId, projectId))
    .groupBy(table.folderId);
  return new Map(rows.map((r) => [r.folderId, r.n]));
}

async function sectionTree(project: Project, section: FolderScope) {
  const [rows, counts] = await Promise.all([
    listFolders(project.id, section),
    itemCounts(project.id, section),
  ]);
  const inFolders = new Map([...counts].flatMap(([id, n]) => (id === null ? [] : [[id, n] as const])));
  return { topLevelItems: counts.get(null) ?? 0, folders: folderTree(rows, inFolders) };
}

export async function listFoldersTool(args: { ref: string; section?: FolderScope }, scope: McpScope) {
  const project = await resolveUploadProject(args.ref, scope);
  const sections = args.section ? [args.section] : FOLDER_SCOPES;
  const trees = await Promise.all(sections.map(async (s) => [s, await sectionTree(project, s)] as const));
  return { [scope.arg]: { slug: project.slug, name: project.name }, ...Object.fromEntries(trees) };
}

export async function createFolderTool(
  args: { ref: string; section: FolderScope; name: string; parent?: string },
  scope: McpScope,
) {
  const project = await resolveUploadProject(args.ref, scope);
  const parent = await resolveFolder(project, args.section, args.parent);
  const r = await createFolderOnce(db, project.id, {
    scope: args.section,
    name: args.name,
    parentId: parent.id,
  });
  if (r.status === 'invalid-name') {
    throw new UploadError(
      `name must be one line of 1-${MAX_FOLDER_NAME} characters without "/". To nest a folder, create the outer ` +
        'one first and pass it as parent.',
    );
  }
  if (r.status === 'parent-not-found') {
    throw new UploadError(`The folder "${parent.name}" was deleted meanwhile. Call list_folders again.`);
  }
  if (r.status === 'created') mcpEffects(project).revalidate(args.section);
  const path = folderPaths(await listFolders(project.id, args.section)).get(r.folder.id) ?? r.folder.name;
  return {
    status: r.status,
    [scope.arg]: { slug: project.slug, name: project.name },
    section: args.section,
    folderId: r.folder.id,
    name: r.folder.name,
    path,
  };
}
