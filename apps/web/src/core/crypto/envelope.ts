// Envelope encryption for stored credentials (ADR 0002). Each record gets a random data key (DEK) that encrypts the
// secret with AES-256-GCM; the DEK is wrapped by a server key (KEK) from a ring, so the ring can rotate by re-wrapping
// DEKs alone. No error from here carries a secret or key material, and none keeps a `cause`.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createSecretKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from 'node:crypto';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const BASE64_KEY = /^[A-Za-z0-9+/]{43}=?$/;

export type EnvelopeErrorCode = 'bad_key_ring' | 'unknown_key' | 'decrypt_failed' | 'bad_input';

export class EnvelopeError extends Error {
  readonly code: EnvelopeErrorCode;

  constructor(code: EnvelopeErrorCode, message: string) {
    super(message);
    this.name = 'EnvelopeError';
    this.code = code;
  }
}

/** The record a secret belongs to. A sealed secret opens only under the context it was sealed with. */
export interface SealContext {
  credentialId: string;
  userId: string;
  provider: string;
}

/** What is stored per record. `ciphertext` and `wrappedDek` end with their GCM tags. */
export interface SealedSecret {
  ciphertext: Buffer;
  nonce: Buffer;
  wrappedDek: Buffer;
  dekNonce: Buffer;
  kekId: string;
  fingerprint: string;
}

interface Kek {
  wrap: KeyObject;
  fingerprint: KeyObject;
}

/** Key bytes live in KeyObjects behind a private field, so printing or serialising a ring shows only the ids. */
export class KeyRing {
  readonly #keys: ReadonlyMap<string, Kek>;
  readonly activeId: string;
  readonly keyIds: readonly string[];

  constructor(activeId: string, keys: ReadonlyMap<string, Kek>) {
    this.#keys = keys;
    this.activeId = activeId;
    this.keyIds = [...keys.keys()];
  }

  key(id: string): Kek {
    const kek = this.#keys.get(id);
    if (kek) return kek;
    // The id comes from a stored row; echo it only when it cannot be anything but an id.
    const shown = KEY_ID.test(id) ? ` "${id}"` : '';
    throw new EnvelopeError('unknown_key', `Key${shown} is not in the key ring`);
  }
}

function badRing(entry: number, problem: string): EnvelopeError {
  return new EnvelopeError('bad_key_ring', `Key ring entry ${entry}: ${problem}`);
}

/**
 * Parses `id:base64key,id:base64key`; the first entry is active. Returns null when nothing is configured and throws
 * on anything malformed. Messages name the entry by position only, because a mistyped entry may hold the key anywhere.
 */
export function parseKeyRing(spec: string | undefined): KeyRing | null {
  if (!spec?.trim()) return null;
  const keys = new Map<string, Kek>();
  for (const [index, entry] of spec.split(',').entries()) {
    const at = index + 1;
    const [id, encoded, ...rest] = entry.trim().split(':');
    if (!id || !encoded || rest.length > 0) throw badRing(at, 'expected id:base64key');
    if (!KEY_ID.test(id)) throw badRing(at, 'the id may use letters, digits, _ and - (at most 32)');
    if (!BASE64_KEY.test(encoded)) throw badRing(at, 'the key must be 32 bytes in base64');
    if (keys.has(id)) throw badRing(at, 'duplicate id');
    const bytes = Buffer.from(encoded, 'base64');
    const derived = Buffer.from(
      hkdfSync('sha256', bytes, Buffer.alloc(0), 'quire:credential-fingerprint:v1', KEY_BYTES),
    );
    keys.set(id, { wrap: createSecretKey(bytes), fingerprint: createSecretKey(derived) });
    bytes.fill(0);
    derived.fill(0);
  }
  const [activeId] = keys.keys();
  return new KeyRing(activeId as string, keys);
}

// The parts are joined with "|", so none may contain it: otherwise two records could share one AAD.
function aad(...parts: string[]): Buffer {
  if (parts.some((part) => !part || part.includes('|'))) {
    throw new EnvelopeError('bad_input', 'Context values must be non-empty and free of "|"');
  }
  return Buffer.from(parts.join('|'), 'utf8');
}

const payloadAad = (c: SealContext) => aad(c.credentialId, c.userId, c.provider);
const dekAad = (kekId: string, c: SealContext) => aad(kekId, c.credentialId);

function encrypt(key: KeyObject | Buffer, data: Buffer, boundTo: Buffer) {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(boundTo);
  const box = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  return { nonce, box };
}

