import { describe, expect, it } from 'vitest';
import { BudgetError, type SpendSummary } from './ledger';

const base: SpendSummary = {
  monthToDate: 25,
  cap: 25,
  fraction: 1,
  state: 'capped',
  resetsOn: '1 Dec',
  byTask: [],
  byDay: [],
};

describe('BudgetError message', () => {
  it('says the capped budget is system-wide and keeps the amounts and reset date', () => {
    const msg = new BudgetError(base, 0.1).message;
    expect(msg).toMatch(/^System-wide monthly AI budget reached/);
    expect(msg).toContain('$25.00 of $25.00');
    expect(msg).toContain('Resets 1 Dec');
  });

  it('leaves the provider-blocked message unchanged', () => {
    const msg = new BudgetError({ ...base, state: 'blocked', blockedMessage: 'quota exceeded' }, 0.1).message;
    expect(msg).toBe('OpenAI is refusing requests: quota exceeded');
  });
});
