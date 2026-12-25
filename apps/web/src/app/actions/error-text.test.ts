// @vitest-environment node
// Server Actions must not hand raw error text to the client: deliberate (UserFacingError) messages pass, the rest is
// logged and replaced by generic text.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  saveAiSettings: vi.fn(),
  listModels: vi.fn(),
  createMindMapNode: vi.fn(),
  reparentMindMapNode: vi.fn(),
  discover: vi.fn(),
  startTest: vi.fn(),
  startQuickTest: vi.fn(),
  snapshotUrl: vi.fn(),
  startSynthesis: vi.fn(),
  estimateSynthesis: vi.fn(),
  synthesizedFrom: vi.fn(),
}));
const RAW = 'connect ECONNREFUSED 10.0.0.5:5432';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/lib/require-session', () => ({ requireSession: async () => ({ login: 'u' }) }));
vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => ({
    userId: '00000000-0000-4000-8000-00000000000a',
    role: 'user',
    via: 'session',
  }),
}));
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: async () => ({ id: 'p1', slug: 'c', kind: 'course' }),
  getOwnedProjectBySlug: async () => ({ id: 'p1', slug: 'c', kind: 'course' }),
  projectBase: () => '/courses/c',
}));
vi.mock('@/lib/ai/ledger', () => ({ spendSummary: vi.fn(), assertBudget: vi.fn() }));
vi.mock('@/lib/ai/provider', () => ({ aiConfigured: () => true, listModels: h.listModels }));
vi.mock('@/lib/ai/settings', () => ({
  getAiSettings: async () => ({ provider: 'openai' }),
  saveAiSettings: h.saveAiSettings,
}));
vi.mock('@/lib/mindmap', () => ({
  createMindMapNode: h.createMindMapNode,
  reparentMindMapNode: h.reparentMindMapNode,
  deleteMindMapNode: vi.fn(),
  updateMindMapNode: vi.fn(),
}));
vi.mock('@/lib/ai/discover', () => ({ discover: h.discover }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(), removeOwner: vi.fn() }));
vi.mock('@/lib/documents', () => ({}));
vi.mock('@/lib/ingest', () => ({}));
vi.mock('@/lib/sources', () => ({
  createSource: vi.fn(),
  deleteSource: vi.fn(),
  updateSource: vi.fn(),
  snapshotUrl: h.snapshotUrl,
}));
vi.mock('@/lib/ai/tests', () => ({
  startTest: h.startTest,
  estimateTest: vi.fn(),
  runTestGeneration: vi.fn(),
  runReread: vi.fn(),
}));
vi.mock('@/lib/ai/quick-tests', () => ({
  startQuickTest: h.startQuickTest,
  estimateQuickTest: vi.fn(),
  runQuickTestGeneration: vi.fn(),
}));
vi.mock('@/lib/ai/grading', () => ({ retryGrading: vi.fn() }));
vi.mock('@/lib/files', () => ({ removeStoredFile: vi.fn() }));
vi.mock('@/lib/tests', () => ({ getTest: vi.fn() }));
vi.mock('@/lib/test-submissions', () => ({}));
vi.mock('@/lib/ai/synthesis', () => ({
  startSynthesis: h.startSynthesis,
  estimateSynthesis: h.estimateSynthesis,
  runSynthesis: vi.fn(),
  synthesizedFrom: h.synthesizedFrom,
}));
vi.mock('@/lib/notes', () => ({ updateNote: vi.fn() }));

const { saveAiSettingsAction, testConnectionAction } = await import('./ai');
const { createMindMapNodeAction, reparentMindMapNodeAction } = await import('./mindmap');
const { discoverAction } = await import('./discover');
const { startTestAction, startQuickTestAction } = await import('./tests');
const { saveSourceAction } = await import('./sources');
const { synthesizeAction, retrySynthesisAction } = await import('./notes');
const { UserFacingError } = await import('@/lib/user-error');

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

const generic = (r: unknown) => {
  expect(JSON.stringify(r)).not.toContain(RAW);
  expect(log).toHaveBeenCalled();
};

describe('action error text', () => {
  it('ai: save and test-connection hide internal errors', async () => {
    h.saveAiSettings.mockRejectedValue(new Error(RAW));
    generic(await saveAiSettingsAction({}, new FormData()));
    h.listModels.mockRejectedValue(new Error(RAW));
    generic(await testConnectionAction());
  });

  it('mindmap: internal hidden, deliberate kept', async () => {
    h.createMindMapNode.mockRejectedValue(new Error(RAW));
    generic(await createMindMapNodeAction('c', { label: 'x' }));
    h.reparentMindMapNode.mockRejectedValue(new UserFacingError('a node cannot be its own parent'));
    expect(await reparentMindMapNodeAction('c', 'n', 'n')).toEqual({
      error: 'a node cannot be its own parent',
    });
    log.mockClear();
    h.reparentMindMapNode.mockRejectedValue(new Error(RAW));
    generic(await reparentMindMapNodeAction('c', 'n', null));
  });

  it('discover hides internal errors', async () => {
    h.discover.mockRejectedValue(new Error(RAW));
    generic(await discoverAction('c', 'q'));
  });

  it('tests: internal hidden, deliberate kept', async () => {
    h.startTest.mockRejectedValue(new Error(RAW));
    generic(await startTestAction('c', 'weekly', ['s']));
    h.startQuickTest.mockRejectedValue(
      new UserFacingError('Pick at least one learned lecture or recitation.'),
    );
    expect(await startQuickTestAction('c', [])).toEqual({
      error: 'Pick at least one learned lecture or recitation.',
    });
    log.mockClear();
    h.startQuickTest.mockRejectedValue(new Error(RAW));
    generic(await startQuickTestAction('c', ['s']));
  });

  it('sources: a page-fetch failure keeps a deliberate reason only', async () => {
    h.snapshotUrl.mockRejectedValue(new Error(RAW));
    const form = () => {
      const f = new FormData();
      f.set('slug', 'c');
      f.set('url', 'https://example.com/a');
      f.set('snapshot', 'on');
      return f;
    };
    generic(await saveSourceAction({}, form()));
    h.snapshotUrl.mockRejectedValue(new UserFacingError('Fetch failed (404)'));
    expect(JSON.stringify(await saveSourceAction({}, form()))).toContain('Fetch failed (404)');
  });

  it('notes: synthesis start and retry hide internal errors', async () => {
    h.startSynthesis.mockRejectedValue(new Error(RAW));
    generic(await synthesizeAction('c', 'n1', 'Title'));
    h.synthesizedFrom.mockResolvedValue({ id: 'r' });
    h.estimateSynthesis.mockRejectedValue(new Error(RAW));
    log.mockClear();
    generic(await retrySynthesisAction('c', 'n1'));
  });
});
