// Creating a folder from outside the web app (the MCP servers), where a retry must not leave a second folder.
import type { FolderScope } from '@quire/shared';
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type Folder, folders, projects } from '@/db/schema';

/** The web app's limit. */
export const MAX_FOLDER_NAME = 80;

export type CreateFolderResult =
  | { status: 'created' | 'exists'; folder: Folder }
  /** Empty, too long, more than one line, or with a "/", which separates the names in a path. */
  | { status: 'invalid-name' }
  | { status: 'parent-not-found' };

/**
 * Creates one folder at the top level (`parentId` null) or inside another folder of the same project and section.
 * A folder with that name (any case) already there is returned instead.
 */
export async function createFolderOnce(
  db: Db,
  projectId: string,
  input: { scope: FolderScope; name: string; parentId: string | null },
): Promise<CreateFolderResult> {
  const name = input.name.trim();
  if (!name || name.length > MAX_FOLDER_NAME || /[/\r\n]/.test(name)) return { status: 'invalid-name' };
  return db.transaction(async (tx): Promise<CreateFolderResult> => {
    // One create at a time per project, so concurrent retries find the first one's folder. This lock mode lets other
    // writers keep inserting rows that reference the project.
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('no key update');
    const rows = await tx
      .select()
      .from(folders)
      .where(and(eq(folders.projectId, projectId), eq(folders.scope, input.scope)));
    if (input.parentId && !rows.some((f) => f.id === input.parentId)) return { status: 'parent-not-found' };
    const existing = rows.find(
      (f) => f.parentId === input.parentId && f.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (existing) return { status: 'exists', folder: existing };
    const [folder] = await tx
      .insert(folders)
      .values({ projectId, scope: input.scope, name, parentId: input.parentId })
      .returning();
    if (!folder) throw new Error('insert returned no row');
    return { status: 'created', folder };
  });
}
