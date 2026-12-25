import { afterEach, describe, expect, it, vi } from 'vitest';
import { FailureLimiter, FixedWindowLimiter, takeAll } from './limiter';

const clockAt = (start = 0) => {
  const clock = { t: start, now: () => clock.t };
  return clock;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('FixedWindowLimiter', () => {
  it('allows up to max requests per window, then rejects with the time left', () => {
    const clock = clockAt(1000);
    const l = new FixedWindowLimiter(2, 100, { now: clock.now });
    expect(l.take('a')).toEqual({ allowed: true });
    expect(l.take('a')).toEqual({ allowed: true });
    clock.t = 1040;
    expect(l.take('a')).toEqual({ allowed: false, retryAfterMs: 60 });
  });

  it('counts each key separately', () => {
    const l = new FixedWindowLimiter(1, 100, { now: clockAt().now });
    l.take('a');
    expect(l.take('b')).toEqual({ allowed: true });
    expect(l.take('a').allowed).toBe(false);
  });

  it('starts a new window once the old one ends, however often it was rejected', () => {
    const clock = clockAt();
    const l = new FixedWindowLimiter(1, 100, { now: clock.now });
    l.take('a');
    clock.t = 99;
    expect(l.take('a').allowed).toBe(false);
    clock.t = 100;
    expect(l.take('a')).toEqual({ allowed: true });
  });

  it('drops expired keys without being asked about them', () => {
    const clock = clockAt();
    const l = new FixedWindowLimiter(1, 100, { now: clock.now });
    l.take('a');
    l.take('b');
    clock.t = 200;
    l.take('c');
    expect(l.size).toBe(1);
  });

  it('never tracks more than maxKeys, evicting the oldest window', () => {
    const clock = clockAt();
    const l = new FixedWindowLimiter(1, 1000, { maxKeys: 2, now: clock.now });
    l.take('a');
    clock.t = 1;
    l.take('b');
    clock.t = 2;
    l.take('c');
    expect(l.size).toBe(2);
    expect(l.take('b').allowed).toBe(false);
    expect(l.take('c').allowed).toBe(false);
    expect(l.take('a').allowed).toBe(true);
  });

  it('follows Date.now by default', () => {
    vi.useFakeTimers({ now: 0 });
    const l = new FixedWindowLimiter(1, 100);
    l.take('a');
    expect(l.take('a').allowed).toBe(false);
    vi.setSystemTime(100);
    expect(l.take('a').allowed).toBe(true);
  });
});

describe('FixedWindowLimiter.check', () => {
  it('answers like take without counting', () => {
    const clock = clockAt();
    const l = new FixedWindowLimiter(1, 100, { now: clock.now });
    expect(l.check('a')).toEqual({ allowed: true });
    expect(l.check('a')).toEqual({ allowed: true });
    l.take('a');
    clock.t = 30;
    expect(l.check('a')).toEqual({ allowed: false, retryAfterMs: 70 });
  });
});

describe('takeAll', () => {
  it('counts nothing anywhere when one limiter rejects', () => {
    const clock = clockAt();
    const hour = new FixedWindowLimiter(3, 100, { now: clock.now });
    const day = new FixedWindowLimiter(1, 1000, { now: clock.now });
    expect(takeAll([hour, 'ip'], [day, 'ip'])).toEqual({ allowed: true });
    clock.t = 10;
    expect(takeAll([hour, 'ip'], [day, 'ip'])).toEqual({ allowed: false, retryAfterMs: 990 });
    // The rejected call left the hourly window at 1 of 3.
    expect(hour.take('ip')).toEqual({ allowed: true });
    expect(hour.take('ip')).toEqual({ allowed: true });
    expect(hour.take('ip').allowed).toBe(false);
  });

  it('returns the longest wait among the rejecting limiters', () => {
    const clock = clockAt();
    const short = new FixedWindowLimiter(1, 100, { now: clock.now });
    const long = new FixedWindowLimiter(1, 500, { now: clock.now });
    takeAll([short, 'k'], [long, 'k']);
    expect(takeAll([short, 'k'], [long, 'k'])).toEqual({ allowed: false, retryAfterMs: 500 });
  });

  it('a global limiter caps callers that evict each other from the per-key limiter', () => {
    const clock = clockAt();
    const perIp = new FixedWindowLimiter(1, 1000, { maxKeys: 2, now: clock.now });
    const global = new FixedWindowLimiter(3, 1000, { now: clock.now });
    const allowed = ['a', 'b', 'c', 'a', 'b', 'c'].filter(
      (ip) => takeAll([perIp, ip], [global, '*']).allowed,
    );
    expect(allowed).toEqual(['a', 'b', 'c']);
  });
});

describe('limits are validated', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects %s as a count or window', (bad) => {
    expect(() => new FixedWindowLimiter(bad, 100)).toThrow(RangeError);
    expect(() => new FixedWindowLimiter(1, bad)).toThrow(RangeError);
    expect(() => new FixedWindowLimiter(1, 100, { maxKeys: bad })).toThrow(RangeError);
    expect(() => new FailureLimiter(bad, 100)).toThrow(RangeError);
    expect(() => new FailureLimiter(1, 100, { globalMax: bad })).toThrow(RangeError);
  });
});

describe('FailureLimiter clock and memory', () => {
  it('reads the injected clock', () => {
    const clock = clockAt();
    const l = new FailureLimiter(1, 100, { now: clock.now });
    l.fail('a');
    expect(l.blocked('a')).toBe(true);
    clock.t = 100;
    expect(l.blocked('a')).toBe(false);
  });

  it('drops expired keys without being asked about them', () => {
    const clock = clockAt();
    const l = new FailureLimiter(5, 100, { now: clock.now });
    l.fail('a');
    l.fail('b');
    clock.t = 200;
    l.fail('c');
    expect(l.size).toBe(1);
  });
});
