// Integration tests for src/engine/passkey-browser.ts (electron-free): the whole hand-off loop over a real child
// process and a real loopback DevTools WebSocket, against the stand-in browser in scripts/fake-cdp-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { signInInBrowser, sweepPasskeyBrowser } = require(
  path.join(__dirname, '..', 'dist', 'engine', 'passkey-browser.js'),
);
const { profileProcessPattern } = require(path.join(__dirname, '..', 'dist', 'engine', 'passkey-policy.js'));

/** PIDs of running hand-off watchdogs (they wait on `kill -0 "$APP_PID"`). */
function watchdogs() {
  try {
    return execFileSync('pgrep', ['-f', 'kill -0 "\\$APP_PID"'], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .sort();
  } catch {
    return [];
  }
}

/** PIDs of anything still running on a profile directory. */
function runningOn(profileDir) {
  try {
    return execFileSync('pgrep', ['-f', '--', profileProcessPattern(profileDir)], {
      encoding: 'utf8',
    }).trim();
  } catch {
    return ''; // pgrep exits 1 when nothing matches
  }
}

const FAKE = { name: 'Fake Browser', path: path.join(__dirname, 'fake-cdp-browser.cjs') };
const HOST = 'lemida.test';
const LOGIN_URL = `https://${HOST}/auth/multioauth/login.php?userType=student`;

function run(scenario, extra = {}, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'))) {
  const record = path.join(tmp, 'argv.json');
  const trace = path.join(tmp, 'trace.jsonl');
  const logs = [];
  const controller = new AbortController();
  const promise = signInInBrowser({
    browser: FAKE,
    profileDir: path.join(tmp, 'profile'),
    loginUrl: LOGIN_URL,
    host: HOST,
    deadlineMs: 10_000,
    pollMs: 20,
    startTimeoutMs: 5000,
    closeGraceMs: 2000,
    lateStartMs: 300,
    signal: controller.signal,
    extraArgs: [`--fake-scenario=${scenario}`, `--fake-record=${record}`, `--fake-trace=${trace}`],
    log: (m) => logs.push(m),
    ...extra,
  }).finally(() => {
    // Read what the test needs before the temp dir goes away.
    promise.argv = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : null;
    promise.trace = fs.existsSync(trace)
      ? fs
          .readFileSync(trace, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
    promise.profileMode = fs.existsSync(path.join(tmp, 'profile'))
      ? fs.statSync(path.join(tmp, 'profile')).mode & 0o777
      : null;
    promise.stillRunning = runningOn(path.join(tmp, 'profile'));
    promise.portFileLeft = fs.existsSync(path.join(tmp, 'profile', 'DevToolsActivePort'));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  promise.logs = logs;
  promise.abort = () => controller.abort();
  promise.profileDir = path.join(tmp, 'profile');
  return promise;
}

test('a completed sign-in returns only the Moodle session cookie, mapped for cookies.set', async () => {
  const p = run('sign-in');
  const result = await p;
  assert.equal(result.outcome, 'signed-in');
  assert.deepEqual(result.cookies, [
    {
      name: 'MoodleSessionprod',
      value: 'fake-session-value',
      domain: HOST,
      hostOnly: true,
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'no_restriction',
    },
  ]);
});

test('the browser is launched on the app-owned profile (mode 0700), on a loopback port, at the login URL', async () => {
  const p = run('sign-in');
  await p;
  assert.equal(p.argv[0], `--user-data-dir=${p.profileDir}`);
  assert.ok(p.argv.includes('--remote-debugging-port=0'));
  assert.equal(p.argv.at(-1), LOGIN_URL);
  assert.equal(p.profileMode, 0o700);
});

test('afterwards the browser is gone and its debugging endpoint file is removed', async () => {
  const p = run('sign-in');
  await p;
  assert.equal(p.stillRunning, '');
  assert.equal(p.portFileLeft, false);
});

// --- the host check, at the wiring level --------------------------------------------------------------
// The stand-in keeps five other tabs open the whole time: the identity provider, a subdomain of Lemida, two
// look-alike hosts, and Lemida over plain http. Each would answer "signed in" if it were asked.
const LEMIDA_ORIGIN = `https://${HOST}`;

test('only the Lemida tab is ever attached to, evaluated on, or asked for cookies', async () => {
  const p = run('sign-in');
  assert.equal((await p).outcome, 'signed-in');
  assert.ok(p.trace.length >= 3, 'the stand-in saw the check');
  for (const entry of p.trace) {
    assert.equal(entry.target, 'T1', `touched ${entry.target} (${entry.url}) with ${entry.method}`);
    assert.equal(new URL(entry.url).origin, LEMIDA_ORIGIN, `${entry.method} on ${entry.url}`);
  }
  // Not on the identity provider's page (poll 1), and not on Lemida's own login page (poll 2).
  assert.deepEqual([...new Set(p.trace.map((e) => e.url))], [`${LEMIDA_ORIGIN}/my/`]);
});

test('a signed-out Lemida tab is checked, and still no other tab is touched', async () => {
  const p = run('guest', { deadlineMs: 300 });
  assert.deepEqual(await p, { outcome: 'timeout' });
  assert.ok(p.trace.some((e) => e.method === 'Runtime.evaluate'));
  assert.deepEqual([...new Set(p.trace.map((e) => e.target))], ['T1']);
  assert.ok(!p.trace.some((e) => e.method === 'Network.getCookies'), 'no cookies are read while signed out');
});

test('cookies are asked for by Lemida URL on the tab, never as the whole browser jar', async () => {
  const p = run('sign-in');
  await p;
  const reads = p.trace.filter((e) => /getCookies/.test(e.method));
  assert.ok(reads.length >= 1);
  for (const read of reads) {
    assert.equal(read.method, 'Network.getCookies');
    assert.deepEqual(
      read.urls.map((u) => new URL(u).origin),
      [LEMIDA_ORIGIN],
    );
  }
});

test('a tab that left Lemida between the listing and the check reads nothing', async () => {
  const p = run('moved-tab', { deadlineMs: 300 });
  assert.deepEqual(await p, { outcome: 'timeout' }); // never "signed in", although that page would say so
  const evaluations = p.trace.filter((e) => e.method === 'Runtime.evaluate');
  assert.ok(evaluations.length >= 1);
  assert.ok(
    evaluations.every((e) => e.answered === false),
    'the guard inside the script answered null',
  );
  assert.ok(!p.trace.some((e) => e.method === 'Network.getCookies'));
});

test('cookie values never reach the log', async () => {
  const p = run('sign-in');
  await p;
  const text = p.logs.join('\n');
  assert.match(text, /MoodleSessionprod/); // names are fine
  assert.doesNotMatch(text, /fake-session-value|microsoft|twin|bot/);
});

test('a signed-out (guest) Lemida page is not a sign-in: the wait ends at the deadline', async () => {
  const result = await run('guest', { deadlineMs: 300 });
  assert.deepEqual(result, { outcome: 'timeout' });
});

test('a signed-in page without a readable session cookie keeps waiting instead of importing nothing', async () => {
  const p = run('no-cookie', { deadlineMs: 300 });
  assert.deepEqual(await p, { outcome: 'timeout' });
  assert.match(p.logs.join('\n'), /no session cookie/);
});

test('closing the browser window ends the hand-off as closed', async () => {
  assert.deepEqual(await run('window-closed'), { outcome: 'closed' });
});

test('a browser that quits or crashes mid-way ends the hand-off as closed', async () => {
  assert.deepEqual(await run('crash'), { outcome: 'closed' });
});

test('a browser that never opens its debugging endpoint is a failure, not a user cancel', async () => {
  const result = await run('exit-immediately', { startTimeoutMs: 400 });
  assert.equal(result.outcome, 'failed');
  assert.match(result.error, /did not start/);
});

test('a stale endpoint file from an earlier run is not trusted', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  fs.mkdirSync(path.join(tmp, 'profile'));
  fs.writeFileSync(path.join(tmp, 'profile', 'DevToolsActivePort'), '9\n/devtools/browser/stale');
  const result = await run('exit-immediately', { startTimeoutMs: 400 }, tmp);
  assert.equal(result.outcome, 'failed'); // it waited for a fresh file instead of dialling the stale port
  assert.match(result.error, /did not start/);
});

test('a browser left running on the profile by an earlier run is replaced, not joined', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  const profileDir = path.join(tmp, 'profile');
  fs.mkdirSync(profileDir);
  const orphan = spawn(FAKE.path, [`--user-data-dir=${profileDir}`, '--fake-scenario=guest'], {
    stdio: 'ignore',
  });
  const orphanGone = new Promise((resolve) => orphan.once('exit', resolve));
  await new Promise((resolve) => setTimeout(resolve, 300)); // let it open its endpoint
  // The stand-in, like a real browser, will not start twice on one profile: unless the leftover is closed first,
  // the new launch just exits and the hand-off never gets an endpoint.
  const p = run('sign-in', { startTimeoutMs: 2000 }, tmp);
  assert.equal((await p).outcome, 'signed-in'); // answered by the new browser, not the signed-out orphan
  await within(orphanGone, 10_000, 'the orphan browser to exit');
  assert.equal(p.stillRunning, '');
});

test('a missing browser executable is a failure', async () => {
  const result = await run('sign-in', { browser: { name: 'Nope', path: '/nonexistent/browser-binary' } });
  assert.equal(result.outcome, 'failed');
});

test('aborting (the sign-in window was closed) closes the browser and reports closed', async () => {
  const p = run('guest', { deadlineMs: 60_000 });
  setTimeout(() => p.abort(), 150);
  const started = Date.now();
  assert.deepEqual(await p, { outcome: 'closed' });
  assert.ok(Date.now() - started < 5000, 'returned promptly');
});

test('a browser that ignores the polite close is killed after the grace period', async () => {
  const started = Date.now();
  const p = run('ignore-close', { closeGraceMs: 300 });
  assert.equal((await p).outcome, 'signed-in'); // the result is not lost
  assert.ok(Date.now() - started < 4000, 'did not wait on a browser that will not quit');
  assert.equal(p.stillRunning, '');
});

test('an already-aborted signal starts no browser at all', async () => {
  const controller = new AbortController();
  controller.abort();
  const p = run('guest', { deadlineMs: 60_000, signal: controller.signal });
  assert.deepEqual(await p, { outcome: 'closed' });
  assert.equal(p.argv, null, 'the browser was never launched');
});

test('a browser that comes up after the hand-off was cancelled is still closed', async () => {
  // The launcher returns at once; the browser itself only appears on the profile 600 ms later, after the cancel.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  const profileDir = path.join(tmp, 'profile');
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 150);
  try {
    const result = await signInInBrowser({
      browser: FAKE,
      profileDir,
      loginUrl: LOGIN_URL,
      host: HOST,
      deadlineMs: 60_000,
      pollMs: 20,
      startTimeoutMs: 10_000,
      lateStartMs: 2000,
      signal: controller.signal,
      extraArgs: ['--fake-scenario=late-launch'],
    });
    assert.deepEqual(result, { outcome: 'closed' });
    // Well past the moment the late browser came up: it must not be there, nor its endpoint file.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(runningOn(profileDir), '');
    assert.equal(fs.existsSync(path.join(profileDir, 'DevToolsActivePort')), false);
  } finally {
    await sweepPasskeyBrowser(profileDir);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- the app dies mid-sign-in ---------------------------------------------------------------------------
const HOST_SCRIPT = path.join(__dirname, 'passkey-host.cjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Fail fast instead of hanging the suite when a promise never settles. */
function within(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new assert.AssertionError({ message: `timed out waiting for ${what}` })),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
async function until(what, fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
/** Start a hand-off in its own process, wait until its browser is up, then SIGKILL that process. */
async function killedMidSignIn() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  const profileDir = path.join(tmp, 'profile');
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  const host = spawn(process.execPath, [HOST_SCRIPT, profileDir], { stdio: 'ignore' });
  await until('the browser to open its endpoint', () => fs.existsSync(portFile), 10_000);
  assert.notEqual(runningOn(profileDir), '');
  const gone = new Promise((resolve) => host.once('exit', resolve));
  host.kill('SIGKILL'); // no exit hook runs
  await gone;
  return { tmp, profileDir, portFile };
}

test('the start-up sweep closes a browser left by a killed app and removes its endpoint file', async () => {
  const { tmp, profileDir, portFile } = await killedMidSignIn();
  try {
    await sweepPasskeyBrowser(profileDir);
    assert.equal(runningOn(profileDir), '');
    assert.equal(fs.existsSync(portFile), false);
  } finally {
    await sweepPasskeyBrowser(profileDir);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('with no sweep at all, the watchdog closes the browser within seconds of the app dying', async () => {
  const { tmp, profileDir, portFile } = await killedMidSignIn();
  try {
    await until(
      'the watchdog to clean up',
      () => runningOn(profileDir) === '' && !fs.existsSync(portFile),
      10_000,
    );
  } finally {
    await sweepPasskeyBrowser(profileDir);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the sweep closes a browser nobody is watching (no app, no watchdog)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  const profileDir = path.join(tmp, 'profile');
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  fs.mkdirSync(profileDir);
  const orphan = spawn(FAKE.path, [`--user-data-dir=${profileDir}`, '--fake-scenario=guest'], {
    stdio: 'ignore',
  });
  const orphanGone = new Promise((resolve) => orphan.once('exit', resolve));
  await until('the orphan to open its endpoint', () => fs.existsSync(portFile), 10_000);
  await sweepPasskeyBrowser(profileDir);
  await within(orphanGone, 10_000, 'the orphan browser to exit');
  assert.equal(runningOn(profileDir), '');
  assert.equal(fs.existsSync(portFile), false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the sweep is a no-op on a profile that was never used', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  await sweepPasskeyBrowser(path.join(tmp, 'never-created'));
  assert.equal(fs.existsSync(path.join(tmp, 'never-created')), false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a finished hand-off leaves no watchdog behind', async () => {
  const before = new Set(watchdogs());
  await run('sign-in');
  assert.deepEqual(
    watchdogs().filter((pid) => !before.has(pid)),
    [],
  );
});

test('within rejects when the promise never settles', async () => {
  await assert.rejects(within(new Promise(() => {}), 50, 'x'), /timed out waiting for x/);
});
