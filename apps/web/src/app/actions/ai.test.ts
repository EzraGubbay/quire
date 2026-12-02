// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireSession: vi.fn(async () => ({ login: 'user-a' })),
  saveAiSettings: vi.fn(async () => ({})),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/require-session', () => ({ requireSession: h.requireSession }));
vi.mock('@/lib/ai/provider', () => ({ aiConfigured: () => true, listModels: vi.fn() }));
vi.mock('@/lib/ai/ledger', () => ({ spendSummary: vi.fn() }));
vi.mock('@/lib/ai/settings', () => ({ getAiSettings: vi.fn(), saveAiSettings: h.saveAiSettings }));

const { saveAiSettingsAction } = await import('./ai');

const form = (testGrade: string) => {
  const f = new FormData();
  f.set('testGrade', testGrade);
  return f;
};
const savedModels = () => {
  const call = h.saveAiSettings.mock.calls.at(-1) as unknown as [{ models: Record<string, unknown> }];
  return call[0].models;
};

beforeEach(() => h.saveAiSettings.mockClear());

describe('saveAiSettingsAction testGrade', () => {
  it('sends undefined for a blank field, which clears the key', async () => {
    await saveAiSettingsAction({}, form(''));
    expect('testGrade' in savedModels()).toBe(true);
    expect(savedModels().testGrade).toBeUndefined();
  });
  it('trims a set value', async () => {
    await saveAiSettingsAction({}, form(' x '));
    expect(savedModels().testGrade).toBe('x');
  });
});
