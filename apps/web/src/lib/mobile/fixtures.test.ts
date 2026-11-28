// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { buildFixtures, FIXTURES_DIR, INDEX_NAME, SPEC_PATH } from './fixtures';
import { PUSH_TYPES, PushPayload, pushFixtureName, pushFixtures } from './push/events';
import { API_VERSION, ChatStreamEvent, ERROR_CODES, ErrorEnvelope } from './schema';

const specText = readFileSync(SPEC_PATH, 'utf8');
const built = buildFixtures(specText);
const dir = fileURLToPath(new URL(`../../../../../${FIXTURES_DIR}/`, import.meta.url));

describe('mobile contract fixtures', () => {
  it('generates fixtures for every endpoint, the error envelope and both chat streams', () => {
    const names = [...built.keys()];
    expect(names).toContain('getMe.200.json');
    expect(names).toContain('pairDevice.request.json');
    expect(names).toContain('error.unauthorized.json');
    expect(names).toContain('postMessage.200.normal.ndjson');
    expect(names).toContain('postMessage.200.error-mid-stream.ndjson');
    expect(names).toContain('postMessage.200.error-budget.ndjson');
    expect(names).toContain('postMessage.200.markdown.ndjson');
    for (const n of [
      'putPushRegistration.request.json',
      'putPushRegistration.200.json',
      'getPushRegistration.200.json',
      'sendTestPush.200.json',
      'error.push_unavailable.json',
    ])
      expect(names).toContain(n);
  });

  it('has one push payload fixture per push type, generated from the events.ts builders', () => {
    const push = [...built].filter(([n]) => n.startsWith('push.'));
    expect(push.map(([n]) => n).sort()).toEqual(PUSH_TYPES.map(pushFixtureName).sort());
    for (const [name, c] of push) {
      expect(PushPayload.safeParse(JSON.parse(c)).success, name).toBe(true);
      expect(c).toBe(`${JSON.stringify(pushFixtures().get(name), null, 2)}\n`);
    }
  });

  it('committed fixtures are up to date (run `pnpm --filter web mobile:fixtures`)', () => {
    for (const [name, content] of built) {
      expect(existsSync(`${dir}${name}`), `${name} is missing`).toBe(true);
      expect(readFileSync(`${dir}${name}`, 'utf8'), `${name} is stale`).toBe(content);
    }
    const onDisk = readdirSync(dir).filter((f) => f.endsWith('.json') || f.endsWith('.ndjson'));
    expect(onDisk.sort()).toEqual([...built.keys()].sort());
  });

  it('error fixtures parse as the error envelope', () => {
    const errs = [...built].filter(([n]) => n.startsWith('error.'));
    expect(errs.map(([n]) => n).sort()).toEqual(ERROR_CODES.map((c) => `error.${c}.json`).sort());
    for (const [, c] of errs) expect(ErrorEnvelope.safeParse(JSON.parse(c)).success).toBe(true);
  });

  it('chat fixtures are NDJSON of ChatStreamEvents; normal ends in done, the failure in error', () => {
    const parse = (n: string) =>
      (built.get(n) as string)
        .split('\n')
        .filter(Boolean)
        .map((l) => ChatStreamEvent.parse(JSON.parse(l)));
    const normal = parse('postMessage.200.normal.ndjson');
    expect(normal[0]?.type).toBe('user');
    expect(normal.at(-1)?.type).toBe('done');
    const failed = parse('postMessage.200.error-mid-stream.ndjson');
    expect(failed.some((e) => e.type === 'delta')).toBe(true);
    expect(failed.at(-1)?.type).toBe('error');

    const budget = parse('postMessage.200.error-budget.ndjson');
    expect(budget.some((e) => e.type === 'delta')).toBe(false);
    expect(budget.at(-1)).toMatchObject({ type: 'error', code: 'rate_limited', kind: 'budget' });

    const md = parse('postMessage.200.markdown.ndjson');
    const deltas = md.flatMap((e) => (e.type === 'delta' ? [e.text] : []));
    const done = md.at(-1);
    expect(deltas.length).toBe(2);
    expect(done?.type === 'done' ? done.message.content : null).toBe(deltas.join(''));
  });
});

describe('INDEX.json', () => {
  const sha256 = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
  const text = built.get(INDEX_NAME) as string;
  const index = JSON.parse(text) as {
    contractVersion: string;
    files: Record<string, string>;
    generatedFrom: string;
  };
  const fixtureNames = [...built.keys()].filter((n) => n !== INDEX_NAME).sort();

  it('is generated', () => {
    expect(text).toBeDefined();
  });

  it('records the contract version, equal to API_VERSION and info.version', () => {
    expect(index.contractVersion).toBe(API_VERSION);
    expect(index.contractVersion).toBe(String(parse(specText).info.version));
  });

  it('hashes the raw bytes of the spec', () => {
    expect(index.generatedFrom).toBe(sha256(readFileSync(SPEC_PATH)));
  });

  it('lists every fixture, sorted, with the hash of the bytes on disk', () => {
    expect(Object.keys(index.files)).toEqual(fixtureNames);
    for (const [name, hash] of Object.entries(index.files)) {
      expect(sha256(readFileSync(`${dir}${name}`)), name).toBe(hash);
    }
  });

  it('is deterministic LF JSON with the keys in a fixed order', () => {
    expect(buildFixtures(specText).get(INDEX_NAME)).toBe(text);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('\r');
    expect(Object.keys(index)).toEqual(['contractVersion', 'files', 'generatedFrom']);
  });
});
