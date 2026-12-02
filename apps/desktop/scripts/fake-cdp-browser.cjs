#!/usr/bin/env node
// A stand-in "browser" for scripts/passkey-browser.test.cjs: opens a loopback DevTools endpoint the way Chromium
// does (a WebSocket on an OS-picked port, announced in <profile>/DevToolsActivePort) and speaks just enough of the
// protocol to play one sign-in scenario. Not a test file itself.
//
//   --fake-scenario=<name>   sign-in | guest | window-closed | crash | exit-immediately | ignore-close | no-cookie
//                            | moved-tab | late-launch
//   --fake-record=<file>     write the argv it was launched with (so the test can check the browser flags)
//   --fake-trace=<file>      append one JSON line per page-level command: which tab it touched, at which URL
//
// Like a real Chromium it refuses to start twice on one profile: a second launch finds the first one's lock and
// exits at once (the real one hands its URL to the first instance), without opening an endpoint of its own.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const scenario = arg('fake-scenario') ?? 'sign-in';
const record = arg('fake-record');
const trace = arg('fake-trace');
const profileDir = arg('user-data-dir');
if (record) fs.writeFileSync(record, JSON.stringify(process.argv.slice(2)));
if (scenario === 'exit-immediately' || !profileDir) process.exit(0);
if (scenario === 'late-launch') {
  // Like a launcher that has returned while the browser is still coming up: this process is gone at once, and
  // the browser (signed out, `guest`) appears on the profile a moment later. Nothing matching the profile
  // exists in between: the arguments travel in the environment.
  const args = process.argv
    .slice(2)
    .map((a) => (a.startsWith('--fake-scenario=') ? '--fake-scenario=guest' : a));
  require('node:child_process')
    .spawn(
      process.execPath,
      [
        '-e',
        'setTimeout(() => { const a = JSON.parse(process.env.FAKE_ARGS);' +
          ' require("node:child_process").spawn(a[0], a.slice(1), { detached: true, stdio: "ignore" }).unref(); }, 600)',
      ],
      {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, FAKE_ARGS: JSON.stringify([__filename, ...args]) },
      },
    )
    .unref();
  process.exit(0);
}

const lock = path.join(profileDir, 'fake-singleton.lock');
try {
  process.kill(Number(fs.readFileSync(lock, 'utf8')), 0);
  process.exit(0); // another instance owns the profile
} catch {
  fs.writeFileSync(lock, String(process.pid)); // no lock, or its owner is gone
}

const HOST = 'lemida.test';
// The cookie jar after a sign-in: the Moodle session, a domain twin, bot-manager and Microsoft cookies.
const COOKIES = [
  {
    name: 'MoodleSessionprod',
    value: 'fake-session-value',
    domain: HOST,
    path: '/',
    expires: -1,
    httpOnly: true,
    secure: true,
    session: true,
    sameSite: 'None',
  },
  { name: 'MoodleSessionprod', value: 'twin', domain: `.${HOST}`, path: '/', expires: -1, session: true },
  { name: '__uzma', value: 'bot', domain: `.${HOST}`, path: '/', expires: 1999999999, session: false },
  {
    name: 'ESTSAUTH',
    value: 'microsoft',
    domain: '.login.microsoftonline.com',
    path: '/',
    expires: -1,
    httpOnly: true,
    secure: true,
    session: true,
  },
];

// Tabs that are always open next to the one being signed in. Every one of them "looks signed in" if asked, and
// none of them is Lemida: the identity provider, a subdomain, a look-alike host, and Lemida over plain http.
const BYSTANDERS = [
  { targetId: 'B-idp', type: 'page', url: 'https://login.microsoftonline.com/common/fido/get' },
  { targetId: 'B-sub', type: 'page', url: `https://sub.${HOST}/my/` },
  { targetId: 'B-prefix', type: 'page', url: `https://x${HOST}/my/` },
  { targetId: 'B-suffix', type: 'page', url: `https://${HOST}.example.com/my/` },
  { targetId: 'B-http', type: 'page', url: `http://${HOST}/my/` },
];

let polls = 0;
/** targetId -> the URL the tab is really on now (what `location` reports), which may differ from the listing. */
const live = new Map();
function targets() {
  polls += 1;
  const withMain = (url, liveUrl = url) => {
    const list = [
      { targetId: 'T1', type: 'page', url },
      { targetId: 'W1', type: 'service_worker', url },
      ...BYSTANDERS,
    ];
    for (const t of list) live.set(t.targetId, t.url);
    live.set('T1', liveUrl);
    return list;
  };
  if (scenario === 'window-closed') return polls === 1 ? withMain('https://login.microsoftonline.com/x') : [];
  if (scenario === 'crash' && polls >= 2) process.exit(1);
  if (scenario === 'guest') return withMain(`https://${HOST}/`);
  // The listing says Lemida, but by the time the tab is asked it has navigated on to the identity provider.
  if (scenario === 'moved-tab')
    return withMain(`https://${HOST}/my/`, 'https://login.microsoftonline.com/common/login');
  // sign-in / ignore-close / no-cookie: Microsoft first, then the Lemida login page, then the dashboard.
  if (polls === 1) return withMain('https://login.microsoftonline.com/common/oauth2/authorize?state=abc');
  if (polls === 2) return withMain(`https://${HOST}/login/index.php`);
  return withMain(`https://${HOST}/my/`);
}

