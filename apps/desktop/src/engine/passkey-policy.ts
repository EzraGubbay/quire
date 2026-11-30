// Electron-free policy for the passkey sign-in hand-off: which installed browser to borrow, how it is launched,
// where its DevTools-protocol (CDP) endpoint is, which tab counts as "landed on Lemida", and how a CDP cookie
// becomes the `StoredCookie` the existing restore path (`toSetDetails`) already knows how to set.
// Pure functions only, so they run under node:test.
//
// Why a hand-off at all: Electron cannot service a passkey here. Its Touch ID authenticator needs a
// team-prefixed `keychain-access-groups` entitlement and its iCloud Keychain path needs a provisioning profile
// plus the relying party's associated-domains file (neither is possible for an unsigned app), and it has no UI
// for the phone (QR + Bluetooth) flow. An installed Chrome or Brave can do all three.
import path from 'node:path';
import { isAuthWall } from './moodle';
import { isPersistable, type StoredCookie } from './session-policy';

export interface BrowserChoice {
  /** Shown to the user ("Opening Google Chrome…"). */
  name: string;
  /** The executable (not the .app bundle). */
  path: string;
}

/** Chromium browsers that ship with full passkey support on macOS, in order of preference. */
const MAC_BROWSERS = [
  { name: 'Google Chrome', bundle: 'Google Chrome.app', bin: 'Google Chrome' },
  { name: 'Brave', bundle: 'Brave Browser.app', bin: 'Brave Browser' },
];

/**
 * Where to look, best first: `/Applications` then `~/Applications` for each browser. An explicit override (the
 * `LEMIDA_PASSKEY_BROWSER` env var: a path to a Chromium executable) replaces the whole list.
 */
export function browserCandidates(
  home: string,
  override?: string,
  platform: string = process.platform,
): BrowserChoice[] {
  if (override) return [{ name: path.basename(override), path: override }];
  if (platform !== 'darwin') return [];
  const out: BrowserChoice[] = [];
  for (const b of MAC_BROWSERS) {
    for (const root of ['/Applications', path.join(home, 'Applications')]) {
      out.push({ name: b.name, path: path.join(root, b.bundle, 'Contents', 'MacOS', b.bin) });
    }
  }
  return out;
}

/** The first candidate that exists, or null when no supported browser is installed. */
export function findBrowser(
  exists: (p: string) => boolean,
  home: string,
  override?: string,
  platform: string = process.platform,
): BrowserChoice | null {
  return browserCandidates(home, override, platform).find((b) => exists(b.path)) ?? null;
}

/**
 * Arguments for the borrowed browser.
 *
 * - `--user-data-dir` is a profile the app owns: it never opens (or reads) the user's own browser profile, and a
 *   separate profile runs alongside an already-open Chrome.
 * - `--remote-debugging-port=0` lets the OS pick a free port, which Chromium binds to 127.0.0.1 only and writes
 *   to `DevToolsActivePort` inside the (0700) profile. No `--remote-debugging-address` and no
 *   `--remote-allow-origins`, so it is never reachable from the network and a web page cannot connect to it.
 * - Nothing here hides the debugging channel from the site: the page sees `navigator.webdriver === true`, as it
 *   would under any DevTools-driven browser. The user still does every sign-in step by hand.
 */
export function browserArgs(profileDir: string, url: string, extra: string[] = []): string[] {
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    ...extra,
    url,
  ];
}

/** The `.app` bundle an executable lives in (`X.app/Contents/MacOS/bin`), or null for a bare executable. */
export function bundleOf(executable: string): string | null {
  return /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)?.[1] ?? null;
}

export interface LaunchCommand {
  command: string;
  args: string[];
  /** True when `command` is a launcher that exits at once (its exit code says whether the launch worked). */
  viaLauncher: boolean;
}

/**
 * How to start the browser. On macOS an app bundle goes through LaunchServices (`open -n`), not a direct spawn:
 * a directly spawned browser is not its own "responsible process", so macOS charges its Bluetooth and passkey
 * permissions to this app, and Chromium then refuses to use Bluetooth at all (which the phone / QR-code passkey
 * flow needs). Started through LaunchServices it is an ordinary, self-responsible Chrome with its own
 * permissions. `-n` asks for a new instance, so an already-running Chrome is left alone.
 */
