// End-to-end smoke of "Sign in with passkey / Touch ID", run BY ELECTRON against the real compiled app
// (dist/main.js): opens the Lemida sign-in window from the app menu, presses the passkey button in the helper
// panel, lets the real installed browser be "signed in" by a local stand-in, and checks that the session lands in
// the `persist:lemida` partition, the sign-in window closes as signed-in, and the browser is gone.
//
// Everything is throwaway and local: a temp userData dir (so the real Lemida session, cookie file and credential
// vault are never touched), a mock Keychain, and a stand-in server instead of Lemida / Microsoft / Quire. A browser
// window opens briefly. Run: `pnpm --filter desktop smoke:passkey`.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, session } = require('electron');
const { startStandIn, SESSION_COOKIE } = require('./passkey-standin.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-app-smoke-'));
app.setPath('userData', tmp); // before `ready`, so no session is ever created in the real profile
app.commandLine.appendSwitch('use-mock-keychain'); // never touch (or prompt for) the real Keychain
process.env.QUIRE_USER_DATA_DIR = tmp;
process.env.LEMIDA_AUTO_SYNC_MINUTES = '0';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
const windowTitled = (title) =>
  BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() === title);

async function main() {
  const standIn = await startStandIn();
  process.env.QUIRE_URL = standIn.origin;
  process.env.LEMIDA_LOGIN_URL = standIn.loginUrl;
  process.env.LEMIDA_HOME_URL = standIn.homeUrl;
  require(path.join(__dirname, '..', 'dist', 'main.js')); // the real app
  await app.whenReady();
  assert.equal(app.getPath('userData'), tmp);

  // 1. Open the sign-in window the way the user does: Lemida -> Sign in to Lemida…
  const item = await until('the Lemida menu', () =>
    Menu.getApplicationMenu()
      ?.items.find((i) => i.label === 'Lemida')
      ?.submenu?.items.find((i) => i.label.startsWith('Sign in to Lemida')),
  );
  item.click();
  const login = await until('the sign-in window', () => windowTitled('Sign in to Lemida'));
  const helper = await until('the helper panel', () => windowTitled('Lemida sign-in helper'));
  await until('the helper panel to load', () => !helper.webContents.isLoading());

  // 2. The button is there, enabled, and fits inside the panel.
  const button = await until('the passkey button', () =>
    helper.webContents.executeJavaScript(`(() => {
      const b = document.getElementById('passkey-btn');
      if (!b || typeof window.lemidaBar?.passkey !== 'function') return null;
      const r = b.getBoundingClientRect();
      return { text: b.textContent.trim(), disabled: b.disabled, bottom: r.bottom, height: r.height, panel: window.innerHeight };
    })()`),
  );
  assert.equal(button.text, 'Sign in with passkey / Touch ID');
  assert.equal(button.disabled, false);
  assert.ok(button.height > 0 && button.bottom <= button.panel, 'the button is visible inside the panel');
  // The fullest the panel gets (saved credentials with a TOTP code, and a message showing) still fits.
  const fullest = await helper.webContents.executeJavaScript(`(() => {
    const shown = ['setup', 'ready', 'totp-box', 'code-actions'].map((id) => document.getElementById(id));
    const before = shown.map((el) => el.style.display);
    const toast = document.getElementById('toast');
    ['none', 'flex', 'flex', 'flex'].forEach((d, i) => { shown[i].style.display = d; });
    toast.textContent = 'Session not accepted; use the password';
    const fits = document.querySelector('.card').scrollHeight <= window.innerHeight;
    shown.forEach((el, i) => { el.style.display = before[i]; });
    toast.textContent = '';
    return fits;
  })()`);
  assert.ok(fullest, 'the panel fits its tallest state');

  // 3. First a site that refuses the carried-over session (it binds the session to the browser that signed in).
  //    The failure has to be clean: the user is told, nothing stale is left behind, the window is back on the
  //    login page for the password flow, and the app does not think it is signed in.
  assert.equal(standIn.state.dashboardHits.length, 0, 'nobody is signed in yet');
  const lemida = session.fromPartition('persist:lemida');
  const panel = (js) => helper.webContents.executeJavaScript(js, true);
  standIn.state.bindToUserAgent = true;
  standIn.state.armed = true; // the stand-in signs in the next visitor to the login URL: the borrowed browser
  await panel(`document.getElementById('passkey-btn').click()`);
  assert.equal(await panel(`document.getElementById('passkey-btn').disabled`), true, 'no double start');
  await until(
    'the refusal to be reported',
    () => panel(`/not accepted/.test(document.getElementById('toast').textContent)`),
    90_000,
  );
  assert.equal(await panel(`document.getElementById('passkey-btn').disabled`), false);
  assert.equal(login.isDestroyed(), false, 'the sign-in window stays open for the password flow');
  await until('the sign-in window to return to the login page', () =>
    login.webContents.getURL().startsWith(standIn.loginUrl),
  );
  assert.deepEqual(
    (await lemida.cookies.get({})).filter((c) => c.name === SESSION_COOKIE),
    [],
    'the refused session was removed',
  );

  // 4. Now a site that accepts it. Press the button again.
  standIn.state.bindToUserAgent = false;
  standIn.state.dashboardHits.length = 0;
  standIn.state.armed = true;
  await panel(`document.getElementById('passkey-btn').click()`);

  // 5. The sign-in window closes by itself once the app recognises the carried-over session.
  await until('the sign-in window to close', () => login.isDestroyed(), 90_000);
  assert.ok(helper.isDestroyed(), 'the helper panel closed with it');

  // 6. The session is in the Lemida partition: the one cookie, host-only, HttpOnly, a session cookie.
  const jar = await lemida.cookies.get({});
  const moodle = jar.filter((c) => c.name === SESSION_COOKIE);
  assert.equal(moodle.length, 1, 'exactly one Moodle session cookie');
  assert.ok(moodle[0].value === standIn.state.session, 'it is the session the browser signed in');
  assert.equal(moodle[0].hostOnly, true);
  assert.equal(moodle[0].httpOnly, true);
  assert.equal(moodle[0].session, true);
  assert.equal(moodle[0].sameSite, 'lax');
  assert.ok(
    !jar.some((c) => c.name === 'botmanager' || c.name === 'MOODLEID1_smoke'),
    'nothing else came over',
  );

  // 7. Both the browser and the app's own window reached the dashboard with it (two different user agents).
  const agents = new Set(standIn.state.dashboardHits.map((h) => h.userAgent));
  assert.ok(agents.size >= 2, 'the browser and the embedded window both loaded the dashboard signed in');
  assert.ok(
    ![...agents].some((ua) => /Electron/.test(ua)),
    'the embedded window kept its plain desktop user agent',
  );

  // 8. The engine reported the session as valid, the same as after a password sign-in.
  const reported = await until('the engine to report the session', () =>
    standIn.state.api.find((c) => c.path === '/api/lemida/state' && /"sessionStatus":"valid"/.test(c.body)),
  );
  assert.ok(reported);

  // 9. The session was saved for the next launch (encrypted, 0600), and the browser is gone.
  const saved = path.join(tmp, 'lemida-cookies.enc');
  await until('the saved cookie file', () => fs.existsSync(saved));
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(saved).includes(standIn.state.session), 'the saved file is not plaintext');
  const profileDir = path.join(tmp, 'passkey-browser');
  assert.equal(fs.statSync(profileDir).mode & 0o777, 0o700);
  let running = '';
  try {
    running = execFileSync('pgrep', ['-f', profileDir], { encoding: 'utf8' });
  } catch {
    // pgrep exits 1 when nothing matches
  }
  assert.equal(running.trim(), '', 'the borrowed browser was closed');

  await standIn.close();
  console.log(
    'smoke-passkey-app: OK (menu -> helper button -> browser hand-off: refused cleanly, then signed in)',
  );
}

main().then(
  () => {
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(0);
  },
  (err) => {
    console.error(err);
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(1);
  },
);
