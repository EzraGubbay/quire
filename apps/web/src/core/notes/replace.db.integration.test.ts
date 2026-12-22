// @vitest-environment node
// Replacing a note's text against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { notes, projects } from '@/db/schema';
import { backlinksTo, createNote, syncLinks, unresolvedFrom, updateNote } from '@/lib/notes';
import { renameNote } from './rename';
import { noteVersion, replaceNoteBody } from './replace';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `note-replace-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p.id;
}
const stored = async (id: string) => (await db.select().from(notes).where(eq(notes.id, id)))[0];
const deps = { syncLinks };

describe.skipIf(!run)('replaceNoteBody (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('swaps the text and keeps the id, title, slug and incoming links', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'old [[Missing one]]');
    const linking = await createNote(p, 'Beta', 'see [[Alpha]]');
    const r = await replaceNoteBody(
      db,
      p,
      note.id,
      { version: noteVersion(note), body: 'new [[Missing two]]' },
      deps,
    );
    expect(r.status).toBe('replaced');
    const after = await stored(note.id);
    expect(after).toMatchObject({
      id: note.id,
      title: 'Alpha',
      slug: note.slug,
      body: 'new [[Missing two]]',
    });
    expect(after?.updatedAt.getTime()).toBeGreaterThan(note.updatedAt.getTime());
    expect((await backlinksTo(p, 'note', note.id)).map((b) => b.fromId)).toEqual([linking.id]);
    expect(await unresolvedFrom(p, 'note', note.id)).toEqual(['Missing two']);
  });

  it('answers unchanged for identical text, even with an outdated version', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'old');
    const args = { version: noteVersion(note), body: 'new' };
    await replaceNoteBody(db, p, note.id, args, deps);
    const before = await stored(note.id);
    const again = await replaceNoteBody(db, p, note.id, args, deps);
    expect(again.status).toBe('unchanged');
    expect(await stored(note.id)).toEqual(before);
  });

  it.each([
    ['its text was edited', (p: string, id: string) => updateNote(p, id, { body: 'edited by the user' })],
    ['it was renamed', (p: string, id: string) => renameNote(db, p, id, 'Gamma')],
  ])('refuses when %s after the read', async (_label, change) => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'old');
    await change(p, note.id);
    const edited = await stored(note.id);
    const r = await replaceNoteBody(db, p, note.id, { version: noteVersion(note), body: 'new' }, deps);
    expect(r).toEqual({ status: 'conflict', reason: 'stale' });
    expect((await stored(note.id))?.body).toBe(edited?.body);
  });

  it('still replaces a note that was only moved or tagged after the read', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'old');
    await updateNote(p, note.id, { tags: ['t'] });
    const r = await replaceNoteBody(db, p, note.id, { version: noteVersion(note), body: 'new' }, deps);
    expect(r.status).toBe('replaced');
    expect((await stored(note.id))?.tags).toEqual(['t']);
  });

  it('refuses a note that is still being synthesized', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', '', { status: 'generating' });
    const r = await replaceNoteBody(db, p, note.id, { version: noteVersion(note), body: 'new' }, deps);
    expect(r).toEqual({ status: 'conflict', reason: 'generating' });
  });

  it("does not find another project's note", async () => {
    const note = await createNote(await newProject(), 'Alpha', 'old');
    const other = await newProject();
    const sync = vi.fn();
    const r = await replaceNoteBody(
      db,
      other,
      note.id,
      { version: noteVersion(note), body: 'new' },
      { syncLinks: sync },
    );
    expect(r).toEqual({ status: 'conflict', reason: 'not-found' });
    expect(sync).not.toHaveBeenCalled();
    expect((await stored(note.id))?.body).toBe('old');
  });

  it('lets exactly one of two concurrent replacements win', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'old');
    const version = noteVersion(note);
    const rs = await Promise.all(
      ['one', 'two'].map((body) => replaceNoteBody(db, p, note.id, { version, body }, deps)),
    );
    expect(rs.map((r) => r.status).sort()).toEqual(['conflict', 'replaced']);
  });
});
