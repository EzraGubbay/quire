import { readFile } from 'node:fs/promises';
import type { SpooledFile } from '@/core/intake/ingest';
import { DECK_EXT, MAX_UPLOAD_BYTES } from '@/core/intake/limits';
import { discardSpool, spoolBody } from '@/lib/upload-spool';

/** Intake size rules live in core/intake/limits; re-exported so existing importers keep working. */
export { DECK_EXT, MAX_MARKDOWN_UPLOAD_BYTES, MAX_UPLOAD_BYTES } from '@/core/intake/limits';

export const json = (body: Record<string, unknown>, status = 200) => Response.json(body, { status });

/** Pulls the single `file` field out of a multipart body and validates it. */
export async function readUploadFile(req: Request): Promise<{ file: File; form: FormData } | Response> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: 'Could not read the upload.' }, 400);
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return json({ error: 'Choose a file.' }, 400);
  if (!DECK_EXT.test(file.name))
    return json({ error: 'Only PDF, PPTX, KEY or ODP files are accepted.' }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return json({ error: `${file.name} is larger than 100 MB.` }, 413);
  return { file, form };
}

export interface DeckUpload {
  name: string;
  folderId: string;
  title: string;
  /** The body spooled to disk (raw-body uploads); null for the legacy multipart branch. */
  spool: SpooledFile | null;
  /** The file bytes. Reads the spool file, or the multipart file. */
  bytes: () => Promise<Uint8Array>;
}

/**
 * The file as ingest takes it. A spooled non-PDF deck is handed over as the spool file (renamed into storage and
 * streamed to conversion, never read into memory); PDFs need their bytes for parsing, so they are read.
 */
export async function deckFile(
  read: DeckUpload,
  title?: string,
): Promise<
  { kind: 'deck'; fileName: string; title?: string } & ({ data: Uint8Array } | { spool: SpooledFile })
> {
  const base = { kind: 'deck' as const, fileName: read.name, ...(title ? { title } : {}) };
  if (read.spool && !/\.pdf$/i.test(read.name)) return { ...base, spool: read.spool };
  return { ...base, data: await read.bytes() };
}

const header = (req: Request, name: string): string | null => {
  const v = req.headers.get(name);
  return v === null ? null : decodeURIComponent(v);
};

/**
 * Reads a deck upload. The wire format is a raw body (`xhr.send(file)`) with the file name, folder and title in
 * `x-upload-name`, `x-upload-folder` and `x-upload-title` (each encodeURIComponent'd), so the body can be streamed
 * to disk instead of parsed in memory. Everything that can be rejected from headers is, before the body is read.
 * Callers must `discardSpool(result.spool)` in a `finally`.
 */
export async function readDeckUpload(req: Request): Promise<DeckUpload | Response> {
  // legacy multipart: remove after one release (a tab left open across the deploy still posts FormData)
  if ((req.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    // The proxy no longer caps this path, and req.formData() buffers the whole body: refuse an oversized declared
    // length before reading (1 MB slack for the multipart framing and the other fields).
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > MAX_UPLOAD_BYTES + 1024 * 1024)
      return json({ error: 'The file is larger than 100 MB.' }, 413);
    const read = await readUploadFile(req);
    if (read instanceof Response) return read;
    const { file, form } = read;
    return {
      name: file.name,
      folderId: String(form.get('folderId') ?? ''),
      title: String(form.get('title') ?? '').trim(),
      spool: null,
      bytes: async () => new Uint8Array(await file.arrayBuffer()),
    };
  }
  let name: string | null;
  let folderId: string | null;
  let title: string | null;
  try {
    name = header(req, 'x-upload-name');
    folderId = header(req, 'x-upload-folder');
    title = header(req, 'x-upload-title');
  } catch {
    return json({ error: 'Could not read the upload.' }, 400);
  }
  const declared = req.headers.get('content-length');
  if (!name || declared === '0') return json({ error: 'Choose a file.' }, 400);
  if (!DECK_EXT.test(name)) return json({ error: 'Only PDF, PPTX, KEY or ODP files are accepted.' }, 400);
  const tooLarge = () => json({ error: `${name} is larger than 100 MB.` }, 413);
  if (declared !== null && Number(declared) > MAX_UPLOAD_BYTES) return tooLarge();
  const spooled = await spoolBody(req.body, MAX_UPLOAD_BYTES);
  if (!spooled.ok) {
    return spooled.reason === 'too-large' ? tooLarge() : json({ error: 'Could not read the upload.' }, 400);
  }
  const spool = spooled.file;
  if (spool.size === 0) {
    await discardSpool(spool);
    return json({ error: 'Choose a file.' }, 400);
  }
  return {
    name,
    folderId: folderId ?? '',
    title: (title ?? '').trim(),
    spool,
    // A Buffer is a Uint8Array: return it as is rather than copying the whole file again.
    bytes: async () => readFile(spool.path),
  };
}
