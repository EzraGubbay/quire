// Unit tests for the electron-free quire:// deep-link mapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { deepLinkTarget, deepLinkFromArgv } = require(path.join(__dirname, '..', 'dist', 'deeplink.js'));

const BASE = 'https://quire.example.com';
const at = (link, base = BASE) => deepLinkTarget(link, base);

test('a page path maps onto the Quire origin, in every spelling', () => {
  for (const link of [
    'quire://courses/algebra/sessions/3',
    'quire:///courses/algebra/sessions/3',
    'quire:courses/algebra/sessions/3',
  ]) {
    assert.equal(at(link), `${BASE}/courses/algebra/sessions/3`, link);
  }
});

test('query and fragment are kept', () => {
  assert.equal(at('quire://courses/x?tab=notes&page=4#p12'), `${BASE}/courses/x?tab=notes&page=4#p12`);
});

test('the bare scheme opens the home page', () => {
  assert.equal(at('quire://'), `${BASE}/`);
  assert.equal(at('quire:///'), `${BASE}/`);
});

test('Hebrew and other encoded paths survive', () => {
  assert.equal(
    at('quire://courses/%D7%90%D7%9C%D7%92%D7%91%D7%A8%D7%94'),
    `${BASE}/courses/%D7%90%D7%9C%D7%92%D7%91%D7%A8%D7%94`,
  );
});

test('a local or prefixed Quire URL is honoured', () => {
  assert.equal(at('quire://research/p1', 'http://localhost:3000'), 'http://localhost:3000/research/p1');
  assert.equal(at('quire://courses', 'https://host.example/quire/'), 'https://host.example/quire/courses');
});

test('other schemes and junk are refused', () => {
  for (const link of [
    'https://evil.example/courses',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'quirex://courses',
    '',
    'not a url',
  ]) {
    assert.equal(at(link), null, link);
  }
  assert.equal(at('quire://courses', 'not a url'), null);
});

test('a link can never reach another origin', () => {
  for (const link of [
    'quire:////evil.example/x',
    'quire://user:pw@evil.example/x',
    'quire://evil.example:8080/x',
    'quire:/\\evil.example/x',
    'quire://courses\\..\\api/x',
  ]) {
    const t = at(link);
    assert.ok(t === null || new URL(t).origin === BASE, `${link} -> ${t}`);
  }
  assert.equal(at('quire:////evil.example/x'), `${BASE}/evil.example/x`);
});

test('endpoints are refused, pages are not', () => {
  for (const link of [
    'quire://api/projects',
    'quire://API/x',
    'quire://mcp',
    'quire://_next/static/x',
    'quire://research/mcp',
    'quire://research/MCP/x',
  ]) {
    assert.equal(at(link), null, link);
  }
  for (const link of [
    'quire://%61pi/x',
    'quire:///%41PI/x',
    'quire://research/%6Dcp',
    'quire://courses/%E0%A4',
  ]) {
    assert.equal(at(link), null, link);
  }
  assert.equal(at('quire://research/mcp-notes'), `${BASE}/research/mcp-notes`);
  assert.equal(at('quire://courses/api'), `${BASE}/courses/api`);
});

test('dot segments are refused, including encoded ones', () => {
  for (const link of [
    'quire://courses/../api/x',
    'quire://research/x/%2e%2e/mcp',
    'quire://courses/.%2E/api',
    'quire://courses/./x',
    'quire://courses\\..\\api',
  ]) {
    assert.equal(at(link), null, link);
  }
  assert.equal(at('quire://courses/v1.2/notes'), `${BASE}/courses/v1.2/notes`);
});

test('a dot segment hidden in the host position is refused', () => {
  // The parser can yield host `.` or `..` from forms the raw text does not show: empty userinfo or port, or a
  // tab or newline it drops. Each would otherwise resolve away and reach a blocked path.
  for (const link of [
    'quire://@../api/lemida/commands',
    'quire://..:/api/lemida/commands',
    'quire://.:/mcp',
    'quire://:@../research/mcp',
    'quire://@%2e%2E/_next/static/x',
    'quire://.\t./api/x',
    'quire:courses/.\n./mcp',
    'quire://cour\rses/x',
  ]) {
    assert.equal(at(link), null, JSON.stringify(link));
  }
});

test('a link cannot leave the path prefix of a prefixed Quire URL', () => {
  const base = 'https://host.example/quire/';
  for (const link of ['quire://@../other-app/admin', 'quire://..:/other-app', 'quire://courses/../../x']) {
    assert.equal(at(link, base), null, link);
  }
  assert.equal(at('quire://courses/x', base), 'https://host.example/quire/courses/x');
});

test('an encoded slash cannot split a segment', () => {
  assert.equal(at('quire://api%2Fprojects'), null);
  assert.equal(at('quire://courses/a%2Fb'), null);
  assert.equal(at('quire://api%5Cx'), null);
});

test('overlong links are refused', () => {
  assert.equal(at(`quire://courses/${'a'.repeat(2100)}`), null);
});

test('the link is found among process arguments', () => {
  assert.equal(
    deepLinkFromArgv(['/Applications/Quire.app/x', '--flag', 'quire://courses/x']),
    'quire://courses/x',
  );
  assert.equal(deepLinkFromArgv(['electron', '.', 'QUIRE://courses/x']), 'QUIRE://courses/x');
  assert.equal(deepLinkFromArgv(['electron', '.']), undefined);
});
