// The passkey sign-in hand-off: open the Lemida login page in an installed Chrome / Brave on a profile the app
// owns, wait for the user to sign in there (passkey, Touch ID, phone, security key: whatever the browser
// offers), then read the Moodle session cookie back over the DevTools protocol (CDP).
//
// Electron-free (node only), so node:test can drive it against a stand-in browser.
//
// Guardrails:
// - The user does every sign-in step by hand. Nothing is typed, clicked or injected, and nothing is evaluated on
//   Microsoft's pages: the one read-only script (`guardedSignalsScript`) is sent only to a tab listed on the
//   Lemida site, and answers nothing if that tab has since gone elsewhere.
// - CDP is reached on 127.0.0.1 only, on a port the OS picks, and only while the sign-in is in progress.
// - Cookie values are never logged. Only the Lemida site's cookies are ever requested from the browser, and of
//   those only the Moodle session cookie is kept (see `cookiesToImport`).
// - The browser is always closed when this returns. If the app dies first (crash, force-quit), a detached
//   watchdog closes it within seconds, and `sweepPasskeyBrowser` at the next launch makes sure.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { chmod, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { decideLoggedIn, type LoginSignals } from './moodle';
import {
  type BrowserChoice,
  browserArgs,
  type CdpCookie,
  cookiesToImport,
  guardedSignalsScript,
  type LaunchCommand,
  type LemidaSite,
  launchCommand,
  lemidaTabs,
  pageTargets,
  parseDevToolsActivePort,
  profileProcessPattern,
  siteOf,
  type TargetInfo,
  WATCHDOG_SCRIPT,
  watchdogEnv,
} from './passkey-policy';
import type { StoredCookie } from './session-policy';

export type BrowserSignIn =
  | { outcome: 'signed-in'; cookies: StoredCookie[] }
  /** The user closed the browser window, the browser quit, or the caller aborted. */
  | { outcome: 'closed' }
  | { outcome: 'timeout' }
  | { outcome: 'failed'; error: string };

export interface BrowserSignInOptions {
  browser: BrowserChoice;
  /** App-owned profile directory; created (mode 0700) if missing. */
  profileDir: string;
  loginUrl: string;
  /** Hostname of Lemida (see `lemidaHost`). */
  host: string;
  deadlineMs: number;
  signal: AbortSignal;
  pollMs?: number;
  /** How long the browser gets to start and open its debugging endpoint. */
  startTimeoutMs?: number;
  /** How long a polite `Browser.close` gets before the process is killed. */
  closeGraceMs?: number;
  /**
   * After a hand-off that ended before the browser was ever reached (cancelled or failed during start-up): how
   * long to keep killing a browser that the launcher is still bringing up.
   */
  lateStartMs?: number;
  /** Extra browser flags (tests pass `--headless=new`). */
  extraArgs?: string[];
  log?: (msg: string) => void;
}

interface CdpReply {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

/** A minimal CDP client over the browser's loopback WebSocket. */
class CdpSocket {
  closed = false;
  /** Called once when the socket closes (the browser quit). */
  onClose: () => void = () => {};
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (event) => this.onMessage(event.data));
    ws.addEventListener('close', () => this.dispose());
    ws.addEventListener('error', () => this.dispose());
  }

  static connect(url: string, timeoutMs: number): Promise<CdpSocket> {
    return new Promise<CdpSocket>((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('could not connect to the browser'));
      }, timeoutMs);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve(new CdpSocket(ws));
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('could not connect to the browser'));
        },
        { once: true },
      );
    });
  }

  private onMessage(data: unknown): void {
    let m: CdpReply;
    try {
      m = JSON.parse(String(data)) as CdpReply;
    } catch {
      return;
    }
    if (typeof m?.id !== 'number') return; // an event: nothing here subscribes to any
    const waiter = this.pending.get(m.id);
    if (!waiter) return;
    this.pending.delete(m.id);
    clearTimeout(waiter.timer);
    if (m.error) waiter.reject(new Error(m.error.message ?? 'CDP error'));
    else waiter.resolve(m.result);
  }

  /** Send one command. Rejects on a CDP error, a closed socket, or no reply within `timeoutMs`. */
  send<T>(method: string, params: object = {}, sessionId?: string, timeoutMs = 10_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closed) {
        reject(new Error('CDP socket closed'));
        return;
      }
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err as Error);
      }
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('CDP socket closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // already closed
    }
    this.onClose();
  }
}

