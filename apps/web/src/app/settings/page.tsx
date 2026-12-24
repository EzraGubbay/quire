import NextLink from 'next/link';
import { AppShell } from '@/components/app-shell';
import { AiPanel } from '@/components/settings/ai-panel';
import { DebugPanel } from '@/components/settings/debug-panel';
import { ExtractionModePanel } from '@/components/settings/extraction-mode-panel';
import { ExtractionPagesPanel } from '@/components/settings/extraction-pages-panel';
import { ExtractionSummary } from '@/components/settings/extraction-summary';
import { FeaturesPanel } from '@/components/settings/features-panel';
import { MacrosPanel } from '@/components/settings/macros-panel';
import { MobileDevicesPanel } from '@/components/settings/mobile-devices-panel';
import { SessionCheckSummary } from '@/components/settings/session-check-summary';
import s from '@/components/settings/settings.module.css';
import { SpendPanel } from '@/components/settings/spend-panel';
import { ThemePanel } from '@/components/settings/theme-panel';
import { getExtractionMcpState, getExtractionPagesState } from '@/core/extraction/settings';
import { db } from '@/db/client';
import { spendSummary } from '@/lib/ai/ledger';
import { aiConfigured } from '@/lib/ai/provider';
import { getAiSettings } from '@/lib/ai/settings';
import { getDebugSetting, listClientLogs, listSessions } from '@/lib/debug';
import { loadExtractionCounts } from '@/lib/extraction-preview';
import { listMacros } from '@/lib/macros';
import { currentWebLogin, listDevices } from '@/lib/mobile/devices';
import { currentFeature } from '@/lib/platform-server';
import { type CourseIntegritySummary, courseIntegritySummaries } from '@/lib/session-integrity';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const [macros, ai, summary, full, flags, debug, mcpState, pagesState] = await Promise.all([
    listMacros(null),
    getAiSettings(),
    spendSummary(),
    currentFeature('settings.full'),
    currentFeature('settings.flags'),
    getDebugSetting(),
    getExtractionMcpState(db),
    getExtractionPagesState(db),
  ]);
  const login = await currentWebLogin();
  const devices = login ? await listDevices(login) : [];
  const lite = full.level === 'lite';
  const [sessions, logs, integrity, extraction] = lite
    ? [[], [], [] as CourseIntegritySummary[], null]
    : await Promise.all([
        listSessions(),
        listClientLogs({ limit: 500 }),
        courseIntegritySummaries(),
        loadExtractionCounts(),
      ]);
  return (
    <AppShell>
      <div className={s.wrap}>
        <NextLink href="/" className={s.crumb}>
          ← Home
        </NextLink>
        <h1 className={s.title}>Settings</h1>
        <ThemePanel />
        {lite ? (
          <SpendPanel summary={summary} configured={aiConfigured()} />
        ) : (
          <AiPanel settings={ai} summary={summary} configured={aiConfigured()} />
        )}
        {!lite && <MacrosPanel scope="global" macros={macros} />}
        {!lite && <SessionCheckSummary courses={integrity} />}
        <ExtractionModePanel state={mcpState} />
        <ExtractionPagesPanel state={pagesState} />
        {extraction && <ExtractionSummary counts={extraction} />}
        <MobileDevicesPanel devices={devices} />
        <DebugPanel serverOn={debug} sessions={sessions} logs={logs} full={!lite} />
        {flags.level === 'on' && <FeaturesPanel />}
        {lite && (
          <p className={s.help}>AI models, prices, and math macros are edited on an iPad or laptop.</p>
        )}
      </div>
    </AppShell>
  );
}
