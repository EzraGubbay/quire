import { afterEach, describe, expect, it, vi } from 'vitest';
import { actionErrorText, UserFacingError } from './user-error';

describe('actionErrorText', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows a UserFacingError message and does not log', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(actionErrorText(new UserFacingError('Pick a lecture.'), 'tests', 'Could not start.')).toBe(
      'Pick a lecture.',
    );
    expect(log).not.toHaveBeenCalled();
  });

  it('shows the subclass message too (budget errors extend it)', () => {
    class Budget extends UserFacingError {}
    expect(actionErrorText(new Budget('Budget reached.'), 'x', 'fallback')).toBe('Budget reached.');
  });

  it('hides any other error behind the fallback and logs the cause under the scope', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cause = new Error('connect ECONNREFUSED 10.0.0.5:5432');
    expect(actionErrorText(cause, 'tests', 'Could not start that test. Try again.')).toBe(
      'Could not start that test. Try again.',
    );
    expect(log).toHaveBeenCalledWith('[tests] failed:', cause);
  });
});
