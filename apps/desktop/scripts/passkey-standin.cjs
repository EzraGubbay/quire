// A local stand-in for Lemida (and for the Quire API the engine reports to), shared by the passkey smokes.
// Everything here is synthetic: no real site is contacted and the "session" is a random value made per run.
//
//   /auth/multioauth/login.php   signs in the next visitor after `armed` is set (as a completed passkey would)
//                                and redirects to /my/; otherwise it is just a signed-out page
//   /my/                         the dashboard (`userloggedin`) with the session cookie, else -> /login/index.php
//   /login/index.php             the signed-out login page (an auth wall, like the real one)
//   /api/*                       records the call and answers `{ command: null }`
const crypto = require('node:crypto');
const http = require('node:http');

const SESSION_COOKIE = 'MoodleSessionsmoke';

async function startStandIn() {
  const state = {
    armed: false,
    /** When true the session only works for the user agent that signed in (a site that binds the two). */
    bindToUserAgent: false,
    signedInUserAgent: '',
    session: crypto.randomBytes(16).toString('hex'),
    /** Dashboard requests that carried the valid session: `{ userAgent }`. */
    dashboardHits: [],
    /** Engine calls: `{ method, path, body }`. */
    api: [],
  };
  const page = (cls, text) => `<!doctype html><title>stand-in</title><body class="${cls}">${text}</body>`;
  const hasSession = (req) =>
    (req.headers.cookie ?? '').split(/;\s*/).includes(`${SESSION_COOKIE}=${state.session}`) &&
    (!state.bindToUserAgent || req.headers['user-agent'] === state.signedInUserAgent);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        state.api.push({ method: req.method, path: url.pathname, body });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ command: null, created: false, reason: 'stand-in' }));
      });
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    if (url.pathname === '/auth/multioauth/login.php') {
      if (!state.armed) {
        res.end(page('notloggedin', 'Sign in (stand-in for the Microsoft step)'));
        return;
      }
      state.armed = false; // one sign-in per arming: the next visitor (the app's own window) stays signed out
      state.signedInUserAgent = req.headers['user-agent'] ?? '';
      res.statusCode = 302;
      res.setHeader('set-cookie', [
        `${SESSION_COOKIE}=${state.session}; Path=/; HttpOnly; SameSite=Lax`, // host-only session cookie
        'botmanager=1; Path=/; Max-Age=3600', // must NOT be imported
        'MOODLEID1_smoke=x; Path=/; Max-Age=3600', // must NOT be imported
      ]);
      res.setHeader('location', '/my/');
      res.end();
      return;
    }
    if (url.pathname === '/my/') {
      if (hasSession(req)) {
        state.dashboardHits.push({ userAgent: req.headers['user-agent'] ?? '' });
        res.end(page('path-my userloggedin', 'Dashboard'));
        return;
      }
      res.statusCode = 302;
      res.setHeader('location', '/login/index.php');
      res.end();
      return;
    }
    if (url.pathname === '/login/index.php') {
      res.end(page('notloggedin', '<a href="/login/index.php">Log in</a>'));
      return;
    }
    res.end(page('', 'stand-in'));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    state,
    origin,
    host: '127.0.0.1',
    loginUrl: `${origin}/auth/multioauth/login.php?userType=student`,
    homeUrl: `${origin}/my/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { startStandIn, SESSION_COOKIE };
