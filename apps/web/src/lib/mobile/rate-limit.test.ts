import { describe, expect, it } from 'vitest';
import { clientIp, FailureLimiter } from './rate-limit';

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

describe('clientIp', () => {
  const cf = { QUIRE_TRUSTED_PROXY: 'cloudflare' };
  const req = (h: Record<string, string>) => new Request('http://x/', { headers: h });

  it('uses cf-connecting-ip behind the trusted proxy', () => {
    expect(clientIp(req({ 'cf-connecting-ip': '203.0.113.7' }), cf)).toBe('203.0.113.7');
  });

  it('ignores x-forwarded-for even when cf-connecting-ip is present', () => {
    const r = req({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' });
    expect(clientIp(r, cf)).toBe('203.0.113.7');
  });

  it('shares one key when only x-forwarded-for or a malformed cf header is sent', () => {
    expect(clientIp(req({ 'x-forwarded-for': '198.51.100.1' }), cf)).toBe('untrusted');
    expect(clientIp(req({ 'cf-connecting-ip': 'garbage' }), cf)).toBe('untrusted');
    expect(clientIp(req({ 'cf-connecting-ip': '1.2.3.4, 5.6.7.8' }), cf)).toBe('untrusted');
    expect(clientIp(req({ 'cf-connecting-ip': '' }), cf)).toBe('untrusted');
  });

  it('ignores every forwarded header unless the proxy is trusted', () => {
    const r = req({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' });
    expect(clientIp(r, {})).toBe('direct');
    expect(clientIp(r, { QUIRE_TRUSTED_PROXY: 'yes' })).toBe('direct');
  });

  it('keys IPv6 by /64 and unwraps IPv4-mapped addresses', () => {
    const a = clientIp(req({ 'cf-connecting-ip': '2001:DB8:1:2:aaaa::1' }), cf);
    const b = clientIp(req({ 'cf-connecting-ip': '2001:db8:1:2:bbbb::9' }), cf);
    expect(a).toBe('2001:db8:1:2::/64');
    expect(b).toBe(a);
    expect(clientIp(req({ 'cf-connecting-ip': '::ffff:203.0.113.7' }), cf)).toBe('203.0.113.7');
    expect(clientIp(req({ 'cf-connecting-ip': '2001:db8::1' }), cf)).toBe('2001:db8:0:0::/64');
  });
});
