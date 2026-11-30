// Runs one passkey hand-off against the stand-in browser and never finishes it (the page stays signed out), the
// way the app sits while the user is signing in. scripts/passkey-browser.test.cjs kills this process to see what
// a crashed or force-quit app leaves behind. Not a test file itself.
//
//   node passkey-host.cjs <profileDir>
const path = require('node:path');

const { signInInBrowser } = require(path.join(__dirname, '..', 'dist', 'engine', 'passkey-browser.js'));

signInInBrowser({
  browser: { name: 'Fake Browser', path: path.join(__dirname, 'fake-cdp-browser.cjs') },
  profileDir: process.argv[2],
  loginUrl: 'https://lemida.test/auth/multioauth/login.php?userType=student',
  host: 'lemida.test',
  deadlineMs: 120_000,
  pollMs: 50,
  signal: new AbortController().signal,
  extraArgs: ['--fake-scenario=guest'],
}).then((result) => console.log(JSON.stringify(result)));
