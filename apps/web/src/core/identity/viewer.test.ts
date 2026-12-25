import { describe, expect, it } from 'vitest';
import { canonicalUuid, isAdmin, makeViewer, parseProjectIds, SYSTEM, type Viewer } from './viewer';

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

const A = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const B = 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

describe('canonicalUuid', () => {
  it.each([
    [A, A],
    [A.toUpperCase(), A],
    [` ${A}`, null],
    [`${A}x`, null],
    ['not-a-uuid', null],
    ['', null],
    [42, null],
    [undefined, null],
    [null, null],
  ])('%j → %j', (input, expected) => {
    expect(canonicalUuid(input)).toBe(expected);
  });
});

describe('makeViewer', () => {
  it('lower-cases the user id and keeps the rest', () => {
    expect(makeViewer({ userId: A.toUpperCase(), role: 'user', via: 'session' })).toEqual({
      userId: A,
      role: 'user',
      via: 'session',
    });
  });
  it('refuses a user id that is not a UUID', () => {
    expect(makeViewer({ userId: 'u1', role: 'admin', via: 'local' })).toBeNull();
    expect(makeViewer({ userId: undefined, role: 'admin', via: 'local' })).toBeNull();
  });
  it('lower-cases project ids, and refuses the whole viewer when one is malformed', () => {
    expect(
      makeViewer({ userId: A, role: 'user', via: 'user-key', projectIds: [B.toUpperCase()] })?.projectIds,
    ).toEqual([B]);
    expect(makeViewer({ userId: A, role: 'user', via: 'user-key', projectIds: [B, 'nope'] })).toBeNull();
  });
  it('keeps an empty restriction empty (it reaches nothing), and no restriction absent', () => {
    expect(makeViewer({ userId: A, role: 'user', via: 'user-key', projectIds: [] })?.projectIds).toEqual([]);
    expect(makeViewer({ userId: A, role: 'user', via: 'session' })).not.toHaveProperty('projectIds');
  });
});

describe('parseProjectIds', () => {
  it.each([
    [undefined, []],
    ['', []],
    [' , ', []],
    [`${A.toUpperCase()}, ${B}`, [A, B]],
    [`${A},nope`, null],
  ])('%j → %j', (input, expected) => {
    expect(parseProjectIds(input)).toEqual(expected);
  });
});