/** Is a browser (or one of its helpers) still running on this profile? */
function profileBrowserRunning(profileDir: string): Promise<boolean> {
  return new Promise((resolve) => {
    // pgrep exits 0 when something matches, 1 when nothing does.
    execFile('pgrep', ['-f', '--', profileProcessPattern(profileDir)], (err) => resolve(!err));
  });
}

/** Kill whatever is still running on this profile. Only ever matches the browser this app launched. */
function killProfileBrowser(profileDir: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('pkill', ['-9', '-f', '--', profileProcessPattern(profileDir)], () => resolve());
  });
}

function portFileOf(profileDir: string): string {
  return path.join(profileDir, 'DevToolsActivePort');
}

/**
 * Make sure nothing is left of an earlier hand-off: no browser on the profile, no endpoint file. Called at app
 * start (a previous run may have crashed mid-sign-in) and before every launch. Never throws.
 */
export async function sweepPasskeyBrowser(profileDir: string): Promise<void> {
  await killProfileBrowser(profileDir);
  await rm(portFileOf(profileDir), { force: true }).catch(() => {});
}

/**
 * Start the watchdog that cleans up if this process dies without doing so itself. It is detached and ignores
 * its parent, so a SIGKILL of the app does not take it down. Returns a function that dismisses it.
 */
function startWatchdog(profileDir: string): () => void {
  try {
    const dog = spawn('/bin/sh', ['-c', WATCHDOG_SCRIPT], {
      stdio: 'ignore',
      detached: true,
      env: watchdogEnv(process.pid, profileDir, portFileOf(profileDir)),
    });
    dog.once('error', () => {});
    dog.unref();
    return () => {
      try {
        // Its own process group (detached), so the `sleep` it is waiting on goes too.
        if (dog.pid) process.kill(-dog.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
  } catch {
    return () => {}; // no watchdog is not fatal: the exit hook and the start-up sweep still apply
  }
}

/** Start the browser. Resolves to an error message, or null once it is on its way. */
function launch(cmd: LaunchCommand): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd.command, cmd.args, { stdio: 'ignore', detached: true });
    } catch (err) {
      resolve((err as Error).message);
      return;
    }
    child.unref(); // the browser outlives this call; it is closed over CDP, or killed by profile
    child.once('error', (err) => resolve(err.message));
    if (cmd.viaLauncher) {
      child.once('exit', (code) => resolve(code === 0 ? null : `the browser launcher exited with ${code}`));
    } else {
      child.once('spawn', () => resolve(null));
    }
  });
}

/**
 * Check one Lemida tab. Signed in: the cookies that apply to that tab's (already verified) Lemida URL, read on
 * the tab's own session so the rest of the browser's cookie jar is never requested. Otherwise, or on any
 * failure, null ("not yet").
 */
async function signedInCookies(
  cdp: CdpSocket,
  tab: TargetInfo,
  site: LemidaSite,
): Promise<CdpCookie[] | null> {
  let sessionId: string | undefined;
  try {
    ({ sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: tab.targetId,
      flatten: true,
    }));
    const evaluated = await cdp.send<{ result?: { value?: LoginSignals | null } }>(
      'Runtime.evaluate',
      { expression: guardedSignalsScript(site), returnByValue: true },
      sessionId,
    );
    const signals = evaluated.result?.value;
    if (!signals || typeof signals.bodyClass !== 'string') return null; // null: the tab had left Lemida
    if (!decideLoggedIn(tab.url, signals)) return null;
    const { cookies } = await cdp.send<{ cookies?: CdpCookie[] }>(
      'Network.getCookies',
      { urls: [tab.url] },
      sessionId,
    );
    return cookies ?? [];
  } catch {
    return null; // the tab navigated or closed mid-check
  } finally {
    if (sessionId) await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
}

/**
 * Run the hand-off. Always resolves (never throws) and always leaves the browser closed: `signed-in` with the
 * cookies to import, `closed` if the user (or `signal`) ended it, `timeout` after `deadlineMs`, or `failed`.
 */