/** Run the client's expression the way a page would: against that tab's own `location` and a tiny DOM. */
function evaluate(expression, url) {
  const u = new URL(url);
  const signedIn = scenario !== 'guest';
  const document = {
    body: { className: signedIn ? 'path-my userloggedin' : 'notloggedin' },
    querySelector: (sel) => {
      if (sel.includes('logout.php')) return signedIn ? {} : null;
      if (sel.includes('login/index.php')) return signedIn ? null : {};
      return signedIn ? {} : null;
    },
  };
  return vm.runInNewContext(expression, {
    location: { protocol: u.protocol, hostname: u.hostname },
    document,
  });
}

const note = (entry) => {
  if (trace) fs.appendFileSync(trace, `${JSON.stringify(entry)}\n`);
};

// --- a minimal WebSocket server (RFC 6455: text frames only, no extensions) --------------------------------
function frame(text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** One client frame from the front of `buf` (clients always mask), or null if it is not all there yet. */
function readFrame(buf) {
  if (buf.length < 2) return null;
  let length = buf[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buf.length < 4) return null;
    length = buf.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buf.length < 10) return null;
    length = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  if (buf.length < offset + 4 + length) return null;
  const mask = buf.subarray(offset, offset + 4);
  const payload = Buffer.from(buf.subarray(offset + 4, offset + 4 + length));
  for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
  return { opcode: buf[0] & 0x0f, payload, size: offset + 4 + length };
}

function handle(msg, reply) {
  const target = msg.sessionId?.replace(/^S-/, '');
  const url = live.get(target);
  switch (msg.method) {
    case 'Target.getTargets':
      return reply(msg.id, { targetInfos: targets() });
    case 'Target.attachToTarget':
      note({ method: msg.method, target: msg.params.targetId, url: live.get(msg.params.targetId) });
      return reply(msg.id, { sessionId: `S-${msg.params.targetId}` });
    case 'Target.detachFromTarget':
      return reply(msg.id, {});
    case 'Runtime.evaluate': {
      const value = evaluate(msg.params.expression, url);
      note({ method: msg.method, target, url, answered: value !== null });
      return reply(msg.id, { result: { type: 'object', value } }, msg.sessionId);
    }
    case 'Network.getCookies': {
      note({ method: msg.method, target, url, urls: msg.params.urls });
      // Only cookies that apply to the URLs asked for, as the real method does.
      const hosts = (msg.params.urls ?? []).map((u) => new URL(u).hostname);
      const jar = scenario === 'no-cookie' ? COOKIES.slice(2) : COOKIES;
      const applies = (c) =>
        hosts.some((h) => (c.domain.startsWith('.') ? `.${h}`.endsWith(c.domain) : h === c.domain));
      return reply(msg.id, { cookies: jar.filter(applies) }, msg.sessionId);
    }
    case 'Storage.getCookies':
      note({ method: msg.method }); // the whole jar: the client is not supposed to ask for it
      return reply(msg.id, { cookies: COOKIES });
    case 'Browser.close':
      if (scenario === 'ignore-close') return undefined; // a browser that will not quit: the client must kill it
      reply(msg.id, {});
      return setTimeout(() => process.exit(0), 20);
    default:
      return reply(msg.id, {});
  }
}

const endpoint = `/devtools/browser/${crypto.randomUUID()}`;
const server = http.createServer((_req, res) => {
  res.statusCode = 404;
  res.end();
});
server.on('upgrade', (req, socket) => {
  // Like Chromium: only the announced endpoint, and never a connection that carries a web Origin.
  if (req.url !== endpoint || req.headers.origin) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const reply = (id, result, sessionId) =>
    socket.write(frame(JSON.stringify({ id, result, ...(sessionId ? { sessionId } : {}) })));
  let buffered = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      const f = readFrame(buffered);
      if (!f) break;
      buffered = buffered.subarray(f.size);
      if (f.opcode === 8) return socket.end(); // close
      if (f.opcode === 1) handle(JSON.parse(f.payload.toString('utf8')), reply);
    }
    return undefined;
  });
  socket.on('error', () => {});
});
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(profileDir, 'DevToolsActivePort'), `${server.address().port}\n${endpoint}`);
});
