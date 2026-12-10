// Unit tests for src/engine/passkey-policy.ts (electron-free): browser discovery, how the browser is launched,
// where its debugging endpoint is, "which tab is Lemida", and the CDP cookie -> Electron `cookies.set` mapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  browserCandidates,
  findBrowser,
  browserArgs,
  bundleOf,
  launchCommand,
  parseDevToolsActivePort,
  profileProcessPattern,
  passkeyProfileName,
  WATCHDOG_SCRIPT,
  watchdogEnv,
  pageTargets,
  siteOf,
  onLemida,
  lemidaTabs,
  guardedSignalsScript,
  isPasskeyStep,
  cdpSameSite,
  cdpToStoredCookie,
  cookiesToImport,
} = require(path.join(__dirname, '..', 'dist', 'engine', 'passkey-policy.js'));
const { toSetDetails } = require(path.join(__dirname, '..', 'dist', 'engine', 'session-policy.js'));
const { decideLoggedIn } = require(path.join(__dirname, '..', 'dist', 'engine', 'moodle.js'));
const vm = require('node:vm');

const HOST = 'lemida.biu.ac.il';
const HOME = '/Users/someone';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

// --- browser discovery ------------------------------------------------------------------------------
test('discovery prefers Chrome, then Brave, each in /Applications before ~/Applications', () => {
  assert.deepEqual(
    browserCandidates(HOME, undefined, 'darwin').map((b) => b.path),
    [CHROME, `${HOME}${CHROME}`, BRAVE, `${HOME}${BRAVE}`],
  );
});

test('discovery picks Chrome when both browsers are installed', () => {
  const found = findBrowser(() => true, HOME, undefined, 'darwin');
  assert.deepEqual(found, { name: 'Google Chrome', path: CHROME });
});

test('discovery falls back to Brave when Chrome is missing', () => {
  const found = findBrowser((p) => p === BRAVE, HOME, undefined, 'darwin');
  assert.deepEqual(found, { name: 'Brave', path: BRAVE });
});

test('discovery finds a browser installed only in ~/Applications', () => {
  const found = findBrowser((p) => p === `${HOME}${CHROME}`, HOME, undefined, 'darwin');
  assert.equal(found.path, `${HOME}${CHROME}`);
});

test('discovery reports no browser instead of guessing', () => {
  assert.equal(
    findBrowser(() => false, HOME, undefined, 'darwin'),
    null,
  );
});

test('discovery has no built-in paths off macOS', () => {
  assert.deepEqual(browserCandidates(HOME, undefined, 'linux'), []);
  assert.equal(
    findBrowser(() => true, HOME, undefined, 'linux'),
    null,
  );
});

test('an explicit override replaces the list, and still has to exist', () => {
  assert.deepEqual(browserCandidates(HOME, '/opt/chromium/chrome', 'linux'), [
    { name: 'chrome', path: '/opt/chromium/chrome' },
  ]);
  assert.equal(
    findBrowser(() => false, HOME, '/opt/chromium/chrome', 'darwin'),
    null,
  );
  assert.equal(
    findBrowser((p) => p === CHROME, HOME, '/opt/chromium/chrome', 'darwin'),
    null,
  );
});

// --- launch ------------------------------------------------------------------------------------------
test('the browser runs on the app-owned profile, with the URL last', () => {
  const args = browserArgs('/data/passkey-browser', 'https://lemida.biu.ac.il/login', ['--headless=new']);
  assert.equal(args[0], '--user-data-dir=/data/passkey-browser');
  assert.ok(args.includes('--headless=new'));
  assert.equal(args.at(-1), 'https://lemida.biu.ac.il/login');
});

test('the debugging port is OS-picked and loopback-only, and never opened to web pages', () => {
  const args = browserArgs('/p', 'https://x/');
  assert.ok(args.includes('--remote-debugging-port=0'));
  assert.doesNotMatch(args.join(' '), /remote-debugging-address|remote-allow-origins|remote-debugging-pipe/);
});

test('nothing hides the debugging channel from the site', () => {
  const joined = browserArgs('/p', 'https://x/').join(' ');
  assert.doesNotMatch(joined, /AutomationControlled|disable-blink-features|user-agent|enable-automation/i);
});

