// Garbage collection for the on-disk render caches under FILES_DIR: `<doc>.slides` (chat-synthesis page images) and
// `<doc>.mcp<N>-<fileSize>` (MCP page images). Pure over injected deps (Next-free, no fs): the job module supplies
// the real filesystem and database. Only directories whose names match CACHE_DIR_RE are ever candidates, only real
// directories (never symlinks), and nothing younger than the grace window, so an in-flight render is never touched.
export const CACHE_DIR_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(slides|mcp(\d+)-(\d+))$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const GC_GRACE_MS = 60 * 60_000;
export const GC_MAX_DIRS = 200;
export const GC_MAX_BYTES = 2 * 1024 ** 3;
const LOOKUP_CHUNK = 500;

export type GcReason = 'orphan' | 'old-version' | 'stale-size' | 'stale-stamp';
export type GcVerdict = 'keep' | GcReason;

export interface CacheDirEntry {
  name: string;
  /** A real directory: not a symlink and not a file. */
  real: boolean;
  mtimeMs: number;
}
export interface CacheDoc {
  projectId: string;
  fileSize: number | null;
}
export interface ClassifyContext {
  projectDir: string;
  now: number;
  currentMcpVersion: number;
  /** Expected stamp of a `.slides` dir for this document. */
  slidesStamp(doc: CacheDoc): string;
  /** The `.slides` dir's stamp file content (null when missing). Only read for `.slides` dirs. */
  stamp?: string | null;
}

export function classifyCacheDir(
  entry: CacheDirEntry,
  doc: CacheDoc | undefined,
  ctx: ClassifyContext,
): GcVerdict {
  const m = CACHE_DIR_RE.exec(entry.name);
  if (!m || !entry.real) return 'keep';
  if (ctx.now - entry.mtimeMs < GC_GRACE_MS) return 'keep';
  if (!doc || doc.projectId !== ctx.projectDir) return 'orphan';
  if (m[2] === 'slides') return (ctx.stamp ?? null) === ctx.slidesStamp(doc) ? 'keep' : 'stale-stamp';
  const version = Number(m[3]);
  if (version < ctx.currentMcpVersion) return 'old-version';
  if (version === ctx.currentMcpVersion && Number(m[4]) !== (doc.fileSize ?? 0)) return 'stale-size';
  return 'keep';
}

export interface GcDeps {
  /** UUID-named project directories directly under FILES_DIR (others are filtered out again here). */
  listProjectDirs(): Promise<string[]>;
  listEntries(projectDir: string): Promise<CacheDirEntry[]>;
  readStamp(rel: string): Promise<string | null>;
  lookupDocs(ids: string[]): Promise<Map<string, CacheDoc>>;
  dirBytes(rel: string): Promise<number>;
  removeDir(rel: string): Promise<void>;
  log(msg: string): void;
}
export interface GcOptions {
  now: number;
  signal: AbortSignal;
  maxDirs?: number;
  maxBytes?: number;
  currentMcpVersion: number;
  slidesStamp(doc: CacheDoc): string;
}
export interface GcResult {
  scanned: number;
  removed: number;
  bytesFreed: number;
  byReason: Record<GcReason, number>;
  capped: boolean;
}

export async function sweepRenderCaches(deps: GcDeps, opts: GcOptions): Promise<GcResult> {
  const maxDirs = opts.maxDirs ?? GC_MAX_DIRS;
  const maxBytes = opts.maxBytes ?? GC_MAX_BYTES;
  const result: GcResult = {
    scanned: 0,
    removed: 0,
    bytesFreed: 0,
    byReason: { orphan: 0, 'old-version': 0, 'stale-size': 0, 'stale-stamp': 0 },
    capped: false,
  };
  const aborted = () => {
    if (opts.signal.aborted) throw new Error('render cache gc aborted');
  };

  scan: for (const projectDir of (await deps.listProjectDirs()).filter((d) => UUID_RE.test(d))) {
    aborted();
    const candidates = (await deps.listEntries(projectDir)).filter(
      (e) => CACHE_DIR_RE.test(e.name) && e.real,
    );
    if (candidates.length === 0) continue;
    const ids = [
      ...new Set(candidates.map((e) => (CACHE_DIR_RE.exec(e.name) as RegExpExecArray)[1] as string)),
    ];
    const docs = new Map<string, CacheDoc>();
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
      for (const [id, doc] of await deps.lookupDocs(ids.slice(i, i + LOOKUP_CHUNK))) docs.set(id, doc);
    }
    for (const entry of candidates) {
      aborted();
      result.scanned++;
      const rel = `${projectDir}/${entry.name}`;
      const m = CACHE_DIR_RE.exec(entry.name) as RegExpExecArray;
      const stamp = m[2] === 'slides' ? await deps.readStamp(rel) : undefined;
      const verdict = classifyCacheDir(entry, docs.get(m[1] as string), {
        projectDir,
        now: opts.now,
        currentMcpVersion: opts.currentMcpVersion,
        slidesStamp: opts.slidesStamp,
        stamp,
      });
      if (verdict === 'keep') continue;
      if (result.removed >= maxDirs || result.bytesFreed >= maxBytes) {
        result.capped = true;
        break scan;
      }
      const bytes = await deps.dirBytes(rel);
      try {
        await deps.removeDir(rel);
      } catch (err) {
        deps.log(`[gc] render cache remove failed (${(err as Error)?.name ?? 'Error'})`);
        continue;
      }
      result.removed++;
      result.bytesFreed += bytes;
      result.byReason[verdict]++;
    }
  }

  if (result.removed > 0) {
    const reasons = (Object.entries(result.byReason) as [GcReason, number][])
      .filter(([, n]) => n > 0)
      .map(([r, n]) => `${r} ${n}`)
      .join(', ');
    deps.log(
      `[gc] render caches: removed ${result.removed} dir(s), freed ${(result.bytesFreed / 1024 ** 2).toFixed(1)} MB (${reasons})`,
    );
  }
  if (result.capped) deps.log('[gc] render caches: per-run cap reached, the rest waits for the next run');
  return result;
}
