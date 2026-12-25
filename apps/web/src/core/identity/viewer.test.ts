import { describe, expect, it } from 'vitest';
import { isAdmin, SYSTEM, type Viewer } from './viewer';

const viewer = (role: Viewer['role']): Viewer => ({ userId: 'u1', role, via: 'session' });

describe('isAdmin', () => {
  it.each([
    ['admin', true],
    ['user', false],
  ] as const)('%s → %s', (role, expected) => {
    expect(isAdmin(viewer(role))).toBe(expected);
  });
});

describe('SYSTEM', () => {
  it('is frozen and carries no user or role', () => {
    expect(Object.isFrozen(SYSTEM)).toBe(true);
    expect(SYSTEM).not.toHaveProperty('userId');
    expect(SYSTEM).not.toHaveProperty('role');
  });
});