function decrypt(key: KeyObject | Buffer, nonce: Buffer, box: Buffer, boundTo: Buffer): Buffer {
  const failed = () => new EnvelopeError('decrypt_failed', 'Stored secret could not be authenticated');
  if (nonce.length !== NONCE_BYTES || box.length < TAG_BYTES) throw failed();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(boundTo);
    decipher.setAuthTag(box.subarray(box.length - TAG_BYTES));
    return Buffer.concat([decipher.update(box.subarray(0, box.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw failed();
  }
}

/**
 * Keyed digest of a secret, to spot duplicates without storing it. It depends on the KEK, so compare only values made
 * under the same key id (`rewrap` moves a record's fingerprint along with it).
 */
export function fingerprint(ring: KeyRing, secret: string, kekId = ring.activeId): string {
  return createHmac('sha256', ring.key(kekId).fingerprint).update(secret, 'utf8').digest('hex').slice(0, 16);
}

export function seal(ring: KeyRing, secret: string, context: SealContext): SealedSecret {
  if (!secret) throw new EnvelopeError('bad_input', 'Cannot seal an empty secret');
  const kekId = ring.activeId;
  const boundTo = payloadAad(context);
  const dek = randomBytes(KEY_BYTES);
  const plain = Buffer.from(secret, 'utf8');
  try {
    const payload = encrypt(dek, plain, boundTo);
    const wrapped = encrypt(ring.key(kekId).wrap, dek, dekAad(kekId, context));
    return {
      ciphertext: payload.box,
      nonce: payload.nonce,
      wrappedDek: wrapped.box,
      dekNonce: wrapped.nonce,
      kekId,
      fingerprint: fingerprint(ring, secret),
    };
  } finally {
    dek.fill(0);
    plain.fill(0);
  }
}

function unwrapDek(ring: KeyRing, sealed: SealedSecret, context: SealContext): Buffer {
  return decrypt(
    ring.key(sealed.kekId).wrap,
    sealed.dekNonce,
    sealed.wrappedDek,
    dekAad(sealed.kekId, context),
  );
}

export function open(ring: KeyRing, sealed: SealedSecret, context: SealContext): string {
  const dek = unwrapDek(ring, sealed, context);
  try {
    const plain = decrypt(dek, sealed.nonce, sealed.ciphertext, payloadAad(context));
    const secret = plain.toString('utf8');
    plain.fill(0);
    return secret;
  } finally {
    dek.fill(0);
  }
}

/**
 * Moves a record to the active KEK: the DEK is wrapped again and the payload is left as it is. The secret is opened in
 * memory to authenticate the record and to recompute the fingerprint under the new key. A record already on the active
 * key comes back unchanged.
 */
export function rewrap(ring: KeyRing, sealed: SealedSecret, context: SealContext): SealedSecret {
  if (sealed.kekId === ring.activeId) return sealed;
  const nextFingerprint = fingerprint(ring, open(ring, sealed, context));
  const kekId = ring.activeId;
  const dek = unwrapDek(ring, sealed, context);
  try {
    const wrapped = encrypt(ring.key(kekId).wrap, dek, dekAad(kekId, context));
    return {
      ...sealed,
      wrappedDek: wrapped.box,
      dekNonce: wrapped.nonce,
      kekId,
      fingerprint: nextFingerprint,
    };
  } finally {
    dek.fill(0);
  }
}

const REDACTED = '[redacted]';
// Shorter "secrets" would blank out ordinary words; real keys and tokens are far longer.
const MIN_SECRET_LENGTH = 6;
const KEY_SHAPES: readonly RegExp[] = [
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35}/g,
  // The key of a key ring entry (`id:key`), padded or not, whatever comes before the id; then a bare padded 32-byte
  // base64 value.
  /(?<=[A-Za-z0-9_-]:)[A-Za-z0-9+/]{43}(?![A-Za-z0-9+/])=?/g,
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{43}=(?!=)/g,
];

function encodings(secret: string): string[] {
  const bytes = Buffer.from(secret, 'utf8');
  return [
    secret,
    bytes.toString('base64'),
    bytes.toString('base64url'),
    bytes.toString('hex'),
    ...uriEncoded(secret),
  ];
}

// encodeURIComponent throws on a lone surrogate; redacting must never throw.
function uriEncoded(secret: string): string[] {
  try {
    return [encodeURIComponent(secret)];
  } catch {
    return [];
  }
}

/**
 * Strips the given secrets (also base64, hex and URL encoded) and anything shaped like a provider key, bearer token or
 * key ring entry. The shapes are a safety net: always pass the secrets that are in hand.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  const exact = secrets
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .flatMap(encodings)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of exact) out = out.replaceAll(value, REDACTED);
  for (const shape of KEY_SHAPES) out = out.replace(shape, REDACTED);
  return out;
}

/**
 * A copy of a thrown value that is safe to log or rethrow: name, message and stack, redacted. The cause and any other
 * property are dropped, because SDK errors keep request headers there.
 */
export function redactError(error: unknown, secrets: readonly string[] = []): Error {
  const source = error instanceof Error ? error : null;
  const clean = new Error(redact(source ? source.message : String(error), secrets));
  if (source) {
    clean.name = redact(source.name, secrets);
    if (source.stack) clean.stack = redact(source.stack, secrets);
  }
  return clean;
}
