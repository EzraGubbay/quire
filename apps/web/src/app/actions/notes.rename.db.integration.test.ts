// @vitest-environment node
// Renaming a note from the web editor, whose autosave sends the title and the text together. Against a real, migrated
// Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run notes.rename.db.integration
// Every row belongs to a run-unique project and is deleted afterwards.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, projects } from '@/db/schema';
import { backlinksTo, createNote, getNote } from '@/lib/notes';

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

async function newProject() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `web-rename-${RUN}-${ids.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  ids.push(p.id);
  return p;
}

describe.skipIf(!run)('updateNoteAction renames (integration)', () => {
  afterAll(async () => {
    for (const id of ids) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('saves the new title and text, and returns the new slug', async () => {
    const { updateNoteAction } = await import('./notes');
    const p = await newProject();
    const note = await createNote(p.id, 'Alpha', 'old');
    const res = await updateNoteAction(p.slug, note.id, { title: 'Beta', body: 'new' });
    expect(res).toEqual({ ok: true, noteSlug: 'beta' });
    expect(await getNote(p.id, note.id)).toMatchObject({ title: 'Beta', slug: 'beta', body: 'new' });
  });

  it.each(['note', 'document'] as const)(
    'keeps the old title but saves the text when a %s has the name',
    async (kind) => {
      const { updateNoteAction } = await import('./notes');
      const p = await newProject();
      const note = await createNote(p.id, 'Alpha', 'old');
      if (kind === 'note') await createNote(p.id, 'Taken');
      else await db.insert(documents).values({ projectId: p.id, kind: 'markdown', title: 'Taken' });
      const res = await updateNoteAction(p.slug, note.id, { title: 'taken', body: 'new' });
      expect(res).toEqual({
        ok: true,
        noteSlug: 'alpha',
        titleError: `Text saved. Title not saved: a ${kind} named “Taken” already exists.`,
      });
      expect(await getNote(p.id, note.id)).toMatchObject({ title: 'Alpha', slug: 'alpha', body: 'new' });
    },
  );

  it.each([
    ['empty', ''],
    ['only spaces', '   '],
    ['invisible', '\u200b'],
    ['too long', 'x'.repeat(201)],
  ])('keeps the old title but saves the text when the title is %s', async (_, title) => {
    const { updateNoteAction } = await import('./notes');
    const p = await newProject();
    const note = await createNote(p.id, 'Alpha', 'old');
    const res = await updateNoteAction(p.slug, note.id, { title, body: 'new' });
    expect(res).toEqual({
      ok: true,
      noteSlug: 'alpha',
      titleError:
        'Text saved. Title not saved: it is empty, longer than 200 characters or has a character that cannot be used.',
    });
    expect(await getNote(p.id, note.id)).toMatchObject({ title: 'Alpha', slug: 'alpha', body: 'new' });
  });

  it('still saves a note whose own unchanged title is longer than the limit', async () => {
    const { updateNoteAction } = await import('./notes');
    const p = await newProject();
    const title = 'x'.repeat(300);
    const note = await createNote(p.id, title, 'old');
    const res = await updateNoteAction(p.slug, note.id, { title, body: 'new' });
    expect(res).toEqual({ ok: true, noteSlug: note.slug });
    expect(await getNote(p.id, note.id)).toMatchObject({ title, body: 'new' });
  });

  it('still saves a note whose own unchanged title is a duplicate from before this check', async () => {
    const { updateNoteAction } = await import('./notes');
    const p = await newProject();
    await createNote(p.id, 'Twin');
    const note = await createNote(p.id, 'Twin', 'old');
    const res = await updateNoteAction(p.slug, note.id, { title: 'Twin', body: 'new' });
    expect(res).toEqual({ ok: true, noteSlug: 'twin-2' });
    expect((await getNote(p.id, note.id))?.body).toBe('new');
  });

  it('renames a note when another one links to both its old and its new name', async () => {
    const { updateNoteAction } = await import('./notes');
    const p = await newProject();
    const note = await createNote(p.id, 'Alpha', 'text');
    const both = await createNote(p.id, 'Both', '[[Alpha]] and [[Beta]]');
    const res = await updateNoteAction(p.slug, note.id, { title: 'Beta', body: 'text' });
    expect(res).toEqual({ ok: true, noteSlug: 'beta' });
    expect((await backlinksTo(p.id, 'note', note.id)).map((b) => b.fromId)).toEqual([both.id]);
  });

  it('answers "Note not found" for a note of another project, and changes nothing', async () => {
    const { updateNoteAction } = await import('./notes');
    const other = await newProject();
    const note = await createNote(other.id, 'Alpha', 'old');
    const p = await newProject();
    expect(await updateNoteAction(p.slug, note.id, { title: 'Beta', body: 'new' })).toEqual({
      error: 'Note not found',
    });
    expect(await getNote(other.id, note.id)).toEqual(note);
  });
});
