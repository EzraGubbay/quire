import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  EnvelopeError,
  fingerprint,
  type KeyRing,
  open,
  parseKeyRing,
  redact,
  redactError,
  rewrap,
  type SealedSecret,
  seal,
} from './envelope';

const K1 = randomBytes(32).toString('base64');
const K2 = randomBytes(32).toString('base64');
const SECRET = 'sk-test-synthetic-0123456789abcdefWXYZ';
const CTX = { credentialId: 'cred-1', userId: 'user-1', provider: 'openai' };

function ring(spec = `k1:${K1}`): KeyRing {
  const parsed = parseKeyRing(spec);
  if (!parsed) throw new Error('expected a ring');
  return parsed;
}

function flip(buf: Buffer, at = 0): Buffer {
  const copy = Buffer.from(buf);
  const i = at < 0 ? copy.length + at : at;
  copy.writeUInt8(copy.readUInt8(i) ^ 1, i);
  return copy;
}

function caught(fn: () => unknown): EnvelopeError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(EnvelopeError);
    return err as EnvelopeError;
  }
  throw new Error('expected a throw');
}

/** Everything an error can show in a log must be free of the given strings. */
function expectClean(err: Error, ...forbidden: string[]) {
  const shown = `${err.message}\n${err.stack}\n${inspect(err, { depth: 5 })}\n${JSON.stringify(err)}`;
  for (const value of forbidden) expect(shown).not.toContain(value);
  expect(err.cause).toBeUndefined();
}

describe('parseKeyRing', () => {
  it('returns null when no ring is configured', () => {
    expect(parseKeyRing(undefined)).toBeNull();
    expect(parseKeyRing('')).toBeNull();
    expect(parseKeyRing('  ')).toBeNull();
  });

  it('makes the first entry active and keeps the order', () => {
    const r = ring(` k2:${K2} , k1:${K1} `);
    expect(r.activeId).toBe('k2');
    expect(r.keyIds).toEqual(['k2', 'k1']);
  });

  it('accepts unpadded base64', () => {
    expect(ring(`k1:${K1.replace(/=+$/, '')}`).activeId).toBe('k1');
  });

  it.each([
    ['no id', K1],
    ['empty id', `:${K1}`],
    ['bad id characters', `k 1:${K1}`],
    ['id with a delimiter', `k|1:${K1}`],
    ['no key', 'k1:'],
    ['short key', `k1:${randomBytes(16).toString('base64')}`],
    ['long key', `k1:${randomBytes(48).toString('base64')}`],
    ['not base64', `k1:${'!'.repeat(44)}`],
    ['trailing comma', `k1:${K1},`],
    ['duplicate id', `k1:${K1},k1:${K2}`],
    ['swapped id and key', `${K1}:k1`],
  ])('rejects a ring with %s without echoing it', (_name, spec) => {
    const err = caught(() => parseKeyRing(spec));
    expect(err.code).toBe('bad_key_ring');
    expectClean(err, K1.slice(0, 20), K2.slice(0, 20));
  });

  it('does not expose key bytes when printed', () => {
    const r = ring();
    const shown = `${inspect(r, { depth: 10, showHidden: true })}${JSON.stringify(r)}${String(r)}`;
    const raw = Buffer.from(K1, 'base64');
    expect(shown).not.toContain(K1.slice(0, 20));
    expect(shown).not.toContain(raw.toString('hex').slice(0, 20));
    expect(shown).not.toContain(Array.from(raw.subarray(0, 8)).join(', '));
  });
});

