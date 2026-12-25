import { isIP } from 'node:net';

import { FailureLimiter } from '@/core/limits/limiter';

export { FailureLimiter, type FailureLimiterOptions } from '@/core/limits/limiter';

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
