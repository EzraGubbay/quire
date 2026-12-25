// In-memory limiters keyed by string (single-process deploy; counts reset on restart).
// Both are bounded: expired keys are swept once per window, and past `maxKeys` the oldest key is evicted.

export interface LimiterOptions {
  /** Most distinct keys tracked at once; the oldest key is evicted past this. Default 10_000. */
  maxKeys?: number;
  /** Clock in milliseconds. Default `Date.now`. */
  now?: () => number;
}

export interface FailureLimiterOptions extends LimiterOptions {
  /** Failures across all keys within the window that block every key. Default: no ceiling. */
  globalMax?: number;
}

/** Throws unless `value` is a whole number of at least 1. A NaN or zero limit would otherwise let everything through. */
function requireCount(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1)
    throw new RangeError(`${name} must be a whole number of at least 1, got ${value}`);
}

/** Keys in insertion order, oldest first, with the expiry rule its owner gives it. */
class BoundedKeys<V> {
  private map = new Map<string, V>();
  private nextSweep = 0;
  private maxKeys: number;
  constructor(
    private windowMs: number,
    maxKeys = 10_000,
    /** The value's still-live part, or undefined once all of it has expired. */
    private live: (value: V, now: number) => V | undefined,
  ) {
    requireCount('windowMs', windowMs);
    requireCount('maxKeys', maxKeys);
    this.maxKeys = maxKeys;
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string, now: number): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    const live = this.live(value, now);
    if (live === undefined) this.map.delete(key);
    else this.map.set(key, live);
    return live;
  }

  /** Stores the value and moves the key to the newest end, making room first if the key is new. */
  put(key: string, value: V, now: number): void {
    if (now >= this.nextSweep) {
      this.sweep(now);
      this.nextSweep = now + this.windowMs;
    }
    if (!this.map.delete(key) && this.map.size >= this.maxKeys) this.makeRoom(now);
    this.map.set(key, value);
  }

  private sweep(now: number): void {
    for (const key of [...this.map.keys()]) this.get(key, now);
  }

  private makeRoom(now: number): void {
    this.sweep(now);
    while (this.map.size >= this.maxKeys) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }
}

export type LimitResult = { allowed: true } | { allowed: false; retryAfterMs: number };

/**
 * At most `max` requests per key in each window; a key's window starts with its first request.
 * Past `maxKeys` the oldest window is evicted and that key starts afresh, so per-key limits alone do not hold
 * against a caller with more than `maxKeys` addresses: pair them with a global limiter (one constant key, its own
 * instance) through `takeAll`.
 */
export class FixedWindowLimiter {
  private windows: BoundedKeys<{ start: number; count: number }>;
  private clock: () => number;
  constructor(
    private max: number,
    private windowMs: number,
    opts: LimiterOptions = {},
  ) {
    requireCount('max', max);
    this.clock = opts.now ?? (() => Date.now());
    this.windows = new BoundedKeys(windowMs, opts.maxKeys, (w, now) =>
      now - w.start < windowMs ? w : undefined,
    );
  }

  get size(): number {
    return this.windows.size;
  }

  /** What `take` would answer, without counting anything. */
  check(key: string, now = this.clock()): LimitResult {
    const window = this.windows.get(key, now);
    if (window && window.count >= this.max)
      return { allowed: false, retryAfterMs: window.start + this.windowMs - now };
    return { allowed: true };
  }

  /** Counts one request if the key has room. A rejected request is not counted. */
  take(key: string, now = this.clock()): LimitResult {
    const window = this.windows.get(key, now);
    if (!window) {
      this.windows.put(key, { start: now, count: 1 }, now);
      return { allowed: true };
    }
    if (window.count >= this.max) return { allowed: false, retryAfterMs: window.start + this.windowMs - now };
    // Counted in place: the key keeps its position, so eviction stays oldest-window-first.
    window.count += 1;
    return { allowed: true };
  }
}

/**
 * Takes one request from each limiter for its key, or from none: if any would reject, nothing is counted and the
 * longest wait is returned. Use it to stack windows (3 an hour and 10 a day) or add a global ceiling. Each
 * limiter and key pair must appear once.
 */
export function takeAll(...entries: ReadonlyArray<readonly [FixedWindowLimiter, string]>): LimitResult {
  let rejected: { allowed: false; retryAfterMs: number } | undefined;
  for (const [limiter, key] of entries) {
    const result = limiter.check(key);
    if (!result.allowed && (!rejected || result.retryAfterMs > rejected.retryAfterMs)) rejected = result;
  }
  if (rejected) return rejected;
  // Synchronous, so nothing can count in between; a window can only expire, which never turns allowed into rejected.
  for (const [limiter, key] of entries) limiter.take(key);
  return { allowed: true };
}

/** Blocks a key after `max` recorded failures inside a sliding window. Successes cost nothing. */
export class FailureLimiter {
  private hits: BoundedKeys<number[]>;
  private all: number[] = [];
  private globalMax: number;
  private clock: () => number;
  constructor(
    private max: number,
    private windowMs: number,
    opts: FailureLimiterOptions = {},
  ) {
    requireCount('max', max);
    this.globalMax = opts.globalMax ?? Number.POSITIVE_INFINITY;
    if (opts.globalMax !== undefined) requireCount('globalMax', opts.globalMax);
    this.clock = opts.now ?? (() => Date.now());
    this.hits = new BoundedKeys(windowMs, opts.maxKeys, (times, now) => {
      const live = times.filter((t) => now - t < windowMs);
      return live.length ? live : undefined;
    });
  }

  get size(): number {
    return this.hits.size;
  }

  private globalCount(now: number): number {
    this.all = this.all.filter((t) => now - t < this.windowMs);
    return this.all.length;
  }

  blocked(key: string, now = this.clock()): boolean {
    return (this.hits.get(key, now)?.length ?? 0) >= this.max || this.globalCount(now) >= this.globalMax;
  }

  fail(key: string, now = this.clock()): void {
    this.hits.put(key, [...(this.hits.get(key, now) ?? []), now], now);
    if (Number.isFinite(this.globalMax)) {
      this.all.push(now);
      if (this.all.length > this.globalMax) this.all = this.all.slice(-this.globalMax);
    }
  }
}
