// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('test infrastructure', () => {
  it('resolves a single vitest copy in the lockfile', async () => {
    const lock = await readFile(new URL('../../../pnpm-lock.yaml', import.meta.url), 'utf8');
    const variants = lock.match(/^ {2}vitest@[^\n]*\(/gm) ?? [];
    expect(
      variants,
      'two vitest variants in pnpm-lock.yaml; align @types/node across workspaces (#199)',
    ).toHaveLength(1);
  });

  it('supports snapshot matchers (setup file binds to the runner copy)', () => {
    expect({ ok: true, copies: 1 }).toMatchInlineSnapshot(`
      {
        "copies": 1,
        "ok": true,
      }
    `);
  });
});
