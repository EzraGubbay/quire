// @vitest-environment node
// Malformed and hostile input against the real servers, SDK and Postgres: a client never sees database text, and a
// malformed id reads like a missing one. Opt-in, and only against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents as documents_, projects } from '@/db/schema';
import * as documents from '@/lib/documents';
import { registerQuireResearchMcp } from '@/lib/mcp-research/server';
import { createCourse, createProject } from '@/lib/projects';
import { connectMcp } from '@/lib/testing/mcp-golden';
import { registerQuireMcp } from './server';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const LEAK = /Failed query|select |insert |from "|params|uuid|postgres|syntax|column|relation|0x00/i;
const created: string[] = [];
let dir: string;

describe.skipIf(!run)('MCP errors (integration)', () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'quire-mcp-err-'));
    vi.stubEnv('LOG_DIR', dir);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  afterAll(async () => {
    if (created.length) await db.delete(projects).where(inArray(projects.id, created));
    await getSql().end();
  });

  it.each(['course', 'project'] as const)('%s server', async (kind) => {
    const name = `Errors ${randomUUID().slice(0, 8)}`;
    const p =
      kind === 'course'
        ? await createCourse({ name, description: '', type: 'mixed', code: '', semester: '2026A', links: [] })
        : await createProject({ name, description: '' });
    created.push(p.id);
    const client = await connectMcp(kind === 'course' ? registerQuireMcp : registerQuireResearchMcp);
    const call = async (tool: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name: tool, arguments: { [kind]: p.slug, ...args } });
      const text = (r.content as { text: string }[])[0]?.text ?? '';
      expect(r.isError, `${tool}: ${text}`).toBe(true);
      expect(text, tool).not.toMatch(LEAK);
      return text;
    };
    for (const fileId of ['not-an-id', "x' or 1=1 --", '\0'])
      for (const args of [{ fileId }, { fileId, format: 'pdf' }])
        expect(await call('get_file', args)).toMatch(/^No file /);
    expect(await call('get_page_images', { fileId: 'not-an-id', pages: '1' })).toMatch(/^No file /);
    const list = kind === 'course' ? 'list_course_files' : 'list_project_files';
    for (const [tool, args] of [
      [list, {}],
      ['list_folders', {}],
      ['get_note', { noteId: 'n' }],
      ['get_file', { fileId: 'f' }],
    ] as const)
      expect(await call(tool, { [kind]: 'a\0b', ...args })).toMatch(/^No (course|project|research project) /);
    const uri = `quire://${kind === 'course' ? 'course' : 'research'}/${p.slug}/file/not-an-id`;
    const e = (await client.readResource({ uri }).catch((x: Error) => x)) as Error;
    expect(e.message).toContain('No file');
    expect(e.message).not.toMatch(LEAK);
  });

  it('a stored file that is gone from the disk is logged, and the client gets a code', async () => {
    const p = await createProject({ name: `Errors ${randomUUID().slice(0, 8)}`, description: '' });
    created.push(p.id);
    const row = { projectId: p.id, kind: 'pdf', title: 'Gone', filePath: `${p.id}/gone.pdf` } as const;
    const [doc] = await db.insert(documents_).values(row).returning();
    const client = await connectMcp(registerQuireResearchMcp);
    const args = { project: p.slug, fileId: doc?.id, format: 'pdf' };
    const r = await client.callTool({ name: 'get_file', arguments: args });
    const text = (r.content as { text: string }[])[0]?.text ?? '';
    expect(text).toMatch(/^File is missing on disk\. .*code: [0-9a-f]{8}$/);
    const entry = JSON.parse(readFileSync(path.join(dir, 'errors.jsonl'), 'utf8'));
    expect(entry).toMatchObject({ tool: 'get_file', args, error: { code: 'ENOENT' } });
    expect(entry.error.path).toContain('gone.pdf');
  });

  it('a real database failure shows a reference that finds the full entry in the log', async () => {
    const p = await createProject({ name: `Errors ${randomUUID().slice(0, 8)}`, description: '' });
    created.push(p.id);
    vi.spyOn(documents, 'listDocuments').mockImplementation(
      () => db.execute(sql`select nope from documents where id = ${p.id}`) as never,
    );
    const client = await connectMcp(registerQuireResearchMcp);
    const r = await client.callTool({ name: 'list_project_files', arguments: { project: p.slug } });
    const text = (r.content as { text: string }[])[0]?.text ?? '';
    expect(text).not.toMatch(LEAK);
    const ref = /\b[0-9a-f]{8}\b/.exec(text)?.[0];
    const entry = JSON.parse(readFileSync(path.join(dir, 'errors.jsonl'), 'utf8'));
    expect(entry).toMatchObject({
      ref,
      where: 'mcp research',
      tool: 'list_project_files',
      args: { project: p.slug },
      error: { params: [p.id], cause: { code: '42703' } },
    });
    expect(entry.error.query).toContain('select nope');
  });
});
