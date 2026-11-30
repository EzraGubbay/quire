#!/usr/bin/env node
// A stand-in "browser" for scripts/passkey-browser.test.cjs: opens a loopback DevTools endpoint the way Chromium
// does (a WebSocket on an OS-picked port, announced in <profile>/DevToolsActivePort) and speaks just enough of the
// protocol to play one sign-in scenario. Not a test file itself.
//
//   --fake-scenario=<name>   sign-in | guest | window-closed | crash | exit-immediately | ignore-close | no-cookie
//   --fake-record=<file>     write the argv it was launched with (so the test can check the browser flags)
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const scenario = arg('fake-scenario') ?? 'sign-in';
const record = arg('fake-record');
const profileDir = arg('user-data-dir');
if (record) fs.writeFileSync(record, JSON.stringify(process.argv.slice(2)));
if (scenario === 'exit-immediately' || !profileDir) process.exit(0);

const HOST = 'lemida.test';
const SESSION = 'S1';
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

let polls = 0;
function targets() {
  polls += 1;
  const page = (url) => [
    { targetId: 'T1', type: 'page', url },
    { targetId: 'W1', type: 'service_worker', url },
  ];
  if (scenario === 'window-closed') return polls === 1 ? page('https://login.microsoftonline.com/x') : [];
  if (scenario === 'crash' && polls >= 2) process.exit(1);
  if (scenario === 'guest') return page(`https://${HOST}/`);
  // sign-in / ignore-close / no-cookie: Microsoft first, then the Lemida login page, then the dashboard.
  if (polls === 1) return page('https://login.microsoftonline.com/common/oauth2/authorize?state=abc');
  if (polls === 2) return page(`https://${HOST}/login/index.php`);
  return page(`https://${HOST}/my/`);
}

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
  switch (msg.method) {
    case 'Target.getTargets':
      return reply(msg.id, { targetInfos: targets() });
    case 'Target.attachToTarget':
      return reply(msg.id, { sessionId: SESSION });
    case 'Target.detachFromTarget':
      return reply(msg.id, {});
    case 'Runtime.evaluate': {
      const signedIn = scenario !== 'guest';
      const value = {
        bodyClass: signedIn ? 'path-my userloggedin' : 'notloggedin',
        hasLogout: signedIn,
        hasLogin: !signedIn,
        hasAvatar: signedIn,
      };
      return reply(msg.id, { result: { type: 'object', value } }, msg.sessionId);
    }
    case 'Storage.getCookies':
      return reply(msg.id, { cookies: scenario === 'no-cookie' ? COOKIES.slice(2) : COOKIES });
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
