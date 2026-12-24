// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isSessionNumberConflict, SESSIONS_NUMBER_UNIQUE } from './unique';

const clash = { code: '23505', constraint_name: SESSIONS_NUMBER_UNIQUE };

describe('isSessionNumberConflict', () => {
  it('is true for the driver error, bare or wrapped as a cause', () => {
    expect(isSessionNumberConflict(clash)).toBe(true);
    expect(isSessionNumberConflict(new Error('query failed', { cause: clash }))).toBe(true);
    expect(isSessionNumberConflict(new Error('outer', { cause: new Error('inner', { cause: clash }) }))).toBe(
      true,
    );
  });

  it('is false for other constraints, other codes and non-errors', () => {
    expect(isSessionNumberConflict({ code: '23505', constraint_name: 'sessions_pkey' })).toBe(false);
    expect(isSessionNumberConflict({ code: '23503', constraint_name: SESSIONS_NUMBER_UNIQUE })).toBe(false);
    expect(isSessionNumberConflict(new Error('boom'))).toBe(false);
    expect(isSessionNumberConflict(null)).toBe(false);
    expect(isSessionNumberConflict('23505')).toBe(false);
  });
});
