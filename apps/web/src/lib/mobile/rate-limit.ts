// In-memory failed-attempt limiter for the public pair endpoint (single-process deploy; resets on restart).
export interface FailureLimiterOptions {
  /** Most distinct keys tracked at once; the oldest key is evicted past this. Default 10_000. */
  maxKeys?: number;
  /** Failures across all keys within the window that block every key. Default: no ceiling. */
  globalMax?: number;
}

export class FailureLimiter {
  private hits = new Map<string, number[]>();
  private all: number[] = [];
  private maxKeys: number;
  private globalMax: number;
  constructor(
    private max: number,
    private windowMs: number,
    opts: FailureLimiterOptions = {},
  ) {
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.globalMax = opts.globalMax ?? Number.POSITIVE_INFINITY;
  }

  private recent(key: string, now: number): number[] {
    const live = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (live.length) this.hits.set(key, live);
    else this.hits.delete(key);
    return live;
  }

  private globalCount(now: number): number {
    this.all = this.all.filter((t) => now - t < this.windowMs);
    return this.all.length;
  }

  blocked(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length >= this.max || this.globalCount(now) >= this.globalMax;
  }

  fail(key: string, now = Date.now()): void {
    const live = this.recent(key, now);
    if (live.length === 0 && this.hits.size >= this.maxKeys) this.makeRoom(now);
    // Delete then re-set so active keys move to the end of the insertion order (eviction is oldest-first).
    this.hits.delete(key);
    this.hits.set(key, [...live, now]);
    if (Number.isFinite(this.globalMax)) {
      this.all.push(now);
      if (this.all.length > this.globalMax) this.all = this.all.slice(-this.globalMax);
    }
  }

  private makeRoom(now: number): void {
    for (const k of [...this.hits.keys()]) this.recent(k, now);
    while (this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next();
      if (oldest.done) break;
      this.hits.delete(oldest.value);
    }
  }
}

/**
 * 5 failed pairing attempts per client key per 10 minutes, plus a backstop of 50 failures across all clients.
 * 50 per window caps blind guessing at about 7k codes a day however many addresses an attacker rotates through.
 * Trade-off: anyone can lock pairing for everyone for up to 10 minutes, acceptable for a single-user app.
 */
export const pairLimiter = new FailureLimiter(5, 10 * 60 * 1000, { globalMax: 50 });

/** Client IP behind cloudflared: cf-connecting-ip, else first x-forwarded-for hop. */
export function clientIp(req: Request): string {
  return (
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}
