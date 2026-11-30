// Smoke for the passkey hand-off against a REAL browser (dist/engine/passkey-browser.js): launches the installed
// Chrome / Brave headless on a throwaway profile, lets a local stand-in "sign it in", and checks that exactly the
// session cookie comes back over the DevTools protocol and that the browser is gone afterwards.
//
// Needs an installed browser, so it is not part of `pnpm test` (it skips, exit 0, when none is found). No real
// site is contacted and no real account is involved. Run: `pnpm --filter desktop smoke:passkey`.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dist = (m) => require(path.join(__dirname, '..', 'dist', 'engine', m));
const { signInInBrowser } = dist('passkey-browser.js');
const { findBrowser } = dist('passkey-policy.js');
const { toSetDetails } = dist('session-policy.js');
const { startStandIn, SESSION_COOKIE } = require('./passkey-standin.cjs');

(async () => {
  const browser = findBrowser(fs.existsSync, os.homedir(), process.env.LEMIDA_PASSKEY_BROWSER);
  if (!browser) {
    console.log('smoke-passkey: SKIPPED (no Chrome or Brave installed)');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-smoke-'));
  const profileDir = path.join(tmp, 'passkey-browser');
  const standIn = await startStandIn();
  const logs = [];
  try {
    // 1. Nobody signs in: the hand-off must wait, then give up, and never invent a session.
    const waited = await signInInBrowser({
      browser,
      profileDir,
      loginUrl: standIn.loginUrl,
      host: standIn.host,
      deadlineMs: 4000,
      pollMs: 300,
      signal: new AbortController().signal,
      extraArgs: ['--headless=new'],
    });
    assert.deepEqual(waited, { outcome: 'timeout' }, 'a signed-out page is not a sign-in');

    // 2. The stand-in signs the browser in (as a completed passkey would).
    standIn.state.armed = true;
    const result = await signInInBrowser({
      browser,
      profileDir,
      loginUrl: standIn.loginUrl,
      host: standIn.host,
      deadlineMs: 30_000,
      pollMs: 300,
      signal: new AbortController().signal,
      extraArgs: ['--headless=new'],
      log: (m) => logs.push(m),
    });
    assert.equal(result.outcome, 'signed-in');
    assert.equal(result.cookies.length, 1, 'only the session cookie is returned');
    const [cookie] = result.cookies;
    assert.equal(cookie.name, SESSION_COOKIE);
    assert.ok(
      cookie.value === standIn.state.session,
      'the session value read over CDP is the one the site set',
    );
    assert.equal(cookie.hostOnly, true);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, false);
    assert.equal(cookie.sameSite, 'lax');
    assert.equal('expirationDate' in cookie, false, 'a session cookie has no expiry');
    const details = toSetDetails(cookie);
    assert.equal(details.url, 'http://127.0.0.1/');
    assert.equal('domain' in details, false, 'host-only: set without a domain');
    assert.ok(!logs.join('\n').includes(standIn.state.session), 'the cookie value is never logged');
    assert.equal(standIn.state.dashboardHits.length > 0, true, 'the browser reached the dashboard signed in');

    // 3. The profile is private to the user and the browser is no longer running on it.
    assert.equal(fs.statSync(profileDir).mode & 0o777, 0o700);
    let running = '';
    try {
      running = execFileSync('pgrep', ['-f', profileDir], { encoding: 'utf8' });
    } catch {
      // pgrep exits 1 when nothing matches
    }
    assert.equal(running.trim(), '', 'the browser was closed');
    assert.equal(
      fs.existsSync(path.join(profileDir, 'DevToolsActivePort')),
      false,
      'no endpoint is left behind',
    );
    console.log(
      `smoke-passkey: OK (${browser.name}: waits when signed out, returns 1 cookie when signed in)`,
    );
  } finally {
    await standIn.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
