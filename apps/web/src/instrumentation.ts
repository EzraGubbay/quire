// Runs once when the Next.js server boots: apply pending migrations before serving traffic, then mark background
// jobs that died with the previous process as failed so their pages offer Retry instead of spinning forever, and prune unsent (message-less) chats older than a day. The
// push loop and the durable jobs worker start on every nodejs boot, after migrations when they run, including under SKIP_MIGRATIONS=1.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Auth off and test users must never serve a production build: refuse to start (a thrown register stops boot).
  const { authBootRefusal, authBootWarning } = await import('./core/identity/login');
  const refusal = authBootRefusal(process.env);
  if (refusal) throw new Error(refusal);
  const warning = authBootWarning(process.env);
  if (warning) console.error(`[auth] WARNING: ${warning}`);
  if (process.env.SKIP_MIGRATIONS !== '1') await migrateAndCleanUp();
  try {
    const { startPushLoop } = await import('./lib/mobile/push/scheduler');
    startPushLoop();
  } catch (err) {
    console.warn('[push] loop failed to start', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerExtractionJob } = await import('./lib/extraction-job');
    registerExtractionJob();
  } catch (err) {
    console.warn('[extract] handler failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerPagesSyncJob } = await import('./lib/pages-sync-job');
    registerPagesSyncJob();
  } catch (err) {
    console.warn('[pages-sync] handler failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerGradeTestJob } = await import('./lib/ai/grading');
    registerGradeTestJob();
  } catch (err) {
    console.warn('[grade] handler failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerHashBackfillJob } = await import('./lib/hash-backfill-job');
    registerHashBackfillJob();
  } catch (err) {
    console.warn('[hash-backfill] handler failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerPruneEmptyThreadsJob } = await import('./lib/chat-prune-job');
    registerPruneEmptyThreadsJob();
  } catch (err) {
    console.warn('[chat] prune job failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerPruneChangeLogJob } = await import('./lib/change-log-prune-job');
    registerPruneChangeLogJob();
  } catch (err) {
    console.warn('[changes] prune job failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerRenderCacheGcJob } = await import('./lib/render-cache-gc-job');
    registerRenderCacheGcJob();
  } catch (err) {
    console.warn('[gc] render cache job failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerOwnerBackfillJob } = await import('./lib/owner-backfill-job');
    await registerOwnerBackfillJob();
  } catch (err) {
    console.warn('[owner] backfill failed', (err as Error)?.name ?? 'Error');
  }
  try {
    const { registerCredentialsRewrapJob } = await import('./lib/credentials-rewrap-job');
    registerCredentialsRewrapJob();
  } catch (err) {
    console.warn('[credentials] rewrap job failed to register', (err as Error)?.name ?? 'Error');
  }
  try {
    const { startJobWorker } = await import('./core/jobs/worker');
    startJobWorker({ installSignalHandlers: true });
  } catch (err) {
    console.warn('[jobs] worker failed to start', (err as Error)?.name ?? 'Error');
  }
}

async function migrateAndCleanUp() {
  const { runMigrations } = await import('./db/migrate');
  await runMigrations();
  console.log('[db] schema up to date');
  try {
    const { failStaleGenerating } = await import('./lib/ai/synthesis');
    const { failStaleTests } = await import('./lib/ai/tests');
    const [n, t] = await Promise.all([failStaleGenerating(20), failStaleTests(20)]);
    if (n || t) console.log(`[jobs] marked ${n} note(s) and ${t} test(s) as interrupted`);
  } catch (err) {
    console.warn('[jobs] stale cleanup failed', err);
  }
  try {
    const { failStaleGrading } = await import('./lib/ai/grading');
    const g = await failStaleGrading(20);
    if (g) console.log(`[jobs] marked ${g} grading(s) as interrupted`);
  } catch (err) {
    console.warn('[jobs] stale grading cleanup failed', err);
  }
  try {
    const { pruneEmptyThreads } = await import('./lib/chat');
    const pruned = await pruneEmptyThreads();
    if (pruned) console.log(`[chat] pruned ${pruned} empty chat(s)`);
  } catch (err) {
    console.warn('[chat] empty-chat cleanup failed', err);
  }
}
