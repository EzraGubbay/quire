// Operator setting `extraction.mcp`: which text MCP get_file serves. Stored at `settings.data.extraction.mcp`.
// Only an exact 'v2' selects v2; anything else (missing, malformed, a value a newer image wrote) reads as
// 'legacy', so an image rollback can never serve v2 by accident. Read-modify-write on settings row 1.
import { eq } from 'drizzle-orm';
import { settings } from '@/db/schema';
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

/** Keeps every other key, including siblings under `data.extraction`. RangeError on an unknown mode. */
export async function setExtractionMcpMode(db: ExtractionDb, mode: ExtractionMcpMode): Promise<void> {
  if (!EXTRACTION_MCP_MODES.includes(mode))
    throw new RangeError(`unknown extraction.mcp mode: ${String(mode)}`);
  const { exists, data: current } = await readData(db);
  const prev = current.extraction && typeof current.extraction === 'object' ? current.extraction : {};
  const data = { ...current, extraction: { ...prev, mcp: mode } };
  if (exists) await db.update(settings).set({ data, updatedAt: new Date() }).where(eq(settings.id, 1));
  else await db.insert(settings).values({ id: 1, data });
}
