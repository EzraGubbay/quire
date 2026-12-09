import { describe, expect, it } from 'vitest';
import { FailureLimiter } from './rate-limit';

describe('FailureLimiter', () => {
  it('blocks an ip after 5 failures in the window, not before', () => {
    const l = new FailureLimiter(5, 600_000);
    const t = 1000;
    for (let i = 0; i < 4; i++) l.fail('1.1.1.1', t);
    expect(l.blocked('1.1.1.1', t)).toBe(false);
    l.fail('1.1.1.1', t);
    expect(l.blocked('1.1.1.1', t)).toBe(true);
    expect(l.blocked('2.2.2.2', t)).toBe(false);
  });

  it('forgets failures after the window', () => {
    const l = new FailureLimiter(5, 600_000);
    for (let i = 0; i < 5; i++) l.fail('a', 0);
    expect(l.blocked('a', 599_999)).toBe(true);
    expect(l.blocked('a', 600_001)).toBe(false);
  });
});

describe('FailureLimiter bounds', () => {
  it('never tracks more than maxKeys, evicting the oldest key', () => {
    const l = new FailureLimiter(1, 600_000, { maxKeys: 2 });
    l.fail('a', 0);
    l.fail('b', 1);
    l.fail('c', 2);
    expect(l.blocked('a', 3)).toBe(false);
    expect(l.blocked('b', 3)).toBe(true);
    expect(l.blocked('c', 3)).toBe(true);
  });

  it('sweeps expired keys before evicting a live one', () => {
    const l = new FailureLimiter(1, 100, { maxKeys: 2 });
    l.fail('old', 0);
    l.fail('live', 90);
    l.fail('new', 150);
    expect(l.blocked('live', 150)).toBe(true);
    expect(l.blocked('new', 150)).toBe(true);
  });

  it('blocks every key once the global ceiling is hit, until the window passes', () => {
    const l = new FailureLimiter(5, 1000, { globalMax: 3 });
    l.fail('a', 0);
    l.fail('b', 0);
    l.fail('c', 0);
    expect(l.blocked('fresh', 10)).toBe(true);
    expect(l.blocked('fresh', 1001)).toBe(false);
  });

  it('has no global ceiling by default', () => {
    const l = new FailureLimiter(5, 1000);
    for (let i = 0; i < 100; i++) l.fail(`k${i}`, 0);
    expect(l.blocked('fresh', 1)).toBe(false);
  });
});
