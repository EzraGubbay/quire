// The detailed log of internal errors, for whoever runs Quire. A client only ever gets the returned reference; the full
// entry goes to $LOG_DIR/errors.jsonl (one JSON object per line), which outlives the container and is never served.
// The console gets no content, because deploy.yml prints the container's console publicly when a deploy fails.
// Without LOG_DIR (local development, tests) the full error goes to the console instead.
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

export interface ErrorContext {
  /** The part of Quire that failed, e.g. "mcp research". */
  where: string;
  /** The tool or operation. */
  tool: string;
  /** What it was called with. */
  args?: unknown;
}

export const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** errors.jsonl.1 (newest) to .3, next to the current file. */
const OLD_FILES = 3;
const MAX_TEXT = 2000;
const MAX_ITEMS = 50;
const MAX_DEPTH = 6;

// Copied by name, so an error object that carries a request, headers or a client never lands in the log.
const FIELDS = [
  'code',
  'errno',
  'syscall',
  'path',
  'address',
  'port',
  'status',
  'severity',
  'detail',
  'hint',
  'position',
  'where',
  'schema_name',
  'table_name',
  'column_name',
  'data_type_name',
  'constraint_name',
  'routine',
  'query',
  'params',
] as const;

const SECRETS: [RegExp, string][] = [
  [/\bBearer\s+[^\s"\\]+/gi, 'Bearer [removed]'],
  [/\bqk_[\w-]+/g, '[removed]'],
  [/\bsk-[\w-]{16,}/g, '[removed]'],
  [/\bya29\.[\w.-]+/g, '[removed]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[removed]'],
  [/(upload-links\/)[\w-]{43}/g, '$1[removed]'],
  // The whole user part of a URL: a token can stand there alone, and a password can contain "@" or "/".
  [/(:\/\/)(?:[^\s"\\/@:]*:[^\s"\\]*|[^\s"\\/]+)@/g, '$1[removed]@'],
  [
    /([?&#](?:amp;)?(?:[\w.-]*(?:token|jwt|secret|password|passwd|passphrase|pwd|auth|credential|signature|sig|key|code)|x-amz-[\w-]+)=)[^&\s"\\]+/gi,
    '$1[removed]',
  ],
  [/(\bAuthorization["']?\s*[:=]\s*["']?\w+\s+)[^\s"'\\]+/gi, '$1[removed]'],
  [
    /("[\w-]*(?:token|secret|password|passphrase|api_?key|private_?key)\\?"\s*:\s*\\?")[^"\\]+/gi,
    '$1[removed]',
  ],
];
/** The start of a credential whose pattern also needs its end, so a cut one is not recognised. */
const UNFINISHED = /eyJ|:\/\/|upload-links\/|\bsk-/;
/** The patterns only ever see this much of a value: their cost grows with the square of its length. */
const MAX_SCAN = 4 * MAX_TEXT;

function clean(value: string): string {
  // Shorten to the final length last: a secret cut in half would no longer match.
  const s = SECRETS.reduce((t, [re, to]) => t.replace(re, to), value.slice(0, MAX_SCAN));
  if (value.length <= MAX_SCAN && s.length <= MAX_TEXT) return s;
  // The cut at MAX_SCAN can leave half a credential in the last unbroken run of characters.
  let run = s.length;
  if (value.length > MAX_SCAN) while (run > 0 && !/[\s"\\]/.test(s.charAt(run - 1))) run--;
  const unfinished = s.slice(run).search(UNFINISHED);
  const end = Math.min(MAX_TEXT, unfinished < 0 ? s.length : run + unfinished);
  return `${s.slice(0, end)}… [shortened from ${value.length} characters]`;
}

function plain(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return clean(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value instanceof URL) return clean(String(value));
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (ArrayBuffer.isView(value)) return `[${value.byteLength} bytes]`;
  if (depth >= MAX_DEPTH) return '[nested]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => plain(v, depth + 1));
    return value.length > MAX_ITEMS ? [...items, `[${value.length - MAX_ITEMS} more]`] : items;
  }
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, MAX_ITEMS)
      .map(([k, v]) => [k, plain(v, depth + 1)]),
  );
}

function describeError(err: unknown, depth = 0): Record<string, unknown> {
  if (!(err instanceof Error)) return { message: plain(err) ?? 'undefined' };
  const fields = err as unknown as Record<string, unknown>;
  return {
    name: err.name,
    message: clean(err.message),
    ...Object.fromEntries(
      FIELDS.filter((f) => fields[f] !== undefined).map((f) => [f, plain(fields[f])] as const),
    ),
    // Frames only: the first lines repeat the message, which can hold a whole note.
    stack: (err.stack ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('at ')),
    ...(err.cause !== undefined && depth < MAX_DEPTH ? { cause: describeError(err.cause, depth + 1) } : {}),
  };
}

/** Error names and codes down the cause chain, e.g. "Error < PostgresError 22P02": safe to print anywhere. */
function outline(err: unknown): string {
  const parts: string[] = [];
  for (let e = err, i = 0; e instanceof Error && i < MAX_DEPTH; e = e.cause, i++) {
    const code = (e as { code?: unknown }).code;
    parts.push(typeof code === 'string' && /^\w{1,40}$/.test(code) ? `${e.name} ${code}` : e.name);
  }
  return parts.join(' < ') || typeof err;
}

function append(dir: string, line: string): void {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'errors.jsonl');
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size > 0 && size + line.length > MAX_LOG_BYTES) {
    for (let i = OLD_FILES - 1; i >= 1; i--) {
      if (statSync(`${file}.${i}`, { throwIfNoEntry: false })) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    }
    renameSync(file, `${file}.1`);
  }
  appendFileSync(file, line, { mode: 0o600 });
}

/** Text for a client about an error that is in the log under `ref`. */
export const withReference = (text: string, ref: string): string =>
  `${text} If it keeps happening, report this code: ${ref}`;

/** Logs an internal error in full and returns the short reference to show the client. Never throws. */
export function reportError(err: unknown, ctx: ErrorContext): string {
  const ref = randomBytes(4).toString('hex');
  const line = `[error ${ref}] ${ctx.where} ${ctx.tool}: ${outline(err)}`;
  const dir = process.env.LOG_DIR;
  if (!dir) {
    console.error(line, err);
    return ref;
  }
  try {
    const entry = {
      time: new Date().toISOString(),
      ref,
      where: ctx.where,
      tool: ctx.tool,
      args: plain(ctx.args),
      error: describeError(err),
    };
    append(dir, `${JSON.stringify(entry)}\n`);
    console.error(line);
  } catch (e) {
    console.error(`${line} (not written to the error log: ${outline(e)})`);
  }
  return ref;
}
