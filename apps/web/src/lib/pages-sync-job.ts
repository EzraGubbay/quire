// Wires the `pages-sync` job (core/extraction/pages-sync.ts) to the database, the embedding index and the spend
// ledger, and registers it with the jobs worker.
import type { PagesPricing } from '@/core/extraction/pages-estimate';
import { planPages, syncPages } from '@/core/extraction/pages-store';
import {
  createPagesSyncHandler,
  type EmbeddingsCheck,
  PAGES_SYNC_JOB,
  type PagesSyncDeps,
} from '@/core/extraction/pages-sync';
import { getExtractionPagesMode } from '@/core/extraction/settings';
import { registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { documentChunks } from '@/lib/ai/chunk';
import { embeddingsCurrent, indexOwner } from '@/lib/ai/index';
import { assertBudget, estimateTokens, spendSummary } from '@/lib/ai/ledger';
import { costFor, getAiSettings } from '@/lib/ai/settings';

export const pagesEmbeddingsCurrent: EmbeddingsCheck = async (plan) => {
  const { models } = await getAiSettings();
  const chunks = documentChunks(plan, plan.desired);
  return embeddingsCurrent(plan.projectId, 'document', plan.documentId, chunks, models.embeddings);
};

/** The embeddings price and the system-wide spend, for the estimate of a switch. */
export async function pagesPricing(): Promise<PagesPricing> {
  const s = await getAiSettings();
  const spend = await spendSummary(s);
  const model = s.models.embeddings;
  return {
    model,
    usd: (input) => costFor(s.prices, model, { input, cached: 0, output: 0 }),
    mtdUsd: spend.monthToDate,
    capUsd: spend.cap,
  };
}

export function pagesSyncDeps(): PagesSyncDeps {
  return {
    mode: () => getExtractionPagesMode(db),
    plan: (documentId, mode) => planPages(db, documentId, mode),
    write: (documentId, mode) => syncPages(db, documentId, mode),
    embeddingsCurrent: pagesEmbeddingsCurrent,
    checkBudget: async (plan) => {
      const s = await getAiSettings();
      const input = documentChunks(plan, plan.desired).reduce((n, c) => n + estimateTokens(c.text), 0);
      await assertBudget(costFor(s.prices, s.models.embeddings, { input, cached: 0, output: 0 }), s);
    },
    reembed: (projectId, documentId) => indexOwner(projectId, 'document', documentId),
  };
}

export function registerPagesSyncJob(): void {
  registerJobHandler(PAGES_SYNC_JOB, createPagesSyncHandler(pagesSyncDeps()));
}
