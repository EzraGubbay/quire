// @vitest-environment node
// list_notes, get_note, replace_note and rename_note end to end: the real servers and SDK over an in-memory transport, against a
// real, migrated Postgres. Opt-in, and only against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique projects, deleted afterwards.
import { randomUUID } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { setSynthesizedFrom } from '@/lib/ai/synthesis';
import { createMarkdownDocument } from '@/lib/documents';
import { createNote, getNote, syncLinks, updateNote } from '@/lib/notes';
import { createCourse, createProject } from '@/lib/projects';
import { connectMcp } from '@/lib/testing/mcp-golden';

const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
const indexOwner = vi.fn(async (_projectId: string, _kind: string, _id: string) => {});
vi.mock('@/lib/ai/index', () => ({
  indexOwner: (projectId: string, kind: string, id: string) => indexOwner(projectId, kind, id),
}));

const { registerQuireMcp } = await import('./server');
const { registerQuireResearchMcp } = await import('@/lib/mcp-research/server');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
type Res = { isError?: boolean; content: { type: string; text: string }[] };
type Side = { kind: 'course' | 'project'; id: string; slug: string; client: Client };
let course: Side;
let research: Side;

const call = async (s: Side, name: string, args: Record<string, unknown>) =>
  (await s.client.callTool({ name, arguments: { [s.kind]: s.slug, ...args } })) as Res;
const json = (r: Res, i = 0) => JSON.parse(r.content[i]?.text ?? '');
const read = async (s: Side, noteId: string) => {
  const r = await call(s, 'get_note', { noteId });
  return { markdown: r.content[0]?.text ?? '', meta: json(r, 1) as { noteId: string; version: string } };
};

