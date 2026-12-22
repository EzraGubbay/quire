// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DrizzleQueryError } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_LOG_BYTES, reportError } from './error-log';

let dir: string;
const log = vi.spyOn(console, 'error').mockImplementation(() => {});
const file = () => path.join(dir, 'errors.jsonl');
const entries = () =>
  readFileSync(file(), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
const ctx = { where: 'mcp course', tool: 'get_file', args: { course: 'algo', fileId: 'x' } };
const dbError = () =>
  new DrizzleQueryError(
    'select "id" from "documents" where "id" = $1',
    ['x'],
    Object.assign(new Error('invalid input syntax for type uuid: "x"'), {
      name: 'PostgresError',
      code: '22P02',
      severity: 'ERROR',
      routine: 'string_to_uuid',
      table_name: 'documents',
      secretField: 'not copied',
    }),
  );

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'quire-errlog-'));
  vi.stubEnv('LOG_DIR', dir);
  log.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('reportError', () => {
  it('writes everything needed to debug a database error, under the returned reference', () => {
    const ref = reportError(dbError(), ctx);
    expect(ref).toMatch(/^[0-9a-f]{8}$/);
    const [e] = entries();
    expect(e).toMatchObject({
      ref,
      where: 'mcp course',
      tool: 'get_file',
      args: { course: 'algo', fileId: 'x' },
      error: {
        query: 'select "id" from "documents" where "id" = $1',
        params: ['x'],
        cause: { name: 'PostgresError', code: '22P02', routine: 'string_to_uuid', table_name: 'documents' },
      },
    });
    expect(new Date(e.time).getTime()).toBeGreaterThan(0);
    expect(e.error.stack[0]).toMatch(/^at /);
    expect(e.error.cause).not.toHaveProperty('secretField');
  });

  it('keeps content out of the console, which a failed deploy prints publicly', () => {
    const ref = reportError(dbError(), ctx);
    const printed = JSON.stringify(log.mock.calls);
    expect(printed).toContain(ref);
    expect(printed).toContain('22P02');
    expect(printed).not.toMatch(/select|documents|algo|invalid input/);
  });

  it('removes credentials', () => {
    const jwt = `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}`;
    reportError(
      new Error(
        `Bearer abc.def qk_rl_${'k'.repeat(40)} postgres://quire:hunter2@db:5432/quire ${jwt} ya29.googletoken`,
      ),
      {
        ...ctx,
        args: { url: 'https://x.y/a?token=s3cret&b=1', link: `/api/upload-links/${'T'.repeat(43)}` },
      },
    );
    const raw = readFileSync(file(), 'utf8');
    expect(raw).not.toMatch(/abc\.def|kkkk|hunter2|bbbb|googletoken|s3cret|TTTT/);
    expect(entries()[0].args.url).toContain('b=1');
  });

  it.each([
    'https://h/p?api_key=s3cret&b=1',
    'https://h/p?apikey=s3cret&b=1',
    'https://h/p?password=s3cret&b=1',
    'https://h/p?auth=s3cret&b=1',
    'https://h/p?X-Goog-Signature=s3cret&b=1',
    'https://h/p#access_token=s3cret&b=1',
    'https://s3cret@h/p?b=1',
    'https://h/p?code=s3cret&b=1',
    'https://h/p?jwt=s3cret&b=1',
    'https://h/p?x=1&amp;token=s3cret&b=1',
    'Authorization: Basic s3cret https://h/p?b=1',
    '{"apiKey":"s3cret","password": "s3cret","u":"https://h/p?b=1"}',
    'postgres://quire:s3cret@s3cret/s3cret@db:5432/quire?b=1',
  ])('removes the credential in %s', (url) => {
    reportError(new Error(`failed: ${url}`), { ...ctx, args: { url } });
    const raw = readFileSync(file(), 'utf8');
    expect(raw).not.toContain('s3cret');
    expect(entries()[0].args.url).toContain('b=1');
  });

  it('never leaves half a credential where a long value was cut', () => {
    // Removing the first token pulls the cut forward, to where the shortened text still shows it.
    const jwt = (n: number) => `eyJ${'x'.repeat(n)}.x.x`;
    const words = 'word '.repeat(300);
    const args = {
      jwt: `${jwt(4800)} ${words}eyJ${'a'.repeat(9000)}.b.c`,
      url: `${jwt(4800)} ${words}postgres://u:${'a'.repeat(9000)}@db/q`,
      link: `${jwt(7945)} /api/upload-links/${'a'.repeat(43)}`,
    };
    reportError(new Error('x'), { ...ctx, args });
    expect(readFileSync(file(), 'utf8')).not.toMatch(/a{5}|x{5}/);
    expect(entries()[0].args.jwt).toContain('word word');
  });

  it('stays fast on text made to slow the credential patterns down', () => {
    const start = performance.now();
    reportError(new Error('x'), { ...ctx, args: { a: '://a:'.repeat(20_000), b: '-eyJ'.repeat(20_000) } });
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('shortens long values and survives odd ones', () => {
    const loop: Record<string, unknown> = { big: 1n, list: Array.from({ length: 500 }, (_, i) => i) };
    loop.self = loop;
    reportError('just a string', {
      ...ctx,
      args: { markdown: 'm'.repeat(100_000), loop, u: new URL('https://a.b/c') },
    });
    const [e] = entries();
    expect(e.error.message).toBe('just a string');
    expect(e.args.markdown.length).toBeLessThan(3000);
    expect(e.args.u).toBe('https://a.b/c');
    expect(readFileSync(file(), 'utf8').length).toBeLessThan(20_000);
  });

  it('is private to the app user, and rotates so it cannot fill the disk', () => {
    reportError(new Error('one'), ctx);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    for (let i = 0; i < 6; i++) {
      writeFileSync(file(), 'x'.repeat(MAX_LOG_BYTES));
      reportError(new Error(`n${i}`), ctx);
      expect(entries()).toHaveLength(1);
    }
    expect(existsSync(`${file()}.3`)).toBe(true);
    expect(existsSync(`${file()}.4`)).toBe(false);
  });

  it('never throws: an unwritable directory still gives a reference and a console line', () => {
    chmodSync(dir, 0o500);
    const ref = reportError(dbError(), ctx);
    chmodSync(dir, 0o700);
    const printed = JSON.stringify(log.mock.calls);
    expect(printed).toContain(ref);
    expect(printed).toMatch(/EACCES/);
    expect(printed).not.toContain('select');
  });

  it('prints the full error to the console when there is no log directory (local development)', () => {
    vi.stubEnv('LOG_DIR', '');
    const err = dbError();
    reportError(err, ctx);
    expect(log.mock.calls[0]).toContain(err);
  });
});
