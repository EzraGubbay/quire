// End-to-end smoke of "Sign in with passkey / Touch ID", run BY ELECTRON against the real compiled app
// (dist/main.js): opens the Lemida sign-in window from the app menu, presses the passkey button in the helper
// panel, lets the real installed browser be "signed in" by a local stand-in, and checks that the session lands in
// the `persist:lemida` partition, the sign-in window closes as signed-in, and the browser is gone.
//
// Everything is throwaway and local: a temp userData dir (so the real Lemida session, cookie file and credential
// vault are never touched), a mock Keychain, and a stand-in server instead of Lemida / Microsoft / Quire. A browser
// window opens briefly. Run: `pnpm --filter desktop smoke:passkey`.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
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
const profileDir = path.join(tmp, 'passkey-browser');
const portFile = path.join(profileDir, 'DevToolsActivePort');
/** PIDs of anything running on the hand-off profile (the directory name is unique to this run). */
function runningOn(dir) {
  try {
    return execFileSync('pgrep', ['-f', '--', `--user-data-dir=${dir}`], { encoding: 'utf8' }).trim();
  } catch {
    return ''; // pgrep exits 1 when nothing matches
  }
}
const windowTitled = (title) =>
  BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() === title);

async function main() {
  const standIn = await startStandIn();
  process.env.QUIRE_URL = standIn.origin;
  process.env.LEMIDA_LOGIN_URL = standIn.loginUrl;
  process.env.LEMIDA_HOME_URL = standIn.homeUrl;
  // A leftover from a run that died mid-sign-in: a (stand-in) browser on the app's profile, endpoint file and all.
  fs.mkdirSync(profileDir, { recursive: true });
  spawn(
    path.join(__dirname, 'fake-cdp-browser.cjs'),
    [`--user-data-dir=${profileDir}`, '--fake-scenario=guest'],
    {
      stdio: 'ignore',
      detached: true,
    },
  ).unref();
  await until('the leftover browser', () => fs.existsSync(portFile));
  require(path.join(__dirname, '..', 'dist', 'main.js')); // the real app
  await app.whenReady();
  assert.equal(app.getPath('userData'), tmp);

  // 0. The browser a crashed earlier run left on the profile (planted before the app started) was swept away.
  await until('the start-up sweep', () => !runningOn(profileDir) && !fs.existsSync(portFile));

  // 1. Open the sign-in window the way the user does: Lemida -> Sign in to Lemida…
  const lemida = session.fromPartition('persist:lemida');
  const sessionCookies = async () => (await lemida.cookies.get({})).filter((c) => c.name === SESSION_COOKIE);
  const item = await until('the Lemida menu', () =>
    Menu.getApplicationMenu()
      ?.items.find((i) => i.label === 'Lemida')
      ?.submenu?.items.find((i) => i.label.startsWith('Sign in to Lemida')),
  );
  async function openSignIn() {
    item.click();
    // The visible window on the Lemida partition (the probe's window is hidden; the page sets its own title).
    const login = await until('the sign-in window', () =>
      BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.isVisible() && w.webContents.session === lemida,
      ),
    );
    const helper = await until('the helper panel', () => windowTitled('Lemida sign-in helper'));
    await until('the helper panel to load', () => !helper.webContents.isLoading());
    await until('the passkey button', () =>
      helper.webContents.executeJavaScript(
        `!!document.getElementById('passkey-btn') && typeof window.lemidaBar?.passkey === 'function'`,
      ),
    );
    return { login, helper, panel: (js) => helper.webContents.executeJavaScript(js, true) };
  }
  let { login, helper, panel } = await openSignIn();
  const toastSays = (re) => panel(`${re}.test(document.getElementById('toast').textContent)`);

  // 2. The button is there, enabled, and fits inside the panel.
  const button = await panel(`(() => {
    const b = document.getElementById('passkey-btn');
    const r = b.getBoundingClientRect();
    return { text: b.textContent.trim(), disabled: b.disabled, bottom: r.bottom, height: r.height, panel: window.innerHeight };
  })()`);
  assert.equal(button.text, 'Sign in with passkey / Touch ID');
  assert.equal(button.disabled, false);
  assert.ok(button.height > 0 && button.bottom <= button.panel, 'the button is visible inside the panel');

  // 3. When the login page goes to Microsoft's own passkey step (which cannot work in this window), the panel
  //    says so and points at the button. Then the fullest the panel gets (saved credentials with a TOTP code,
  //    and that message, its longest) still fits without clipping.
  assert.equal(await toastSays('/work in this window/'), false);
  login.webContents.loadURL(`${standIn.origin}/common/fido/get?uiflavor=Web`).catch(() => {});
  await until('the passkey-step hint', () => toastSays('/work in this window/'));
  assert.equal(await toastSays(`/use 'Sign in with passkey \\/ Touch ID' above/`), true);
  const fullest = await panel(`(() => {
    const shown = ['setup', 'ready', 'totp-box', 'code-actions'].map((id) => document.getElementById(id));
    const before = shown.map((el) => el.style.display);
    ['none', 'flex', 'flex', 'flex'].forEach((d, i) => { shown[i].style.display = d; });
    const card = document.querySelector('.card');
    const fit = { needs: card.scrollHeight, has: card.clientHeight };
    shown.forEach((el, i) => { el.style.display = before[i]; });
    return fit;
  })()`);
  assert.ok(
    fullest.needs <= fullest.has,
    `the panel fits its tallest state (${fullest.needs} of ${fullest.has}px)`,
  );

  // 4. The sign-in window is closed while the carried-over session is still unconfirmed (the site below never
  //    accepts it). The unconfirmed cookie must not stay in the app, and the browser must be gone.
  assert.equal(standIn.state.dashboardHits.length, 0, 'nobody is signed in yet');
  standIn.state.bindToUserAgent = true;
  standIn.state.armed = true; // the stand-in signs in the next visitor to the login URL: the borrowed browser
  await panel(`document.getElementById('passkey-btn').click()`);
  await until(
    'the session to be carried into the app',
    async () => (await sessionCookies()).length === 1,
    90_000,
  );
  login.close();
  await until('the sign-in window to close', () => login.isDestroyed());
  await until('the unconfirmed session to be removed', async () => (await sessionCookies()).length === 0);
  assert.equal(runningOn(profileDir), '', 'the borrowed browser was closed');

  // 5. Again, with the window left open. The failure has to be clean: the user is told, nothing stale is left
  //    behind, the window is back on the login page for the password flow, and the app is not "signed in".
  ({ login, helper, panel } = await openSignIn());
  standIn.state.armed = true;
  await panel(`document.getElementById('passkey-btn').click()`);
  assert.equal(await panel(`document.getElementById('passkey-btn').disabled`), true, 'no double start');
  await until('the refusal to be reported', () => toastSays('/not accepted/'), 90_000);
  assert.equal(await panel(`document.getElementById('passkey-btn').disabled`), false);
  assert.equal(login.isDestroyed(), false, 'the sign-in window stays open for the password flow');
  await until('the sign-in window to return to the login page', () =>
    login.webContents.getURL().startsWith(standIn.loginUrl),
  );
  assert.deepEqual(await sessionCookies(), [], 'the refused session was removed');

  // 6. Now a site that accepts it. Press the button again.
  standIn.state.bindToUserAgent = false;
  standIn.state.dashboardHits.length = 0;
  standIn.state.armed = true;
  await panel(`document.getElementById('passkey-btn').click()`);

  // 7. The sign-in window closes by itself once the app recognises the carried-over session.
  await until('the sign-in window to close', () => login.isDestroyed(), 90_000);
  assert.ok(helper.isDestroyed(), 'the helper panel closed with it');

  // 8. The session is in the Lemida partition: the one cookie, host-only, HttpOnly, a session cookie.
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

  // 9. Both the browser and the app's own window reached the dashboard with it (two different user agents).
  const agents = new Set(standIn.state.dashboardHits.map((h) => h.userAgent));
  assert.ok(agents.size >= 2, 'the browser and the embedded window both loaded the dashboard signed in');
  assert.ok(
    ![...agents].some((ua) => /Electron/.test(ua)),
    'the embedded window kept its plain desktop user agent',
  );

  // 10. The engine reported the session as valid, the same as after a password sign-in.
  const reported = await until('the engine to report the session', () =>
    standIn.state.api.find((c) => c.path === '/api/lemida/state' && /"sessionStatus":"valid"/.test(c.body)),
  );
  assert.ok(reported);

  // 11. The session was saved for the next launch (encrypted, 0600), and the browser is gone.
  const saved = path.join(tmp, 'lemida-cookies.enc');
  await until('the saved cookie file', () => fs.existsSync(saved));
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(saved).includes(standIn.state.session), 'the saved file is not plaintext');
  assert.equal(fs.statSync(profileDir).mode & 0o777, 0o700);
  assert.equal(runningOn(profileDir), '', 'the borrowed browser was closed');
  assert.equal(fs.existsSync(portFile), false, 'no debugging endpoint is left behind');

  await standIn.close();
  console.log(
    'smoke-passkey-app: OK (start-up sweep, passkey-step hint, closed unconfirmed, refused cleanly, signed in)',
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
