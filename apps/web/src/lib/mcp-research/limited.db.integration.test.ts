// @vitest-environment node
// The limited research key's scope end to end: the real server and SDK over an in-memory transport, against a real,
// migrated Postgres. Opt-in, and only against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { LIMITED_RESEARCH_SCOPE } from '@/lib/mcp/scope';
import { createNote, getNote, listNotes } from '@/lib/notes';
import { createProject } from '@/lib/projects';
import { connectMcp } from '@/lib/testing/mcp-golden';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));

const { registerQuireResearchMcp } = await import('./server');
const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const created: string[] = [];

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  if (!run) return;
  if (created.length) await db.delete(projects).where(inArray(projects.id, created));
  await getSql().end();
});

it.skipIf(!run)('reads and writes the listed project, and cannot tell the other one exists', async () => {
  const make = async (name: string) => {
    const p = await createProject({ name: `${name} ${randomUUID().slice(0, 8)}`, description: '' });
    created.push(p.id);
    return p;
  };
  const [mine, hidden] = [await make('Limited mine'), await make('Limited hidden')];
  const secret = await createNote(hidden.id, 'Secret', 'private text');
  vi.stubEnv('QUIRE_RESEARCH_LIMITED_PROJECTS', ` ${mine.id.toUpperCase()} ,`);

  const client = await connectMcp((s) => registerQuireResearchMcp(s, LIMITED_RESEARCH_SCOPE));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]?.text ?? '' };
  };

  const listed = JSON.parse((await call('list_projects')).text).projects;
  expect(listed.map((p: { id: string }) => p.id)).toEqual([mine.id]);

  await call('create_folder', { project: mine.slug, section: 'notes', name: 'Ideas' });
  const note = JSON.parse(
    (await call('upload_markdown', { project: mine.slug, title: 'T', markdown: 'one', folder: 'Ideas' }))
      .text,
  );
  const read = await client.callTool({
    name: 'get_note',
    arguments: { project: mine.slug, noteId: note.noteId },
  });
  const { version } = JSON.parse((read.content as { text: string }[])[1]?.text ?? '');
  await call('replace_note', { project: mine.slug, noteId: note.noteId, version, markdown: 'two' });
  expect((await getNote(mine.id, note.noteId))?.body).toBe('two');

  for (const project of [hidden.slug, hidden.id]) {
    expect((await call('get_note', { project, noteId: secret.id })).isError).toBe(true);
    expect((await call('upload_markdown', { project, title: 'X', markdown: 'x' })).isError).toBe(true);
  }
  // The other project's note id under the allowed project.
  const crossed = await call('get_note', { project: mine.slug, noteId: secret.id });
  expect(crossed.isError).toBe(true);
  expect(crossed.text).not.toContain('private text');
  expect(await listNotes(hidden.id)).toHaveLength(1);
});
