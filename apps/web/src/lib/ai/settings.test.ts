// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/db/client', () => ({ db: {} }));

const { aiSettingsSchema } = await import('./settings');

describe('aiSettingsSchema models.testGrade', () => {
  it('has no default, so grading falls back to the weekly model', () => {
    expect(aiSettingsSchema.parse({}).models.testGrade).toBeUndefined();
  });
  it('round-trips a set value', () => {
    const s = aiSettingsSchema.parse({ models: { testGrade: 'claude-haiku-5-5' } });
    expect(s.models.testGrade).toBe('claude-haiku-5-5');
  });
  it('rejects an empty string, so the settings action must map blank to undefined', () => {
    expect(aiSettingsSchema.safeParse({ models: { testGrade: '' } }).success).toBe(false);
  });
});