describe('seal and open', () => {
  it('round-trips a secret', () => {
    const sealed = seal(ring(), SECRET, CTX);
    expect(sealed.kekId).toBe('k1');
    expect(sealed.nonce).toHaveLength(12);
    expect(sealed.dekNonce).toHaveLength(12);
    expect(sealed.wrappedDek).toHaveLength(32 + 16);
    expect(open(ring(), sealed, CTX)).toBe(SECRET);
  });

  it('round-trips non-ASCII text', () => {
    const secret = 'pässword-\u{1F511}';
    expect(open(ring(), seal(ring(), secret, CTX), CTX)).toBe(secret);
  });

  it('never stores the plaintext', () => {
    const sealed = seal(ring(), SECRET, CTX);
    for (const value of Object.values(sealed)) {
      expect(Buffer.from(value).includes(SECRET.slice(0, 12))).toBe(false);
    }
  });

  it('uses a fresh data key and nonces on every seal', () => {
    const a = seal(ring(), SECRET, CTX);
    const b = seal(ring(), SECRET, CTX);
    expect(a.ciphertext).not.toEqual(b.ciphertext);
    expect(a.nonce).not.toEqual(b.nonce);
    expect(a.wrappedDek).not.toEqual(b.wrappedDek);
    expect(a.dekNonce).not.toEqual(b.dekNonce);
    expect(a.fingerprint).toBe(b.fingerprint);
  });

  const tampered: [string, (s: SealedSecret) => Partial<SealedSecret>][] = [
    ['ciphertext', (s) => ({ ciphertext: flip(s.ciphertext) })],
    ['payload tag', (s) => ({ ciphertext: flip(s.ciphertext, -1) })],
    ['truncated tag', (s) => ({ ciphertext: s.ciphertext.subarray(0, -4) })],
    ['empty ciphertext', () => ({ ciphertext: Buffer.alloc(0) })],
    ['nonce', (s) => ({ nonce: flip(s.nonce) })],
    ['short nonce', (s) => ({ nonce: s.nonce.subarray(0, 8) })],
    ['wrapped DEK', (s) => ({ wrappedDek: flip(s.wrappedDek) })],
    ['DEK tag', (s) => ({ wrappedDek: flip(s.wrappedDek, -1) })],
    ['truncated DEK', (s) => ({ wrappedDek: s.wrappedDek.subarray(0, 20) })],
    ['DEK nonce', (s) => ({ dekNonce: flip(s.dekNonce) })],
  ];

  it.each(tampered)('rejects a tampered %s', (_name, change) => {
    const sealed = seal(ring(), SECRET, CTX);
    const err = caught(() => open(ring(), { ...sealed, ...change(sealed) }, CTX));
    expect(err.code).toBe('decrypt_failed');
    expectClean(err, SECRET, K1);
  });

  it.each([
    ['credential id', { ...CTX, credentialId: 'cred-2' }],
    ['user id', { ...CTX, userId: 'user-2' }],
    ['provider', { ...CTX, provider: 'anthropic' }],
  ])('rejects a wrong %s in the context', (_name, other) => {
    const err = caught(() => open(ring(), seal(ring(), SECRET, CTX), other));
    expect(err.code).toBe('decrypt_failed');
    expectClean(err, SECRET, K1);
  });

  it('rejects the right key id with the wrong key', () => {
    const sealed = seal(ring(), SECRET, CTX);
    expect(caught(() => open(ring(`k1:${K2}`), sealed, CTX)).code).toBe('decrypt_failed');
  });

  it('rejects a relabelled key id', () => {
    const both = ring(`k1:${K1},k2:${K1}`);
    const sealed = seal(both, SECRET, CTX);
    expect(caught(() => open(both, { ...sealed, kekId: 'k2' }, CTX)).code).toBe('decrypt_failed');
  });

  it('reports an unknown key id', () => {
    const sealed = seal(ring(), SECRET, CTX);
    const err = caught(() => open(ring(`k2:${K2}`), sealed, CTX));
    expect(err.code).toBe('unknown_key');
    expect(err.message).toContain('k1');
    expectClean(err, SECRET, K1, K2);
  });

  it('does not echo a key id that is not id-shaped', () => {
    const sealed = seal(ring(), SECRET, CTX);
    const err = caught(() => open(ring(), { ...sealed, kekId: K2 }, CTX));
    expect(err.code).toBe('unknown_key');
    expectClean(err, K2);
  });

  it.each([
    ['empty secret', '', CTX],
    ['empty credential id', SECRET, { ...CTX, credentialId: '' }],
    ['delimiter in user id', SECRET, { ...CTX, userId: 'user|1' }],
  ])('refuses to seal with an %s', (_name, secret, context) => {
    const err = caught(() => seal(ring(), secret, context));
    expect(err.code).toBe('bad_input');
    expectClean(err, SECRET);
  });
});

describe('rotation', () => {
  const old = () => ring(`k1:${K1}`);
  const rotating = () => ring(`k2:${K2},k1:${K1}`);
  const rotated = () => ring(`k2:${K2}`);

  it('still opens old records while the old key is in the ring', () => {
    expect(open(rotating(), seal(old(), SECRET, CTX), CTX)).toBe(SECRET);
  });

  it('rewraps to the active key without re-encrypting the payload', () => {
    const before = seal(old(), SECRET, CTX);
    const after = rewrap(rotating(), before, CTX);
    expect(after.kekId).toBe('k2');
    expect(after.ciphertext).toEqual(before.ciphertext);
    expect(after.nonce).toEqual(before.nonce);
    expect(after.wrappedDek).not.toEqual(before.wrappedDek);
    expect(open(rotated(), after, CTX)).toBe(SECRET);
  });

  it('moves the fingerprint to the active key', () => {
    const after = rewrap(rotating(), seal(old(), SECRET, CTX), CTX);
    expect(after.fingerprint).toBe(fingerprint(rotated(), SECRET));
  });

  it('is idempotent', () => {
    const once = rewrap(rotating(), seal(old(), SECRET, CTX), CTX);
    expect(rewrap(rotating(), once, CTX)).toEqual(once);
  });

  it('refuses to rewrap a record it cannot authenticate', () => {
    const before = seal(old(), SECRET, CTX);
    const bad = { ...before, ciphertext: flip(before.ciphertext) };
    expect(caught(() => rewrap(rotating(), bad, CTX)).code).toBe('decrypt_failed');
    expect(caught(() => rewrap(rotated(), before, CTX)).code).toBe('unknown_key');
  });
});

