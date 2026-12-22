// @vitest-environment node
// Renaming a note against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, links, notes, projects, sources } from '@/db/schema';
import { backlinksTo, createNote, unresolvedFrom } from '@/lib/notes';
import { renameNote } from './rename';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `note-rename-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p.id;
}
const stored = async (id: string) => (await db.select().from(notes).where(eq(notes.id, id)))[0];
const linkedFrom = async (p: string, id: string) => (await backlinksTo(p, 'note', id)).map((b) => b.fromId);

describe.skipIf(!run)('renameNote (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('changes the title and slug, and keeps the id, text and incoming links', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'text', { status: 'ready' });
    const linking = await createNote(p, 'Other', 'see [[Alpha]]');
    const r = await renameNote(db, p, note.id, '  Beta two ');
    expect(r).toMatchObject({ status: 'renamed', previousTitle: 'Alpha', note: { id: note.id } });
    const after = await stored(note.id);
    expect(after).toMatchObject({ title: 'Beta two', slug: 'beta-two', body: 'text' });
    expect(after?.updatedAt.getTime()).toBeGreaterThan(note.updatedAt.getTime());
    expect(await linkedFrom(p, note.id)).toEqual([linking.id]);
  });

  it('writes nothing when the note already has that title', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'text');
    expect((await renameNote(db, p, note.id, 'Alpha')).status).toBe('unchanged');
    expect(await stored(note.id)).toEqual(note);
  });

  it('can change only the case of its own title', async () => {
    const p = await newProject();
    const note = await createNote(p, 'alpha', 'text');
    expect((await renameNote(db, p, note.id, 'Alpha')).status).toBe('renamed');
    expect(await stored(note.id)).toMatchObject({ title: 'Alpha', slug: 'alpha' });
  });

  it.each(['note', 'document', 'source'] as const)(
    'refuses the name of another %s, in any case',
    async (kind) => {
      const p = await newProject();
      const note = await createNote(p, 'Alpha', 'text');
      const row = { projectId: p, title: 'Taken 100%' };
      const [other] =
        kind === 'note'
          ? [await createNote(p, row.title)]
          : kind === 'document'
            ? await db
                .insert(documents)
                .values({ ...row, kind: 'markdown', markdownBody: 'x' })
                .returning()
            : await db.insert(sources).values(row).returning();
      expect(await renameNote(db, p, note.id, 'tAKEN 100%')).toEqual({
        status: 'title-taken',
        by: { kind, id: other?.id, title: 'Taken 100%' },
      });
      expect(await stored(note.id)).toEqual(note);
    },
  );

  it('allows a name used in another project, and compares names literally', async () => {
    const p = await newProject();
    await createNote(await newProject(), 'Beta_1');
    await createNote(p, 'BetaX1');
    const note = await createNote(p, 'Alpha');
    expect((await renameNote(db, p, note.id, 'Beta_1')).status).toBe('renamed');
  });

  it('takes a free slug when another title has the same one', async () => {
    const p = await newProject();
    await createNote(p, 'A b');
    const note = await createNote(p, 'Alpha');
    await renameNote(db, p, note.id, 'A-b');
    expect((await stored(note.id))?.slug).toBe('a-b-2');
  });

  it("does not find another project's note", async () => {
    const note = await createNote(await newProject(), 'Alpha');
    expect(await renameNote(db, await newProject(), note.id, 'Beta')).toEqual({ status: 'not-found' });
    expect(await stored(note.id)).toEqual(note);
  });

  it.each([
    ['composed and decomposed letters', 'Caf\u00e9', 'Cafe\u0301'],
    ['a double space', 'Two words', 'Two  words'],
    ['a non-breaking space', 'Two words', 'Two\u00a0words'],
    ['an invisible direction mark', '\u05e9\u05dc\u05d5\u05dd', '\u05e9\u05dc\u05d5\u05dd\u200f'],
    ['a zero-width space', 'Two words', 'Two wo\u200brds'],
  ])('refuses a name that looks the same: %s', async (_label, taken, title) => {
    const p = await newProject();
    const other = await createNote(p, taken);
    const note = await createNote(p, 'Alpha');
    expect(await renameNote(db, p, note.id, title)).toMatchObject({
      status: 'title-taken',
      by: { id: other.id },
    });
    // And the other way round: the stored name is the unusual one.
    const q = await newProject();
    await createNote(q, title);
    const note2 = await createNote(q, 'Alpha');
    expect((await renameNote(db, q, note2.id, taken)).status).toBe('title-taken');
  });

  it('stores one plain space for any run of spaces, and keeps direction marks', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha');
    await renameNote(db, p, note.id, 'Cafe\u0301  \u00a0two\u200f');
    expect((await stored(note.id))?.title).toBe('Caf\u00e9 two\u200f');
  });

  it('leaves a title from before these rules alone when it is sent back unchanged', async () => {
    const p = await newProject();
    for (const title of ['Odd  one', 'With\ttab', 'y'.repeat(300)]) {
      const note = await createNote(p, title);
      expect((await renameNote(db, p, note.id, title)).status).toBe('unchanged');
      expect(await stored(note.id)).toEqual(note);
    }
  });

  it.each(['', '  ', 'a\nb', 'a\0b', 'a\u2028b', '\u200b', '\u200f \u2060', 'x'.repeat(201)])(
    'refuses the title %j',
    async (title) => {
      const p = await newProject();
      const note = await createNote(p, 'Alpha');
      expect(await renameNote(db, p, note.id, title)).toEqual({ status: 'invalid-title' });
      expect(await stored(note.id)).toEqual(note);
    },
  );

  it('points links that were waiting for the new name at the note', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha');
    const waiting = await createNote(p, 'Waiting', 'see [[beta\\]]');
    expect((await renameNote(db, p, note.id, 'Beta\\')).status).toBe('renamed');
    expect(await linkedFrom(p, note.id)).toEqual([waiting.id]);
    expect(await unresolvedFrom(p, 'note', waiting.id)).toEqual([]);
  });

  it('handles a note that links to both the old and the new name, and one that links to itself', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha', 'I am [[Beta]]');
    const both = await createNote(p, 'Both', '[[Alpha]] and [[Beta]]');
    expect((await renameNote(db, p, note.id, 'Beta')).status).toBe('renamed');
    expect(await linkedFrom(p, note.id)).toEqual([both.id]);
    expect(await unresolvedFrom(p, 'note', both.id)).toEqual([]);
    expect(await unresolvedFrom(p, 'note', note.id)).toEqual([]);
  });

  it('leaves links that wait for the same name in another project alone', async () => {
    const p = await newProject();
    const q = await newProject();
    const note = await createNote(p, 'Alpha');
    const elsewhere = await createNote(q, 'Waiting', '[[Beta]]');
    await renameNote(db, p, note.id, 'Beta');
    expect(await unresolvedFrom(q, 'note', elsewhere.id)).toEqual(['Beta']);
  });

  it('keeps a waiting link next to a link of another kind', async () => {
    const p = await newProject();
    const note = await createNote(p, 'Alpha');
    const from = await createNote(p, 'From', '[[Beta]]');
    const edge = { projectId: p, fromKind: 'note', fromId: from.id, toKind: 'note', toId: note.id } as const;
    await db.insert(links).values({ ...edge, kind: 'synthesized' });
    await renameNote(db, p, note.id, 'Beta');
    const kinds = (await db.select().from(links).where(eq(links.toId, note.id))).map((l) => l.kind);
    expect(kinds.sort()).toEqual(['synthesized', 'wiki']);
  });

  it('lets exactly one of several notes take a name at the same moment', async () => {
    const p = await newProject();
    const mine = await Promise.all([1, 2, 3, 4].map((i) => createNote(p, `Start ${i}`)));
    for (let round = 0; round < 10; round++) {
      const rs = await Promise.all(mine.map((n) => renameNote(db, p, n.id, `Round ${round}`)));
      expect(rs.map((r) => r.status).sort()).toEqual(['renamed', ...Array(3).fill('title-taken')]);
    }
  });
});