export async function signInInBrowser(o: BrowserSignInOptions): Promise<BrowserSignIn> {
  const log = o.log ?? (() => {});
  const pollMs = o.pollMs ?? 1500;
  const closeGraceMs = o.closeGraceMs ?? 5000;
  const portFile = portFileOf(o.profileDir);
  const site = siteOf(o.loginUrl, o.host);
  if (!site) return { outcome: 'failed', error: 'the Lemida login URL is not usable' };
  if (o.signal.aborted) return { outcome: 'closed' }; // cancelled before anything was started: start nothing
  try {
    await mkdir(o.profileDir, { recursive: true, mode: 0o700 });
    await chmod(o.profileDir, 0o700);
    // A browser left over on this profile (an earlier run that was cut short) would swallow the launch and keep
    // an old debugging port open. Nothing else can be running on this app-owned profile.
    await sweepPasskeyBrowser(o.profileDir);
  } catch (err) {
    return { outcome: 'failed', error: (err as Error).message };
  }

  let wake: (() => void) | undefined; // cuts the current sleep short
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const onAbort = () => wake?.();
  o.signal.addEventListener('abort', onAbort, { once: true });
  const killOnAppExit = () => {
    try {
      execFileSync('pkill', ['-9', '-f', '--', profileProcessPattern(o.profileDir)], { stdio: 'ignore' });
    } catch {
      // nothing left to kill
    }
  };
  process.once('exit', killOnAppExit);
  const dismissWatchdog = startWatchdog(o.profileDir); // before the browser, so there is no unguarded moment

  let cdp: CdpSocket | undefined;
  let launched = false;
  const started = Date.now();
  try {
    const launchError = await launch(
      launchCommand(o.browser, browserArgs(o.profileDir, o.loginUrl, o.extraArgs)),
    );
    if (launchError) return { outcome: 'failed', error: launchError };
    launched = true;

    // The browser writes its debugging endpoint into the profile once it is up.
    let endpoint: string | null = null;
    const startDeadline = Date.now() + (o.startTimeoutMs ?? 20_000);
    while (!endpoint) {
      if (o.signal.aborted) return { outcome: 'closed' };
      if (Date.now() >= startDeadline) return { outcome: 'failed', error: 'the browser did not start' };
      endpoint = parseDevToolsActivePort(await readFile(portFile, 'utf8').catch(() => ''));
      if (!endpoint) await sleep(100);
    }
    try {
      cdp = await CdpSocket.connect(endpoint, 10_000);
    } catch (err) {
      return { outcome: 'failed', error: (err as Error).message };
    }
    cdp.onClose = () => wake?.();
    const socket = cdp;

    let sawPage = false;
    let emptyPolls = 0;
    for (;;) {
      if (socket.closed) return { outcome: 'closed' }; // the browser quit
      if (o.signal.aborted) return { outcome: 'closed' };
      if (Date.now() - started >= o.deadlineMs) return { outcome: 'timeout' };

      const targets = await socket
        .send<{ targetInfos: TargetInfo[] }>('Target.getTargets')
        .then((r) => r.targetInfos ?? [])
        .catch(() => null);
      if (targets) {
        if (pageTargets(targets).length > 0) {
          sawPage = true;
          emptyPolls = 0;
        } else if (sawPage && ++emptyPolls >= 2) {
          return { outcome: 'closed' }; // macOS keeps the browser running after its last window closes
        }
        for (const tab of lemidaTabs(targets, site)) {
          const siteCookies = await signedInCookies(socket, tab, site);
          if (!siteCookies) continue;
          const cookies = cookiesToImport(siteCookies, o.host);
          if (cookies.length > 0) {
            log(`passkey: signed in via ${o.browser.name} (${cookies.map((c) => c.name).join(', ')})`);
            return { outcome: 'signed-in', cookies };
          }
          log('passkey: the page looks signed in but no session cookie was readable yet');
        }
      }
      await sleep(pollMs);
    }
  } finally {
    o.signal.removeEventListener('abort', onAbort);
    // Ask politely first so the profile is flushed to disk, give the process a moment to go, then make sure.
    // A browser that was never reached, or already hung up, cannot be asked: it only gets the short wait.
    const asked = cdp !== undefined && !cdp.closed;
    if (asked) void cdp?.send('Browser.close', {}, undefined, closeGraceMs).catch(() => {});
    const graceEnds = Date.now() + (asked ? closeGraceMs : Math.min(closeGraceMs, 1000));
    while (Date.now() < graceEnds && (await profileBrowserRunning(o.profileDir))) await sleep(100);
    await sweepPasskeyBrowser(o.profileDir);
    if (launched && !cdp) {
      // The launcher had returned but the browser was never reached: it may still be coming up. Keep sweeping
      // for a few seconds so a late starter does not stay behind with its debugging port open.
      const lateEnds = Date.now() + (o.lateStartMs ?? 3000);
      while (Date.now() < lateEnds) {
        await sleep(250);
        await sweepPasskeyBrowser(o.profileDir);
      }
    }
    cdp?.dispose();
    dismissWatchdog();
    process.removeListener('exit', killOnAppExit);
  }
}