describe('fingerprint', () => {
  it('is 16 hex characters, stable per secret and key', () => {
    const fp = fingerprint(ring(), SECRET);
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprint(ring(), SECRET)).toBe(fp);
    expect(fingerprint(ring(), `${SECRET}x`)).not.toBe(fp);
    expect(fingerprint(ring(`k1:${K2}`), SECRET)).not.toBe(fp);
  });

  it('can be computed under an older key of the ring', () => {
    const r = ring(`k2:${K2},k1:${K1}`);
    expect(fingerprint(r, SECRET, 'k1')).toBe(fingerprint(ring(), SECRET));
    expect(caught(() => fingerprint(r, SECRET, 'k9')).code).toBe('unknown_key');
  });
});

describe('redact', () => {
  it('removes the exact secrets it is given, also when encoded', () => {
    const secret = 'plain custom token +/?';
    const forms = [
      secret,
      Buffer.from(secret).toString('base64'),
      Buffer.from(secret).toString('base64url'),
      Buffer.from(secret).toString('hex'),
      encodeURIComponent(secret),
    ];
    const out = redact(`a ${forms.join(' b ')} c`, [secret]);
    for (const form of forms) expect(out).not.toContain(form);
    expect(out).toContain('[redacted]');
  });

  it('removes a long secret before a shorter one inside it', () => {
    expect(redact('token abcdef-123456', ['abcdef', 'abcdef-123456'])).toBe('token [redacted]');
  });

  it('ignores empty and tiny secrets', () => {
    expect(redact('a normal line', ['', 'a'])).toBe('a normal line');
  });

  it.each([
    ['OpenAI key', 'sk-proj-AbC123_def-456ghiJKL789'],
    ['Anthropic token', 'sk-ant-oat01-AbC123_def-456ghiJKL789'],
    ['Google key', `AIza${'b'.repeat(35)}`],
    ['32-byte base64 key', K1],
  ])('removes an unlisted %s', (_name, key) => {
    expect(redact(`request failed: ${key} rejected`)).toBe('request failed: [redacted] rejected');
  });

  it('removes bearer tokens and key ring entries', () => {
    expect(redact('Authorization: Bearer abc.DEF-123_456~xyz')).toBe('Authorization: Bearer [redacted]');
    const out = redact(`bad ring k2:${K2.replace(/=+$/, '')},k1:${K1}`);
    expect(out).not.toContain(K1.slice(0, 20));
    expect(out).not.toContain(K2.slice(0, 20));
  });

  it('removes a key ring entry key whatever precedes its id', () => {
    const unpadded = K1.replace(/=+$/, '');
    const out = redact(`QUIRE_CREDENTIALS_KEYS_FROM_A_LONG_ENVIRONMENT_PREFIX_k1:${unpadded} end`);
    expect(out).not.toContain(unpadded.slice(0, 20));
  });

  it('does not throw on a secret with a lone surrogate', () => {
    const secret = 'abc\uD800def-token';
    expect(redact(`x ${secret} y`, [secret])).toBe('x [redacted] y');
  });

  it('leaves ordinary text, ids and content hashes alone', () => {
    const text = `task-list 3f2b8c1e-9a4d-4f6b-8e2a-1c5d7e9f0a3b sha ${'a1'.repeat(32)}`;
    expect(redact(text)).toBe(text);
  });
});

describe('redactError', () => {
  it('returns a new error without the secret, the cause or extra properties', () => {
    const original = Object.assign(new TypeError(`rejected key ${SECRET}`, { cause: new Error(SECRET) }), {
      headers: { authorization: `Bearer ${SECRET}` },
    });
    const clean = redactError(original, [SECRET]);
    expect(clean.name).toBe('TypeError');
    expect(clean.message).toBe('rejected key [redacted]');
    expect(clean.stack).toContain('envelope.test');
    expectClean(clean, SECRET);
  });

  it('accepts anything thrown', () => {
    expect(redactError(`boom ${SECRET}`, [SECRET]).message).toBe('boom [redacted]');
    expect(redactError({ key: SECRET }, [SECRET]).message).not.toContain(SECRET);
    expect(redactError(undefined).message).toBe('undefined');
  });
});
