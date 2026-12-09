import { isIP } from 'node:net';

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

/** First four hextets of an IPv6 address, lower-cased, as a /64 key. Caller has checked `isIP(ip) === 6`. */
function ipv6Prefix64(ip: string): string {
  const bare = (ip.split('%')[0] ?? ip).toLowerCase();
  const [head, tail] = bare.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail === undefined ? [] : tail ? tail.split(':') : [];
  const fill =
    tail === undefined ? [] : Array<string>(Math.max(0, 8 - headParts.length - tailParts.length)).fill('0');
  const hextets = [...headParts, ...fill, ...tailParts].slice(0, 4).map((h) => h.replace(/^0+(?=.)/, ''));
  return `${hextets.join(':')}::/64`;
}

/**
 * Limiter key for the requesting client. Only `cf-connecting-ip` is ever read, and only when
 * QUIRE_TRUSTED_PROXY=cloudflare (the deployment's sole public ingress is Cloudflare, which overwrites that header).
 * `x-forwarded-for` is never read: clients can send it. Anything of unknown provenance collapses into one shared
 * key, which can only make the limiter stricter. IPv6 clients are keyed by /64 so one host cannot rotate through it.
 */
export function clientIp(req: Request, env: Record<string, string | undefined> = process.env): string {
  if (env.QUIRE_TRUSTED_PROXY !== 'cloudflare') return 'direct';
  const raw = req.headers.get('cf-connecting-ip')?.trim() ?? '';
  const kind = isIP(raw);
  if (kind === 4) return raw;
  if (kind === 6) {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(raw);
    if (mapped?.[1] && isIP(mapped[1]) === 4) return mapped[1];
    return ipv6Prefix64(raw);
  }
  return 'untrusted';
}
