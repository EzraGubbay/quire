import { afterEach, describe, expect, it, vi } from 'vitest';
import { FailureLimiter, FixedWindowLimiter } from './limiter';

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