test('an executable inside an app bundle knows its bundle; a bare executable has none', () => {
  assert.equal(bundleOf(CHROME), '/Applications/Google Chrome.app');
  assert.equal(bundleOf(`${HOME}${BRAVE}`), `${HOME}/Applications/Brave Browser.app`);
  assert.equal(bundleOf('/usr/bin/chromium'), null);
  assert.equal(bundleOf('/Applications/Google Chrome.app'), null);
  assert.equal(
    bundleOf('/Applications/X.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper'),
    '/Applications/X.app/Contents/Frameworks/Helper.app',
  );
});

test('on macOS an app bundle is started through LaunchServices as a new instance', () => {
  const cmd = launchCommand({ name: 'Google Chrome', path: CHROME }, ['--a', 'https://x/'], 'darwin');
  assert.deepEqual(cmd, {
    command: '/usr/bin/open',
    args: ['-n', '-a', '/Applications/Google Chrome.app', '--args', '--a', 'https://x/'],
    viaLauncher: true,
  });
  // `-F` (fresh) would throw away the saved window state of the user's own browser; `-W` would block.
  assert.ok(!cmd.args.includes('-F') && !cmd.args.includes('-W'));
});

test('a bare executable, or any browser off macOS, is spawned directly', () => {
  assert.deepEqual(launchCommand({ name: 'chromium', path: '/usr/bin/chromium' }, ['--a'], 'darwin'), {
    command: '/usr/bin/chromium',
    args: ['--a'],
    viaLauncher: false,
  });
  assert.deepEqual(launchCommand({ name: 'Google Chrome', path: CHROME }, ['--a'], 'linux'), {
    command: CHROME,
    args: ['--a'],
    viaLauncher: false,
  });
});

// --- the debugging endpoint --------------------------------------------------------------------------
test('DevToolsActivePort gives a loopback WebSocket URL', () => {
  const id = '0b1d6f1c-5f0e-4a43-9f0b-2f3f0b7a9c11';
  assert.equal(
    parseDevToolsActivePort(`51234\n/devtools/browser/${id}`),
    `ws://127.0.0.1:51234/devtools/browser/${id}`,
  );
  assert.equal(
    parseDevToolsActivePort(`51234\n/devtools/browser/${id}\n`),
    `ws://127.0.0.1:51234/devtools/browser/${id}`,
  );
});

