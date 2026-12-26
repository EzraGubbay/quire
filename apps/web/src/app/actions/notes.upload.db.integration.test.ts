// @vitest-environment node
// Uploading a Markdown file as a note from the Notes side panel. Against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run notes.upload.db.integration
// Every row belongs to a run-unique project and is deleted afterwards.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MAX_MARKDOWN_UPLOAD_BYTES } from '@/core/intake/limits';
import { documentMarkdown } from '@/core/markdown/document';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { createFolder } from '@/lib/documents';
import { backlinksTo, createNote, listNotes } from '@/lib/notes';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/require-session', () => ({ requireSession: async () => 'user-a' }));
vi.mock('@/lib/require-viewer', () => ({
  // An admin sees projects with no owner yet, which is what this file creates.
  requireViewer: async () => ({
    userId: '00000000-0000-4000-8000-0000000000ad',
    role: 'admin',
    via: 'local',
  }),
}));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const ids: string[] = [];

async function newProject(kind: 'course' | 'research' = 'course') {
  const [p] = await db
    .insert(projects)
    .values({ slug: `web-upload-${RUN}-${ids.length}`, name: 'it', kind })
    .returning();
  if (!p) throw new Error('no project');
  ids.push(p.id);
  return p;
}

async function upload(slug: string, content: BlobPart, name = 'my_file.md', folderId = '') {
  const { uploadNoteAction } = await import('./notes');
  const form = new FormData();
  form.set('slug', slug);
  form.set('folderId', folderId);
  form.set('file', new File([content], name));
  return uploadNoteAction(form);
}

describe.skipIf(!run)('uploadNoteAction (integration)', () => {
  afterAll(async () => {
    for (const id of ids) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it.each(['course', 'research'] as const)('takes the title from the heading in a %s', async (kind) => {
    const p = await newProject(kind);
    expect(await upload(p.slug, '\uFEFF# Routing entropy\r\n\r\nText.\r\n')).toEqual({
      ok: true,
      noteSlug: 'routing-entropy',
    });
    expect(await listNotes(p.id)).toMatchObject([
      { title: 'Routing entropy', body: 'Text.', folderId: null, status: 'ready' },
    ]);
  });

  it('takes the title from the file name when the text has no leading heading', async () => {
    const p = await newProject();
    expect(await upload(p.slug, 'Intro.\n\n# Later', 'my_file.markdown')).toMatchObject({ ok: true });
    expect(await listNotes(p.id)).toMatchObject([{ title: 'my file', body: 'Intro.\n\n# Later' }]);
  });

  it('puts the note in the folder and resolves its wiki links', async () => {
    const p = await newProject();
    const folder = await createFolder(p.id, 'Ideas', null, 'notes');
    const target = await createNote(p.id, 'Target');
    await upload(p.slug, '# Source\n\nSee [[Target]].', 'a.md', folder.id);
    const note = (await listNotes(p.id)).find((n) => n.title === 'Source');
    expect(note?.folderId).toBe(folder.id);
    expect((await backlinksTo(p.id, 'note', target.id)).map((b) => b.fromId)).toEqual([note?.id]);
  });

  it('opens the existing note when a downloaded one is uploaded back', async () => {
    const p = await newProject();
    const note = await createNote(p.id, 'Alpha', 'Text.');
    expect(await upload(p.slug, documentMarkdown(note.title, note.body))).toEqual({
      ok: true,
      noteSlug: 'alpha',
      duplicate: true,
    });
    expect(await listNotes(p.id)).toHaveLength(1);
  });

  it('refuses a title that a note with other text has, and writes nothing', async () => {
    const p = await newProject();
    await createNote(p.id, 'Alpha', 'Mine.');
    const res = await upload(p.slug, '# alpha\n\nOther.');
    expect(res.error).toContain('A note named “Alpha” already exists');
    expect(await listNotes(p.id)).toMatchObject([{ title: 'Alpha', body: 'Mine.' }]);
  });

  it.each([
    ['another type', 'text', 'notes.pdf', 'Only Markdown files (.md or .markdown) are accepted.'],
    ['an empty file', '', 'a.md', 'That file is empty.'],
    ['only blank lines', ' \n\n', 'a.md', 'That file is empty.'],
    [
      'a file over the limit',
      'x'.repeat(MAX_MARKDOWN_UPLOAD_BYTES + 1),
      'a.md',
      'That file is larger than 2 MB.',
    ],
    [
      'text that is not UTF-8',
      new Uint8Array([0xff, 0xfe, 0x41, 0x00]),
      'a.md',
      'That file is not UTF-8 text.',
    ],
    [
      'a heading over the title limit',
      `# ${'x'.repeat(201)}`,
      'a.md',
      'title is longer than 200 characters.',
    ],
  ])('refuses %s', async (_, content, name, error) => {
    const p = await newProject();
    expect(await upload(p.slug, content as BlobPart, name)).toEqual({ error });
    expect(await listNotes(p.id)).toEqual([]);
  });
});