describe.skipIf(!run)('MCP note tools (integration)', () => {
  beforeAll(async () => {
    const c = await createCourse({
      name: `Note tools course ${RUN}`,
      description: '',
      type: 'mixed',
      code: '',
      semester: '2026A',
      links: [],
    });
    const p = await createProject({ name: `Note tools research ${RUN}`, description: '' });
    course = { kind: 'course', id: c.id, slug: c.slug, client: await connectMcp(registerQuireMcp) };
    research = {
      kind: 'project',
      id: p.id,
      slug: p.slug,
      client: await connectMcp(registerQuireResearchMcp),
    };
  });
  beforeEach(() => vi.clearAllMocks());
  afterAll(async () => {
    if (course) await db.delete(projects).where(inArray(projects.id, [course.id, research.id]));
    await getSql().end();
  });

  it.each(['course', 'research'])('reads, replaces and reads back a note: %s', async (which) => {
    const s = which === 'course' ? course : research;
    const note = await createNote(s.id, 'Alpha', 'old text');
    const before = await read(s, note.id);
    expect(before.markdown).toBe('# Alpha\n\nold text');
    expect(before.meta.noteId).toBe(note.id);

    const res = await call(s, 'replace_note', {
      noteId: note.id,
      version: before.meta.version,
      markdown: before.markdown.replace('old', 'new'),
    });
    expect(res.isError).toBeFalsy();
    const after = await read(s, note.id);
    expect(json(res)).toMatchObject({
      status: 'replaced',
      noteId: note.id,
      title: 'Alpha',
      version: after.meta.version,
    });
    expect(after.markdown).toBe('# Alpha\n\nnew text');
    expect(await getNote(s.id, note.id)).toMatchObject({ title: 'Alpha', slug: note.slug, body: 'new text' });
    expect(indexOwner).toHaveBeenCalledWith(s.id, 'note', note.id);
    expect(revalidatePath).toHaveBeenCalled();
  });

  it('keeps the title when the replacement starts with another heading', async () => {
    const note = await createNote(course.id, 'Kept title', 'old');
    const { meta } = await read(course, note.id);
    await call(course, 'replace_note', {
      noteId: note.id,
      version: meta.version,
      markdown: '# Other\n\ntext',
    });
    expect(await getNote(course.id, note.id)).toMatchObject({ title: 'Kept title', body: '# Other\n\ntext' });
  });

  it('refuses when the note was edited after the read, and says to read it again', async () => {
    const note = await createNote(course.id, 'Edited meanwhile', 'old');
    const { meta } = await read(course, note.id);
    await updateNote(course.id, note.id, { body: 'typed by the user' });
    const res = await call(course, 'replace_note', {
      noteId: note.id,
      version: meta.version,
      markdown: 'new',
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toMatch(/changed since .* get_note/);
    expect((await getNote(course.id, note.id))?.body).toBe('typed by the user');
    expect(indexOwner).not.toHaveBeenCalled();
  });

  it('writes nothing for identical text', async () => {
    const note = await createNote(course.id, 'Same', 'text');
    const { markdown, meta } = await read(course, note.id);
    const res = await call(course, 'replace_note', { noteId: note.id, version: meta.version, markdown });
    expect(json(res).status).toBe('unchanged');
    expect((await getNote(course.id, note.id))?.updatedAt).toEqual(note.updatedAt);
    expect(indexOwner).not.toHaveBeenCalled();
  });

  it.each(['', '  \n', '# Not emptied\n\n'])('refuses to empty a note with %j', async (markdown) => {
    const note = await createNote(course.id, 'Not emptied', 'text');
    const { meta } = await read(course, note.id);
    const res = await call(course, 'replace_note', { noteId: note.id, version: meta.version, markdown });
    expect(res.isError).toBe(true);
    expect((await getNote(course.id, note.id))?.body).toBe('text');
  });

  it('refuses text over the size limit', async () => {
    const note = await createNote(course.id, 'Too long', 'text');
    const res = await call(course, 'replace_note', {
      noteId: note.id,
      version: 'x',
      markdown: 'a'.repeat(512 * 1024 + 1),
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain('512 KB');
  });

  it.each(['course', 'research'])('renames a note and reads it back under the same id: %s', async (which) => {
    const s = which === 'course' ? course : research;
    const note = await createNote(s.id, 'Draft name', 'text');
    const res = await call(s, 'rename_note', { noteId: note.id, title: 'Final name' });
    expect(res.isError).toBeFalsy();
    expect(json(res)).toEqual({
      status: 'renamed',
      [s.kind]: { slug: s.slug, name: expect.any(String) },
      noteId: note.id,
      title: 'Final name',
      previousTitle: 'Draft name',
      openUrl: expect.stringMatching(/\/notes\/final-name$/),
    });
    expect((await read(s, note.id)).markdown).toBe('# Final name\n\ntext');
    expect(indexOwner).toHaveBeenCalledWith(s.id, 'note', note.id);
    expect(revalidatePath).toHaveBeenCalled();

    vi.clearAllMocks();
    expect(json(await call(s, 'rename_note', { noteId: note.id, title: 'Final name' })).status).toBe(
      'unchanged',
    );
    expect(indexOwner).not.toHaveBeenCalled();
  });

  it('says which item already has the name, and changes nothing', async () => {
    const note = await createNote(course.id, 'Wants a name', 'text');
    const other = await createNote(course.id, 'Occupied', 'text');
    const res = await call(course, 'rename_note', { noteId: note.id, title: 'OCCUPIED' });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain(`a note named "Occupied" (${other.id})`);
    expect((await getNote(course.id, note.id))?.title).toBe('Wants a name');
    expect(indexOwner).not.toHaveBeenCalled();
  });

  it('explains an unusable title', async () => {
    const note = await createNote(course.id, 'Valid name', 'text');
    for (const title of ['', 'x'.repeat(201), 'a\nb']) {
      const res = await call(course, 'rename_note', { noteId: note.id, title });
      expect(res.isError).toBe(true);
      expect(res.content[0]?.text).toMatch(/one line of 1-200 characters/);
    }
  });

  it('names the items whose [[links]] still use the old name, and only when those stop working', async () => {
    const note = await createNote(course.id, 'Linked note', 'text');
    const from = await createNote(course.id, 'Linking note', 'see [[Linked note]]');
    const sameName = json(await call(course, 'rename_note', { noteId: note.id, title: 'LINKED note' }));
    expect(sameName.linkedFrom).toBeUndefined();
    const out = json(await call(course, 'rename_note', { noteId: note.id, title: 'Moved on' }));
    expect(out.linkedFrom).toEqual([{ kind: 'note', noteId: from.id, title: 'Linking note' }]);
    expect(out.next).toContain('[[LINKED note]]');
    expect((await getNote(course.id, from.id))?.body).toBe('see [[Linked note]]');
  });

  it('does not name items that never used the old name', async () => {
    const note = await createNote(course.id, 'Raw note', 'text');
    const synthesized = await createNote(course.id, 'Synthesized note', 'no links');
    await setSynthesizedFrom(course.id, synthesized.id, note.id);
    await createNote(course.id, 'Uses the new name', '[[Clean note]]');
    const out = json(await call(course, 'rename_note', { noteId: note.id, title: 'Clean note' }));
    expect(out.status).toBe('renamed');
    expect(out).not.toHaveProperty('linkedFrom');
    expect(out).not.toHaveProperty('next');
  });

  it('finds the old name in a document, and in a link with a heading', async () => {
    const note = await createNote(course.id, 'Cited note', 'text');
    const doc = await createMarkdownDocument(course.id, 'Citing document', 'see [[cited NOTE#part]]', null);
    await syncLinks(course.id, 'document', doc.id, doc.markdownBody ?? '');
    const out = json(await call(course, 'rename_note', { noteId: note.id, title: 'Recited note' }));
    expect(out.linkedFrom).toEqual([{ kind: 'document', fileId: doc.id, title: 'Citing document' }]);
  });

  it('refuses a replacement based on a read from before the rename', async () => {
    const note = await createNote(course.id, 'Before', 'text');
    const { meta } = await read(course, note.id);
    await call(course, 'rename_note', { noteId: note.id, title: 'After' });
    const res = await call(course, 'replace_note', {
      noteId: note.id,
      version: meta.version,
      markdown: 'new',
    });
    expect(res.content[0]?.text).toMatch(/changed since .* get_note/);
  });

  it.each(['get_note', 'replace_note', 'rename_note'])(
    '%s answers "No note" for a malformed or unknown id',
    async (name) => {
      for (const noteId of ['nope', randomUUID()]) {
        const res = await call(course, name, { noteId, version: 'x', markdown: 'text', title: 'T' });
        expect(res.isError).toBe(true);
        expect(res.content[0]?.text).toBe(`No note "${noteId}" in course "${course.slug}"`);
      }
    },
  );

  it('keeps the two servers apart', async () => {
    const mine = await createNote(course.id, 'Course only', 'text');
    const theirs = await createNote(research.id, 'Research only', 'text');
    for (const [s, other, note] of [
      [course, research, theirs],
      [research, course, mine],
    ] as const) {
      const args = { noteId: note.id, version: 'x', markdown: 'new', title: 'New' };
      for (const name of ['get_note', 'replace_note', 'rename_note']) {
        // The other side's note under this side's slug, and under its own slug.
        expect((await call(s, name, args)).content[0]?.text).toMatch(/^No note/);
        const wrong = (await call(s, name, { ...args, [s.kind]: other.slug })).content[0]?.text;
        expect(wrong).toMatch(/^No (course|research project) found/);
      }
      expect(await getNote(other.id, note.id)).toMatchObject({ title: note.title, body: 'text' });
    }
  });

  it('list_notes gives each note its id, title, folder and update time', async () => {
    const raw = (await import('@/lib/documents')).builtinFolder;
    const folder = await raw(course.id, 'raw');
    const note = await createNote(course.id, 'Filed', 'text', { folderId: folder?.id });
    const out = json(await call(course, 'list_notes', {}));
    expect(out.course).toEqual({ slug: course.slug, name: `Note tools course ${RUN}` });
    expect(out.notes.find((n: { noteId: string }) => n.noteId === note.id)).toEqual({
      noteId: note.id,
      title: 'Filed',
      folder: 'Raw',
      session: null,
      status: 'ready',
      updatedAt: note.updatedAt.toISOString(),
    });
  });

  it('upload_markdown points at the note tools', async () => {
    const created = json(await call(course, 'upload_markdown', { title: 'Uploaded', markdown: 'text' }));
    expect(created.next).toContain(`get_note {course:"${course.slug}", noteId:"${created.noteId}"}`);
    const taken = await call(course, 'upload_markdown', { title: 'Uploaded', markdown: 'other' });
    expect(taken.isError).toBe(true);
    expect(taken.content[0]?.text).toContain('replace_note');
  });
});