test('a missing, half-written or unexpected DevToolsActivePort is "not ready", never a guess', () => {
  assert.equal(parseDevToolsActivePort(''), null);
  assert.equal(parseDevToolsActivePort('51234'), null); // the path line is not written yet
  assert.equal(parseDevToolsActivePort('51234\n'), null);
  assert.equal(parseDevToolsActivePort('0\n/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('70000\n/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('port\n/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('51234\n/json/version'), null);
  // The host is always 127.0.0.1: nothing in the file can point the client somewhere else.
  assert.equal(parseDevToolsActivePort('51234\n@evil.example/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('51234\n/devtools/browser/abc@evil.example/x'), null);
});

test('the process pattern matches this profile only', () => {
  const dir = '/Users/someone/Library/Application Support/desktop/passkey-browser';
  const re = new RegExp(profileProcessPattern(dir));
  assert.match(`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${dir} --x`, re);
  assert.match(`chrome --type=renderer --user-data-dir=${dir}`, re);
  // The app's own helpers run on the parent directory; another profile shares a prefix; a dot is not a wildcard.
  assert.doesNotMatch('Helper --user-data-dir=/Users/someone/Library/Application Support/desktop --x', re);
  assert.doesNotMatch(`chrome --user-data-dir=${dir}-other`, re);
  assert.doesNotMatch(`chrome --user-data-dir=${dir}/Default`, re);
  assert.doesNotMatch(`chrome --user-data-dir=${dir.replace('desktop/', 'desktop.')}`, re);
  assert.match(`x --user-data-dir=/tmp/a+b(1)/p`, new RegExp(profileProcessPattern('/tmp/a+b(1)/p')));
  // Anchored on both sides: the flag has to be a whole argument, not the tail of another one.
  assert.doesNotMatch(`chrome --not--user-data-dir=${dir}`, re);
  assert.doesNotMatch(`chrome --proxy=x--user-data-dir=${dir} --y`, re);
  assert.match(`--user-data-dir=${dir}`, re);
});

test('the watchdog gets every value through its environment, never spliced into the script', () => {
  const dir = "/tmp/it's a; rm -rf $HOME `x`/profile";
  const env = watchdogEnv(4242, dir, `${dir}/DevToolsActivePort`, '/usr/bin:/bin');
  assert.deepEqual(env, {
    PATH: '/usr/bin:/bin',
    APP_PID: '4242',
    PATTERN: profileProcessPattern(dir),
    PORT_FILE: `${dir}/DevToolsActivePort`,
  });
  assert.ok(!WATCHDOG_SCRIPT.includes('4242') && !WATCHDOG_SCRIPT.includes('/tmp/'));
  // It waits on the app, then kills by the pattern and removes the endpoint file. Each use is quoted.
  assert.match(WATCHDOG_SCRIPT, /kill -0 "\$APP_PID"/);
  assert.match(WATCHDOG_SCRIPT, /pkill -9 -f -- "\$PATTERN"/);
  assert.match(WATCHDOG_SCRIPT, /rm -f "\$PORT_FILE"/);
  // Its own command line must not look like a browser on the profile, or it would kill itself.
  assert.doesNotMatch(`/bin/sh -c ${WATCHDOG_SCRIPT}`, new RegExp(profileProcessPattern(dir)));
});

// --- success detection: which tabs are worth checking -----------------------------------------------
const tab = (url, type = 'page', targetId = url) => ({ targetId, type, url });

test('only tabs count as open pages', () => {
  const targets = [tab('https://a/'), tab('https://a/sw.js', 'service_worker'), tab('', 'browser')];
  assert.deepEqual(pageTargets(targets), [tab('https://a/')]);
  assert.deepEqual(pageTargets([tab('https://a/sw.js', 'service_worker')]), []);
});

const SITE = { protocol: 'https:', hostname: HOST };

test('the site is the login URL scheme plus the exact hostname', () => {
  assert.deepEqual(siteOf(`https://${HOST}/auth/multioauth/login.php?userType=student`, HOST), SITE);
  assert.deepEqual(siteOf('http://127.0.0.1:4100/login', '127.0.0.1'), {
    protocol: 'http:',
    hostname: '127.0.0.1',
  });
  assert.equal(siteOf('not a url', HOST), null);
  assert.equal(siteOf('file:///etc/passwd', HOST), null);
  assert.equal(siteOf(`https://${HOST}/`, ''), null);
});

test('a tab on the Lemida dashboard is a candidate', () => {
  assert.equal(lemidaTabs([tab(`https://${HOST}/my/`)], SITE).length, 1);
  assert.equal(lemidaTabs([tab(`https://${HOST}/course/view.php?id=7`)], SITE).length, 1);
});

test('Microsoft, the Moodle login page and the bot check are never candidates', () => {
  const targets = [
    tab('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x'),
    tab(`https://${HOST}/login/index.php`),
    tab(`https://${HOST}/auth/multioauth/login.php?userType=student`),
    tab('https://validate.perfdrive.com/captcha?ssa=1'),
    tab('about:blank'),
    tab('chrome://newtab/'),
    tab('not a url'),
  ];
  // The multioauth start URL is on the host and not under /login/: it is checked, and judged by its DOM.
  assert.deepEqual(
    lemidaTabs(targets, SITE).map((t) => t.url),
    [`https://${HOST}/auth/multioauth/login.php?userType=student`],
  );
});

test('another host is not Lemida: not a subdomain, a look-alike, a parent domain or a sibling', () => {
  const others = [
    `https://sub.${HOST}/my/`, // a subdomain
    `https://x${HOST}/my/`, // the host name as a suffix
    `https://${HOST}.example.com/my/`, // the host name as a prefix
    `https://${HOST}x/my/`,
    'https://biu.ac.il/my/', // the parent domain
    'https://other.biu.ac.il/my/', // a sibling
    `https://example.com/${HOST}/my/`, // only in the path
    `https://example.com/my/?next=https://${HOST}/my/`, // only in the query
    `https://${HOST}@example.com/my/`, // only as the user name
  ];
  for (const url of others) {
    assert.equal(onLemida(url, SITE), false, url);
    assert.deepEqual(lemidaTabs([tab(url)], SITE), [], url);
  }
  // Case and a trailing dot aside, the exact host is the only thing that matches.
  assert.equal(onLemida(`https://${HOST.toUpperCase()}/my/`, SITE), true);
  assert.equal(onLemida(`https://${HOST}:8443/my/`, SITE), true); // cookies are not scoped by port
});

test('Lemida over another scheme is not the Lemida site', () => {
  assert.equal(onLemida(`http://${HOST}/my/`, SITE), false);
  assert.deepEqual(lemidaTabs([tab(`http://${HOST}/my/`)], SITE), []);
  assert.equal(onLemida(`ftp://${HOST}/my/`, SITE), false);
  // ...and the http stand-in used by the smokes only matches http.
  const local = { protocol: 'http:', hostname: '127.0.0.1' };
  assert.equal(onLemida('http://127.0.0.1:4100/my/', local), true);
  assert.equal(onLemida('https://127.0.0.1:4100/my/', local), false);
});

test('a non-page target on the Lemida host is not a candidate', () => {
  assert.deepEqual(lemidaTabs([tab(`https://${HOST}/my/`, 'service_worker')], SITE), []);
});

// The script that is actually sent to a tab, run against a stand-in page.
function runOnPage(script, url, bodyClass = 'userloggedin') {
  const u = new URL(url);
  const document = { body: { className: bodyClass }, querySelector: () => null };
  return vm.runInNewContext(script, { location: { protocol: u.protocol, hostname: u.hostname }, document });
}

test('the check sent to a tab answers only when it really runs on the Lemida site', () => {
  const script = guardedSignalsScript(SITE);
  const onLemidaPage = runOnPage(script, `https://${HOST}/my/`);
  assert.equal(onLemidaPage.bodyClass, 'userloggedin');
  assert.equal(decideLoggedIn(`https://${HOST}/my/`, onLemidaPage), true);
  // A tab that has moved on since it was listed: null, although that page would "look signed in".
  for (const url of [
    'https://login.microsoftonline.com/common/login',
    `https://sub.${HOST}/my/`,
    `https://x${HOST}/my/`,
    `https://${HOST}.example.com/my/`,
    `http://${HOST}/my/`,
  ]) {
    assert.equal(runOnPage(script, url), null, url);
  }
});

test('the guard is built from the site as data: a strange host name cannot become code', () => {
  const script = guardedSignalsScript({ protocol: 'https:', hostname: '"; globalThis.pwned = 1; "' });
  const context = { location: { protocol: 'https:', hostname: HOST }, document: { body: { className: '' } } };
  assert.equal(vm.runInNewContext(script, context), null);
  assert.equal('pwned' in context, false);
});

test('the passkey step is recognised from the URL path alone', () => {
  assert.equal(isPasskeyStep('https://login.microsoft.com/common/fido/get?uiflavor=Web'), true);
  assert.equal(
    isPasskeyStep('https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/fido/get'),
    true,
  );
  assert.equal(isPasskeyStep('https://login.microsoftonline.com/common/FIDO/get'), true);
  assert.equal(isPasskeyStep('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1'), false);
  assert.equal(isPasskeyStep('https://login.microsoftonline.com/common/login'), false);
  // Only the path counts: not a query value, not a fragment, not a file called "fido".
  assert.equal(isPasskeyStep('https://login.microsoftonline.com/common/login?next=/fido/get'), false);
  assert.equal(isPasskeyStep('https://login.microsoftonline.com/common/login#/fido/'), false);
  assert.equal(isPasskeyStep('https://example.com/fido'), false);
  assert.equal(isPasskeyStep('not a url'), false);
  assert.equal(isPasskeyStep(''), false);
});

// --- cookie mapping: CDP -> StoredCookie -> Electron cookies.set ------------------------------------
const cdp = (extra = {}) => ({
  name: 'MoodleSessionprod',
  value: 'v',
  domain: HOST,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: true,
  session: true,
  ...extra,
});

test('SameSite is translated to the spelling Electron expects', () => {
  assert.equal(cdpSameSite('Strict'), 'strict');
  assert.equal(cdpSameSite('Lax'), 'lax');
  assert.equal(cdpSameSite('None'), 'no_restriction');
  assert.equal(cdpSameSite(undefined), 'unspecified');
  assert.equal(cdpSameSite('something-new'), 'unspecified');
});

test('a host-only session cookie stays host-only and gets no expiry', () => {
  const stored = cdpToStoredCookie(cdp({ sameSite: 'None' }));
  assert.equal(stored.hostOnly, true);
  assert.equal('expirationDate' in stored, false);
  const details = toSetDetails(stored);
  assert.deepEqual(details, {
    url: `https://${HOST}/`,
    name: 'MoodleSessionprod',
    value: 'v',
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'no_restriction',
  });
  assert.equal('domain' in details, false); // a `domain` would turn it into a domain cookie (bug 8)
});

test('a domain cookie keeps its leading-dot domain', () => {
  const stored = cdpToStoredCookie(cdp({ name: 'pref', domain: '.biu.ac.il' }));
  assert.equal(stored.hostOnly, false);
  const details = toSetDetails(stored);
  assert.equal(details.domain, '.biu.ac.il');
  assert.equal(details.url, 'https://biu.ac.il/');
});

test('a persistent cookie keeps its expiry; 0 and -1 mean session', () => {
  assert.equal(
    cdpToStoredCookie(cdp({ session: false, expires: 1999999999.5 })).expirationDate,
    1999999999.5,
  );
  assert.equal('expirationDate' in cdpToStoredCookie(cdp({ session: false, expires: 0 })), false);
  assert.equal('expirationDate' in cdpToStoredCookie(cdp({ session: false, expires: -1 })), false);
  assert.equal('expirationDate' in cdpToStoredCookie(cdp({ session: true, expires: 1999999999 })), false);
});

test('secure and httpOnly are carried, and default to false when CDP omits them', () => {
  const plain = cdpToStoredCookie({ name: 'a', value: 'b', domain: 'localhost' });
  assert.equal(plain.secure, false);
  assert.equal(plain.httpOnly, false);
  assert.equal(plain.path, '/');
  assert.equal(toSetDetails(plain).url, 'http://localhost/'); // an insecure cookie is set over http
  const strict = cdpToStoredCookie(cdp({ path: '/mod', sameSite: 'Strict' }));
  assert.equal(toSetDetails(strict).url, `https://${HOST}/mod`);
  assert.equal(toSetDetails(strict).sameSite, 'strict');
});

test('only the host-only Moodle session cookie of the Lemida host is imported', () => {
  const jar = [
    cdp(),
    cdp({ value: 'twin', domain: `.${HOST}` }), // a domain twin: never
    cdp({ name: '__uzma', domain: `.${HOST}` }), // bot manager
    cdp({ name: 'MOODLEID1_prod' }), // not the session
    cdp({ name: 'ESTSAUTH', domain: '.login.microsoftonline.com' }), // Microsoft sign-in
    cdp({ domain: 'other.biu.ac.il' }), // another host's Moodle
    cdp({ value: 'partitioned', partitionKey: { topLevelSite: 'https://example.com' } }),
  ];
  const picked = cookiesToImport(jar, HOST);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].name, 'MoodleSessionprod');
  assert.equal(picked[0].value, 'v');
  assert.equal(picked[0].hostOnly, true);
});

test('nothing is imported for an unknown host or an empty jar', () => {
  assert.deepEqual(cookiesToImport([cdp()], ''), []);
  assert.deepEqual(cookiesToImport([], HOST), []);
});

test('dev and packaged builds use different passkey profiles, so one sweep cannot kill the other build', () => {
  assert.equal(passkeyProfileName(true), 'passkey-browser');
  assert.notEqual(passkeyProfileName(false), passkeyProfileName(true));
  const dir = (name) => path.join('/tmp/userData', name);
  const packaged = new RegExp(profileProcessPattern(dir(passkeyProfileName(true))));
  const dev = new RegExp(profileProcessPattern(dir(passkeyProfileName(false))));
  assert.equal(packaged.test(`browser --user-data-dir=${dir(passkeyProfileName(false))} --foo`), false);
  assert.equal(dev.test(`browser --user-data-dir=${dir(passkeyProfileName(true))} --foo`), false);
});