export function launchCommand(
  browser: BrowserChoice,
  args: string[],
  platform: string = process.platform,
): LaunchCommand {
  const bundle = platform === 'darwin' ? bundleOf(browser.path) : null;
  if (bundle) {
    return { command: '/usr/bin/open', args: ['-n', '-a', bundle, '--args', ...args], viaLauncher: true };
  }
  return { command: browser.path, args, viaLauncher: false };
}

/**
 * Chromium's `DevToolsActivePort` file: the port on the first line, the browser endpoint path on the second.
 * Returns the loopback WebSocket URL, or null while the file is missing, half-written or not what we expect.
 */
export function parseDevToolsActivePort(text: string): string | null {
  const [portLine, pathLine] = text.split('\n').map((l) => l.trim());
  const port = Number(portLine);
  if (!/^\d+$/.test(portLine ?? '') || port < 1 || port > 65535) return null;
  if (!pathLine || !/^\/devtools\/browser\/[\w-]+$/.test(pathLine)) return null;
  return `ws://127.0.0.1:${port}${pathLine}`;
}

/**
 * An extended regular expression (for `pgrep -f` / `pkill -f`) matching only processes started on this exact
 * profile directory: the browser this app launched and its helpers. Used to make sure it is gone afterwards.
 */
export function profileProcessPattern(profileDir: string): string {
  return `--user-data-dir=${profileDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`;
}

/** The fields of CDP's `Target.TargetInfo` this module reads. */
export interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

/** Open tabs (CDP `page` targets). None left means the user closed the browser window. */
export function pageTargets(targets: TargetInfo[]): TargetInfo[] {
  return targets.filter((t) => t.type === 'page');
}

/**
 * Tabs that have come back to the Lemida host and are not on a login / bot-check page: the only pages worth
 * asking "is this signed in?". Microsoft's pages never match, so nothing is ever evaluated on them.
 */
export function lemidaTabs(targets: TargetInfo[], host: string): TargetInfo[] {
  if (!host) return [];
  return pageTargets(targets).filter((t) => {
    if (isAuthWall(t.url)) return false;
    try {
      return new URL(t.url).hostname === host;
    } catch {
      return false;
    }
  });
}

/** The fields of CDP's `Network.Cookie` this module reads. */
export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  /** Seconds since the epoch; -1 (or 0) for a session cookie. */
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
  /** `Strict` | `Lax` | `None`; absent when the cookie did not declare one. */
  sameSite?: string;
  /** Present on partitioned (CHIPS) cookies, which cannot be re-created faithfully and are skipped. */
  partitionKey?: unknown;
}

/** CDP's SameSite spelling to Electron's `cookies.set` spelling. */
export function cdpSameSite(sameSite?: string): 'strict' | 'lax' | 'no_restriction' | 'unspecified' {
  switch ((sameSite ?? '').toLowerCase()) {
    case 'strict':
      return 'strict';
    case 'lax':
      return 'lax';
    case 'none':
      return 'no_restriction';
    default:
      return 'unspecified';
  }
}

/**
 * A CDP cookie as the `StoredCookie` shape the session policy works with. Chromium writes a host-only cookie's
 * domain without a leading dot and a domain cookie's with one, so that is what decides `hostOnly`; a session
 * cookie carries no expiry.
 */
export function cdpToStoredCookie(c: CdpCookie): StoredCookie {
  const stored: StoredCookie = {
    name: c.name,
    value: c.value,
    domain: c.domain,
    hostOnly: !c.domain.startsWith('.'),
    path: c.path ?? '/',
    secure: c.secure === true,
    httpOnly: c.httpOnly === true,
    sameSite: cdpSameSite(c.sameSite),
  };
  if (c.session !== true && typeof c.expires === 'number' && c.expires > 0) stored.expirationDate = c.expires;
  return stored;
}

/**
 * What crosses from the borrowed browser into the app: only the Moodle session cookie of the Lemida host, the same
 * cookie (and the same rule, `isPersistable`) the app already saves and restores between launches. Microsoft's
 * sign-in cookies and the bot-manager's cookies stay behind in the browser profile.
 */
export function cookiesToImport(cookies: CdpCookie[], host: string): StoredCookie[] {
  return cookies
    .filter((c) => c.partitionKey === undefined || c.partitionKey === null)
    .map(cdpToStoredCookie)
    .filter((c) => isPersistable(c, host));
}
