// The dry run of a switch of `extraction.pages`: how many documents and pages would change and what embedding
// them would cost. Reads only.
import { documentChunks, EMBED_INPUT_CHARS } from '@/lib/ai/chunk';
import { coursePagePlans } from './pages-enqueue';
import type { PagesPlan } from './pages-store';
import { type EmbeddingsCheck, needsPagesSync } from './pages-sync';
import type { ExtractionPagesMode } from './settings';
import type { ExtractionDb } from './store';

/** The most tokens a character has cost on this corpus: the ceiling of the estimate (the typical is chars / 4). */
export const TOKENS_PER_CHAR_CEILING = 0.675;

export interface PagesSwitchTotals {
  /** Course PDF documents looked at. */
  docs: number;
  /** Documents that would be synced. */
  changedDocs: number;
  pages: number;
  /** Pages whose stored text would change. */
  changedPages: number;
  /** Chunks and characters that would be embedded again. */
  chunks: number;
  chars: number;
  tokensTypical: number;
  tokensCeiling: number;
}

export interface PagesSwitchEstimate extends PagesSwitchTotals {
  mode: ExtractionPagesMode;
  model: string;
  usdTypical: number;
  usdCeiling: number;
  /** System-wide AI spend this month and its cap. */
  mtdUsd: number;
  capUsd: number;
}

export interface PagesPricing {
  model: string;
  usd(inputTokens: number): number;
  mtdUsd: number;
  capUsd: number;
}

/** Pure totals. `stale`: the stored chunks are not those of `plan.desired`, so they would be embedded again. */
export function summarizePagesSwitch(
  items: readonly { plan: PagesPlan; needsSync: boolean; stale: boolean }[],
): PagesSwitchTotals {
  const t = { docs: 0, changedDocs: 0, pages: 0, changedPages: 0, chunks: 0, chars: 0 };
  for (const { plan, needsSync, stale } of items) {
    t.docs++;
    t.pages += plan.desired.length;
    if (needsSync) t.changedDocs++;
    const now = new Map(plan.current.map((p) => [p.pageNo, p.text]));
    t.changedPages += plan.desired.filter((p) => now.get(p.pageNo) !== p.text).length;
    if (!stale) continue;
    for (const c of documentChunks(plan, plan.desired)) {
      t.chunks++;
      t.chars += Math.min(c.text.length, EMBED_INPUT_CHARS);
    }
  }
  return {
    ...t,
    tokensTypical: Math.ceil(t.chars / 4),
    tokensCeiling: Math.ceil(t.chars * TOKENS_PER_CHAR_CEILING),
  };
}

export async function estimatePagesSwitch(
  db: ExtractionDb,
  projectIds: readonly string[],
  mode: ExtractionPagesMode,
  deps: { embeddingsCurrent: EmbeddingsCheck; pricing(): Promise<PagesPricing> },
): Promise<PagesSwitchEstimate> {
  const items: { plan: PagesPlan; needsSync: boolean; stale: boolean }[] = [];
  for await (const plan of coursePagePlans(db, projectIds, mode)) {
    const stale = !(await deps.embeddingsCurrent(plan));
    items.push({ plan, stale, needsSync: stale || (await needsPagesSync(plan, async () => true)) });
  }
  const totals = summarizePagesSwitch(items);
  const { model, usd, mtdUsd, capUsd } = await deps.pricing();
  return {
    mode,
    ...totals,
    model,
    usdTypical: usd(totals.tokensTypical),
    usdCeiling: usd(totals.tokensCeiling),
    mtdUsd,
    capUsd,
  };
}
