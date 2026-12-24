// Operator settings for extraction v2, both under `settings.data.extraction`:
// - `mcp`: which text MCP get_file serves.
// - `pages`: which text `document_pages` holds, and so what search, AI chat and synthesis read.
// Only an exact 'v2' selects v2; anything else (missing, malformed, a value a newer image wrote) reads as
// 'legacy', so an image rollback can never switch by accident. System-wide, not per-user. Written atomically per key (core/settings/store).
import { eq } from 'drizzle-orm';
import { settings } from '@/db/schema';
import { mergeSettingsKey } from '../settings/store';
import type { ExtractionDb } from './store';

export const EXTRACTION_MCP_MODES = ['legacy', 'v2'] as const;
export type ExtractionMcpMode = (typeof EXTRACTION_MCP_MODES)[number];
export const DEFAULT_EXTRACTION_MCP_MODE: ExtractionMcpMode = 'legacy';

type Data = { extraction?: unknown } & Record<string, unknown>;

/** Pure: the mode held by a `settings.data` value. */
export function parseExtractionMcpMode(data: unknown): ExtractionMcpMode {
  const ex = (data as Data | null | undefined)?.extraction;
  const mcp = ex && typeof ex === 'object' ? (ex as { mcp?: unknown }).mcp : undefined;
  return mcp === 'v2' ? 'v2' : DEFAULT_EXTRACTION_MCP_MODE;
}

async function readData(db: ExtractionDb): Promise<{ exists: boolean; data: Data }> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1)).limit(1);
  return { exists: Boolean(row), data: (row?.data as Data | undefined) ?? {} };
}

export async function getExtractionMcpMode(db: ExtractionDb): Promise<ExtractionMcpMode> {
  return parseExtractionMcpMode((await readData(db)).data);
}

export interface ExtractionMcpState {
  mode: ExtractionMcpMode;
  /** Login that last switched the mode, when recorded. */
  changedBy?: string;
  /** ISO timestamp of that switch, when recorded. */
  changedAt?: string;
}

/** Pure: the mode plus who changed it and when, from a `settings.data` value. Malformed audit fields are dropped. */
export function parseExtractionMcpState(data: unknown): ExtractionMcpState {
  const ex = (data as Data | null | undefined)?.extraction;
  const o = ex && typeof ex === 'object' ? (ex as { mcpChangedBy?: unknown; mcpChangedAt?: unknown }) : {};
  const state: ExtractionMcpState = { mode: parseExtractionMcpMode(data) };
  if (typeof o.mcpChangedBy === 'string' && o.mcpChangedBy) state.changedBy = o.mcpChangedBy;
  if (typeof o.mcpChangedAt === 'string' && !Number.isNaN(Date.parse(o.mcpChangedAt)))
    state.changedAt = o.mcpChangedAt;
  return state;
}

export async function getExtractionMcpState(db: ExtractionDb): Promise<ExtractionMcpState> {
  return parseExtractionMcpState((await readData(db)).data);
}

/**
 * Keeps every other key, including siblings under `data.extraction`. RangeError on an unknown mode.
 * System-wide: `opts.by` (the acting login, required so the audit fields never go stale) and `opts.at` are
 * recorded as `mcpChangedBy` / `mcpChangedAt`.
 */
export async function setExtractionMcpMode(
  db: ExtractionDb,
  mode: ExtractionMcpMode,
  opts: { by: string; at?: Date },
): Promise<void> {
  if (!EXTRACTION_MCP_MODES.includes(mode))
    throw new RangeError(`unknown extraction.mcp mode: ${String(mode)}`);
  if (!opts.by) throw new RangeError('setExtractionMcpMode needs the acting login');
  await mergeSettingsKey(db, 'extraction', {
    mcp: mode,
    mcpChangedBy: opts.by,
    mcpChangedAt: (opts.at ?? new Date()).toISOString(),
  });
}

export const EXTRACTION_PAGES_MODES = ['legacy', 'v2'] as const;
export type ExtractionPagesMode = (typeof EXTRACTION_PAGES_MODES)[number];
export const DEFAULT_EXTRACTION_PAGES_MODE: ExtractionPagesMode = 'legacy';
export type ExtractionPagesState = { mode: ExtractionPagesMode; changedBy?: string; changedAt?: string };

/** Pure: the `pages` mode plus who switched it and when. Malformed audit fields are dropped. */
export function parseExtractionPagesState(data: unknown): ExtractionPagesState {
  const ex = (data as Data | null | undefined)?.extraction;
  const o =
    ex && typeof ex === 'object'
      ? (ex as { pages?: unknown; pagesChangedBy?: unknown; pagesChangedAt?: unknown })
      : {};
  const state: ExtractionPagesState = { mode: o.pages === 'v2' ? 'v2' : DEFAULT_EXTRACTION_PAGES_MODE };
  if (typeof o.pagesChangedBy === 'string' && o.pagesChangedBy) state.changedBy = o.pagesChangedBy;
  if (typeof o.pagesChangedAt === 'string' && !Number.isNaN(Date.parse(o.pagesChangedAt)))
    state.changedAt = o.pagesChangedAt;
  return state;
}

export async function getExtractionPagesState(db: ExtractionDb): Promise<ExtractionPagesState> {
  return parseExtractionPagesState((await readData(db)).data);
}

export async function getExtractionPagesMode(db: ExtractionDb): Promise<ExtractionPagesMode> {
  return (await getExtractionPagesState(db)).mode;
}

/** Like `setExtractionMcpMode`, for `pages`: keeps sibling keys and records `pagesChangedBy` / `pagesChangedAt`. */
export async function setExtractionPagesMode(
  db: ExtractionDb,
  mode: ExtractionPagesMode,
  opts: { by: string; at?: Date },
): Promise<void> {
  if (!EXTRACTION_PAGES_MODES.includes(mode))
    throw new RangeError(`unknown extraction.pages mode: ${String(mode)}`);
  if (!opts.by) throw new RangeError('setExtractionPagesMode needs the acting login');
  await mergeSettingsKey(db, 'extraction', {
    pages: mode,
    pagesChangedBy: opts.by,
    pagesChangedAt: (opts.at ?? new Date()).toISOString(),
  });
}
