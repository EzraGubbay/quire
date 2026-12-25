// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// `getCredentialForUse` hands back a decrypted secret. Only the server's own provider code (this folder) may call it;
// an action, route, page or MCP tool that could return its result to a client must go through the provider layer.
const SRC = path.resolve(__dirname, '../..');
const ALLOWED = __dirname;
const NAME = 'getCredentialForUse';

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules') continue;
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e) && !/\.test\.tsx?$/.test(e)) out.push(p);
  }
  return out;
}

describe('decrypt-for-use guard', () => {
  const files = walk(SRC);

  it(`uses ${NAME} only in the AI provider code`, () => {
    const outside = files.filter(
      (f) => !f.startsWith(`${ALLOWED}${path.sep}`) && readFileSync(f, 'utf8').includes(NAME),
    );
    expect(outside.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it(`never re-exports ${NAME} or the whole store`, () => {
    const reexports = files.filter((f) => {
      const text = readFileSync(f, 'utf8');
      return (
        /export\s*\*\s*(as\s+\w+\s*)?from\s*['"][^'"]*\/credentials['"]/.test(text) ||
        new RegExp(`export\\s*\\{[^}]*\\b${NAME}\\b[^}]*\\}\\s*from`).test(text)
      );
    });
    expect(reexports.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
