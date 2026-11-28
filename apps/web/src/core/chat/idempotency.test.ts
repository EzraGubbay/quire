import { describe, expect, it } from 'vitest';
import { claimTurn, classifyKeyedTurn, isTurnClaimed, releaseTurn, turnToken } from './idempotency';

const base = { question: 'q', inFlight: false, isLast: true };
const U = { content: 'q' };

describe('classifyKeyedTurn', () => {
  it('unseen key is a new turn', () => {
    expect(classifyKeyedTurn({ ...base })).toBe('new');
  });
  it('a live turn is busy, even for a different question', () => {
    expect(classifyKeyedTurn({ ...base, existing: U, inFlight: true })).toBe('busy');
    expect(classifyKeyedTurn({ ...base, existing: { content: 'other' }, inFlight: true })).toBe('busy');
  });
  it('a different question under a settled key is refused', () => {
    expect(classifyKeyedTurn({ ...base, existing: { content: 'other' }, answer: { error: null } })).toBe(
      'key-reused',
    );
  });
  it('a completed turn replays, even when it is not the last', () => {
    expect(classifyKeyedTurn({ ...base, existing: U, answer: { error: null }, isLast: false })).toBe(
      'replay',
    );
  });
  it('a failed turn re-runs when it is the last question, else is refused', () => {
    expect(classifyKeyedTurn({ ...base, existing: U, answer: { error: 'boom' } })).toBe('rerun');
    expect(classifyKeyedTurn({ ...base, existing: U, answer: { error: 'boom' }, isLast: false })).toBe(
      'not-last',
    );
  });
  it('an abandoned turn (no answer, no live claim) re-runs like a failed one', () => {
    expect(classifyKeyedTurn({ ...base, existing: U })).toBe('rerun');
    expect(classifyKeyedTurn({ ...base, existing: U, isLast: false })).toBe('not-last');
  });
});

describe('turn claims', () => {
  it('refuses a double claim and frees on release', () => {
    const t = turnToken('claims-test-1');
    expect(claimTurn(t)).toBe(true);
    expect(claimTurn(t)).toBe(false);
    expect(isTurnClaimed(t)).toBe(true);
    releaseTurn(t);
    expect(isTurnClaimed(t)).toBe(false);
    expect(claimTurn(t)).toBe(true);
    releaseTurn(t);
  });
  it('releasing an unknown token is a no-op', () => {
    expect(() => releaseTurn('turn:never-claimed')).not.toThrow();
  });
});
