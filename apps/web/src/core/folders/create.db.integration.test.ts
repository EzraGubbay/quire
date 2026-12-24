// @vitest-environment node
// Creating folders against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { folders, projects } from '@/db/schema';
import { createFolder } from '@/lib/documents';
import { createFolderOnce } from './create';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
async function newProject() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `folder-create-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p.id;
}
const stored = (projectId: string) => db.select().from(folders).where(eq(folders.projectId, projectId));
const make = (
  projectId: string,
  name: string,
  parentId: string | null = null,
  scope: 'notes' | 'documents' = 'notes',
) => createFolderOnce(db, projectId, { scope, name, parentId });

describe.skipIf(!run)('createFolderOnce (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('creates at the root and inside another folder', async () => {
    const p = await newProject();
    const root = await make(p, '  Ideas ');
    if (root.status !== 'created') throw new Error(root.status);
    expect(root.folder).toMatchObject({ name: 'Ideas', parentId: null, scope: 'notes', builtin: null });
    const child = await make(p, 'Robots', root.folder.id);
    expect(child).toMatchObject({ status: 'created', folder: { name: 'Robots', parentId: root.folder.id } });
  });

  it('returns the existing folder for the same name, any case, under the same parent only', async () => {
    const p = await newProject();
    const first = await createFolder(p, 'Ideas', null, 'notes');
    expect(await make(p, 'IDEAS')).toMatchObject({
      status: 'exists',
      folder: { id: first.id, name: 'Ideas' },
    });
    expect((await make(p, 'Ideas', first.id)).status).toBe('created');
    expect((await make(p, 'Ideas', null, 'documents')).status).toBe('created');
    expect(await stored(p)).toHaveLength(3);
  });

  it('makes one folder out of identical concurrent calls', async () => {
    const p = await newProject();
    const rs = await Promise.all(Array.from({ length: 5 }, () => make(p, 'Ideas')));
    expect(rs.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(await stored(p)).toHaveLength(1);
  });

  it('refuses a parent from another project or section', async () => {
    const p = await newProject();
    const elsewhere = await createFolder(await newProject(), 'Other', null, 'notes');
    const docs = await createFolder(p, 'Docs', null, 'documents');
    for (const parent of [elsewhere.id, docs.id, randomUUID()])
      expect(await make(p, 'Ideas', parent)).toEqual({ status: 'parent-not-found' });
    expect(await stored(p)).toHaveLength(1);
  });

  it.each(['', '   ', 'a/b', 'x'.repeat(81), 'a\nb'])('refuses the name %j', async (name) => {
    const p = await newProject();
    expect((await make(p, name)).status).toBe('invalid-name');
    expect(await stored(p)).toHaveLength(0);
  });
});
