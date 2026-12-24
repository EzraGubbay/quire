// @vitest-environment node
// list_folders, create_folder and uploads into folder paths, end to end: the real servers and SDK over an in-memory
// transport, against a real, migrated Postgres. Opt-in, and only against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique projects, deleted afterwards.
import { randomUUID } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { getDocument, listFolders } from '@/lib/documents';
import { getNote } from '@/lib/notes';
import { createCourse, createProject } from '@/lib/projects';
import { connectMcp } from '@/lib/testing/mcp-golden';

const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));

const { registerQuireMcp } = await import('./server');
const { registerQuireResearchMcp } = await import('@/lib/mcp-research/server');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
type Res = { isError?: boolean; content: { type: string; text: string }[] };
type Side = { kind: 'course' | 'project'; id: string; slug: string; client: Client };
const created: string[] = [];

async function newSide(kind: Side['kind']): Promise<Side> {
  const name = `Folder tools ${kind} ${randomUUID().slice(0, 8)}`;
  const p =
    kind === 'course'
      ? await createCourse({ name, description: '', type: 'mixed', code: '', semester: '2026A', links: [] })
      : await createProject({ name, description: '' });
  created.push(p.id);
  const client = await connectMcp(kind === 'course' ? registerQuireMcp : registerQuireResearchMcp);
  return { kind, id: p.id, slug: p.slug, client };
}
const call = async (s: Side, name: string, args: Record<string, unknown>) =>
  (await s.client.callTool({ name, arguments: { [s.kind]: s.slug, ...args } })) as Res;
const json = (r: Res, i = 0) => {
  expect(r.isError, r.content[0]?.text).toBeFalsy();
  return JSON.parse(r.content[i]?.text ?? '');
};
const errorOf = (r: Res) => {
  expect(r.isError).toBe(true);
  return r.content[0]?.text ?? '';
};

describe.skipIf(!run)('MCP folder tools (integration)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterAll(async () => {
    if (created.length) await db.delete(projects).where(inArray(projects.id, created));
    await getSql().end();
  });

  it.each(['course', 'project'] as const)(
    'creates nested folders and files notes and documents in them: %s',
    async (kind) => {
      const s = await newSide(kind);
      const ideas = json(await call(s, 'create_folder', { section: 'notes', name: 'Ideas' }));
      expect(ideas).toMatchObject({ status: 'created', section: 'notes', name: 'Ideas', path: 'Ideas' });
      expect(revalidatePath).toHaveBeenCalled();
      const robots = json(
        await call(s, 'create_folder', { section: 'notes', name: 'Robots', parent: 'Ideas' }),
      );
      expect(robots).toMatchObject({ status: 'created', path: 'Ideas/Robots' });

      const note = json(
        await call(s, 'upload_markdown', { title: 'Grip', markdown: 'text', folder: 'ideas/robots' }),
      );
      expect(note.folder).toBe('Ideas/Robots');
      expect((await getNote(s.id, note.noteId))?.folderId).toBe(robots.folderId);
      expect(json(await call(s, 'get_note', { noteId: note.noteId }), 1).folder).toBe('Ideas/Robots');
      const listing = json(await call(s, kind === 'course' ? 'list_notes' : 'list_project_files', {}));
      expect(listing.notes).toMatchObject([{ noteId: note.noteId, folder: 'Ideas/Robots' }]);

      const docs = json(await call(s, 'create_folder', { section: 'documents', name: 'Ideas' }));
      const doc = json(
        await call(s, 'upload_markdown', {
          title: 'Spec',
          markdown: 'text',
          section: 'documents',
          folder: docs.folderId,
        }),
      );
      expect((await getDocument(s.id, doc.fileId))?.folderId).toBe(docs.folderId);

      const tree = json(await call(s, 'list_folders', {}));
      expect(tree.notes.folders.find((f: { name: string }) => f.name === 'Ideas')).toEqual({
        folderId: ideas.folderId,
        name: 'Ideas',
        path: 'Ideas',
        items: 0,
        folders: [{ folderId: robots.folderId, name: 'Robots', path: 'Ideas/Robots', items: 1, folders: [] }],
      });
      expect(tree.documents.folders.find((f: { name: string }) => f.name === 'Ideas')).toMatchObject({
        items: 1,
      });
      expect(tree.notes.topLevelItems).toBe(0);
    },
  );

  it('shows the built-in course folders, and one section when asked', async () => {
    const s = await newSide('course');
    await call(s, 'upload_markdown', { title: 'Loose', markdown: 'text' });
    const tree = json(await call(s, 'list_folders', { section: 'notes' }));
    expect(tree).not.toHaveProperty('documents');
    expect(tree.notes.topLevelItems).toBe(1);
    expect(tree.notes.folders.map((f: { builtin?: string }) => f.builtin)).toEqual(['raw', 'synthesized']);
  });

  it('answers exists for a repeat and adds nothing', async () => {
    const s = await newSide('project');
    const a = json(await call(s, 'create_folder', { section: 'notes', name: 'Ideas' }));
    revalidatePath.mockClear();
    const b = json(await call(s, 'create_folder', { section: 'notes', name: 'ideas' }));
    expect(b).toMatchObject({ status: 'exists', folderId: a.folderId, name: 'Ideas' });
    expect(await listFolders(s.id, 'notes')).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('never creates a folder from an upload, and names the ones that exist', async () => {
    const s = await newSide('project');
    await call(s, 'create_folder', { section: 'notes', name: 'Ideas' });
    await call(s, 'create_folder', { section: 'notes', name: 'Robots', parent: 'Ideas' });
    const msg = errorOf(
      await call(s, 'upload_markdown', { title: 'T', markdown: 'text', folder: 'Ideas/Robot' }),
    );
    expect(msg).toContain('No notes folder "Ideas/Robot"');
    expect(msg).toContain('"Ideas/Robots"');
    expect(msg).toContain('create_folder');
    expect(await listFolders(s.id, 'notes')).toHaveLength(2);
  });

  it('refuses a bad name, and a parent that is missing or in the other section', async () => {
    const s = await newSide('project');
    await call(s, 'create_folder', { section: 'documents', name: 'Docs' });
    expect(errorOf(await call(s, 'create_folder', { section: 'notes', name: 'A/B' }))).toContain('parent');
    for (const parent of ['Nope', 'Docs'])
      expect(errorOf(await call(s, 'create_folder', { section: 'notes', name: 'A', parent }))).toContain(
        `No notes folder "${parent}"`,
      );
    expect(await listFolders(s.id, 'notes')).toHaveLength(0);
  });

  it('keeps the two servers apart', async () => {
    const [c, p] = [await newSide('course'), await newSide('project')];
    for (const [s, other] of [
      [c, p],
      [p, c],
    ] as const) {
      const wrong = { [s.kind]: other.slug };
      const before = await listFolders(other.id, 'notes');
      expect(errorOf(await call(s, 'list_folders', wrong))).toMatch(/^No (course|project) found/);
      expect(errorOf(await call(s, 'create_folder', { ...wrong, section: 'notes', name: 'X' }))).toMatch(
        /^No (course|project) found/,
      );
      expect(await listFolders(other.id, 'notes')).toEqual(before);
    }
  });
});
